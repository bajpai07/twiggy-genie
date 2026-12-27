"use client";
import { useState } from "react";
import { Banner, Logo } from "./cards";

export type Profile = { user_id: string; city: string; diet: string; allergens: string[]; unknown_allergens: string[]; default_budget: number | null; address: string | null };

export const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"];
export const DIETS = [["veg", "Vegetarian"], ["nonveg", "Non-vegetarian"], ["jain", "Jain"], ["eggetarian", "Eggetarian"]] as const;
export const ALLERGENS = ["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish"];

async function api(path: string, init: RequestInit & { token?: string } = {}) {
  const { token, ...rest } = init;
  const r = await fetch(path, { ...rest, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) } });
  const b = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = b.error ?? {};
    const extra = e.details?.unknown?.length ? ` (${e.details.unknown.join(", ")})` : "";
    throw new Error(`${e.message ?? `request failed (${r.status})`}${extra}`);
  }
  return b;
}

function Fields({ v, set }: { v: FormState; set: (p: Partial<FormState>) => void }) {
  const toggle = (a: string) => set({ allergens: v.allergens.includes(a) ? v.allergens.filter((x) => x !== a) : [...v.allergens, a] });
  return (
    <>
      <label>City<select value={v.city} onChange={(e) => set({ city: e.target.value })}>{CITIES.map((c) => <option key={c}>{c}</option>)}</select></label>
      <label>Diet<select value={v.diet} onChange={(e) => set({ diet: e.target.value })}>{DIETS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
      <fieldset><legend>Allergens</legend>
        <div className="checks">{ALLERGENS.map((a) => <label key={a} className="check"><input type="checkbox" checked={v.allergens.includes(a)} onChange={() => toggle(a)} />{a.replace("_", " ")}</label>)}</div>
      </fieldset>
      <label>Delivery address<input value={v.address} onChange={(e) => set({ address: e.target.value })} maxLength={300} placeholder="Flat, street, area" /></label>
      <label>Default budget (Rs)<input inputMode="numeric" value={v.budget} onChange={(e) => set({ budget: e.target.value.replace(/\D/g, "") })} placeholder="optional" /></label>
    </>
  );
}

type FormState = { city: string; diet: string; allergens: string[]; address: string; budget: string };
const fromProfile = (p?: Profile): FormState => ({ city: p?.city ?? "Bengaluru", diet: p?.diet ?? "veg", allergens: p?.allergens ?? [], address: p?.address ?? "", budget: p?.default_budget ? String(p.default_budget) : "" });

export function ProfileForm({ token, profile, onSaved }: { token: string; profile: Profile; onSaved: (p: Profile) => void }) {
  const [v, setV] = useState<FormState>(fromProfile(profile));
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <form className="form" onSubmit={async (e) => {
      e.preventDefault(); setErr(null); setBusy(true);
      try {
        const b = await api("/api/me", { method: "PATCH", token, body: JSON.stringify({ city: v.city, diet: v.diet, allergens: v.allergens, address: v.address.trim() || null, default_budget: v.budget ? Number(v.budget) : null }) });
        onSaved(b.profile);
      } catch (x) { setErr(x instanceof Error ? x.message : "could not save"); } finally { setBusy(false); }
    }}>
      <Fields v={v} set={(p) => setV({ ...v, ...p })} />
      {err && <Banner text={err} />}
      <button className="primary" disabled={busy}>Save profile</button>
    </form>
  );
}

export function AuthCard({ onSignedIn }: { onSignedIn: (token: string, p: Profile) => void }) {
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [v, setV] = useState<FormState>(fromProfile());
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(fn: () => Promise<{ token: string; profile: Profile }>) {
    setErr(null); setBusy(true);
    try { const b = await fn(); onSignedIn(b.token, b.profile); } catch (x) { setErr(x instanceof Error ? x.message : "failed"); } finally { setBusy(false); }
  }
  const demo = () => run(() => api("/api/eval/token", { method: "POST", body: JSON.stringify({ diet: "veg", city: "Bengaluru" }) }));

  return (
    <div className="card auth">
      <Logo />
      <h2>Order food by chatting</h2>
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={mode === "login"} className={mode === "login" ? "on" : ""} onClick={() => setMode("login")}>Sign in</button>
        <button role="tab" aria-selected={mode === "signup"} className={mode === "signup" ? "on" : ""} onClick={() => setMode("signup")}>Create account</button>
      </div>
      <form className="form" onSubmit={(e) => {
        e.preventDefault();
        void run(() => mode === "login"
          ? api("/api/auth/login", { method: "POST", body: JSON.stringify({ email, password }) })
          : api("/api/auth/signup", { method: "POST", body: JSON.stringify({ email, password, city: v.city, diet: v.diet, allergens: v.allergens, ...(v.address.trim() ? { address: v.address.trim() } : {}), ...(v.budget ? { default_budget: Number(v.budget) } : {}) }) }));
      }}>
        <label>Email<input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" /></label>
        <label>Password<input type="password" required minLength={mode === "signup" ? 8 : 1} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={mode === "login" ? "current-password" : "new-password"} /></label>
        {mode === "signup" && <Fields v={v} set={(p) => setV({ ...v, ...p })} />}
        {err && <Banner text={err} />}
        <button className="primary" disabled={busy}>{mode === "login" ? "Sign in" : "Create account"}</button>
      </form>
      <div className="or">or</div>
      <button className="secondary" onClick={demo} disabled={busy}>Try as demo user</button>
      <p className="muted small">The demo user is a fresh vegetarian profile in Bengaluru with an empty cart.</p>
    </div>
  );
}
