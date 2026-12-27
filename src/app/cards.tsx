"use client";
import { useEffect, useState, type ReactNode } from "react";
import { renderInline } from "./markdown";
import { dishFit, type Placed, type Receipt } from "./receipt";

/* ---------- icons (inline SVG, decorative) ---------- */
type IconProps = { className?: string };
const svg = (d: ReactNode, extra?: { fill?: boolean }) => function Icon({ className }: IconProps) {
  return <svg className={className} viewBox="0 0 24 24" fill={extra?.fill ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>;
};
export const IconTwig = svg(<><path d="M5 20c2-8 6-12 14-14" /><path d="M9 14c0-3 1-5 4-6" /><path d="M13 10c1.5.2 3 .9 4 2.4" /></>);
export const IconSend = svg(<><path d="M5 12h14" /><path d="m13 6 6 6-6 6" /></>);
export const IconCheck = svg(<path d="m5 12.5 4.5 4.5L19 7.5" />);
export const IconAlert = svg(<><circle cx="12" cy="12" r="9" /><path d="M12 7.5v5" /><path d="M12 16.2h.01" /></>);
export const IconClock = svg(<><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>);
export const IconShield = svg(<><path d="M12 3 5 6v5c0 4.5 3 8 7 10 4-2 7-5.5 7-10V6z" /><path d="m9 12 2 2 4-4" /></>);

export function Logo({ className = "logo" }: { className?: string }) {
  return <span className={className} aria-hidden="true"><IconTwig /></span>;
}

/* ---------- small pieces ---------- */
export function VegMark({ type }: { type: string }) {
  const t = type === "nonveg" ? "nonveg" : type === "egg" ? "egg" : "veg";
  return <span className={`vegmark ${t}`} role="img" aria-label={t === "nonveg" ? "non-vegetarian" : t === "egg" ? "contains egg" : "vegetarian"} />;
}
export function Typing() {
  return <span className="typing" role="status"><i /><i /><i /><span className="sr-only">Working…</span></span>;
}
export const inr = (n: number) => `Rs ${n.toLocaleString("en-IN")}`;

/* ---------- tool activity: collapsed chips, not raw dumps ---------- */
export type Tool = { id: string; name: string; args?: unknown; status: "running" | "ok" | "error" | "blocked"; summary?: string; ms?: number; source?: string };
const TOOL_LABEL: Record<string, string> = {
  search_restaurants: "Searched restaurants", get_menu: "Opened a menu", add_to_cart: "Added to cart", view_cart: "Checked the cart", preview_order: "Prepared the order summary",
  place_order: "Placed the order", track_order: "Checked order status", cancel_order: "Cancelled the order", remove_from_cart: "Removed from cart", set_quantity: "Changed a quantity", replace_cart: "Replaced the cart", ask_user: "Asked a question",
};
const toolLabel = (n: string) => TOOL_LABEL[n] ?? (n.charAt(0).toUpperCase() + n.slice(1).replace(/_/g, " "));
export function ToolChips({ tools }: { tools: Tool[] }) {
  if (!tools.length) return null;
  return (
    <details className="trace">
      <summary>{tools.length} tool call{tools.length > 1 ? "s" : ""}</summary>
      <ul className="toolchips">
        {tools.map((t) => (
          <li key={t.id} className={`toolchip ${t.status}`} title={t.summary ?? undefined}>
            <span className="dot" aria-hidden="true" />
            <span>{toolLabel(t.name)}</span>
            {t.status !== "ok" && <span className="ms">{t.status === "running" ? "working" : t.status}</span>}
            {t.ms !== undefined && <span className="ms tnum">{t.ms} ms</span>}
          </li>
        ))}
      </ul>
    </details>
  );
}

/* ---------- order summary as a receipt ---------- */
function Expiry({ at }: { at: string }) {
  const [now, setNow] = useState(() => Date.now());
  const left = Math.max(0, Math.floor((new Date(at).getTime() - now) / 1000));
  useEffect(() => {
    if (left <= 0) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [left]);
  const m = Math.floor(left / 60), s = String(left % 60).padStart(2, "0");
  return (
    <span className={`rc-expiry ${left === 0 ? "gone" : left < 60 ? "low" : ""}`}>
      <IconClock />
      {left === 0 ? "This summary has expired" : <>Valid for 5 minutes · <span className="tnum">{m}:{s}</span> left</>}
    </span>
  );
}

type Profile = { diet: string; allergens: string[]; unknown_allergens?: string[] } | null;
export type DishInfo = { veg_type: string; jain_friendly?: boolean; allergens: string[] };

export function PreviewCard({ r, lang, expiresAt, facts, profile }: { r: Receipt; lang?: string; expiresAt?: string; facts?: Record<string, DishInfo>; profile: Profile }) {
  const hi = lang && lang !== "en";
  const fits = r.items.length > 0 && r.items.every((i) => (facts?.[i.name] ? dishFit(facts[i.name]!, profile).fits === true : false));
  const avoid = profile?.allergens.length ? profile.allergens.map((a) => a.replace("_", " ")).join(", ") : null;
  return (
    <article className={`receipt ${r.warning ? "receipt--warn" : ""}`} aria-label="Order summary">
      <header className="rc-head">
        <p className="rc-title">{r.title}</p>
        {r.notes.map((n, i) => <p key={i} className="rc-notes">{n}</p>)}
      </header>
      <ul className="rc-items">
        {r.items.map((i, k) => (
          <li key={k} className="rc-item">
            <VegMark type={facts?.[i.name]?.veg_type ?? "veg"} />
            <span className="rc-qty tnum">{i.qty} ×</span>
            <span className="rc-name">{i.name}</span>
            <span className="rc-price tnum">{inr(i.line)}</span>
          </li>
        ))}
      </ul>
      <div className="rc-sum">
        <div className="rc-row rc-row--total"><span>Total</span><span className="tnum">{inr(r.total)}</span></div>
        <div className="rc-row"><span>ETA</span><span className="tnum">~{r.eta.total} min (prep {r.eta.prep} + travel {r.eta.travel})</span></div>
        {r.delivery && <div className="rc-row"><span>{r.delivery}</span></div>}
        {expiresAt && <div className="rc-row"><Expiry at={expiresAt} /></div>}
      </div>
      {(fits || avoid || profile) && (
        <div className="rc-badges">
          {fits && <span className="badge badge--ok"><IconShield />Fits your diet and allergens</span>}
          {profile && <span className="badge">Diet: {profile.diet}</span>}
          {avoid && <span className="badge">Avoiding: {avoid}</span>}
        </div>
      )}
      {r.warning && <p className="rc-warn" role="note">{r.warning}</p>}
      {r.extras.length > 0 && <div className="rc-extra">{r.extras.map((e, i) => <p key={i}>{e}</p>)}</div>}
      <footer className="rc-cta">
        <span className="kbd">YES</span>
        <div>
          <p>{hi ? "Place karne ke liye YES likhein" : "Reply YES to place order"}</p>
          {r.question && <p className="q">{r.question}</p>}
        </div>
      </footer>
    </article>
  );
}

/* ---------- placed order ---------- */
export function PlacedCard({ p }: { p: Placed }) {
  return (
    <article className="card success" aria-label="Order placed">
      <div className="head">
        <span className="tick"><IconCheck /></span>
        <h4>Order placed!</h4>
        <span className="oid">#{p.orderId}</span>
      </div>
      <div className="facts tnum">
        <span>{p.restaurant}</span>
        <span>{inr(p.total)}</span>
        <span>ETA ~{p.eta} min</span>
      </div>
      {p.rest && <p className="muted small">{p.rest}</p>}
    </article>
  );
}

/* ---------- restaurant / dish results ---------- */
export type ResultGroup = { restaurant: string; dishes: { id: string; name: string; price: number; veg_type: string; jain_friendly?: boolean; allergens: string[]; rating: number; eta?: number }[] };
export function Results({ groups, profile }: { groups: ResultGroup[]; profile: Profile }) {
  if (!groups.length) return null;
  return (
    <section className="results" aria-label="Search results">
      {groups.map((g) => (
        <div className="rest" key={g.restaurant}>
          <h4>{g.restaurant}</h4>
          {g.dishes.map((d) => {
            const fit = dishFit(d, profile);
            return (
              <div className="dish" key={d.id}>
                <VegMark type={d.veg_type} />
                <span>{d.name}</span>
                <span className="price tnum">{inr(d.price)}</span>
                <div className="meta tnum">
                  <span>★ {d.rating.toFixed(1)}</span>
                  {d.eta !== undefined && <span>~{d.eta} min</span>}
                  {fit.fits === true && <span className="badge badge--ok"><IconShield />Fits your profile</span>}
                  {fit.fits === false && <span className="badge badge--bad"><IconAlert />Not for you: {fit.why.join(", ")}</span>}
                </div>
              </div>
            );
          })}
        </div>
      ))}
    </section>
  );
}

/* ---------- banners ---------- */
export function Banner({ text }: { text: string }) {
  const soft = /daily limit|busy|rate limit|too many|try again later/i.test(text);
  return (
    <div className={`banner ${soft ? "banner--warn" : "banner--danger"}`}>
      {soft ? <IconClock /> : <IconAlert />}
      <p className="err" role="alert">{text}</p>
    </div>
  );
}

/* ---------- model text (safe inline markdown) ---------- */
export function GenieText({ text }: { text: string }) {
  return <>{renderInline(text)}</>;
}
