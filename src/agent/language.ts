/** Reply language follows the user: English, Hinglish (Hindi in Roman letters) or Hindi in Devanagari. */
export type Lang = "en" | "hinglish" | "hi";

const HINGLISH = new Set([
  "kuch", "koi", "wala", "wali", "wale", "kam", "zyada", "jyada", "aur", "chahiye", "chahie", "haan", "han", "nahi", "nahin", "mat", "karo", "kardo",
  "kar", "do", "dena", "dijiye", "bhai", "yaar", "accha", "acha", "achha", "theek", "thik", "hai", "hain", "mujhe", "mereko", "mere", "liye", "ke",
  "ki", "ka", "mein", "me", "se", "tak", "andar", "bhi", "sirf", "jaldi", "abhi", "bilkul", "khana", "bhookh", "bhuk", "lagi", "lao", "mangao",
  "bhejo", "badal", "badlo", "hatao", "nikalo", "ruko", "ek", "do", "teen", "wahi", "pehle", "jaisa", "sasta", "mehenga", "teekha", "tikha",
  "meetha", "garam", "thanda", "kya", "kitna", "kab", "kaun", "kahan", "ho", "hoga", "chahta", "chahti", "kardijiye", "dikhao", "batao",
]);

/** True for a word of the Hinglish list (the agent has no dish or category of that name unless it is mapped to one). */
export const isHinglishWord = (w: string): boolean => HINGLISH.has(w.toLowerCase()) && !WEAK.has(w.toLowerCase());

/** Words that are only "Hinglish" when several of them show up together (they are also English or too short). */
const WEAK = new Set(["do", "me", "ke", "ki", "ka", "kar", "ho", "se", "hai", "han", "ek"]);

export function detectLanguage(text: string): Lang {
  if (/[\u0900-\u097F]/.test(text)) return "hi";
  const words = text.toLowerCase().replace(/[^a-z\s]/g, " ").split(/\s+/).filter(Boolean);
  const strong = words.filter((w) => HINGLISH.has(w) && !WEAK.has(w)).length;
  const weak = words.filter((w) => WEAK.has(w)).length;
  if (strong >= 2 || (strong >= 1 && weak >= 2) || (strong >= 1 && weak >= 1 && words.length <= 8) || (strong >= 1 && words.length <= 3)) return "hinglish";
  return "en";
}

/** Sticky: a user who wrote Hinglish once keeps getting Hinglish unless they clearly switch (3 English-only words or more). */
export function nextLanguage(previous: Lang, text: string): Lang {
  const now = detectLanguage(text);
  if (now !== "en") return now;
  return text.trim().split(/\s+/).length >= 3 ? "en" : previous;
}
