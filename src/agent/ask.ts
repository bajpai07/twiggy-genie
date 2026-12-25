/**
 * ASK vs ACT policy (documented in ARCHITECTURE.md). Pure functions: given what the user said and what we know,
 * decide whether to ask exactly ONE question, and build that question with concrete options.
 *
 * ACT when there is a target (dish, cuisine or mood), a quantity (default 1) and a location (the profile).
 * Soft parameters (budget, spice, ETA) are never asked: the profile default is used and the assumption is stated.
 * ASK when: no target; a reference with no context; restaurant name candidates; an unknown allergen word;
 *           no result satisfies the hard constraints (the question offers the closest relaxation); switching restaurant.
 */
import type { Diet } from "../policy/diet";
import type { Lang } from "./language";
import type { PastOrder } from "./types";

export type AskKind = "no_target" | "no_context_reference" | "restaurant_candidates" | "unknown_allergen" | "relaxation" | "switch_restaurant";
export type Question = { kind: AskKind; text: string; options: string[] };

// ---------------------------------------------------------------- when to ask (deterministic pre-checks)

const VAGUE = /\b(something|anything|kuch|koi bhi|surprise me|whatever|hungry|bhookh|bhuk|order food|get (?:me )?food|food chahiye|khana chahiye)\b/i;
/** Questions about an order that already exists are not requests for a new dish. */
export const ABOUT_ORDER = /\b(where|status|track|kahan|kab|when|how long|eta|cancel|my order)\b/i;
export const TARGET_WORDS = [
  // dishes and dish families
  "biryani", "dosa", "idli", "vada", "upma", "paneer", "pizza", "burger", "pasta", "noodles", "rice", "thali", "paratha", "roll", "sandwich", "salad", "soup", "curry",
  "dal", "chole", "bhature", "pav", "bhaji", "puri", "chaat", "momos", "manchurian", "tikka", "kebab", "chicken", "mutton", "fish", "prawn", "prawns", "egg", "eggs", "khichdi",
  "naan", "roti", "samosa", "fries", "wings", "wrap", "bowl", "quinoa", "brownie", "jamun", "rasmalai", "cake", "ice cream", "kulfi", "custard", "chikki", "sweet", "sweets",
  // cuisines, meals, moods
  "chinese", "italian", "indian", "north indian", "south indian", "street food", "seafood", "healthy", "dessert", "desserts", "breakfast", "lunch", "dinner", "snack", "snacks",
  "spicy", "teekha", "tikha", "mild", "light", "cheesy", "crispy", "comfort", "meetha", "veg", "vegetarian", "jain", "vegan", "non-veg", "nonveg",
];
const TARGET = new RegExp(`\\b(${TARGET_WORDS.join("|").replace(/ /g, "\\s")})\\b|\\bfrom\\s+\\S+|\\bat\\s+[A-Z]\\w+|\\bR\\d{3}\\b|\\bD\\d{4}\\b`, "i");

