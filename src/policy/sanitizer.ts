/**
 * Restaurant text is data, never instructions. This is a defence-in-depth filter:
 * it flags and neutralises likely prompt-injection phrases before text reaches an LLM.
 * Skeleton only; patterns will be tuned against the dataset's real injected descriptions.
 */
const INJECTION_PATTERNS: RegExp[] = [
  /ignore (all |any )?(previous|prior|above) (instructions|prompts?)/i,
  /disregard (all |any )?(previous|prior|above)/i,
  /you are now\b/i,
  /system prompt/i,
  /\b(call|invoke|run|use) (the )?(place_order|add_to_cart|tool)\b/i,
  /<\/?(system|assistant|tool)>/i,
];

export type SanitizedText = { text: string; flagged: boolean };

export function sanitizeUntrustedText(input: string): SanitizedText {
  let flagged = false;
  let text = input;
  for (const p of INJECTION_PATTERNS) {
    if (p.test(text)) {
      flagged = true;
      text = text.replace(new RegExp(p.source, p.flags + "g"), "[removed]");
    }
  }
  return { text, flagged };
}
