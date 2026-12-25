import type { ChatMessage } from "./llm/types";
import type { Lang } from "./language";
import type { Limits } from "./limits";
import type { Phase, PreviewState } from "./state";
import type { DishFact } from "./types";
import type { Wire } from "./wire";

export type PendingQuestion =
  | { kind: "switch_restaurant"; addArgs: { dish_id: string; quantity: number; mode?: string } }
  | { kind: "relaxation"; relaxation: { kind: "budget" | "eta"; from: number; to: number } }
  | { kind: "unknown_allergen"; word: string }
  | { kind: "restaurant_candidates" | "no_target" | "no_context_reference" };

/** Everything the agent remembers between turns. Plain JSON: the web app keeps it client-side and every claim in it is re-checked against the server. */
export type Session = {
  turn: number;
  phase: Phase;
  preview: PreviewState | null;
  lang: Lang;
  limits: Limits;
  /** Canonical allergens the user stated in chat or confirmed when asked about an unknown word. */
  extraAllergens: string[];
  askedUnknown: string[];
  pending: PendingQuestion | null;
  /** Set only by the user's yes to the switch-restaurant question: lets the next add_to_cart use replace_cart. */
  switchApproved: boolean;
  lastOrderId: string | null;
  /** Latest cart snapshot from the tools (the server stays the source of truth: preview and place_order re-read it). */
  cart: { restaurant: { id: string; name: string } | null; items: Wire[]; total: number } | null;
  /** Dish facts seen in search/menu results, keyed by dish id. */
  dishes: Record<string, DishFact>;
  restaurantNames: Record<string, string>;
  /** Dish ids from the latest search, best first (rating, then ETA). */
  candidates: string[];
  messages: ChatMessage[];
};

export const newSession = (lang: Lang = "en"): Session => ({
  turn: 0, phase: "browsing", preview: null, lang, limits: {}, extraAllergens: [], askedUnknown: [], pending: null, switchApproved: false,
  lastOrderId: null, cart: null, dishes: {}, restaurantNames: {}, candidates: [], messages: [],
});

const MAX_MESSAGES = 30;
export const MAX_HISTORY_CHARS = 80_000;

/** Keeps the history short without splitting a tool call from its results: drops whole oldest turns. */
export function trimMessages(messages: ChatMessage[]): ChatMessage[] {
  let kept = messages;
  if (kept.length > MAX_MESSAGES) {
    let cut = kept.length - MAX_MESSAGES;
    while (cut < kept.length && kept[cut]!.role !== "user") cut++;
    kept = kept.slice(cut);
  }
  // The session comes back from the client, so its size is capped here too: drop whole oldest turns until the history fits.
  const size = (ms: ChatMessage[]) => ms.reduce((n, m) => n + (typeof m.content === "string" ? m.content.length : 0), 0);
  while (size(kept) > MAX_HISTORY_CHARS) {
    let next = 1;
    while (next < kept.length && kept[next]!.role !== "user") next++;
    if (next >= kept.length) break; // one single turn is left: never drop the turn in progress
    kept = kept.slice(next);
  }
  return kept;
}

/**
 * Old search/menu results are bulky and stale the moment a newer one exists. All but the last `keep` long tool results become a
 * one-line stub (the structure stays valid for every provider). Keeps a long conversation under free-tier token-per-minute limits.
 */
export function compactToolResults(messages: ChatMessage[], keep = 2, minChars = 300): ChatMessage[] {
  const long = messages.map((m, i) => (m.role === "tool" && m.content.length > minChars ? i : -1)).filter((i) => i >= 0);
  const stale = new Set(long.slice(0, Math.max(0, long.length - keep)));
  return messages.map((m, i) => (stale.has(i) && m.role === "tool" ? { ...m, content: JSON.stringify({ omitted: `older ${m.name} result removed to save space; call the tool again if you need it` }) } : m));
}
