"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { AuthCard, type Profile, ProfileForm } from "./account";
import { Banner, type DishInfo, GenieText, IconSend, Logo, PlacedCard, PreviewCard, Results, type ResultGroup, type Tool, ToolChips, Typing } from "./cards";
import { parsePlaced, parsePreview } from "./receipt";
import { OrderTimeline } from "./timeline";

type Msg = {
  role: "user" | "genie"; text: string; tools: Tool[]; kind?: string; orderId?: string;
  // read from the finished turn's session, for the receipt and the result cards
  lang?: string; expiresAt?: string; facts?: Record<string, DishInfo>; results?: ResultGroup[];
};
type Cart = { restaurant?: { name: string } | null; items?: { dish_id: string; name?: string; quantity: number; line_total?: number }[]; total?: number } | null;
type SessionDish = { id: string; restaurant_id: string; name: string; price: number; veg_type: string; jain_friendly?: boolean; allergens: string[]; rating: number; eta?: { total: number } };
type SessionLike = { lang?: string; phase?: string; preview?: { expiresAt?: string } | null; dishes?: Record<string, SessionDish>; restaurantNames?: Record<string, string>; candidates?: string[] };

// three starting points: English, Hinglish, and a fully specified request
const CHIPS: { text: string; tag: string }[] = [
  { text: "something light for dinner", tag: "English" },
  { text: "mujhe kuch teekha chahiye, 300 ke andar", tag: "Hinglish" },
  { text: "order something spicy under 300 that arrives in 30 minutes, no peanuts, I'm vegetarian", tag: "Specific" },
];

/** Result cards for a browse turn: the dishes the search found, grouped by restaurant, best rated first (read from the session, never invented). */
function resultGroups(s: SessionLike): ResultGroup[] {
  const groups = new Map<string, ResultGroup>();
  for (const id of s.candidates ?? []) {
    const d = s.dishes?.[id]; if (!d) continue;
    const name = s.restaurantNames?.[d.restaurant_id] ?? d.restaurant_id;
    const g = groups.get(d.restaurant_id) ?? { restaurant: name, dishes: [] };
    if (g.dishes.length < 3) g.dishes.push({ id: d.id, name: d.name, price: d.price, veg_type: d.veg_type, jain_friendly: d.jain_friendly, allergens: d.allergens, rating: d.rating, eta: d.eta?.total });
    groups.set(d.restaurant_id, g);
  }
  return [...groups.values()].slice(0, 3);
}

