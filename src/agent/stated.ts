/** Constraints the user states in chat: allergens ("no peanuts", "allergic to sesame") and intents like cancel. */
import { type Allergen, normaliseAllergens } from "../policy/allergens";

const STOP = new Set(["under", "below", "in", "for", "please", "and", "that", "which", "with", "within", "at", "from", "on", "tonight", "today", "now", "i", "im", "am", "but", "so", "or", "then", "only", "just", "if", "when", "to", "the", "a", "an", "my", "is", "are", "ke", "ki", "aur", "wala", "wali", "chahiye"]);

function chunksAfter(text: string, cue: RegExp): string[][] {
  const out: string[][] = [];
  const re = new RegExp(cue.source, "gi");
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const rest = text.slice(m.index + m[0].length).toLowerCase().replace(/[^a-z_\s,&/-]/g, " ");
    const words: string[] = [];
    for (const w of rest.split(/[\s]+/)) {
      if (!w) continue;
      const bare = w.replace(/[,&/]/g, "");
      if (/[,]$/.test(w) || /^[&/]$/.test(w)) { if (bare) words.push(bare); out.push([...words]); words.length = 0; continue; }
      if (STOP.has(bare) && words.length) break;
      if (STOP.has(bare)) continue;
      words.push(bare);
      if (words.length >= 3) break;
    }
    if (words.length) out.push(words);
  }
  return out;
}

export type StatedAllergens = { known: Allergen[]; unknown: string[] };

/**
 * "no peanuts", "without dairy", "gluten free", "allergic to sesame", "peanut allergy".
 * Known allergens become constraints. Unknown words are returned ONLY for explicit allergy cues
 * ("allergic to X", "X allergy"); "no onions" is a preference, not something to ask about.
 */
export function parseStatedAllergens(text: string): StatedAllergens {
  const known = new Set<Allergen>();
  const unknown: string[] = [];
  const feed = (phrases: string[], strict: boolean) => {
    for (const p of phrases) {
      const n = normaliseAllergens([p]);
      n.allergens.forEach((a) => known.add(a));
      if (strict) for (const u of n.unknown) if (!unknown.includes(u)) unknown.push(u);
    }
  };
  const t = text.toLowerCase();
  for (const words of chunksAfter(t, /\b(?:no|without|avoid|free of|bina|sans)\b/)) feed(words.length ? [words.join(" "), ...words] : [], false);
  for (const words of chunksAfter(t, /\b(?:allergic to|allergy to|allergic|intolerant to|se allergy hai|allergy hai)\b/)) feed(words.length ? [words.slice(0, 2).join(" "), words[0]!] : [], true);
  for (const m of t.matchAll(/\b([a-z_-]{3,20})[\s-](?:free|allergy|allergies|allergic)\b/g)) feed([m[1]!], /allerg/.test(m[0]));
  for (const m of t.matchAll(/\b([a-z_-]{3,20})\s+(?:nahi|nahin)\b/g)) feed([m[1]!], false);
  // an "allergic to <known word>" must not also be reported as unknown through a multi-word chunk
  return { known: [...known], unknown: unknown.filter((u) => normaliseAllergens([u]).allergens.length === 0 && !STOP.has(u) && u.length > 2) };
}

export const wantsCancel = (text: string) => /\b(cancel|cancle|stop the order|don'?t want|dont want|nahi chahiye|band karo|रद्द|कैंसल)\b/i.test(text);
export const wantsTracking = (text: string) => /\b(track|status|where('?s| is)|kahan|kab (tak|aayega)|eta|how long)\b/i.test(text);
export const mentionsUsual = (text: string) => /\b(my usual|the usual|usual|same as (last|before)|wahi|pehle jaisa|last time)\b/i.test(text);
