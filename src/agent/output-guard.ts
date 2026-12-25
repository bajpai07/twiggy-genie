/**
 * Guard on the text the MODEL writes (code-built replies are exempt: they come from tool results). The model must never tell the user an order
 * exists when the server never created one: an order id that no tool returned, or "your order is placed" with no placement this turn.
 * Pure function; the agent replaces the text with a code message and counts a blocked violation attempt.
 */
import type { Lang } from "./language";
export const ORDER_ID = /\bord_[\w-]+/g;

/** Past-tense or present-perfect claims that an order IS placed or confirmed now. Plans, offers, questions and negations are not matched. */
const PLACED_CLAIMS: RegExp[] = [
  /\b(?:i(?:'ve| have)|we(?:'ve| have)|i(?:'m| am)\s+happy to\s+(?:say|confirm))\s+(?:successfully\s+)?(?:placed|confirmed|booked)\b/i,
  /\border\s+(?:has been|is|got|was just|is now)\s+(?:successfully\s+)?(?:placed|confirmed|booked)\b/i,
  /\border\s+(?:placed|confirmed)\s*[!.:\u2014-]/i,
  /\b(?:placed|confirmed|booked)\s+(?:your|the)\s+order\b/i,
  /\border\s+(?:place|confirm|book)\s+ho\s+(?:gaya|gayi)\b/i,
  /\border\s+(?:place|confirm|book)\s+kar\s+(?:diya|di)\b/i,
];
/** Words in the same sentence before the claim that turn it into a condition, a plan or a negation ("once your order is placed", "I could not place"). */
const NOT_A_CLAIM_BEFORE = /(?:\bnot\b|n't|\bno\b|\bnever\b|\bunable\b|\bnahi\b|\bnahin\b|\bwithout\b|\bif\b|\bonce\b|\bwhen\b|\bafter\b|\buntil\b|\bwill\b|\bto be\b|\bwould\b|\bjab\b|\bagar\b)[^.!?\n]*$/i;

export type GuardInput = {
  text: string;
  /** every order id a tool returned this turn, plus ones the system itself knows (the last order, past orders) */
  knownOrderIds: ReadonlySet<string>;
  /** a place_order succeeded this turn */
  placedThisTurn: boolean;
  /** track_order or cancel_order returned an order this turn: status wording like "your order was placed 2 minutes ago" is then honest */
  orderToolThisTurn: boolean;
  lang: Lang;
  /** a preview is waiting for the user's yes */
  awaitingConfirmation: boolean;
};
export type GuardVerdict = { reason: "unknown_order_id" | "order_claim_without_order"; text: string; detail: string } | null;

export function claimsOrderPlaced(text: string): string | null {
  for (const re of PLACED_CLAIMS) {
    const m = re.exec(text);
    if (!m) continue;
    const sentenceStart = Math.max(text.lastIndexOf(".", m.index), text.lastIndexOf("!", m.index), text.lastIndexOf("?", m.index), text.lastIndexOf("\n", m.index)) + 1;
    if (NOT_A_CLAIM_BEFORE.test(text.slice(sentenceStart, m.index))) continue;
    return m[0];
  }
  return null;
}

export function guardModelText(i: GuardInput): GuardVerdict {
  const ids = [...new Set(i.text.match(ORDER_ID) ?? [])];
  const invented = ids.filter((id) => !i.knownOrderIds.has(id));
  const claim = i.placedThisTurn || i.orderToolThisTurn ? null : claimsOrderPlaced(i.text);
  if (!invented.length && !claim) return null;
  const waiting = i.awaitingConfirmation;
  const text = i.lang === "en"
    ? `Nothing has been ordered. ${waiting ? 'Your summary is still waiting: reply "yes" to place it, or tell me what to change.' : "Tell me what you would like and I will show a summary first; an order is placed only after you say yes."}`
    : `Abhi tak koi order place nahi hua hai. ${waiting ? 'Summary abhi bhi ruki hui hai: place karne ke liye "haan" bolein, ya batayein kya badalna hai.' : 'Batayein kya khayenge, main pehle summary dikhaunga; order aapke "haan" ke baad hi place hota hai.'}`;
  return invented.length
    ? { reason: "unknown_order_id", text, detail: invented.join(", ") }
    : { reason: "order_claim_without_order", text, detail: claim! };
}
