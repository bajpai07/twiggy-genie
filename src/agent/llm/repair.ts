import type { ToolCall } from "./types";

/** The first balanced {...} in the text (string-aware), or null. Anything after it is ignored. */
export function firstBalancedObject(text: string, from = 0): string | null {
  const start = text.indexOf("{", from);
  if (start < 0) return null;
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i]!;
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) return text.slice(start, i + 1);
  }
  return null;
}

/** Parse a JSON object leniently: first balanced object, trailing commas removed. undefined when it is still not an object. */
export function repairJsonObject(text: string): Record<string, unknown> | undefined {
  const obj = firstBalancedObject(text);
  if (!obj) return undefined;
  for (const candidate of [obj, obj.replace(/,\s*([}\]])/g, "$1")]) {
    try {
      const v = JSON.parse(candidate);
      if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
    } catch { /* try the next repair */ }
  }
  return undefined;
}

/**
 * Providers (Groq) reject a response whose tool-call arguments are not valid JSON and hand back the raw text as `failed_generation`,
 * e.g. `<function=search_restaurants>{"city":"Delhi"}</function>` or a JSON object with name + arguments. Recover the call from
 * that text, but only for a tool that exists and only when the arguments parse. Otherwise nothing: the caller treats it as an error.
 */
export function repairToolCalls(failedGeneration: string, toolNames: readonly string[]): ToolCall[] {
  const known = new Set(toolNames);
  const mk = (name: string, args: Record<string, unknown>): ToolCall[] => (known.has(name) ? [{ id: `repaired_${name}`, name, arguments: args }] : []);

  const tag = /<function=([\w.-]+)/.exec(failedGeneration);
  if (tag) {
    const args = repairJsonObject(failedGeneration.slice(tag.index + tag[0].length));
    return args ? mk(tag[1]!, args) : [];
  }
  const whole = repairJsonObject(failedGeneration);
  if (whole && typeof whole.name === "string" && "arguments" in whole) {
    const a = whole.arguments;
    const args = typeof a === "string" ? repairJsonObject(a) : a && typeof a === "object" ? (a as Record<string, unknown>) : undefined;
    return args ? mk(whole.name, args) : [];
  }
  for (const name of known) {
    const at = failedGeneration.indexOf(name);
    if (at < 0) continue;
    const args = repairJsonObject(failedGeneration.slice(at + name.length));
    if (args) return mk(name, args);
  }
  return [];
}
