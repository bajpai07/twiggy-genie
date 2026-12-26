import { type CompleteOptions, type LlmClient, LlmError, TurnAbortedError, type LlmRequest, type LlmResponse } from "./types";

export type RetryOptions = {
  maxRetries?: number; baseDelayMs?: number; maxDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** called for every retry, fallback switch and sleep: lets callers separate "waiting" from model time */
  onRetry?: (info: { model: string; attempt: number; status?: number; waitMs: number; reason: "retry" | "fallback" }) => void;
};

const MALFORMED_TOOL_JSON = /failed to parse tool call|tool_use_failed|invalid tool|malformed/i;

export const isMalformedToolJson = (e: unknown): boolean => e instanceof LlmError && MALFORMED_TOOL_JSON.test(e.message);

export const retryable = (e: unknown) => {
  if (e instanceof TurnAbortedError) return false;
  if (e instanceof LlmError) return e.status === undefined || e.status === 429 || e.status === 408 || e.status >= 500 || (e.status === 400 && MALFORMED_TOOL_JSON.test(e.message));
  return e instanceof TypeError; // fetch network failure
};

/**
 * A 429 that is clearly a DAILY quota stop: Gemini names the quota id ("...RequestsPerDay...PerDay..."), Groq says "requests per day (RPD)" / "tokens per day (TPD)".
 * If the text also mentions a per-minute limit, or says nothing about days, we are not sure: the caller keeps the normal retry behaviour.
 */
const DAILY = /per[\s_-]*day|requestsperday|\((?:RPD|TPD)\)/i;
const PER_MINUTE = /per[\s_-]*minute|\((?:RPM|TPM)\)/i;
export const isDailyQuotaText = (text: string): boolean => DAILY.test(text) && !PER_MINUTE.test(text);
export const isDailyQuota = (e: unknown): boolean => e instanceof LlmError && e.status === 429 && (e.dailyQuota === true || isDailyQuotaText(e.message));

/** Providers say "try again in 712.5ms" / "in 1m3.2s" in the body of a 429 when they send no Retry-After header. */
export function retryHintMs(message: string): number | undefined {
  const m = /try again in\s+(?:(\d+)m)?\s*(?:(\d+(?:\.\d+)?)(ms|s))?/i.exec(message);
  if (!m || (!m[1] && !m[2])) return undefined;
  const mins = m[1] ? Number(m[1]) * 60_000 : 0;
  const rest = m[2] ? (m[3] === "ms" ? Number(m[2]) : Number(m[2]) * 1000) : 0;
  return Math.ceil(mins + rest);
}

/**
 * Rate limits, 5xx, network errors and malformed tool-call JSON are retried. With a fallback model the fallback is tried
 * IMMEDIATELY when the primary fails (separate quota buckets are the usual case); only when both fail do we sleep
 * (Retry-After, or the provider's "try again in ..." hint, or exponential backoff) and start another round.
 * A failure after text was already streamed to the user is never retried (it would repeat words).
 */
export function withRetryAndFallback(primary: LlmClient, fallback: LlmClient | null, o: RetryOptions = {}): LlmClient {
  const maxRetries = o.maxRetries ?? 5;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  async function once(client: LlmClient, req: LlmRequest, opts: CompleteOptions | undefined, attempt: number, err: unknown): Promise<LlmResponse> {
    let streamed = false;
    // a model that emitted broken tool-call JSON gets a little more randomness on the next try instead of the same dice roll
    const bump = err instanceof LlmError && MALFORMED_TOOL_JSON.test(err.message) ? Math.min(0.5, 0.2 * attempt) : 0;
    try {
      return await client.complete(bump ? { ...req, temperature: Math.min(1, (req.temperature ?? 0.2) + bump) } : req, { ...opts, onText: (d) => { streamed = true; opts?.onText?.(d); } });
    } catch (e) {
      (e as { streamed?: boolean }).streamed = streamed;
      throw e;
    }
  }

  return {
    model: primary.model,
    async complete(req, opts) {
      let last: unknown;
      for (let attempt = 0; ; attempt++) {
        const waits: number[] = [];
        const failures: unknown[] = [];
        for (const [i, client] of [primary, fallback].entries()) {
          if (!client) continue;
          if (req.signal?.aborted) throw new TurnAbortedError(); // no new attempt once the turn is over
          try {
            return await once(client, req, opts, attempt, last);
          } catch (e) {
            last = e;
            failures.push(e);
            if (!retryable(e) || (e as { streamed?: boolean }).streamed) throw e;
            const hinted = e instanceof LlmError ? (e.retryAfterMs ?? retryHintMs(e.message)) : undefined;
            waits.push(hinted ?? (o.baseDelayMs ?? 1000) * 2 ** attempt);
            if (i === 0 && fallback) o.onRetry?.({ model: fallback.model, attempt: attempt + 1, status: e instanceof LlmError ? e.status : undefined, waitMs: 0, reason: "fallback" });
          }
        }
        // every model we tried says its DAILY quota is gone: sleeping and retrying cannot help, tell the caller now
        if (failures.length > 0 && failures.every(isDailyQuota)) throw last;
        // a model that keeps writing broken tool JSON will not stop for sleeping: three tries, then the agent tells it so
        if (attempt >= maxRetries || (isMalformedToolJson(last) && attempt >= 2)) throw last;
        // both models failed this round: wait for the one that frees up first
        const waitMs = Math.min(o.maxDelayMs ?? 30_000, Math.max(250, Math.min(...waits)));
        o.onRetry?.({ model: primary.model, attempt: attempt + 1, status: last instanceof LlmError ? last.status : undefined, waitMs, reason: "retry" });
        await sleep(waitMs);
        if (req.signal?.aborted) throw new TurnAbortedError();
      }
    },
  };
}
