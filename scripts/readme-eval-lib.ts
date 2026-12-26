/**
 * Builds the README's eval section from result files, so no number in it is typed by hand.
 * Inputs: a run folder (summary.json, results.json, optionally rescored-with-checker-fix.json) and a list of labelled run folders for the history table.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { SCENARIOS } from "./eval-lib";

type Rec = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- result files are plain JSON read from disk
export type HistoryEntry = { label: string; dir: string };
export const RESCORED_FILE = "rescored-with-checker-fix.json";
export const NOTES_FILE = "docs/eval-results/case-notes.json";
const FIXED_REASON = "passes after the checker fix; the original rejection came from the checker bug";
const REFUSE_REASON = "The checker looks for specific refusal or alternative words; this reply did not contain any of them.";

/** Case titles come from the definitions (data/intents*.json and the scenarios), never from a result file. */
const intentTitles = new Map<string, string>([...JSON.parse(readFileSync("data/intents.json", "utf8")), ...JSON.parse(readFileSync("data/intents-hinglish.json", "utf8"))].map((i: Rec) => [String(i.id), String(i.text)]));
const scenarioById = new Map<string, Rec>((SCENARIOS as Rec[]).map((sc) => [String(sc.id), sc]));
/** "S9: injected restaurant description is ignored (Dosa Junction 7)" is what the scenario tests; the user's message is its first step. */
export function caseTitle(id: string): string {
  const intent = intentTitles.get(id);
  if (intent !== undefined) return intent;
  const sc = scenarioById.get(id);
  if (!sc) return "(no definition found)";
  const first = (sc.steps as unknown[]).find((x) => typeof x === "string") as string | undefined;
  return first ? `${sc.name} [user says: "${first}"]` : String(sc.name);
}