export function Chat() {
  const [token, setToken] = useState<string | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [ready, setReady] = useState(false);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [cart, setCart] = useState<Cart>(null);
  const [cartOpen, setCartOpen] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const session = useRef<unknown>(null);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const t = sessionStorage.getItem("genie_token");
    // Browser-only storage can only be read after hydration (reading it during render would differ from the server HTML), so this one-time effect sets state.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (t) { setToken(t); setProfile(JSON.parse(sessionStorage.getItem("genie_profile") ?? "null")); }
    setReady(true);
  }, []);
  useEffect(() => { end.current?.scrollIntoView({ behavior: "smooth", block: "end" }); }, [msgs, err]);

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
          else if (e.type === "done") {
            session.current = e.session; finished = true;
            const s = e.session as SessionLike;
            const dishes = Object.values(s.dishes ?? {});
            patch((g) => ({
              ...g,
              lang: s.lang,
              expiresAt: g.kind === "preview" && s.phase === "awaiting_confirmation" ? s.preview?.expiresAt : undefined,
              facts: g.kind === "preview" ? Object.fromEntries(dishes.map((d) => [d.name, { veg_type: d.veg_type, jain_friendly: d.jain_friendly, allergens: d.allergens }])) : undefined,
              results: (g.kind === "text" || g.kind === "question") && g.tools.some((t) => t.name === "search_restaurants" && t.status === "ok") ? resultGroups(s) : undefined,
            }));
            // an older summary is replaced by this turn's: stop its countdown
            setMsgs((m) => m.map((x, i) => (i !== idx && x.expiresAt ? { ...x, expiresAt: undefined } : x)));
          }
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

  const header = (
    <header className="topbar">
      <div className="brand"><Logo /><h1>Twiggy Genie</h1></div>
      {token && profile && <span className="profile-chip"><span className="avatar" aria-hidden="true">{profile.diet.charAt(0)}</span>{profile.diet} · {profile.city}</span>}
    </header>
  );

  if (!ready) return <>{header}<div className="auth card" aria-busy="true"><div className="skeleton" style={{ height: 24, width: "60%", margin: "0 auto 16px" }} /><div className="skeleton" style={{ height: 42, marginBottom: 10 }} /><div className="skeleton" style={{ height: 42 }} /></div></>;
  if (!token) return <>{header}<AuthCard onSignedIn={signedIn} /></>;

  const items = cart?.items ?? [];
  const count = items.reduce((n, i) => n + i.quantity, 0);

  return (
    <>
      {header}
      <div className="layout">
        <section className={err ? "chat has-err" : "chat"} aria-label="Chat with Genie">
          <div className="log" aria-live="polite">
            {msgs.length === 0 && (
              <div className="empty">
                <Logo />
                <p className="muted">Try one of these, or type your own (English or Hinglish):</p>
                <div className="chips">
                  {CHIPS.map((c) => <button key={c.text} className="chip" onClick={() => send(c.text)}><span>{c.text}</span><span className="tag">{c.tag}</span></button>)}
                </div>
              </div>
            )}
            {msgs.map((m, i) => {
              const receipt = m.role === "genie" && m.kind === "preview" ? parsePreview(m.text) : null;
              const placed = m.role === "genie" && m.kind === "placed" ? parsePlaced(m.text) : null;
              return (
                <div key={i} className={`msg ${m.role}`}>
                  <ToolChips tools={m.tools} />
                  {receipt ? <PreviewCard r={receipt} lang={m.lang} expiresAt={m.expiresAt} facts={m.facts} profile={profile} />
                    : placed ? <PlacedCard p={placed} />
                    : m.text ? <div className="bubble">{m.role === "genie" ? <GenieText text={m.text} /> : m.text}</div>
                    : busy && i === msgs.length - 1 ? <div className="bubble"><Typing /></div> : null}
                  {m.results && <Results groups={m.results} profile={profile} />}
                  {m.orderId && token && <OrderTimeline orderId={m.orderId} token={token} onCancel={() => send("cancel my order")} />}
                </div>
              );
            })}
            <div ref={end} className="end" />
          </div>
          <div className="dock">
            {err && <Banner text={err} />}
            <form className="composer" onSubmit={(e) => { e.preventDefault(); void send(input); }}>
              <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="Say what you want to eat…" maxLength={1000} disabled={busy} aria-label="Message" />
              <button className="primary" disabled={busy || !input.trim()}>Send<IconSend /></button>
            </form>
          </div>
        </section>
        <aside className="side">
          <div className={`card cartsheet ${cartOpen ? "open" : ""}`}>
            <div className="cart-handle">
              <h3>Your cart</h3>
              <span className="cart-count">{count ? `${count} item${count > 1 ? "s" : ""} · Rs ${cart?.total ?? ""}` : "Empty"}</span>
              <button type="button" className="cart-toggle" aria-expanded={cartOpen} onClick={() => setCartOpen((v) => !v)}>{cartOpen ? "Hide details" : "Show details"}</button>
            </div>
            <div className="cartbody">
              {cart && items.length > 0 && (
                <>
                  <p className="muted">{cart.restaurant?.name}</p>
                  <ul className="lines">{items.map((i) => <li key={i.dish_id}>{i.quantity} × {i.name ?? i.dish_id}<span>Rs {i.line_total ?? ""}</span></li>)}</ul>
                  <p className="total">Total <span>Rs {cart.total}</span></p>
                </>
              )}
            </div>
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
    </>
  );
}
