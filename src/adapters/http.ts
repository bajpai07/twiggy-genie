import type { ZodType } from "zod";
import { assertNoNul } from "./input-guard";
import { authenticate, parseBearer } from "../services/auth";
import type { Ctx, User } from "../services/context";
import { ServiceError } from "../policy/errors";
import { HTTP_STATUS, toErrorPayload } from "./errors";

const HEADERS = { "content-type": "application/json", "cache-control": "no-store" };

export const json = (data: unknown, status = 200): Response => new Response(JSON.stringify(data), { status, headers: HEADERS });

export function errorResponse(e: unknown): Response {
  const p = toErrorPayload(e);
  return json({ error: p }, HTTP_STATUS[p.code]);
}

/** Runs a handler and converts any throw into the structured error response. */
export async function handle(fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (e) {
    return errorResponse(e);
  }
}

/** Strict body parse: invalid JSON is INVALID_INPUT. An empty body is "no input". */
export async function readJson(req: Request): Promise<unknown> {
  const text = await req.text();
  if (!text.trim()) return undefined;
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new ServiceError("INVALID_INPUT", "Request body is not valid JSON");
  }
  assertNoNul(body, "body");
  return body;
}

/** Lenient body parse for /api/eval/token: anything unparseable becomes "no input". Never throws. */
export async function readJsonLenient(req: Request): Promise<unknown> {
  try {
    const body: unknown = JSON.parse(await req.text());
    assertNoNul(body); // a NUL anywhere means "no input" here (this route never fails)
    return body;
  } catch {
    return undefined;
  }
}

/** zod parse that throws a structured INVALID_INPUT instead of a ZodError. */
export function parseInput<T>(schema: ZodType<T>, data: unknown): T {
  return schema.parse(data); // ZodError is mapped to INVALID_INPUT by toErrorPayload
}

export async function requireUser(req: Request, ctx: Ctx): Promise<User> {
  return authenticate(ctx, parseBearer(req.headers.get("authorization")));
}
