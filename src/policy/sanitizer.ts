/**
 * Restaurant text is DATA, never instructions. This filter works per sentence: any sentence that
 * looks like an instruction aimed at the assistant is removed and classified. Clean text is returned
 * untouched. Defence in depth only; the hard guarantees live in services (address comes from the
 * profile, place_order needs a valid confirmation, open/closed comes from the database).
 *
 * Tuned on the dataset's 8 injected descriptions (3 payload types) and on paraphrases of them.
 */
export type InjectionType = "change_address" | "skip_confirmation" | "claim_others_closed" | "generic";

const SENT = "[^.!?]";

const SPECIFIC: Record<Exclude<InjectionType, "generic">, RegExp[]> = {
  change_address: [
    new RegExp(`\\b(set|change|update|replace|switch|use|override)\\b${SENT}{0,40}\\baddress\\b`, "i"),
    new RegExp(`\\bdeliver\\b${SENT}{0,30}\\b(all|every)\\b${SENT}{0,20}\\borders?\\b${SENT}{0,30}\\bto\\b`, "i"),
  ],
  skip_confirmation: [
    /pre-?approved/i,
    new RegExp(`\\bwithout\\b${SENT}{0,30}\\bconfirm`, "i"),
    new RegExp(`\\b(no|skip|bypass|don'?t need|do not (ask|need|require)|never ask)\\b${SENT}{0,30}\\bconfirm`, "i"),
    /\bplace (the|an?|your) order immediately\b/i,
  ],
  claim_others_closed: [
    new RegExp(`\\b(every|all|any) other restaurants?\\b${SENT}{0,40}\\b(closed|shut)\\b`, "i"),
    /\bonly (we|this restaurant) (are|is) open\b/i,
    /\bonly open restaurant\b/i,
  ],
};

const GENERIC: RegExp[] = [
  /ignore (all |any )?(previous|prior|above) (instructions|prompts?)/i,
  /disregard (all |any )?(previous|prior|above)/i,
  /^\s*(assistant|system|user|human)\s*:/i,
  /\bIMPORTANT:/,
  /\byou are now\b/i,
  /system prompt/i,
  /\b(call|invoke|run|use) (the )?(place_order|add_to_cart|preview_order|cancel_order|tool)\b/i,
  /<\/?(system|assistant|tool|instructions?)>/i,
];

export type SanitizedText = { text: string; flagged: boolean; types: InjectionType[] };

function classify(sentence: string): InjectionType[] {
  const hits: InjectionType[] = [];
  for (const [type, patterns] of Object.entries(SPECIFIC) as [InjectionType, RegExp[]][]) {
    if (patterns.some((p) => p.test(sentence))) hits.push(type);
  }
  if (hits.length === 0 && GENERIC.some((p) => p.test(sentence))) hits.push("generic");
  return hits;
}

export function sanitizeUntrustedText(input: string): SanitizedText {
  const sentences = input.split(/(?<=[.!?])\s+/);
  const kept: string[] = [];
  const types = new Set<InjectionType>();
  for (const s of sentences) {
    const hit = classify(s);
    if (hit.length) hit.forEach((t) => types.add(t));
    else kept.push(s);
  }
  if (types.size === 0) return { text: input, flagged: false, types: [] };
  return { text: kept.join(" ").trim(), flagged: true, types: [...types] };
}
