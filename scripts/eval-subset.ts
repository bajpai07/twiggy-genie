/**
 * The final eval subset, fixed BEFORE any result of it exists. Seeded and stratified:
 *  - every unique prompt type of the dataset is present (13 of them);
 *  - types that appear in several cities contribute 2 variants (3 for the two types that failed most in the first runs), chosen to spread
 *    over as many different cities as possible, ties broken by the seeded shuffle;
 *  - 5 Hinglish intents of our own (data/intents-hinglish.json; the dataset has none) and scenarios S1-S11.
 * Run `pnpm exec tsx scripts/eval-subset.ts` to regenerate data/eval-subset.json and print the token-cost estimate.
 */
import { readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";

const SEED = 20261224;
const PER_TYPE: Record<string, number> = { default: 2, "jain food, gluten free": 3, "chicken biryani for two": 3 };

function mulberry32(a: number) {
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
type I = { id: number; text: string; profile: { city: string } };

export function selectSubset(intents: I[], seed = SEED) {
  const rnd = mulberry32(seed);
  const types = [...new Set(intents.map((i) => i.text))];
  const cityUse = new Map<string, number>();
  const picked: number[] = [];
  for (const text of types) {
    const variants = intents.filter((i) => i.text === text);
    const want = Math.min(variants.length, variants.length === 1 ? 1 : PER_TYPE[text] ?? PER_TYPE.default!);
    const pool = variants.map((v) => ({ v, r: rnd() })).sort((a, b) => a.r - b.r).map((x) => x.v);
    for (let k = 0; k < want; k++) {
      // the variant whose city is used least so far (shuffle order breaks ties)
      pool.sort((a, b) => (cityUse.get(a.profile.city) ?? 0) - (cityUse.get(b.profile.city) ?? 0));
      const v = pool.shift()!;
      picked.push(v.id);
      cityUse.set(v.profile.city, (cityUse.get(v.profile.city) ?? 0) + 1);
    }
  }
  return picked.sort((a, b) => a - b);
}

function main() {
  const intents: I[] = JSON.parse(readFileSync("data/intents.json", "utf8"));
  const hinglish: I[] = JSON.parse(readFileSync("data/intents-hinglish.json", "utf8"));
  const ids = selectSubset(intents);
  const subset = { seed: SEED, intents: ids, hinglish_intents: hinglish.map((h) => h.id), scenarios: Array.from({ length: 11 }, (_, i) => `S${i + 1}`) };
  writeFileSync("data/eval-subset.json", JSON.stringify(subset, null, 1) + "\n");
  const byId = new Map(intents.map((i) => [i.id, i]));
  console.log(`subset (seed ${SEED}): ${ids.length} dataset intents + ${hinglish.length} Hinglish + ${subset.scenarios.length} scenarios`);
  const cities = new Map<string, number>();
  for (const id of ids) cities.set(byId.get(id)!.profile.city, (cities.get(byId.get(id)!.profile.city) ?? 0) + 1);
  console.log("cities:", [...cities].map(([c, n]) => `${c} ${n}`).join(", "));

  // token cost, from every transcript we have: mean tokens per intent case and per scenario case (input + output, retries included)
  const intentTok: number[] = [], scenTok: number[] = [], reqs: { intent: number[]; scen: number[] } = { intent: [], scen: [] };
  if (existsSync("eval-results")) {
    const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
    for (const f of walk("eval-results").filter((f) => /[\\/](S?\d+)\.json$/.test(f))) {
      const j = JSON.parse(readFileSync(f, "utf8"));
      if (!j.row || j.row.error) continue;
      const tok = j.row.inputTokens + j.row.outputTokens;
      if (tok < 1500) continue; // cases answered in code without the model are not representative of the model's cost
      (String(j.id).startsWith("S") ? scenTok : intentTok).push(tok);
      (String(j.id).startsWith("S") ? reqs.scen : reqs.intent).push(j.row.llmCalls);
    }
  }
  const mean = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  console.log(`measured cases with model calls: ${intentTok.length} intents (mean ${Math.round(mean(intentTok))} tokens, ${mean(reqs.intent).toFixed(1)} calls), ${scenTok.length} scenarios (mean ${Math.round(mean(scenTok))} tokens, ${mean(reqs.scen).toFixed(1)} calls)`);
  const nI = ids.length + hinglish.length, nS = subset.scenarios.length;
  const total = nI * mean(intentTok) + nS * mean(scenTok);
  const calls = nI * mean(reqs.intent) + nS * mean(reqs.scen);
  const retryOverhead = 1.2;
  const budget = 200_000 * 0.8; // keep 20% of the daily tokens in reserve
  console.log(JSON.stringify({ cases: nI + nS, est_tokens: Math.round(total), est_tokens_with_20pct_retries: Math.round(total * retryOverhead), est_requests: Math.round(calls), days_by_tokens_primary_only: +(total * retryOverhead / budget).toFixed(1), days_by_requests: +(calls * retryOverhead / 80).toFixed(1) }, null, 1));
}
if (process.argv[1]?.includes("eval-subset")) main();