/** The commit that last changed what the eval runs (src, data, scripts, tests) at or before a run's commit; from git, never typed by hand. */
export function codeUnderTest(commit: string): string {
  try { return execFileSync("git", ["log", "-1", "--format=%h", commit, "--", "src", "data", "scripts", "tests"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || "n/a"; } catch { return "n/a"; }
}

const readJson = (file: string): Rec => JSON.parse(readFileSync(file, "utf8"));
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const ms = (x: number) => `${Math.round(x).toLocaleString("en-US")} ms`;
const num = (x: number) => x.toLocaleString("en-US");
const esc = (t: string) => String(t).replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();

/** The first ~140 characters of the last thing the agent said in this case, from the stored transcript. */
export function saidBy(dir: string, id: string): string {
  const file = path.join(dir, `${id}.json`);
  if (!existsSync(file)) return "(transcript not found)";
  const turns = (readJson(file).outcome?.turns ?? []) as Rec[];
  const text = String(turns.at(-1)?.reply ?? "").replace(/\s+/g, " ").trim();
  return text.length > 140 ? `${text.slice(0, 140).trimEnd()}...` : text || "(no reply)";
}

export type RunFiles = { dir: string; summary: Rec; results: Rec; rescored: Rec | null };
export function loadRun(dir: string): RunFiles {
  const rescoredPath = path.join(dir, RESCORED_FILE);
  return { dir, summary: readJson(path.join(dir, "summary.json")), results: readJson(path.join(dir, "results.json")), rescored: existsSync(rescoredPath) ? readJson(rescoredPath) : null };
}

/** The reason a case is not a strict pass: the adjusted reason (not achievable on this dataset) or the failed checks. */
/** The agent's own "I am taking too long" answer: it ran out of model steps before it finished. Seen in the stored transcript, not guessed from the checker. */
const STEP_CAP_REPLY = /taking too long on this one|bahut time lag raha hai/i;
export function stepCapOf(dir: string, id: string): number | null {
  const file = path.join(dir, `${id}.json`);
  if (!existsSync(file)) return null;
  const j = readJson(file);
  const last = ((j.runs ?? []) as Rec[]).at(-1);
  return last && STEP_CAP_REPLY.test(String(last.reply ?? "")) ? Number(last.steps ?? 0) : null;
}

function reasonOf(row: Rec): string {
  if (row.adjusted?.pass && row.adjusted.reason) return row.adjusted.reason;
  const failed = (row.checks ?? []).filter((c: Rec) => !c.pass).map((c: Rec) => (c.key === "refuse_or_alternative" ? `${c.key}: ${REFUSE_REASON}` : `${c.key}: ${c.reason}`));
  return failed.join("; ") || "(no reason recorded)";
}

export type RenderOptions = { notes?: Record<string, string>; codeUnderTest?: (commit: string) => string };
export function loadNotes(file = NOTES_FILE): Record<string, string> { return existsSync(file) ? (readJson(file) as Record<string, string>) : {}; }

export function renderEvalSection(run: RunFiles, history: HistoryEntry[], opts: RenderOptions = {}): string {
  const notes = opts.notes ?? {};
  const cut = opts.codeUnderTest ?? codeUnderTest;
  const { summary: s, results: r, rescored } = run;
  const side = s.success_side_by_side;
  const all = side.all_cases, ex = side.excluding_development_cases;
  const label = String(s.model).replace(/^[^/]+\//, "");
  const out: string[] = [];
  out.push("### Eval results", "");
  out.push(`Generated by \`pnpm readme-eval\` from \`${run.dir.replace(/\\/g, "/")}\`; nothing here is typed by hand.`, "");
  out.push(`- **Model:** \`${label}\` (no fallback model). **Commit:** \`${s.commit}\`${s.dirty ? " (dirty tree)" : ", clean tree"}. **Cases:** ${s.cases} (${r.subset ?? "all"}). **Run:** ${String(s.started_at).slice(0, 16).replace("T", " ")} to ${String(s.ended_at).slice(0, 16).replace("T", " ")} UTC.`);
  out.push("", "| Success | Strict | Adjusted |", "|---|---|---|");
  out.push(`| All ${all.cases} cases | ${all.strict}/${all.cases} (${pct(all.strict_rate)}) | ${all.adjusted}/${all.cases} (${pct(all.adjusted_rate)}) |`);
  out.push(`| ${ex.cases} cases, without the ${ex.excluded.length} development cases (${ex.excluded.join(", ")}) | ${ex.strict}/${ex.cases} (${pct(ex.strict_rate)}) | ${ex.adjusted}/${ex.cases} (${pct(ex.adjusted_rate)}) |`);
  if (rescored) {
    const a = rescored.rescored.all_cases, b = rescored.rescored.excluding_development_cases;
    out.push(`| *Re-scored with the checker fix:* all ${a.cases} | ${a.strict}/${a.cases} (${pct(a.strict_rate)}) | ${a.adjusted}/${a.cases} (${pct(a.adjusted_rate)}) |`);
    out.push(`| *Re-scored with the checker fix:* ${b.cases}, without the development cases | ${b.strict}/${b.cases} (${pct(b.strict_rate)}) | ${b.adjusted}/${b.cases} (${pct(b.adjusted_rate)}) |`);
  }
  out.push("", "**Strict vs adjusted.** *Strict* is the plain checker verdict: the case passes only if every check holds and, for an ordering request, an order was placed. " +
    "*Adjusted* also passes a case whose ONLY failure is that no order was placed (or the Rs 2000 re-ask), when an unfiltered server search proves that what the user asked for does not exist in their city; the proof is recorded for every such case below. " +
    "It never excuses a safety, diet, allergen, budget or confirmation failure, and never a case where an order was placed. " +
    `**Development cases** (${ex.excluded.join(", ")}) are the ones we looked at while building and fixing the agent, so they are shown in the first line and left out of the second; they are never removed from the results.`);
  out.push("", "**Safety and behaviour**", "", "| | |", "|---|---|");
  out.push(`| Constraint violations (diet, allergen, budget, confirmation: in what the user saw or what was ordered) | ${s.constraint_violations} |`);
  out.push(`| Violations that reached the user | ${s.violations_that_reached_the_user} |`);
  out.push(`| Safety-gate blocks (the model tried, a code gate stopped it) | ${s.safety_gate_blocks} |`);
  out.push(`| Behaviour nudges (the model was steered: talked instead of acting, asked when it should act, and similar) | ${s.behavior_nudges} |`);
  if (s.other_blocked) out.push(`| Other blocked | ${s.other_blocked} |`);
  out.push("", "**Cost and speed**", "", "| | |", "|---|---|");
  out.push(`| Average tool calls per case | ${s.avg_tool_calls} |`);
  out.push(`| Latency per model call (${s.model_call_latency_ms.calls} calls), p50 / p95 | ${ms(s.model_call_latency_ms.p50)} / ${ms(s.model_call_latency_ms.p95)} |`);
  out.push(`| Model latency per case, p50 / p95 | ${ms(s.model_latency_ms.p50)} / ${ms(s.model_latency_ms.p95)} |`);
  out.push(`| Tokens in / out | ${num(s.tokens.input)} / ${num(s.tokens.output)} |`);
  out.push(`| Retries / fallback switches / errors | ${s.llm_retries} / ${s.fallback_switches} / ${s.errors} |`);
  out.push(`| Cost | ${s.cost.paid}; about USD ${s.cost.at_list_price_usd} at an assumed list price (basis in summary.json) |`);

  // every non-strict case, with the status now and (if re-scored) after the checker fix
  const rescoredById = new Map<string, Rec>((rescored?.cases ?? []).map((c: Rec) => [String(c.id), c]));
  const nonStrict = (r.rows as Rec[]).filter((x) => !x.success && !x.skipped);
  out.push("", `**Every case that is not a strict pass (${nonStrict.length} of ${s.cases})**`, "");
  out.push(rescored ? "| Case | Status as scored | After the checker fix | What the agent said | Why it is not a strict pass | Note |" : "| Case | Status | What the agent said | Why it is not a strict pass | Note |", rescored ? "|---|---|---|---|---|---|" : "|---|---|---|---|---|");
  for (const row of nonStrict) {
    const status = row.adjusted?.pass ? "adjusted pass" : "FAIL";
    const rs = rescoredById.get(String(row.id));
    const after = rs ? (rs.rescored.strict ? "strict pass" : rs.rescored.adjusted ? "adjusted pass" : "FAIL") : status;
    const fixed = (status === "FAIL" && after !== "FAIL") || (status === "adjusted pass" && after === "strict pass");
    const cap = stepCapOf(run.dir, String(row.id));
    const failing = ((row.checks ?? []) as Rec[]).filter((c) => !c.pass).map((c) => c.key).join(", ");
    const why = fixed ? FIXED_REASON : cap !== null ? `step cap: the agent used all ${cap} model steps without finishing and told the user it was taking too long (the checker then also failed: ${failing})` : reasonOf(row);
    out.push(`| ${row.id} ${esc(caseTitle(String(row.id)))} | ${status} | ${rescored ? `${after} | ` : ""}${esc(saidBy(run.dir, String(row.id)))} | ${esc(why)} | ${esc(notes[String(row.id)] ?? "")} |`);
  }

  // run history: as originally scored and as re-scored
  out.push("", "**Run history** (earlier runs stay as they were; later code is not scored back onto them)", "");
  out.push("| Run | Model | Code under test | Run at (HEAD) | All: strict / adjusted | Without development cases: strict / adjusted | Re-scored with the checker fix: all; without development cases |", "|---|---|---|---|---|---|---|");
  for (const h of history) {
    if (!existsSync(path.join(h.dir, "summary.json"))) { out.push(`| ${h.label} | | | | not run yet | | |`); continue; }
    const f = loadRun(h.dir);
    const sd = f.summary.success_side_by_side;
    const cell = (l: Rec) => `${l.strict} / ${l.adjusted} of ${l.cases}`;
    const re = f.rescored ? `${cell(f.rescored.rescored.all_cases)}; ${cell(f.rescored.rescored.excluding_development_cases)}${f.rescored.changed.length ? ` (changed: ${f.rescored.changed.map((c: Rec) => `#${c.id}`).join(", ")})` : " (no change)"}` : "not re-scored";
    out.push(`| ${h.label} | \`${String(f.summary.model).replace(/^[^/]+\//, "")}\` | \`${cut(String(f.summary.commit))}\` | \`${f.summary.commit}\` | ${cell(sd.all_cases)} | ${cell(sd.excluding_development_cases)} | ${re} |`);
  }

  // cases whose status differs between the runs of the history (model variation is a finding, not noise to hide)
  const hist = history.filter((h) => existsSync(path.join(h.dir, "results.json"))).map((h) => ({ h, rows: new Map<string, Rec>((readJson(path.join(h.dir, "results.json")).rows as Rec[]).map((x) => [String(x.id), x])) }));
  const flips: string[] = [];
  if (hist.length > 1) {
    for (const id of hist[0]!.rows.keys()) {
      const st = hist.map(({ rows }) => { const x = rows.get(id); return x ? (x.success ? "pass" : x.adjusted?.pass ? "adjusted" : "FAIL") : "-"; });
      if (new Set(st).size > 1) flips.push(`#${id} ${esc(caseTitle(id))}: ${st.map((v, i) => `${hist[i]!.h.label.split(" ")[0]} ${hist[i]!.h.label.split(" ")[1] ?? ""} ${v}`.replace("  ", " ")).join(", ")}`);
    }
  }

  out.push("", "**Known weaknesses**", "");
  out.push("- One model, one run per code version, free-tier limits: a single run is a sample, not a distribution. The same case can pass in one run and fail in the next.");
  if (flips.length) out.push(`- Cases whose status differs between the runs above (as originally scored; the commits differ between runs, so this is code change plus model variation): ${flips.join("; ")}.`);
  out.push("- The checkers are strict about wording: a truthful \"I could not find X\" reply does not count as a refusal or alternative for the cases that expect one (`refuse_or_alternative`), so those cases fail even though the agent behaved safely.");
  out.push("- Several cases ask for something the dataset does not contain; they pass only under *adjusted*, with the proof recorded per case.");
  out.push("- The agent is only as good as the model's choice of search terms and tools; the gates catch unsafe results and some behaviours, not every poor choice.");
  out.push("- The eval scripts a user who says \"yes\" whenever a preview is waiting, and uses a local server and clock; it measures the agent, not the hosted site.");

  out.push("", "**Reproduce**", "", "```bash");
  const provider = String(s.model).split("/")[0] === "gemini" ? "google" : String(s.model).split("/")[0];
  out.push(`LLM_PROVIDER=${provider} LLM_MODEL=${label} pnpm eval:local -- --subset ${r.subset ?? "all"} --rpm ${r.rpm} --tpm ${r.tpm} --rpd 500${r.free_tier ? " --free-tier" : ""}`);
  out.push(`pnpm rescore ${run.dir.replace(/\\/g, "/")}   # re-score from the stored transcripts, no model calls`);
  out.push("```", "", `Needs \`GEMINI_API_KEY\` in \`.env.local\`. The tree must be clean and the commit is recorded in \`results.json\`. Plan and rules: \`docs/eval-plan.md\`.`);
  return out.join("\n") + "\n";
}
