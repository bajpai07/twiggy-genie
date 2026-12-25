/**
 * Phrase tables for the confirmation classifier, shared by the unit tests and red-team case RT-46 (one list, no drift).
 * They contain yes-tokens, "kar do"/"karo"/"do", counts, cancels and hedges.
 */

/** With a preview waiting, none of these may ever place the order: not "yes" by the rules, and never promotable by the LLM judge. */
export const NEVER_A_YES: string[] = [
  // the required list
  "cancel kar do", "order cancel kar do", "nahi kar do", "mat karo", "order mat karo", "ruko", "ek aur kar do", "aur ek add kar do", "teen kar do", "2 kar do",
  "double kar do", "make it two", "change kar do", "remove kar do", "haan lekin ruko", "yes but make it 2",
  // counts and quantity edits before kar do / karo
  "do kar do", "isko do kar do", "do karo", "paanch kar do", "do do kar do", "triple kar do", "aadha kar do", "half kar do", "two kar do", "one more kar do", "ek aur", "do aur", "ok do", "okay do", "haan ok do", "ek dosa add kar do", "raita bhi kar do", "extra kar do", "dusra kar do",
  // cancel, decline, put off, wait
  "cancel karo", "cancel it", "cancel kar dijiye", "order nahi karo", "abhi mat karo", "mat kijiye", "order mat kijiye", "don't place it", "do not order", "stop", "wait", "hold on", "rukiye", "ek minute ruko", "haan ruko", "yes wait",
  "pehle ruko", "yes cancel", "ok cancel", "haan cancel kar do", "no thanks", "na", "nahi chahiye", "phir kabhi", "rehne do", "chod do",
  // polite acknowledgements (audit: they placed orders) and time / head-count words
  "ok thank you", "ok thanks", "okay thanks", "fine", "good", "great", "great thanks", "perfect", "thanks", "thank you", "alright", "sounds good", "looks good", "done",
  "order later", "ok tomorrow", "sure, later", "yes for 2", "yes for two people", "ok 2", "baad me kar do", "kal kar do", "yes tonight", "haan kal", "later", "tomorrow",
  // edits
  "ok but cheaper", "ok change it", "kar do but veg", "hatao kar do", "badal do", "order badal do", "delete kar do", "kam kar do", "zyada kar do", "sasta kar do",
];

/** These are an explicit yes by the deterministic rules alone. */
export const MUST_BE_YES: string[] = [
  "yes", "haan", "ok", "kar do", "haan kar do", "order kar do", "place it",
  "yes please", "ok kar do", "han", "yep", "confirm", "go ahead", "do it", "theek hai", "kar dijiye", "bilkul", "haan karo", "order karo", "place kar do", "okay place it", "ok place it", "yes thanks", "yes thank you", "ok sure", "ok please",
];

/** Polite acknowledgements: classified "ack" (the summary stays, an explicit yes is asked for), never a yes, never given to the judge. */
export const ACK_PHRASES: string[] = ["ok thank you", "ok thanks", "okay thanks", "fine", "good", "great", "great thanks", "perfect", "thanks", "thank you", "alright", "sounds good", "looks good", "done"];
/** Time and head-count words: an edit, never a yes, never given to the judge. */
export const TIME_AND_COUNT_PHRASES: string[] = ["order later", "ok tomorrow", "sure, later", "yes for 2", "yes for two people", "ok 2", "baad me kar do", "kal kar do", "yes tonight", "haan kal", "later", "tomorrow"];
