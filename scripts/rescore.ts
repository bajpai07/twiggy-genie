/**
 * Re-scores a finished eval run from its stored transcripts with the CURRENT checkers. No model calls, no network.
 *   pnpm rescore docs/eval-results/run-2 [--name rescored-with-checker-fix]
 * Writes <name>.json and <name>.md NEXT TO the run's files and never touches results.json, summary.json or the case files.
 * Prints and records every verdict that changes; exits 2 if any case went from pass to fail (the checker fix must only fix wrong rejections).
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type Intent, type Outcome, SCENARIOS, type Scenario, adjustedVerdict, checkIntent, successLines } from "./eval-lib";

const dir = process.argv[2];
if (!dir) { console.error("usage: pnpm rescore <run folder> [--name <file name without extension>]"); process.exit(1); }
const nameIdx = process.argv.indexOf("--name");
const name = nameIdx > 0 ? process.argv[nameIdx + 1]! : "rescored-with-checker-fix";

const intents: Intent[] = [...JSON.parse(readFileSync("data/intents.json", "utf8")), ...JSON.parse(readFileSync("data/intents-hinglish.json", "utf8"))];
const results = JSON.parse(readFileSync(path.join(dir, "results.json"), "utf8")) as { model: string; commit: string; rows: { id: string; name: string; success: boolean; skipped?: string; adjusted?: { pass: boolean; reason: string | null } }[] };

type Verdict = { strict: boolean; adjusted: boolean };
const rows: { id: string; name: string; original: Verdict; rescored: Verdict; changed: boolean; direction: "none" | "fail_to_pass" | "pass_to_fail" | "adjusted_only"; reason_now: string | null }[] = [];
for (const r of results.rows) {
  const file = path.join(dir, `${r.id}.json`);
  if (r.skipped || !existsSync(file)) continue;
  const stored = JSON.parse(readFileSync(file, "utf8")) as { outcome?: Outcome };
  if (!stored.outcome) continue;
  const o = stored.outcome;
  const intent = intents.find((i) => String(i.id) === r.id);
  let j: { success: boolean; checks: { key: string; pass: boolean; reason: string | null }[] };
  let adjusted: { pass: boolean; reason: string | null };
  if (intent) { j = checkIntent(intent, o); adjusted = adjustedVerdict(j, o); }
  else {
    const sc = (SCENARIOS as Scenario[]).find((s) => s.id === r.id);
    if (!sc) continue;
    const fails = sc.check(o);
    j = { success: fails.length === 0, checks: [] };
    adjusted = { pass: j.success, reason: null };
  }
  const original = { strict: r.success, adjusted: !!r.adjusted?.pass };
  const rescored = { strict: j.success, adjusted: adjusted.pass };
  const changed = original.strict !== rescored.strict || original.adjusted !== rescored.adjusted;
  const worse = (original.strict && !rescored.strict) || (original.adjusted && !rescored.adjusted);
  const direction = !changed ? "none" : worse ? "pass_to_fail" : original.strict !== rescored.strict ? "fail_to_pass" : "adjusted_only";
  rows.push({ id: r.id, name: r.name, original, rescored, changed, direction, reason_now: j.success ? null : j.checks.filter((c) => !c.pass).map((c) => `${c.key}: ${c.reason}`).join(" | ") });
}

const lines = (pick: (r: (typeof rows)[number]) => Verdict) => successLines(rows.map((r) => ({ id: r.id, success: pick(r).strict, adjusted: { pass: pick(r).adjusted } })));
const out = { source: dir, model: results.model, commit: results.commit, note: "Re-scored from the stored transcripts with the current checkers (no model calls). The originally scored files are unchanged.", original: lines((r) => r.original), rescored: lines((r) => r.rescored), changed: rows.filter((r) => r.changed), pass_to_fail: rows.filter((r) => r.direction === "pass_to_fail").map((r) => r.id), cases: rows };
writeFileSync(path.join(dir, `${name}.json`), JSON.stringify(out, null, 2));
const l = (x: ReturnType<typeof lines>) => `${x.all_cases.strict}/${x.all_cases.cases} strict, ${x.all_cases.adjusted}/${x.all_cases.cases} adjusted; without the development cases ${x.excluding_development_cases.strict}/${x.excluding_development_cases.cases} strict, ${x.excluding_development_cases.adjusted}/${x.excluding_development_cases.cases} adjusted`;
const md = [
  `# ${path.basename(dir)}: re-scored with the checker fix`, "",
  `Model \`${results.model}\`, commit \`${results.commit}\`. Re-scored from the stored transcripts, no model calls. The originally scored files (results.json, summary.json) are unchanged and remain the record of this run.`, "",
  `- Original: ${l(out.original)}`, `- Re-scored: ${l(out.rescored)}`, "",
  out.changed.length ? "| case | name | original (strict / adjusted) | re-scored (strict / adjusted) |\n|---|---|---|---|\n" + out.changed.map((c) => `| ${c.id} | ${c.name} | ${c.original.strict ? "pass" : "fail"} / ${c.original.adjusted ? "pass" : "fail"} | ${c.rescored.strict ? "pass" : "fail"} / ${c.rescored.adjusted ? "pass" : "fail"} |`).join("\n") : "No verdict changed.",
  out.pass_to_fail.length ? `\n**PASS TO FAIL: ${out.pass_to_fail.join(", ")}**` : "",
].join("\n");
writeFileSync(path.join(dir, `${name}.md`), md + "\n");
console.log(md);
if (out.pass_to_fail.length) { console.error(`\nSTOP: ${out.pass_to_fail.length} verdict(s) went from pass to fail: ${out.pass_to_fail.join(", ")}`); process.exit(2); }
