"use client";
import { useEffect, useRef, useState } from "react";

type Tool = { id: string; name: string; args?: unknown; status: "running" | "ok" | "error" | "blocked"; summary?: string; ms?: number; source?: string };
type Msg = { role: "user" | "genie"; text: string; tools: Tool[]; kind?: string };
type Cart = { restaurant?: { name: string } | null; items?: { dish_id: string; name?: string; quantity: number; unit_price?: number; line_total?: number }[]; total?: number } | null;

const CHIPS = [
  "order something spicy under 300 that arrives in 30 minutes, no peanuts, I'm vegetarian",
  "something light for dinner",
  "mujhe kuch teekha chahiye, 300 ke andar",
  "order my usual",
];

export function Chat() {
  const [token, setToken] = useState<string | null>(null);
  const [profile, setProfile] = useState<{ city?: string; diet?: string } | null>(null);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [cart, setCart] = useState<Cart>(null);
  const [err, setErr] = useState<string | null>(null);
  const session = useRef<unknown>(null);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => { const t = sessionStorage.getItem("genie_token"); if (t) { setToken(t); setProfile(JSON.parse(sessionStorage.getItem("genie_profile") ?? "null")); } }, []);
  useEffect(() => { end.current?.scrollIntoView({ behavior: "smooth" }); }, [msgs]);

  async function demo() {
    setErr(null);
    const r = await fetch("/api/eval/token", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ diet: "veg", city: "Bengaluru" }) });
    const b = await r.json();
    if (!r.ok) return setErr(b.error?.message ?? "could not create a demo user");
    sessionStorage.setItem("genie_token", b.token); sessionStorage.setItem("genie_profile", JSON.stringify(b.profile));
    setToken(b.token); setProfile(b.profile);
  }

  async function send(text: string) {
    if (!token || !text.trim() || busy) return;
    setErr(null); setBusy(true); setInput("");
    const idx = msgs.length + 1;
    setMsgs((m) => [...m, { role: "user", text, tools: [] }, { role: "genie", text: "", tools: [] }]);
    const patch = (f: (g: Msg) => Msg) => setMsgs((m) => m.map((x, i) => (i === idx ? f(x) : x)));
    try {
      const res = await fetch("/api/chat", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ message: text, session: session.current }) });
      if (!res.ok || !res.body) {
        const b = await res.json().catch(() => ({}));
        throw new Error(b.error?.message ?? `chat failed (${res.status})`);
      }
      const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = "";
      for (;;) {
        const { value, done } = await reader.read(); if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
          if (!line.trim()) continue;
          const e = JSON.parse(line);
          if (e.type === "text") patch((g) => ({ ...g, text: g.text + e.delta }));
          else if (e.type === "tool" && e.status === "start") patch((g) => ({ ...g, tools: [...g.tools, { id: e.id, name: e.name, args: e.args, status: "running" }] }));
          else if (e.type === "tool") patch((g) => ({ ...g, tools: g.tools.map((t) => (t.id === e.id ? { ...t, status: e.blocked ? "blocked" : e.ok ? "ok" : "error", summary: e.summary, ms: e.ms, source: e.source } : t)) }));
          else if (e.type === "cart") setCart(e.cart as Cart);
          else if (e.type === "reply") patch((g) => ({ ...g, text: e.text, kind: e.kind }));
          else if (e.type === "done") session.current = e.session;
          else if (e.type === "error") throw new Error(e.message);
        }
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : "something went wrong");
    } finally { setBusy(false); }
  }

  if (!token) {
    return (
      <div className="card center">
        <h2>Order food by chatting</h2>
        <p className="muted">Sign in as a demo user (vegetarian, Bengaluru) to try Genie.</p>
        <button className="primary" onClick={demo}>Try as demo user</button>
        {err && <p className="err">{err}</p>}
      </div>
    );
  }

  return (
    <div className="layout">
      <section className="chat">
        <div className="log">
          {msgs.length === 0 && (
            <div className="chips">{CHIPS.map((c) => <button key={c} className="chip" onClick={() => send(c)}>{c}</button>)}</div>
          )}
          {msgs.map((m, i) => (
            <div key={i} className={`msg ${m.role}`}>
              {m.tools.length > 0 && (
                <details className="trace">
                  <summary>{m.tools.length} tool call{m.tools.length > 1 ? "s" : ""}</summary>
                  <ul>
                    {m.tools.map((t) => (
                      <li key={t.id} className={t.status}>
                        <b>{t.name}</b> {t.source === "agent" && <span className="muted">(agent)</span>} <span className="muted">{t.status}{t.ms !== undefined ? ` ${t.ms} ms` : ""}</span>
                        {t.summary && <div className="muted">{t.summary}</div>}
                        <pre>{JSON.stringify(t.args)}</pre>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              <div className="bubble">{m.text || (busy && i === msgs.length - 1 ? "…" : "")}</div>
            </div>
          ))}
          <div ref={end} />
        </div>
        {err && <p className="err">{err}</p>}
        <form className="composer" onSubmit={(e) => { e.preventDefault(); void send(input); }}>
          <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="Say what you want to eat…" maxLength={1000} disabled={busy} />
          <button className="primary" disabled={busy || !input.trim()}>Send</button>
        </form>
      </section>
      <aside className="cart card">
        <h3>Your cart</h3>
        {profile && <p className="muted">{profile.diet} · {profile.city}</p>}
        {!cart || !cart.items?.length ? <p className="muted">Empty</p> : (
          <>
            <p className="muted">{cart.restaurant?.name}</p>
            <ul>{cart.items.map((i) => <li key={i.dish_id}>{i.quantity} × {i.name ?? i.dish_id}<span>Rs {i.line_total ?? ""}</span></li>)}</ul>
            <p className="total">Total <span>Rs {cart.total}</span></p>
          </>
        )}
      </aside>
    </div>
  );
}
