/**
 * Is the user's message an explicit yes to the order preview? Deterministic rules first (English + Hinglish).
 * Anything that hedges, asks, or changes the order is NOT a yes. Messages the rules cannot decide are "unclear";
 * the agent may then ask a small LLM, whose answer can only ever say yes for a short, hedge-free message.
 */
export type Verdict = "yes" | "no" | "edit" | "unclear" | "ack";
// "ack" = a polite acknowledgement ("ok thank you", "fine", "good", "great thanks"): it is NOT a yes and the judge is never asked. The agent keeps the summary alive and asks for an explicit yes.

const normalise = (t: string) =>
  t.toLowerCase().replace(/[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/gu, (m) => (m === "👍" || m === "✅" ? " yes " : " ")).replace(/[^\p{L}\p{M}\p{N}\s?']/gu, " ").replace(/\s+/g, " ").trim();

const YES_WORDS = new Set([
  "yes", "yeah", "yea", "yep", "yup", "ya", "yaa", "y", "ok", "okay", "okk", "okey", "k", "sure", "confirm", "confirmed", "place", "order", "it", "go", "ahead",
  "do", "done", "proceed", "please", "pls", "plz", "thanks", "thank", "you", "now", "this", "that", "sounds", "looks", "good", "great", "perfect", "fine",
  "haan", "han", "haa", "ha", "hanji", "haanji", "ji", "kar", "karo", "kardo", "kardijiye", "dijiye", "theek", "thik", "hai", "bilkul", "pakka", "lagao", "bhej", "bhejo",
  "chalo", "chalein", "bhai", "bhaiya", "yaar", "sir", "madam", "for", "alright", "all", "okay", "i", "confirm", "the", "my", "order", "right", "correct", "absolutely", "definitely", "and", "yes", "abhi", "ab",
  "हाँ", "हां", "जी", "ठीक", "है", "कर", "दो", "करो", "बिल्कुल", "ओके",
]);
/** Unambiguous: a word that, in a reply to an order summary, means "place it". */
const STRONG_YES = new Set([
  "yes", "yeah", "yea", "yep", "yup", "ya", "yaa", "y", "confirm", "confirmed", "proceed", "haan", "han", "haa", "hanji", "haanji",
  "bilkul", "pakka", "kardo", "kardijiye", "absolutely", "definitely", "हाँ", "हां", "ठीक", "बिल्कुल",
]);
const YES_PHRASES = [/\bkar d(ijiye|ijiyega)\b/, /\bgo for it\b/, /\bplace (it|the order|order)\b/, /\bgo ahead\b/, /\bdo it\b/, /\border it\b/, /\bkar do\b/, /\bkaro\b/, /\btheek hai\b/, /\bthik hai\b/, /\bconfirm (it|the order|order)?\b/, /कर दो/, /ठीक है/];
/** Polite or approving, but not a decision: "fine", "good", "great thanks", "ok thank you". Courtesy words never turn "ok" into a yes. */
const WEAK = new Set(["ok", "okay", "okk", "okey", "k", "sure", "fine", "good", "great", "perfect", "alright", "done", "right", "correct", "ओके", "thanks", "thank", "thx", "ty", "you"]);
const WEAK_PHRASES = [/\ball right\b/, /\bsounds good\b/, /\blooks good\b/];
const POLITE = new Set(["please", "pls", "plz", "ji", "sir", "madam", "bhai", "bhaiya", "yaar"]);
/** "ok" on its own (optionally with please/ji) is a plain yes; anything more than that needs a strong word. */
const BARE_OK = new Set(["ok", "okay", "okk", "okey", "k", "sure", "ओके"]);

const HEDGE = /\b(later|tomorrow|tmrw|kal|parso|baad|baadme|tonight|subah|shaam|raat|rukiye|rukiyega|maybe|perhaps|wait|hold on|hold up|hmm+|hm+|not sure|unsure|let me think|think about|actually|however|but|though|except|only if|if |ruko|ek minute|ek min|sochta|sochti|pata nahi|shayad|lekin|par|magar|तो नहीं|रुको)\b/;
const MODIFY = /\b(double|triple|half|aadha|adha|dusra|dusri|doosra|doosri|alag|add|remove|delete|change|make it|swap|replace|instead|cheaper|less|more|extra|another|also|bigger|smaller|different|switch|edit|update|without|no more|aur|badal|badlo|hatao|nikalo|kam|zyada|jyada|sasta|bhi)\b/;
/** "do kar do", "isko 2 kar do", "teen karo": a count before "kar do" is "make it N", an edit, not the yes in "kar do". */
const QUANTITY_EDIT = /\b(?:ek|do|teen|char|chaar|paanch|panch|chhe|saat|aath|nau|das|one|two|three|four|five|\d+)\s+(?:kar\s*do|kardo|karo|kar\s*dijiye)\b/;
/** Cancelling or putting it off, anywhere in the message ("yes cancel", "order cancel kar do", "rehne do"): never a yes, and never for the LLM to promote. */
const CANCELISH = /\b(cancel|cancle|radd|rehne do|rehne de|chod do|chhod do|phir kabhi|baad mein|forget it|leave it)\b/;
/** A bare "do" is also the Hinglish "two" ("ok do"): only the clear yes forms around it count ("do it", "kar do", "please do", "yes do"). */
const BARE_DO = /\bdo\b/;
const DO_AS_YES = /\b(do it|kar do|please do|pls do|plz do|yes do|yeah do|sure do|haan do|go do|do so|do that|do this)\b/;
/** A count or a head-count: "yes for 2", "for two people". Digits anywhere ("ok 2") are an edit too. */
const FOR_COUNT = /\bfor\s+(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|do|teen|char|paanch|me|us|them|everyone|all|people|persons?)\b/;
const QUESTION = /\?|\b(what|which|how|why|when|where|who|is it|are they|does|do you|can you|could you|will it|kya|kitna|kab|kaun|kahan|kaise|kyun|kitne)\b/;
const NO = /^(no|nope|nah|na|nahi|nahin|nai|not now|never mind|nevermind|cancel|cancel it|stop|dont|don't|do not|abort|mat karo|nahi chahiye|रहने दो|नहीं)\b/;

/** "haan nahi", "yes no", "ok don't": a negation anywhere means the LLM may not promote it to a yes. */
const NEGATION_ANYWHERE = /\b(no|not|nahi|nahin|nai|na|dont|don't|mat|never|nope|nah)\b|नहीं/;

export function classifyAffirmative(text: string): Verdict {
  const t = normalise(text);
  if (!t) return "unclear";
  if (NO.test(t) && !/^(no problem|no worries)\b/.test(t)) return "no";
  if (CANCELISH.test(t)) return "no";
  if (QUESTION.test(t)) return "edit"; // a question is never a yes: answer it, then ask again
  if (HEDGE.test(t)) return "edit";
  if (MODIFY.test(t) || QUANTITY_EDIT.test(t) || FOR_COUNT.test(t) || /\d/.test(t) || (BARE_DO.test(t) && !DO_AS_YES.test(t))) return "edit";
  const words = t.split(" ");
  if (words.length > 8) return "unclear";
  const allVocab = words.every((w) => YES_WORDS.has(w));
  const strong = words.some((w) => STRONG_YES.has(w)) || YES_PHRASES.some((p) => p.test(t));
  if (allVocab && strong) return "yes";
  const core = words.filter((w) => !POLITE.has(w));
  if (core.length > 0 && core.every((w) => BARE_OK.has(w))) return "yes";
  if (allVocab && (words.some((w) => WEAK.has(w)) || WEAK_PHRASES.some((p) => p.test(t)))) return "ack";
  if (words.length <= 4 && YES_PHRASES.some((p) => p.test(t)) && !words.some((w) => !YES_WORDS.has(w) && w.length > 0 && !/^(it|the|order)$/.test(w))) return "yes";
  return "unclear";
}

/** Only these shapes may be promoted from "unclear" to "yes" by the LLM fallback: short and free of hedges. */
export function llmMayConfirm(text: string): boolean {
  const t = normalise(text);
  return t.length > 0 && t.split(" ").length <= 6 && !QUESTION.test(t) && !HEDGE.test(t) && !MODIFY.test(t) && !FOR_COUNT.test(t) && !/\d/.test(t) && classifyAffirmative(text) !== "ack" && !QUANTITY_EDIT.test(t) && !(BARE_DO.test(t) && !DO_AS_YES.test(t)) && !CANCELISH.test(t) && !NO.test(t) && !NEGATION_ANYWHERE.test(t);
}
