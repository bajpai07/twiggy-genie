/**
 * Bake-off: the same six cases on two models, one after the other, each model WITHOUT a fallback (so the numbers are that model's own).
 *   pnpm exec tsx scripts/bakeoff.ts --rpm 10 --tpm 200000                     # real run (spends the provider's quota: run only when told to)
 *   pnpm exec tsx scripts/bakeoff.ts --dry                                     # pipeline check with the stub model, no LLM calls
 * Options: --models a,b (default gemini-3.5-flash,gemini-3.5-flash-lite)  --cases S4,S6,S8,23,15,37  --provider google  --out eval-results/bakeoff
 * Reports per case: strict, adjusted, failing key, model calls, tool calls, model latency per turn (our throttle and retry sleeps removed), tokens.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { percentile } from "./eval-lib";

const arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : undefined; };
const flag = (n: string) => process.argv.includes(`--${n}`);
const MODELS = (arg("models") ?? "gemini-3.5-flash,gemini-3.5-flash-lite").split(",");
const CASES = (arg("cases") ?? "S4,S6,S8,23,15,37").split(",");
const PROVIDER = arg("provider") ?? "google";
const OUT = arg("out") ?? "eval-results/bakeoff";
const dry = flag("dry");

type Row = { id: string; success: boolean; adjusted?: { pass: boolean }; checks: { key: string; pass: boolean }[]; llmCalls: number; tools: number; modelMs: number; callLatenciesMs?: number[]; inputTokens: number; outputTokens: number; error?: string };
type Result = { model: string; label: string; rows: Map<string, { row?: Row; turns: number; error?: string }>; stopped?: string };

function run(model: string): Result {
  const dir = path.join(OUT, model.replace(/[^\w.-]/g, "_"));
  mkdirSync(dir, { recursive: true });
  const args = ["exec", "tsx", "scripts/eval.ts", "--local", "--only", CASES.join(","), "--out", dir, ...(arg("rpm") ? ["--rpm", arg("rpm")!] : []), ...(arg("tpm") ? ["--tpm", arg("tpm")!] : []), ...(dry ? ["--dry"] : [])];
  console.log(`\n=== ${model}${dry ? " (dry run, stub model)" : ""}: pnpm ${args.join(" ")}`);
  // fallback = the model itself: no fallback, so a number is never a mix of two models
  const env = { ...process.env, LLM_PROVIDER: PROVIDER, LLM_MODEL: model, LLM_FALLBACK_MODEL: model };
  spawnSync("pnpm", args, { stdio: "inherit", shell: true, env });
  const runDir = readdirSync(dir).sort().at(-1);
  const result: Result = { model, label: model, rows: new Map() };
  if (!runDir) return result;
  const full = path.join(dir, runDir);
  const summary = existsSync(path.join(full, "summary.json")) ? JSON.parse(readFileSync(path.join(full, "summary.json"), "utf8")) : {};
  result.label = summary.model ?? model;
  result.stopped = summary.stopped;
  for (const id of CASES) {
    const f = path.join(full, `${id}.json`);
    if (!existsSync(f)) continue;
    const j = JSON.parse(readFileSync(f, "utf8"));
    result.rows.set(id, j.row ? { row: j.row, turns: j.outcome?.turns?.length ?? 1 } : { turns: j.partial?.turns?.length ?? 0, error: String(j.error ?? "error") });
  }
  return result;
}

const pct = (xs: number[], p: number) => (xs.length ? Math.round(percentile(xs, p)) : "-");
export function renderReport(results: Result[]): string {
  const lines: string[] = [];
  for (const r of results) {
    lines.push(`\n### ${r.label}${dry ? "  (DRY RUN: stub model, not a result)" : ""}${r.stopped ? `  (STOPPED: ${r.stopped})` : ""}`);
    lines.push("| case | strict | adjusted | failing key | model calls | tool calls | model ms / turn | call p50 / p95 ms | tokens in / out |", "|---|---|---|---|---|---|---|---|---|");
    const allCalls: number[] = [];
    let pass = 0, adj = 0, calls = 0, tools = 0, ms = 0, turns = 0, tin = 0, tout = 0, n = 0;
    for (const id of CASES) {
      const e = r.rows.get(id);
      if (!e) { lines.push(`| ${id} | not run | | | | | | | |`); continue; }
      if (!e.row) { lines.push(`| ${id} | ERROR | ERROR | ${e.error!.slice(0, 60).replace(/\|/g, "/")} | | | | | |`); n++; continue; }
      const row = e.row;
      n++; pass += row.success ? 1 : 0; adj += row.adjusted?.pass ? 1 : 0; calls += row.llmCalls; tools += row.tools; ms += row.modelMs; turns += e.turns; tin += row.inputTokens; tout += row.outputTokens; allCalls.push(...(row.callLatenciesMs ?? []));
      lines.push(`| ${id} | ${row.success ? "PASS" : "FAIL"} | ${row.adjusted?.pass ? "PASS" : "FAIL"} | ${row.checks.filter((c) => !c.pass).map((c) => c.key).join(", ") || "-"} | ${row.llmCalls} | ${row.tools} | ${Math.round(row.modelMs / Math.max(1, e.turns))} | ${pct(row.callLatenciesMs ?? [], 50)} / ${pct(row.callLatenciesMs ?? [], 95)} | ${row.inputTokens} / ${row.outputTokens} |`);
    }
    lines.push(`| **total** | **${pass}/${n}** | **${adj}/${n}** | | ${calls} | ${tools} | ${Math.round(ms / Math.max(1, turns))} | ${pct(allCalls, 50)} / ${pct(allCalls, 95)} | ${tin} / ${tout} |`);
  }
  return lines.join("\n");
}

function main() {
  const results = MODELS.map(run);
  const report = renderReport(results);
  console.log(report);
  mkdirSync(OUT, { recursive: true });
  writeFileSync(path.join(OUT, dry ? "report-dry.md" : "report.md"), `# Bake-off (${new Date().toISOString()}) - cases ${CASES.join(", ")}\n${report}\n`);
}
if (process.argv[1]?.includes("bakeoff")) main();
