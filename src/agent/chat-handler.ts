/**
 * POST /api/chat: one user message in, a stream of agent events out (newline-delimited JSON).
 * Auth is the user's own bearer token; the agent talks to the SAME /mcp handler (in-process here, so no extra hop)
 * with that token, so every rule the server enforces for REST and MCP applies to the chat as well.
 */
import { handleMcp } from "../adapters/mcp";
import { handle, json, readJson, requireUser } from "../adapters/http";
import { ServiceError } from "../policy/errors";
import { publicProfile, updateProfile } from "../services/auth";
import type { Ctx, User } from "../services/context";
import { listOrders } from "../services/orders";
import { clientKey, hitRateLimit } from "../services/rate-limit";
import { type AgentEvent, runTurn } from "./agent";
import { createLlmFromEnv } from "./llm/config";
import { isDailyQuota } from "./llm/retry";
import { type LlmClient, LlmError, MissingLlmConfigError } from "./llm/types";
import { connectMcp } from "./mcp-client";
import { type Session, newSession, trimMessages } from "./session";
import type { PastOrder, Profile } from "./types";

export const CHAT_LIMIT_PER_USER_PER_HOUR = 120;
export const CHAT_LIMIT_PER_IP_PER_HOUR = 300;
export const MAX_MESSAGE_CHARS = 1000;
export const MAX_TOKENS_PER_CALL = 1024;
export const MAX_TOKENS_PER_TURN = 20_000;

/** The route's maxDuration is 60 s; the turn gets less, so we can still tell the client when it ran out of time. */
export const TURN_DEADLINE_MS = 50_000;
/** One provider attempt in the chat path. A call that hangs is cut here (and retried / sent to the fallback) instead of eating the turn. */
export const CHAT_CALL_TIMEOUT_MS = 20_000;
export type ChatDeps = { llm?: LlmClient; model?: string; history?: (ctx: Ctx, user: User) => Promise<PastOrder[]>; deadlineMs?: number };
class TurnTimeoutError extends Error {}

function parseSession(raw: unknown): Session {
  if (raw === undefined || raw === null) return newSession();
  if (typeof raw !== "object" || Array.isArray(raw)) throw new ServiceError("INVALID_INPUT", "session must be the object returned by the previous reply");
  if (JSON.stringify(raw).length > 200_000) throw new ServiceError("INVALID_INPUT", "session is too large");
  const base = newSession();
  const s = { ...base, ...(raw as Partial<Session>) } as Session;
  s.messages = trimMessages(Array.isArray(s.messages) ? s.messages : []);
  return s;
}

/** Provider failures never reach the user as raw text or a crash: the model is busy, or something broke; the cart and session are unchanged. */
export function friendlyError(e: unknown): { type: "error"; code: string; message: string } {
  if (isDailyQuota(e)) return { type: "error", code: "LLM_RATE_LIMITED", message: "The assistant has reached the daily limit of its AI model. Nothing was changed - please try again later." };
  if (e instanceof LlmError && e.status === 429) return { type: "error", code: "LLM_RATE_LIMITED", message: "The assistant is very busy right now (the AI model hit its rate limit). Nothing was changed - please try again in a minute." };
  if (e instanceof LlmError || e instanceof TypeError) return { type: "error", code: "LLM_UNAVAILABLE", message: "The assistant could not reach its AI model. Nothing was changed - please try again." };
  return { type: "error", code: "AGENT_ERROR", message: "Something went wrong on our side. Nothing was changed - please try again." };
}

/** The user's own past orders (the token's user, never a parameter), used for "your usual" and the suggestions. */
export async function loadHistory(ctx: Ctx, user: User): Promise<PastOrder[]> {
  const { orders } = await listOrders(ctx, user, 30);
  return orders.map((o) => ({ order_id: o.order_id, restaurant: o.restaurant, items: o.items, total: o.total, placed_at: o.placed_at, cancelled: o.cancelled }));
}

export function chat(req: Request, ctx: Ctx, deps: ChatDeps = {}): Promise<Response> {
  return handle(async () => {
    const user = await requireUser(req, ctx);
    await hitRateLimit(ctx, `chat_user:${user.id}`, CHAT_LIMIT_PER_USER_PER_HOUR);
    await hitRateLimit(ctx, `chat_ip:${clientKey(req)}`, CHAT_LIMIT_PER_IP_PER_HOUR);

    const body = (await readJson(req)) as { message?: unknown; session?: unknown } | undefined;
    const message = typeof body?.message === "string" ? body.message.trim() : "";
    if (!message) throw new ServiceError("INVALID_INPUT", "message is required", { field: "message" });
    if (message.length > MAX_MESSAGE_CHARS) throw new ServiceError("INVALID_INPUT", `message is longer than ${MAX_MESSAGE_CHARS} characters`, { field: "message" });
    const session = parseSession(body?.session);

    let llm = deps.llm;
    if (!llm) {
      try {
        llm = createLlmFromEnv(process.env, { callTimeoutMs: CHAT_CALL_TIMEOUT_MS }).client;
      } catch (e) {
        if (e instanceof MissingLlmConfigError) {
          return json({ error: { code: "LLM_NOT_CONFIGURED", message: e.message, details: { env: e.envVar } } }, 503);
        }
        throw e;
      }
    }
    const token = req.headers.get("authorization")!.slice(7).trim();
    const mcp = await connectMcp({ url: "http://internal/mcp", token, fetch: ((u: string, init: RequestInit) => handleMcp(new Request(u, init), ctx)) as unknown as typeof fetch });
    const history = await (deps.history ?? loadHistory)(ctx, user);
    const profile = publicProfile(user) as Profile;

    const enc = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let closed = false;
        const send = (o: unknown) => { if (!closed) controller.enqueue(enc.encode(JSON.stringify(o) + "\n")); };
        let timer: ReturnType<typeof setTimeout> | undefined;
        const turn = new AbortController();
        const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => { turn.abort(); reject(new TurnTimeoutError()); }, deps.deadlineMs ?? TURN_DEADLINE_MS); });
        try {
          const res = await Promise.race([deadline, runTurn(
            { mcp, llm: llm!, profile, history, persistAllergens: async (allergens) => { await updateProfile(ctx, user, { allergens }); }, now: () => ctx.now(), onEvent: (e: AgentEvent) => send(e), maxTokensPerCall: MAX_TOKENS_PER_CALL, maxTokensPerTurn: MAX_TOKENS_PER_TURN, signal: turn.signal },
            session, message,
          )]);
          send({ type: "done", session: res.session, run: { steps: res.run.steps, tools: res.run.tools.length, inputTokens: res.run.inputTokens, outputTokens: res.run.outputTokens, latencyMs: res.run.latencyMs, costUsd: res.run.costUsd } });
        } catch (e) {
          send(e instanceof TurnTimeoutError ? { type: "error", code: "TURN_TIMEOUT", message: "That took too long and was cut off. Check your orders before retrying: the last step may have gone through." } : friendlyError(e));
        } finally {
          clearTimeout(timer);
          closed = true; // a turn that outlives its deadline must not write to a closed stream
          await mcp.close().catch(() => {});
          controller.close();
        }
      },
    });
    return new Response(stream, { headers: { "content-type": "application/x-ndjson", "cache-control": "no-store", "x-accel-buffering": "no" } });
  });
}