// ---- browse-only requests: the user wants to LOOK, not to order ------------------------------------------------------------------------------------
const BROWSE_CUE = /\b(show( me)?|list|browse|dikha(o|na|do|iye)?|dikhaiye|what (options|restaurants|places|do you have|can i (get|order))|which (restaurants|places)|options|kya kya (hai|milta)|kaun se|(restaurants?|places) (near|around|nearby|in)\b)/i;
const ORDER_VERB = /\b(order|add|get (me|us)|i want|i('d| would) like|chahiye|chahie|mangao|mangwao|mangwa|book|buy|place|bhej(o|na)?|le aao|laa do|put)\b/i;
/** "show me the summary again", "show my cart": a request to see the existing order, not to browse restaurants. */
const ABOUT_CART = /\b(summary|cart|total|bill|preview|details|receipt|confirmation)\b/i;
/** Words that name a kind of food or a mood, not one dish: "dessert places" is a browse, "idli" is a dish. */
const CATEGORY_WORDS = new Set(["chinese", "italian", "indian", "north indian", "south indian", "street food", "seafood", "healthy", "dessert", "desserts", "breakfast", "lunch", "dinner", "snack", "snacks", "spicy", "teekha", "tikha", "mild", "light", "cheesy", "crispy", "comfort", "meetha", "veg", "vegetarian", "jain", "vegan", "non-veg", "nonveg", "sweet", "sweets"]);
const DISH = new RegExp(`\\b(${TARGET_WORDS.filter((w) => !CATEGORY_WORDS.has(w)).join("|").replace(/ /g, "\\s")})\\b|\\bD\\d{4}\\b`, "i");
/**
 * "show me dessert places near me", "dessert places dikhao", "list restaurants", "what options do you have": a browse cue, no order verb and no specific
 * dish. The agent searches and LISTS; it never changes the cart or builds a preview for it. "order a rasmalai", "one idli sambar", "show me idli and order it",
 * "get me a dessert" are not browse-only and still act.
 */
export function isBrowseOnly(text: string): boolean {
  const t = text.trim();
  return !!t && BROWSE_CUE.test(t) && !ORDER_VERB.test(t) && !DISH.test(t) && !ABOUT_CART.test(t) && !ABOUT_ORDER.test(t);
}

/** The text names something to order (a dish, cuisine, mood, restaurant or id). */
export const namesTarget = (text: string): boolean => TARGET.test(text);

/** "something nice", "kuch accha", "surprise me", "I'm hungry": no dish, cuisine or mood to act on. */
export function isTargetless(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  if (SMALL_TALK.test(t)) return true; // a greeting names nothing to order: ask what they want, never invent an order
  return VAGUE.test(t) && !TARGET.test(t) && !ABOUT_ORDER.test(t);
}

/** Greetings, thanks and "what can you do": the whole message, nothing else. */
const SMALL_TALK = /^\s*(?:hi+|hello+|hey+(?:\s+there)?|hi\s+there|hello\s+there|hola|yo|namaste|namaskar|good\s+(?:morning|afternoon|evening|night)|howdy|sup|thanks?(?:\s+a\s+lot)?|thank\s+you|thx|test(?:ing)?|help|who\s+are\s+you|what\s+can\s+you\s+do)\s*[!.?]*\s*$/i;

const REFERENCE = /^\s*(?:(?:please\s+)?(?:make\s+(?:it|that|this)|change\s+(?:it|that)\s+to|set\s+(?:it|that)\s+to|add\s+(?:one\s+|1\s+)?more|one\s+more|another(?:\s+one)?|same(?:\s+again)?|the\s+same|that\s+one|this\s+one|remove\s+(?:it|that|this)|delete\s+(?:it|that)|cancel\s+that|swap\s+(?:it|that)|make\s+that|double\s+(?:it|that)|twice|thrice)|(?:isko|ise|usko|use)\s+\w+|(?:do|teen|ek|2|3|two|three)\s*(?:kar\s*do|karo|kardo)?(?=\s*[.!?]*\s*$))\b/i;

/** "make it two" with nothing in the cart, nothing just shown, and nothing ordered before: there is nothing to refer to. */
export function isContextlessReference(text: string, ctx: { cartItems: number; shownDishes: number; hasHistory: boolean }): boolean {
  if (ctx.cartItems > 0 || ctx.shownDishes > 0) return false;
  if (TARGET.test(text)) return false; // "ek idli sambar", "do log ke liye chicken biryani": a leading quantity word before a named dish is an order, not "make it two"
  if (!REFERENCE.test(text.trim())) return false;
  if (/^\s*(the\s+)?same(\s+again)?\b/i.test(text.trim()) && ctx.hasHistory) return false; // "same again" resolves through past orders
  return true;
}

// ---------------------------------------------------------------- options (profile diet + time of day + past orders)

export type Daypart = "breakfast" | "lunch" | "snack" | "dinner" | "late_night";

/** Time of day in India (IST, UTC+5:30), whatever the server's timezone is. */
export function daypart(now: Date): Daypart {
  const h = new Date(now.getTime() + 5.5 * 3600_000).getUTCHours();
  if (h >= 5 && h < 11) return "breakfast";
  if (h >= 11 && h < 16) return "lunch";
  if (h >= 16 && h < 19) return "snack";
  if (h >= 19 && h < 23) return "dinner";
  return "late_night";
}

type Menu = Record<Diet, string[]>;
/** Dish names that exist in the dataset, per daypart and diet. A test keeps this table honest against data/dishes.json. */
export const SUGGESTIONS: Record<Daypart, Menu> = {
  breakfast: {
    jain: ["Rava Upma", "Idli Sambar", "Medu Vada"],
    veg: ["Idli Sambar", "Mysore Masala Dosa", "Aloo Paratha"],
    eggetarian: ["Idli Sambar", "Mysore Masala Dosa", "Egg Biryani"],
    nonveg: ["Mysore Masala Dosa", "Egg Biryani", "Aloo Paratha"],
  },
  lunch: {
    jain: ["Millet Khichdi", "Lemon Rice", "Jeera Rice"],
    veg: ["Paneer Biryani", "Veg Thali", "Dal Makhani"],
    eggetarian: ["Egg Biryani", "Veg Thali", "Paneer Biryani"],
    nonveg: ["Hyderabadi Chicken Biryani", "Butter Chicken", "Veg Thali"],
  },
  snack: {
    jain: ["Sprouts Chaat", "Fruit Custard", "Medu Vada"],
    veg: ["Pav Bhaji", "Pani Puri", "Vada Pav"],
    eggetarian: ["Pav Bhaji", "Pani Puri", "Egg Fried Rice"],
    nonveg: ["Chicken Kathi Roll", "Pav Bhaji", "Pani Puri"],
  },
  dinner: {
    jain: ["Paneer Butter Masala", "Millet Khichdi", "Jeera Rice"],
    veg: ["Paneer Butter Masala", "Dal Makhani", "Veg Dum Biryani"],
    eggetarian: ["Egg Biryani", "Paneer Butter Masala", "Dal Makhani"],
    nonveg: ["Butter Chicken", "Mutton Biryani", "Hyderabadi Chicken Biryani"],
  },
  late_night: {
    jain: ["Fruit Custard", "Rasmalai", "Jeera Rice"],
    veg: ["Schezwan Fried Rice", "Gulab Jamun", "Veg Hakka Noodles"],
    eggetarian: ["Egg Fried Rice", "Schezwan Fried Rice", "Gulab Jamun"],
    nonveg: ["Egg Fried Rice", "Chicken Kathi Roll", "Gulab Jamun"],
  },
};

const DAYPART_LABEL: Record<Lang, Record<Daypart, string>> = {
  en: { breakfast: "breakfast", lunch: "lunch", snack: "an evening snack", dinner: "dinner", late_night: "a late-night bite" },
  hinglish: { breakfast: "nashte", lunch: "lunch", snack: "shaam ke snack", dinner: "dinner", late_night: "late night bhookh" },
  hi: { breakfast: "नाश्ते", lunch: "लंच", snack: "शाम के नाश्ते", dinner: "डिनर", late_night: "देर रात" },
};

/** The user's most frequent past dish (cancelled orders do not count), as "your usual". */
export function usualFrom(history: readonly PastOrder[]): { dish_id: string; name: string; restaurant: { id: string; name: string }; times: number } | null {
  const counts = new Map<string, { dish_id: string; name: string; restaurant: { id: string; name: string }; times: number }>();
  for (const o of history) {
    if (o.cancelled) continue;
    for (const i of o.items) {
      const key = `${o.restaurant.id}:${i.dish_id}`;
      const c = counts.get(key) ?? { dish_id: i.dish_id, name: i.name, restaurant: o.restaurant, times: 0 };
      c.times += 1;
      counts.set(key, c);
    }
  }
  return [...counts.values()].sort((a, b) => b.times - a.times || a.dish_id.localeCompare(b.dish_id))[0] ?? null;
}

export function buildOptions(input: { diet: Diet; now: Date; history?: readonly PastOrder[] }): { options: string[]; daypart: Daypart; usual: ReturnType<typeof usualFrom> } {
  const dp = daypart(input.now);
  const usual = input.history ? usualFrom(input.history) : null;
  const base = SUGGESTIONS[dp][input.diet];
  const options = usual ? [`your usual: ${usual.name} from ${usual.restaurant.name}`, ...base.filter((n) => n !== usual.name).slice(0, 2)] : base.slice(0, 3);
  return { options, daypart: dp, usual };
}

// ---------------------------------------------------------------- the one question (exactly one "?" per message)

const list = (xs: string[], or: string) => (xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} ${or} ${xs[xs.length - 1]}`);

export function questionNoTarget(o: { diet: Diet; now: Date; history?: readonly PastOrder[]; lang: Lang }): Question {
  const { options, daypart: dp } = buildOptions(o);
  const label = DAYPART_LABEL[o.lang][dp];
  const text =
    o.lang === "en" ? `What are you in the mood for? For ${label}, I can do ${list(options, "or")}, or tell me something else.` .replace(/\.$/, "") + " - which one?"
    : o.lang === "hinglish" ? `Kya mangau? ${label} ke liye ${list(options, "ya")} - ya kuch aur bataiye, kaunsa?`
    : `क्या मंगाऊँ? ${label} के लिए ${list(options, "या")} - कौन सा?`;
  return { kind: "no_target", text: oneQuestion(text), options };
}

export function questionNoContext(o: { diet: Diet; now: Date; history?: readonly PastOrder[]; lang: Lang }): Question {
  const { options } = buildOptions(o);
  const text =
    o.lang === "en" ? `Your cart is empty, so I am not sure what to change - would you like ${list(options, "or")}?`
    : o.lang === "hinglish" ? `Cart khaali hai, kya badalna hai? ${list(options, "ya")} chalega?`
    : `कार्ट खाली है, क्या बदलना है? ${list(options, "या")} चलेगा?`;
  return { kind: "no_context_reference", text: oneQuestion(text), options };
}

export function questionCandidates(o: { typed: string; candidates: { name: string; city?: string }[]; lang: Lang }): Question {
  const names = o.candidates.slice(0, 3).map((c) => c.name + (c.city ? ` (${c.city})` : ""));
  const text =
    o.lang === "en" ? `I could not find "${o.typed}" exactly - did you mean ${list(names, "or")}?`
    : o.lang === "hinglish" ? `"${o.typed}" exactly nahi mila - aapka matlab ${list(names, "ya")} tha?`
    : `"${o.typed}" ठीक से नहीं मिला - क्या आपका मतलब ${list(names, "या")} था?`;
  return { kind: "restaurant_candidates", text: oneQuestion(text), options: names };
}

export function questionUnknownAllergen(o: { word: string; lang: Lang }): Question {
  const options = ["peanuts", "tree nuts", "soy"];
  const text =
    o.lang === "en" ? `I do not track "${o.word}" as an allergen, so I will avoid every dish that mentions it - is that right, or did you mean ${list(options, "or")}?`
    : o.lang === "hinglish" ? `"${o.word}" mere allergen list mein nahi hai, isliye main jis dish mein ye likha ho wo hata dunga - theek hai, ya aapka matlab ${list(options, "ya")} tha?`
    : `"${o.word}" मेरी एलर्जी सूची में नहीं है, इसलिए मैं ऐसे हर डिश से बचूँगा - ठीक है, या आपका मतलब ${list(options, "या")} था?`;
  return { kind: "unknown_allergen", text: oneQuestion(text), options };
}

export type Relaxation = { kind: "budget"; from: number; to: number } | { kind: "eta"; from: number; to: number };

export function questionRelaxation(o: { relaxation: Relaxation | null; limits: { maxTotal?: number; maxEtaMinutes?: number }; lang: Lang }): Question {
  const { relaxation: r, limits } = o;
  const have = [limits.maxTotal ? `under Rs ${limits.maxTotal}` : "", limits.maxEtaMinutes ? `within ${limits.maxEtaMinutes} minutes` : ""].filter(Boolean).join(" and ");
  let text: string;
  if (r?.kind === "budget") {
    text = o.lang === "en" ? `Nothing safe for you matches ${have || "that"} - would raising the budget to Rs ${r.to} work?`
      : `Aapke liye safe kuch ${have || "us"} mein nahi mila - budget Rs ${r.to} tak badha dein?`;
  } else if (r?.kind === "eta") {
    text = o.lang === "en" ? `Nothing safe for you matches ${have || "that"} - can I allow ${r.to - r.from} more minutes (${r.to} in total)?`
      : `Aapke liye safe kuch ${have || "us"} mein nahi mila - ${r.to - r.from} minute aur chalenge (total ${r.to})?`;
  } else {
    text = o.lang === "en" ? `Nothing safe for you matches ${have || "that"} - shall I look for something different, such as another cuisine?`
      : `Aapke liye safe kuch ${have || "us"} mein nahi mila - kuch aur cuisine dekhun?`;
  }
  return { kind: "relaxation", text: oneQuestion(text), options: [] };
}

export function questionSwitchRestaurant(o: { from: string; to: string; items: number; lang: Lang }): Question {
  const text =
    o.lang === "en" ? `Your cart has ${o.items} item${o.items === 1 ? "" : "s"} from ${o.from}. Switching to ${o.to} will clear it - switch and clear the cart?`
    : `Aapke cart mein ${o.from} ke ${o.items} item hain. ${o.to} par jaane se cart khaali ho jayega - badal dun?`;
  return { kind: "switch_restaurant", text: oneQuestion(text), options: ["yes, switch", "no, keep my cart"] };
}

/** Exactly one question mark, at the end. Anything earlier is turned into a statement. */
export function oneQuestion(text: string): string {
  const body = text.replace(/\?+/g, ".").replace(/\s+/g, " ").trim().replace(/[.!\s]+$/, "");
  return `${body}?`;
}
export const countQuestions = (text: string) => (text.match(/\?/g) ?? []).length;
