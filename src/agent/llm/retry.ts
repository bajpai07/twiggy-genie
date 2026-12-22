import { type CompleteOptions, type LlmClient, LlmError, type LlmRequest, type LlmResponse } from "./types";

export type RetryOptions = { maxRetries?: number; baseDelayMs?: number; maxDelayMs?: number; sleep?: (ms: number) => Promise<void>; onRetry?: (info: { model: string; attempt: number; status?: number; waitMs: number }) => void };

const retryable = (e: unknown) => {
  if (e instanceof LlmError) return e.status === undefined || e.status === 429 || e.status === 408 || e.status >= 500;
  return e instanceof TypeError; // fetch network failure
};

/**
 * Retries 429 / 5xx / network errors with exponential backoff (honouring Retry-After); if the primary model keeps
 * failing, runs the same request once on the fallback model. A failure after text was already streamed to the user is
 * not retried (it would repeat words), the error surfaces instead.
 */
export function withRetryAndFallback(primary: LlmClient, fallback: LlmClient | null, o: RetryOptions = {}): LlmClient {
  const maxRetries = o.maxRetries ?? 3;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  async function run(client: LlmClient, req: LlmRequest, opts: CompleteOptions | undefined): Promise<LlmResponse> {
    for (let attempt = 0; ; attempt++) {
      let streamed = false;
      try {
        return await client.complete(req, { onText: (d) => { streamed = true; opts?.onText?.(d); } });
      } catch (e) {
        if (!retryable(e) || attempt >= maxRetries || streamed) throw e;
        const hinted = e instanceof LlmError ? e.retryAfterMs : undefined;
        const waitMs = Math.min(o.maxDelayMs ?? 20_000, hinted ?? (o.baseDelayMs ?? 1000) * 2 ** attempt);
        o.onRetry?.({ model: client.model, attempt: attempt + 1, status: e instanceof LlmError ? e.status : undefined, waitMs });
        await sleep(waitMs);
      }
    }
  }
  return {
    model: primary.model,
    async complete(req, opts) {
      try {
        return await run(primary, req, opts);
      } catch (e) {
        if (!fallback || !retryable(e)) throw e;
        o.onRetry?.({ model: fallback.model, attempt: 0, status: e instanceof LlmError ? e.status : undefined, waitMs: 0 });
        return run(fallback, req, opts);
      }
    },
  };
}
