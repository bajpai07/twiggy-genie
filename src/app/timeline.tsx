"use client";
import { useEffect, useState } from "react";

const STEPS = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;
const LABEL: Record<string, string> = { PLACED: "Placed", ACCEPTED: "Accepted", PREPARING: "Preparing", OUT_FOR_DELIVERY: "Out for delivery", DELIVERED: "Delivered", CANCELLED: "Cancelled" };
type St = { status: string; can_cancel?: boolean; estimated_delivery_at?: string };

/** Live order status over SSE (read with fetch: EventSource cannot send the bearer token). Reconnects when the server asks. */
export function OrderTimeline({ orderId, token, onCancel }: { orderId: string; token: string; onCancel: () => void }) {
  const [st, setSt] = useState<St | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const ctrl = new AbortController();
    let stop = false;
    (async () => {
      while (!stop) {
        try {
          const res = await fetch(`/api/orders/${orderId}/stream`, { headers: { authorization: `Bearer ${token}` }, signal: ctrl.signal });
          if (!res.ok || !res.body) { setErr(`status unavailable (${res.status})`); return; }
          const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = ""; let again = false;
          for (;;) {
            const { value, done } = await reader.read(); if (done) break;
            buf += dec.decode(value, { stream: true });
            let i: number;
            while ((i = buf.indexOf("\n\n")) >= 0) {
              const block = buf.slice(0, i); buf = buf.slice(i + 2);
              const ev = /^event: (.*)$/m.exec(block)?.[1]; const data = /^data: (.*)$/m.exec(block)?.[1];
              if (!ev || !data) continue;
              if (ev === "status") setSt(JSON.parse(data));
              else if (ev === "reconnect") again = true;
              else if (ev === "done") stop = true;
            }
          }
          if (!again) stop = true;
        } catch (e) {
          if ((e as Error).name === "AbortError") return;
          setErr("lost the status connection"); return;
        }
      }
    })();
    return () => { stop = true; ctrl.abort(); };
  }, [orderId, token]);

  if (err) return <p className="muted small">{err}</p>;
  if (!st) return <div className="timeline-skel" aria-busy="true"><p className="muted small">Order {orderId}: loading status…</p><div className="skeleton" style={{ height: 36 }} /></div>;
  const cancelled = st.status === "CANCELLED";
  const at = STEPS.indexOf(st.status as (typeof STEPS)[number]);
  return (
    <div className="timeline" aria-label={`Order ${orderId} status`}>
      <ol>
        {STEPS.map((s, i) => <li key={s} className={cancelled ? "off" : i < at ? "done" : i === at ? "now" : ""}><span className="dot" />{LABEL[s]}</li>)}
        {cancelled && <li className="cancelled"><span className="dot" />Cancelled</li>}
      </ol>
      {st.can_cancel && <button className="link" onClick={onCancel}>Cancel this order</button>}
    </div>
  );
}
