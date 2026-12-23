/**
 * Gates on what the model sends to search_restaurants. Hard filters (price, ETA, rating) change which dishes the user can even see,
 * so they may only come from what the USER said: a model that turns a default budget of 400 into max_price 40 for "10 biryanis",
 * or adds min_rating 3 and a 45 minute limit nobody asked for, silently hides valid dishes.
 */
import type { Limits } from "./limits";

const FILLER = /^(?:(?:veg(?:etarian)?|non-?veg|vegan|jain|eggetarian|gluten[- ]free|dairy[- ]free|food|meal|meals|dinner|lunch|breakfast|snacks?|something|anything|dish|dishes|order|light|healthy food|restaurants?)(?:[\s,]+|$))+$/i;
/** The cuisines in the dataset (lowercase). A cuisine filter outside this list can only return nothing. */
export const CUISINES = ["south indian", "north indian", "chinese", "biryani", "street food", "healthy", "desserts", "seafood"];

export function sanitizeSearchArgs(args: Record<string, unknown>, limits: Limits, userText: string): { args: Record<string, unknown>; removed: string[] } {
  const out: Record<string, unknown> = { ...args };
  const removed: string[] = [];
  const drop = (k: string) => { if (k in out) { delete out[k]; removed.push(k); } };

  if (out.max_price !== undefined) {
    if (limits.maxTotal === undefined) drop("max_price");
    else if (typeof out.max_price !== "number" || out.max_price !== limits.maxTotal) { out.max_price = limits.maxTotal; removed.push("max_price(reset to the stated limit)"); }
  }
  if (out.max_eta_minutes !== undefined) {
    if (limits.maxEtaMinutes === undefined) drop("max_eta_minutes");
    else if (out.max_eta_minutes !== limits.maxEtaMinutes) { out.max_eta_minutes = limits.maxEtaMinutes; removed.push("max_eta_minutes(reset to the stated limit)"); }
  }
  // The diet and allergens are applied by the server from the profile, so a query like "jain" or "dinner" and a cuisine that does not exist
  // only make the search come back empty.
  if (typeof out.query === "string" && FILLER.test(out.query.trim())) drop("query");
  if (typeof out.cuisine === "string" && !CUISINES.some((c) => c.includes(String(out.cuisine).trim().toLowerCase()) || String(out.cuisine).trim().toLowerCase().includes(c))) drop("cuisine");
  if (out.min_rating !== undefined && !/\b(rat(?:ed|ing|ings)|stars?|top[- ]rated|best[- ]rated)\b/i.test(userText)) drop("min_rating");
  return { args: out, removed };
}

type Candidate = { id: string; name: string; city: string };

/** "order Lemon Rice from Chaat Hub 1": a candidate whose FULL name appears in the user's own words is the restaurant they meant. */
export function resolveVerbatimCandidate(nameMatch: { status?: string; candidates?: Candidate[] } | undefined, userText: string): Candidate | null {
  if (!nameMatch || nameMatch.status !== "candidates") return null;
  const t = userText.toLowerCase().replace(/\s+/g, " ");
  const hits = (nameMatch.candidates ?? []).filter((c) => new RegExp(`(^|[^a-z0-9])${c.name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^a-z0-9])`).test(t));
  return hits.length === 1 ? hits[0]! : null;
}
