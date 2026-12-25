/** Constraints the user states in chat: allergens ("no peanuts", "allergic to sesame") and intents like cancel. */
import { type Allergen, normaliseAllergens } from "../policy/allergens";
import { TARGET_WORDS } from "./ask";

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

export type StatedAllergens = { known: Allergen[]; unknown: string[]; /** an allergy / can't-eat / makes-me-sick phrase was found, whether or not the allergen was recognised */ detected: boolean };

// ---- explicit allergy statements ("allergic to X", "X allergy", "can't eat X", "X makes me sick", Hinglish) ----------------------------------

/** Everyday and Hinglish names for the 7 allergens' ingredients. Kept here so src/policy stays as it is; they only map to words the policy already knows. */
const SYNONYMS: Record<string, string> = {
  moongfali: "peanut", mungfali: "peanut", moongphali: "peanut", mungphali: "peanut", singdana: "peanut", groundnut: "peanut", groundnuts: "peanut",
  doodh: "milk", dudh: "milk", dahi: "curd", makhan: "dairy", anda: "egg", ande: "egg", gehu: "wheat", gehun: "wheat",
  jhinga: "shrimp", jhingas: "shrimp", seafood: "shellfish", crustacean: "shellfish", crustaceans: "shellfish", kaju: "cashew", badam: "almond", akhrot: "walnut", pista: "pistachio",
};
const ITEM_FILLER = new Set(["a", "an", "the", "any", "some", "all", "kind", "kinds", "of", "my", "severe", "serious", "bad", "mild", "very", "really", "slight", "little", "strong", "extreme", "food", "foods", "product", "products", "item", "items", "dish", "dishes", "type", "types", "mujhe", "mujhko", "mereko", "main", "mai", "mein", "me", "i", "im", "i'm", "am", "have", "has", "ho", "hai", "hain", "to", "se", "ko", "ki", "ka", "ke", "bhi", "also", "ya", "kuch", "koi", "is", "are", "was", "got"]);
/** "I'm not allergic to anything", "no allergies": nothing to record. */
const NOTHING = new Set(["anything", "everything", "nothing", "none", "no", "not", "nobody", "zero", "kuch", "koi", "nahi", "nahin", "n"]);
/** Things people cannot eat for taste or diet, not an allergy to ask about ("I can't eat spicy food"). */
const NOT_AN_ALLERGEN = new Set(["spicy", "spice", "spices", "hot", "oily", "oil", "fried", "non veg", "nonveg", "non-veg", "meat", "chicken", "mutton", "fish", "beef", "pork", "onion", "onions", "garlic", "sweet", "sweets", "sugar", "junk", "outside", "cold", "heavy", "rich", "salty", "salt", "much", "more", "less", "too", "it", "this", "that", "them", "later", "now", "today", "tomorrow", "tonight", "again", "alone"]);
const PRONOUN = new Set(["it", "this", "that", "them", "these", "those", "there", "here"]);
const STOP_START = new Set(["i", "im", "i'm", "we", "please", "pls", "plz", "order", "get", "show", "find", "give", "want", "need", "can", "could", "would", "then", "also", "so", "but", "because", "since", "which", "that", "it", "this", "mujhe", "main", "mera", "meri", "ek", "kuch", "something", "for", "from", "at", "under", "in", "with", "near", "today", "tonight", "now"]);
const SEPARATOR_G = /(\s*(?:,|&|\/|\band\b|\baur\b|\bor\b|\bya\b|\bplus\b)\s*)/;
const WORD_SEPARATOR = /\b(?:and|aur|or|ya|plus)\b|&|\//;
const MARKER = /^.*\b(?:have|has|got|having|with|my|the|a|an|i'm|im|i am|am|is|are|was|she|he|we|they|son|daughter|wife|husband|mom|dad|friend|guest|guests|also|plus|but|so|that|because|since|please|pls|order|get|want|need|mujhe|mujhko|mereko|main|mai|meri|mera|mere|unhe|usse)\b\s*/;

const DISH_WORDS = new Set(TARGET_WORDS.flatMap((w) => w.split(" ")));

/** One item of an allergy list -> the word(s) to normalise, or null when it names nothing ("anything"). */
function cleanItem(raw: string): string | null {
  const words = raw.toLowerCase().replace(/[^a-z_\s'-]/g, " ").split(/\s+/).filter(Boolean).map((w) => SYNONYMS[w] ?? w).filter((w) => !ITEM_FILLER.has(w));
  if (!words.length || words.every((w) => NOTHING.has(w))) return null;
  return words.slice(-3).join(" ");
}
const looksLikeFood = (item: string) => item.split(" ").every((w) => DISH_WORDS.has(w) && normaliseAllergens([w]).allergens.length === 0);

type Hit = { known: Allergen[]; unknown: string[] };
/** Items in order of adjacency to the cue (nearest first). A list continues through "and/aur/or" always, and through commas while the next item is a known allergen. */
function readItems(parts: string[], wordSep: boolean[], strict: boolean): Hit {
  const hit: Hit = { known: [], unknown: [] };
  for (const [i, raw] of parts.entries()) {
    const sepWord = wordSep[i] ?? true; // the first item is next to the cue, so it always counts
    const item = cleanItem(raw);
    if (item === null) { if (i === 0) continue; break; }
    const first = item.split(" ")[0]!;
    if (i > 0 && STOP_START.has(first)) break;
    const n = normaliseAllergens([item]);
    if (n.allergens.length) { hit.known.push(...n.allergens); continue; }
    const itemWords = item.split(" ");
    if (NOT_AN_ALLERGEN.has(item) || itemWords.every((w) => NOT_AN_ALLERGEN.has(w)) || PRONOUN.has(first) || looksLikeFood(item)) { if (i === 0) continue; break; }
    if (i > 0 && !sepWord) break; // a comma before an unrecognised word: more likely the rest of the sentence than another allergen (unknown words next to "and" still count)
    if (strict && item.length > 2) hit.unknown.push(item);
    else if (!strict) break;
  }
  return hit;
}
/** Splits a clause into items, nearest-to-the-cue first (reverse = the list ends at the cue), with whether each item is joined to the previous one by a word ("and", "aur") rather than a comma. */
function items(clause: string, reverse: boolean): { parts: string[]; wordSep: boolean[] } {
  const bits = clause.split(SEPARATOR_G);
  const parts: string[] = [], seps: boolean[] = []; // seps[j] = joined by a word between part j and j+1
  for (let i = 0; i < bits.length; i += 2) { parts.push(bits[i]!); if (i + 1 < bits.length) seps.push(WORD_SEPARATOR.test(bits[i + 1]!)); }
  if (!reverse) return { parts, wordSep: [true, ...seps] };
  return { parts: [...parts].reverse(), wordSep: [true, ...[...seps].reverse()] };
}

const sentenceTail = (before: string) => before.split(/[.;!?:\n]/).pop() ?? "";
const sentenceHead = (after: string) => after.split(/[.;!?:\n]/)[0] ?? "";

/** A list that ENDS at a cue ("a peanut and dairy" before "allergy"): the clause after the last sentence break and the last marker word. */
function listBefore(before: string): string {
  let c = sentenceTail(before).trim().replace(/(?:\s+(?:mujhe|mujhko|mereko|main|mai|meri|mera|mere))+$/, ""); // "peanut se mujhe allergy hai": the pronoun sits between the list and the cue
  c = c.replace(MARKER, "").trim();
  return c.replace(/\b(?:se|ki|ka|ko|ke|to)\s*$/, "").trim();
}

const CUES: { re: RegExp; side: "before" | "after" }[] = [
  { re: /\b(?:allergic|allergy|allergies|intolerant|intolerance|sensitive|sensitivity)\s+(?:to|towards|against|for)\b/, side: "after" },
  { re: /\b(?:can'?t|cant|cannot|can not|unable to|not able to)\s+(?:eat|have|take|tolerate|consume|digest|touch)\b/, side: "after" },
  { re: /\b(?:allergy|allergies|intolerance|intolerant)\b(?!\s+(?:to|towards|against|for)\b)/, side: "before" },
  { re: /\b(?:make|makes|made|making|give|gives|giving)\s+me\s+(?:sick|ill|unwell|nauseous|nauseated|throw up|vomit|itchy|swell|break out|a rash|rashes|react)/, side: "before" },
  { re: /\b(?:nahi|nhi|nahin)\s+(?:kha|khaa|khana|khate|kha\s+(?:sak|pa)|khaa\s+(?:sak|pa))\w*/, side: "before" },
  { re: /\bkhane\s+se\s+(?:bimar|bimaar|ulti|rash|allergy)/, side: "before" },
];
// "allergic <list>" with no "to" is rare; "I am allergic" alone names nothing and is skipped by cleanItem.

function explicitAllergy(text: string): { known: Allergen[]; unknown: string[]; detected: boolean } {
  const known = new Set<Allergen>();
  const unknown: string[] = [];
  let detected = false;
  for (const { re, side } of CUES) {
    const g = new RegExp(re.source, "gi");
    let m: RegExpExecArray | null;
    while ((m = g.exec(text))) {
      detected = true;
      const clause = side === "after" ? sentenceHead(text.slice(m.index + m[0].length)) : listBefore(text.slice(0, m.index));
      if (!clause.trim()) continue;
      const { parts, wordSep } = items(clause, side === "before");
      const hit = readItems(parts, wordSep, true);
      hit.known.forEach((a) => known.add(a));
      for (const u of hit.unknown) if (!unknown.includes(u)) unknown.push(u);
    }
  }
  return { known: [...known], unknown, detected };
}

/**
 * Allergy statements, English and Hinglish: "allergic to X", "X allergy", "I have a peanut and dairy allergy", "I can't eat X", "X makes me sick",
 * "mujhe X se allergy hai", "X nahi kha sakta". Known allergens (and their everyday names) become constraints. An allergy phrase whose allergen is
 * NOT recognised is returned in `unknown`: the agent asks which one and builds no preview until it is answered. Softer cues ("no peanuts", "without
 * dairy", "gluten free") add known allergens only, so "no onions" is a preference and never a question. Additive: nothing here removes an allergen.
 * "not allergic to eggs" still adds eggs: over-blocking is the safe direction.
 */
export function parseStatedAllergens(text: string): StatedAllergens {
  const known = new Set<Allergen>();
  const unknown: string[] = [];
  const feed = (phrases: string[]) => { for (const p of phrases) normaliseAllergens([SYNONYMS[p] ?? p]).allergens.forEach((a) => known.add(a)); };
  const t = text.toLowerCase();
  const strict = explicitAllergy(t);
  strict.known.forEach((a) => known.add(a));
  unknown.push(...strict.unknown);
  for (const words of chunksAfter(t, /\b(?:no|without|avoid|free of|bina|sans)\b/)) feed(words.length ? [words.join(" "), ...words] : []);
  for (const m of t.matchAll(/\b([a-z_-]{3,20})[\s-]free\b/g)) feed([m[1]!]);
  for (const m of t.matchAll(/\b([a-z_-]{3,20})\s+(?:nahi|nahin)\b/g)) feed([m[1]!]);
  return { known: [...known], unknown: unknown.filter((u) => normaliseAllergens([u]).allergens.length === 0 && !STOP.has(u) && u.length > 2), detected: strict.detected };
}

/**
 * The message with its allergy statement taken out: "mujhe soy se allergy hai, chinese khana order karo" -> "chinese khana order karo". Used only to decide
 * whether the user ALSO asked for something; the allergen itself is saved from the full text. A pure statement ("I can't eat peanuts, thanks") leaves nothing
 * that names a dish. A bare allergen list continuing the statement ("allergic to peanuts, fish") is dropped with it; a clause with a verb ("order fish") stays.
 */
export function withoutAllergyClauses(text: string): string {
  const t = text.toLowerCase();
  if (!parseStatedAllergens(t).detected) return text;
  const out: string[] = [];
  let inList = false;
  for (const frag of t.split(/[,;.!?\n]|(?<=\ballerg(?:y|ies) hai)\s+|(?=\b(?:order|add|get me|book|mangao|mangwao)\b)/)) {
    const f = (frag ?? "").trim();
    if (!f) continue;
    const bareList = inList && f.split(/\s+(?:and|aur|or)\s+/).every((w) => normaliseAllergens([w.trim()]).allergens.length > 0);
    if (parseStatedAllergens(f).detected || bareList) { inList = true; continue; }
    inList = false;
    out.push(f);
  }
  return out.join(", ");
}

const CANCEL_WORDS = /\b(cancel|cancle|stop the order|don'?t want|dont want|nahi chahiye|band karo|रद्द|कैंसल)\b/i;
/** "don't cancel", "please do not cancel my order", "mat cancel karo", "cancel mat karo", "no need to cancel": the opposite of a cancel. */
const CANCEL_NEGATED = [
  /\b(?:don'?t|dont|do not|never|mat|shouldn'?t|should not|won'?t|will not|can'?t|cannot|no need to|need not)\s+(?:\w+\s+){0,2}(?:cancel|cancle|stop|radd)\b/i,
  /\b(?:cancel|cancle|radd)\s+(?:\w+\s+){0,1}(?:mat|na|nahi|nahin|nhi)\b/i,
  /\b(?:mat|na|nahi|nahin|nhi)\s+(?:\w+\s+){0,1}(?:cancel|cancle|radd)\b/i,
];
/** A cancel intent: the word is there and nothing negates it. A negated cancel is NOT a cancel, so the model cannot cancel on it (agent gate no_cancel_intent). */
export const wantsCancel = (text: string) => CANCEL_WORDS.test(text) && !CANCEL_NEGATED.some((re) => re.test(text));
export const wantsTracking = (text: string) => /\b(track|status|where('?s| is)|kahan|kab (tak|aayega)|eta|how long)\b/i.test(text);
export const mentionsUsual = (text: string) => /\b(my usual|the usual|usual|same as (last|before)|wahi|pehle jaisa|last time)\b/i.test(text);
