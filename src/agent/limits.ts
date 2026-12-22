/** Stated limits the verifier enforces, parsed deterministically from what the user typed (English and Hinglish). */
export type Limits = {
  maxTotal?: number; // rupees for the whole order
  maxEtaMinutes?: number;
  spicy?: boolean; // wants spice_level >= 4
  mild?: boolean; // wants spice_level <= 2
};

export const SPICY_MIN = 4;
export const MILD_MAX = 3; // "less spicy" / "mild" / "kam spicy": spice_level 1-3

const NUM = "(\\d{2,5})";
const CUR = "(?:rs\\.?|inr|₹|rupees?|rupaye|rupay)?\\s*";

export function parseLimits(text: string): Limits {
  const t = text.toLowerCase().replace(/,(?=\d{3})/g, "");
  const out: Limits = {};

  const priceBefore = new RegExp(`(?:under|below|less than|within|upto|up to|max(?:imum)?|at most|not more than|no more than|budget(?: of| is)?|around|only)\\s*${CUR}${NUM}(?!\\s*(?:min|mins|minutes?|minute|km))`);
  const priceAfter = new RegExp(`${NUM}\\s*(?:rs\\.?|inr|₹|rupees?|rupaye)?\\s*(?:ke andar|ke ander|se kam|tak|max|maximum|or less|or under|budget)`);
  const priceSymbol = new RegExp(`(?:₹|rs\\.?|inr)\\s*${NUM}`);
  const m = priceBefore.exec(t) ?? priceAfter.exec(t);
  const price = m ? Number(m[1]) : undefined;
  if (price !== undefined && !/min/.test(t.slice((m?.index ?? 0) + (m?.[0].length ?? 0), (m?.index ?? 0) + (m?.[0].length ?? 0) + 8))) out.maxTotal = price;
  else if (/under|below|max|within|upto/.test(t)) {
    const s = priceSymbol.exec(t);
    if (s) out.maxTotal = Number(s[1]);
  }

  const eta = /(?:in|within|under|arrives? in|delivered in|less than|max(?:imum)?|by|inside)\s*(\d{1,3})\s*(?:min|mins|minutes?|minute)\b/.exec(t) ?? /(\d{1,3})\s*(?:min|mins|minutes?|minute)\s*(?:mein|me|ke andar|ke ander|tak|max|or less)/.exec(t);
  if (eta) out.maxEtaMinutes = Number(eta[1]);

  const negSpice = /\b(less|kam|not|non|no|mild|zero|without)\s+(?:very\s+)?spic(?:y|e)|\bmild\b|\bkam\s+(?:teekha|tikha|spicy)|\bnot too spicy\b|\bnon[- ]spicy\b/.test(t);
  if (negSpice) out.mild = true;
  else if (/\bspicy\b|\bteekha\b|\btikha\b|\bmasaledar\b|\bfiery\b|\bhot and spicy\b/.test(t)) out.spicy = true;
  return out;
}

/** Later messages override earlier numbers; "less spicy" cancels an earlier "spicy" and vice versa. */
export function mergeLimits(prev: Limits, next: Limits): Limits {
  const merged: Limits = { ...prev, ...Object.fromEntries(Object.entries(next).filter(([, v]) => v !== undefined)) };
  if (next.mild) delete merged.spicy;
  if (next.spicy) delete merged.mild;
  return merged;
}
