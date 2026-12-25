"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { AuthCard, type Profile, ProfileForm } from "./account";
import { OrderTimeline } from "./timeline";

type Tool = { id: string; name: string; args?: unknown; status: "running" | "ok" | "error" | "blocked"; summary?: string; ms?: number; source?: string };
type Msg = { role: "user" | "genie"; text: string; tools: Tool[]; kind?: string; orderId?: string };
type Cart = { restaurant?: { name: string } | null; items?: { dish_id: string; name?: string; quantity: number; line_total?: number }[]; total?: number } | null;

const CHIPS = [
  "order something spicy under 300 that arrives in 30 minutes, no peanuts, I'm vegetarian",
  "something light for dinner",
  "mujhe kuch teekha chahiye, 300 ke andar",
  "order my usual",
];

export function Chat() {
  const [token, setToken] = useState<string | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [cart, setCart] = useState<Cart>(null);
  const [err, setErr] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const session = useRef<unknown>(null);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const t = sessionStorage.getItem("genie_token");
    // Browser-only storage can only be read after hydration (reading it during render would differ from the server HTML), so this one-time effect sets state.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (t) { setToken(t); setProfile(JSON.parse(sessionStorage.getItem("genie_profile") ?? "null")); }
  }, []);
  useEffect(() => { end.current?.scrollIntoView({ behavior: "smooth" }); }, [msgs]);

  const signedIn = (t: string, p: Profile) => {
    sessionStorage.setItem("genie_token", t); sessionStorage.setItem("genie_profile", JSON.stringify(p));
    setToken(t); setProfile(p);
  };
  const signOut = () => { sessionStorage.clear(); setToken(null); setProfile(null); setMsgs([]); setCart(null); session.current = null; };
  const saved = (p: Profile) => { sessionStorage.setItem("genie_profile", JSON.stringify(p)); setProfile(p); setEditing(false); session.current = null; setMsgs((m) => [...m, { role: "genie", text: "Profile updated. Any earlier order summary is void; I'll use your new details from now on.", tools: [] }]); };

  const send = useCallback(async (text: string) => {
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
      const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = ""; let finished = false;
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
          else if (e.type === "order") { patch((g) => ({ ...g, orderId: e.order_id })); setCart(null); } // placing empties the server cart; the panel must follow
          else if (e.type === "reply") patch((g) => ({ ...g, text: e.text, kind: e.kind }));
          else if (e.type === "done") { session.current = e.session; finished = true; }
          else if (e.type === "error") throw new Error(e.message);
        }
      }
      // the stream ended without "done" or "error": the connection was cut (a timeout, a dropped network)
      if (!finished) throw new Error("The connection was cut. Check your orders before retrying.");
    } catch (e) {
      setMsgs((m) => (m.at(-1)?.role === "genie" && !m.at(-1)!.text && !m.at(-1)!.tools.length ? m.slice(0, -1) : m));
      setErr(e instanceof Error ? e.message : "something went wrong");
    } finally { setBusy(false); }
  }, [token, busy, msgs.length]);

  if (!token) return <AuthCard onSignedIn={signedIn} />;

  return (
    <div className="layout">
      <section className="chat" aria-label="Chat with Genie">
        <div className="log" aria-live="polite">
          {msgs.length === 0 && (
            <div className="chips">
              <p className="muted">Try one of these, or type your own (English or Hinglish):</p>
              {CHIPS.map((c) => <button key={c} className="chip" onClick={() => send(c)}>{c}</button>)}
            </div>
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
              {m.orderId && token && <OrderTimeline orderId={m.orderId} token={token} onCancel={() => send("cancel my order")} />}
            </div>
          ))}
          <div ref={end} />
        </div>
        {err && <p className="err" role="alert">{err}</p>}
        <form className="composer" onSubmit={(e) => { e.preventDefault(); void send(input); }}>
          <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="Say what you want to eat…" maxLength={1000} disabled={busy} aria-label="Message" />
          <button className="primary" disabled={busy || !input.trim()}>Send</button>
        </form>
      </section>
      <aside className="side">
        <div className="card">
          <h3>Your cart</h3>
          {!cart || !cart.items?.length ? <p className="muted">Empty</p> : (
            <>
              <p className="muted">{cart.restaurant?.name}</p>
              <ul className="lines">{cart.items.map((i) => <li key={i.dish_id}>{i.quantity} × {i.name ?? i.dish_id}<span>Rs {i.line_total ?? ""}</span></li>)}</ul>
              <p className="total">Total <span>Rs {cart.total}</span></p>
            </>
          )}
        </div>
        <div className="card">
          <div className="row"><h3>Profile</h3><button className="link" onClick={() => setEditing((v) => !v)}>{editing ? "Close" : "Edit"}</button></div>
          {editing && profile ? <ProfileForm token={token} profile={profile} onSaved={saved} /> : profile && (
            <dl className="profile">
              <dt>Diet</dt><dd>{profile.diet}</dd>
              <dt>City</dt><dd>{profile.city}</dd>
              <dt>Allergens</dt><dd>{profile.allergens.length ? profile.allergens.join(", ") : "none"}</dd>
              <dt>Address</dt><dd>{profile.address ?? "not set"}</dd>
              <dt>Budget</dt><dd>{profile.default_budget ? `Rs ${profile.default_budget}` : "not set"}</dd>
            </dl>
          )}
          <button className="link" onClick={signOut}>Sign out</button>
        </div>
      </aside>
    </div>
  );
}
