/**
 * GET /api/orders/:id/stream: Server-Sent Events with the order's status timeline.
 *
 * Authenticated with the same bearer token as every other route (so the browser reads it with fetch, not EventSource, which cannot send
 * headers). Only the caller's own orders can be streamed: an order that is someone else's is NOT_FOUND, exactly like track_order.
 * Status is a pure function of time (ADR-002), so the stream just re-reads it: one `status` event at the start, one on every change
 * (including a cancel), `done` when the order is DELIVERED or CANCELLED, and `reconnect` before the platform's time limit so the client
 * can simply open it again.
 */
import { handle, requireUser } from "./http";
import { orderIdInput, trackOrder } from "../services/orders";
import type { Ctx } from "../services/context";
import { parseInput } from "./http";

export type StreamOptions = { sleep?: (ms: number) => Promise<void>; maxMs?: number; pollMs?: number; heartbeatMs?: number };

export const TERMINAL = new Set(["DELIVERED", "CANCELLED"]);
export const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

export function orderStream(req: Request, ctx: Ctx, params: { id: string } | undefined, o: StreamOptions = {}): Promise<Response> {
  return handle(async () => {
    const user = await requireUser(req, ctx);
    const input = parseInput(orderIdInput, { order_id: params?.id });
    const first = await trackOrder(ctx, user, input); // 401/404 are plain JSON errors before any stream starts
    const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const maxMs = o.maxMs ?? 50_000;
    const pollMs = o.pollMs ?? 1500; // also how fast a cancel shows up
    const heartbeatMs = o.heartbeatMs ?? 15_000;
    const enc = new TextEncoder();
    let closed = false;

    const stream = new ReadableStream<Uint8Array>({
      async start(c) {
        const send = (s: string) => { if (!closed) c.enqueue(enc.encode(s)); };
        let view = first;
        let last = "";
        let waited = 0;
        let sinceBeat = 0;
        try {
          for (;;) {
            if (view.status !== last) {
              last = view.status;
              send(sse("status", { order_id: view.order_id, status: view.status, next_status: view.next_status, next_status_at: view.next_status_at, placed_at: view.placed_at, estimated_delivery_at: view.estimated_delivery_at, cancelled_at: view.cancelled_at, can_cancel: view.status === "PLACED" || view.status === "ACCEPTED", total: view.total, restaurant: view.restaurant }));
            }
            if (TERMINAL.has(view.status)) { send(sse("done", { status: view.status })); break; }
            if (waited >= maxMs || req.signal?.aborted) { send(sse("reconnect", { after_ms: 500 })); break; }
            const until = view.next_status_at ? new Date(view.next_status_at).getTime() - ctx.now().getTime() : pollMs;
            const wait = Math.max(50, Math.min(pollMs, until + 20));
            await sleep(wait);
            waited += wait; sinceBeat += wait;
            if (sinceBeat >= heartbeatMs) { send(": keep-alive\n\n"); sinceBeat = 0; }
            view = await trackOrder(ctx, user, input);
          }
        } catch (e) {
          send(sse("error", { message: e instanceof Error ? e.message : "stream failed" }));
        } finally {
          closed = true;
          c.close();
        }
      },
      cancel() { closed = true; },
    });
    return new Response(stream, { headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store, no-transform", connection: "keep-alive", "x-accel-buffering": "no" } });
  });
}
