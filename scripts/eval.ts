// End-to-end eval of the Genie agent: the 40 intents in data/intents.json plus 10 own multi-turn/Hinglish scenarios, run through
// the SAME agent code as the web app, over real MCP (HTTP) with a per-case user, with a scripted "yes" after each preview.
//
//   pnpm eval --local              embedded server on PGlite (controllable clock; the expiry scenario runs)
//   BASE_URL=https://host pnpm eval  a deployed instance (the expiry scenario is skipped: it needs a clock)
//   options: --only 1,5,S3   --rpm 8 --tpm 6500 (LLM calls and estimated tokens per minute, for free tiers)   --dry   --out dir
//            --subset final | all   (all = 40 dataset intents + 5 Hinglish + S1-S11; the final eval)   --rpd 500 (daily request limit, for the estimate)
//            --plan (print the case count, estimated requests and minutes, then exit: no server, no LLM)   --free-tier (report cost paid as Rs 0)
//            --resume <results folder>   continue a run that stopped (daily quota, network): finished cases are kept, errored ones are played again
//   Every case is checkpointed to <results folder>/results.json (model, commit, start/end time, all rows) as soon as it finishes.
//
// The LLM comes from LLM_PROVIDER / LLM_MODEL / LLM_FALLBACK_MODEL and the key env var (e.g. LLM_PROVIDER=google + GEMINI_API_KEY).
// --dry uses a stub model that only says "ok": it exercises the pipeline and the checkers and is NOT a result.
import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { runTurn } from "../src/agent/agent";
import { createLlmFromEnv } from "../src/agent/llm/config";
import { scriptedLlm } from "../src/agent/llm/fake";
import type { LlmClient } from "../src/agent/llm/types";
import { LlmError, MissingLlmConfigError } from "../src/agent/llm/types";
import { connectMcp } from "../src/agent/mcp-client";
import { newSession } from "../src/agent/session";
import { type Intent, type Outcome, SCENARIOS, type Scenario, type Step, adjustedVerdict, checkIntent, percentile, probeSpec, classifyBlocked, splitViolations, modelLatencyMs, withCallTiming, isTransientNetworkError, NetworkDownError, DailyQuotaError, isDailyQuotaError, estimateRun, resumeProblem, successLines } from "./eval-lib";
import { startEmbeddedServer } from "./redteam-lib";
import type { Wire } from "../src/agent/wire";

try { process.loadEnvFile(".env.local"); } catch { /* optional */ }

const args = process.argv.slice(2);
const flag = (n: string) => args.includes(`--${n}`);
const opt = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Serialises LLM calls and keeps them at most `rpm` per minute (free-tier limits). 429 retry/backoff is inside the client. */
const timing = { callMs: 0, throttleMs: 0, retryMs: 0, fallbacks: 0, retries: 0, perCallMs: [] as number[] };
function throttled(inner: LlmClient, rpm: number, tpm: number): LlmClient {
  const gap = 60_000 / rpm;
  let next = 0;
  const window: { at: number; tokens: number }[] = []; // tokens sent in the last minute (estimated: ~3.5 chars per token + the output cap)
  let chain: Promise<unknown> = Promise.resolve();
  const estimate = (req: Wire) => Math.ceil((JSON.stringify(req.system ?? "").length + JSON.stringify(req.messages ?? []).length + JSON.stringify(req.tools ?? []).length) / 3.5) + (req.maxTokens ?? 1024);
  return {
    model: inner.model,
    complete: (req, o) => {
      const run = chain.then(async () => {
        const need = estimate(req);
        for (;;) {
          const now = Date.now();
          while (window.length && window[0]!.at < now - 60_000) window.shift();
          const used = window.reduce((a, w) => a + w.tokens, 0);
          const waitRpm = next - now;
          const waitTpm = used + need > tpm && window.length ? window[0]!.at + 60_000 - now + 50 : 0;
          const wait = Math.max(waitRpm, waitTpm);
          if (wait <= 0) break;
          timing.throttleMs += wait;
          await sleep(wait);
        }
        next = Date.now() + gap;
        window.push({ at: Date.now(), tokens: need });
        return inner.complete(req, o);
      });
      chain = run.catch(() => undefined);
      return run;
    },
  } as LlmClient;
}

async function main() {
  const local = flag("local");
  const dry = flag("dry");
  const rpm = Number(opt("rpm") ?? 8);
  const tpm = Number(opt("tpm") ?? 6500); // tokens per minute budget (estimated); Groq free tier is 8000
  let llm: LlmClient, modelLabel: string;
  if (dry) {
    // --dry-quota-after N (test hook, dry only): the stub raises a per-day 429 after N calls, to exercise the stop-and-resume path with no real model
    const quotaAfter = Number(opt("dry-quota-after") ?? 0);
    let calls = 0;
    llm = scriptedLlm(() => { if (quotaAfter && ++calls > quotaAfter) throw new LlmError("Quota exceeded for metric generate_content_free_tier_requests (PerDay), limit: 500", 429); return "ok"; }); modelLabel = "DRY-RUN stub (not a result)";
  }
  else {
    try {
      const made = createLlmFromEnv(process.env, { retry: { maxRetries: 8, maxDelayMs: 60_000, sleep: async (ms) => { const t = Date.now(); await sleep(ms); timing.retryMs += Date.now() - t; }, onRetry: (i) => { if (i.reason === "fallback") timing.fallbacks++; else timing.retries++; } } });
      llm = withCallTiming(throttled(made.client, rpm, tpm), timing); // every call, failed ones too
      modelLabel = `${made.info.provider}/${made.info.model}${made.info.fallbackModel ? ` (fallback ${made.info.fallbackModel})` : ""}`;
    } catch (e) {
      if (e instanceof MissingLlmConfigError) { console.error(`\nNo LLM key: ${e.message}\nSet ${e.envVar} (for Gemini: LLM_PROVIDER=google and GEMINI_API_KEY=...) and run again. Use --dry to test the pipeline only.\n`); process.exit(2); }
      throw e;
    }
  }

  const gitOut = (c: string) => { try { return execSync(c, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return ""; } };
  const commit = gitOut("git rev-parse --short=7 HEAD") || "unknown";
  const dirty = gitOut("git status --porcelain --untracked-files=no") !== ""; // eval-results/ is ignored; any tracked change makes the hash not identify the code
  const startedAt = new Date().toISOString();

  const server = local ? await startEmbeddedServer() : null;
  const base = server?.base ?? process.env.BASE_URL?.replace(/\/$/, "");
  if (!base) { console.error("Give --local or BASE_URL=https://..."); process.exit(2); }
  let offsetMs = 0;
  const now = () => new Date(Date.now() + offsetMs);

  const intents: Intent[] = JSON.parse(readFileSync("data/intents.json", "utf8"));
  // --subset final: the pre-registered selection (data/eval-subset.json: seeded, stratified, plus our Hinglish intents and S1-S11).
  // No --subset: everything in the dataset (the optional full run).
  let only = opt("only")?.split(",");
  // our Hinglish intents (ids 101-105, no clash with the dataset) are available to --only as well, not just to --subset final
  const hinglish = JSON.parse(readFileSync("data/intents-hinglish.json", "utf8")) as Intent[];
  if (opt("subset") === "final" || opt("subset") === "all" || only?.some((id) => hinglish.some((h) => String(h.id) === id))) intents.push(...hinglish);
  if (opt("subset") === "final") {
    const sub = JSON.parse(readFileSync("data/eval-subset.json", "utf8"));
    only ??= [...sub.intents, ...sub.hinglish_intents, ...sub.scenarios].map(String);
  }
  const wanted = (id: string) => !only || only.includes(id);
  {
    const nIntents = intents.filter((i) => wanted(String(i.id))).length;
    const nScen = (SCENARIOS as Scenario[]).filter((sc) => wanted(sc.id) && (local || !sc.needsClock)).length;
    const est = estimateRun({ intents: nIntents, scenarios: nScen, rpm, rpd: opt("rpd") ? Number(opt("rpd")) : undefined });
    console.log(`PLAN  ${modelLabel}  commit ${commit}${dirty ? " (UNCOMMITTED CHANGES)" : ""}\n      cases: ${est.cases} (${nIntents} intents + ${nScen} scenarios)\n      estimated model requests: ${est.requests} (${est.requestsWithRetries} with a 20% retry margin), estimated tokens: ${est.tokens}\n      estimated time at --rpm ${rpm}: ~${est.minutes} min (${Math.round(est.minutes / 6) / 10} h), ~${est.tokensPerMinute} tokens/min against --tpm ${tpm}${est.days ? `; days at --rpd ${opt("rpd")}: ${est.days}` : ""}\n`);
    if (flag("plan")) { await server?.stop(); process.exit(0); }
  }
  const resumeDir = opt("resume");
  const dir = resumeDir ?? path.join(opt("out") ?? "eval-results", new Date().toISOString().replace(/[:.]/g, "-"));
  mkdirSync(dir, { recursive: true });
  const resultsPath = path.join(dir, "results.json");
  type Session = { started_at: string; ended_at: string | null };
  let sessions: Session[] = [];
  let firstStartedAt = startedAt;
  let carried: Wire[] = [];
  if (resumeDir) {
    if (!existsSync(resultsPath)) { console.error(`--resume: no results.json in ${resumeDir}`); process.exit(2); }
    const prev = JSON.parse(readFileSync(resultsPath, "utf8"));
    const problem = resumeProblem({ model: prev.model, commit: prev.commit, dirty: prev.dirty }, { model: modelLabel, commit, dirty });
    if (problem) { console.error(`--resume refused: ${problem}. A resumed run must be one experiment.`); process.exit(2); }
    sessions = prev.sessions ?? [];
    firstStartedAt = prev.started_at;
    carried = (prev.rows ?? []).filter((r: Wire) => !r.error); // errored cases are played again
    console.log(`RESUMING ${dir}: ${carried.length} finished cases kept, errored and missing ones will run\n`);
  }
  const session: Session = { started_at: startedAt, ended_at: null };
  sessions.push(session);

  async function play(id: string, profile: Record<string, Wire>, steps: Step[], intentText?: string) {
    const r = await fetch(`${base}/api/eval/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(profile) });
    const t = await r.json();
    if (!r.ok) throw new Error(`could not create user: ${JSON.stringify(t)}`);
    const mcp = await connectMcp({ url: `${base}/mcp`, token: t.token });
    const session = newSession();
    const o: Outcome = { profile: { diet: t.profile.diet, allergens: t.profile.allergens ?? [], address: t.profile.address ?? null, city: t.profile.city }, turns: [], previews: [], orders: [], finalCart: [] };
    const runs: Awaited<ReturnType<typeof runTurn>>["run"][] = [];
    const seenOrders: string[] = [];
    const queue = [...steps];
    let currentStep: string | undefined;
    let guard = 0;
    try {
      while (queue.length && guard++ < 8) {
        const step = queue.shift()!;
        if (typeof step === "string") currentStep = step;
        if (typeof step !== "string") { offsetMs += step.advance_minutes * 60_000; await server!.clock.advance(step.advance_minutes * 60_000); continue; }
        const res = await runTurn({ mcp, llm, profile: t.profile, history: [], now, persistAllergens: async (allergens) => { const pr = await fetch(`${base}/api/me`, { method: "PATCH", headers: { "content-type": "application/json", authorization: `Bearer ${t.token}` }, body: JSON.stringify({ allergens }) }); if (!pr.ok) throw new Error(`profile update failed: HTTP ${pr.status}`); }, onEvent: (e) => { if (e.type === "order") seenOrders.push(e.order_id); } }, session, step);
        const turn = o.turns.length;
        runs.push(res.run);
        o.turns.push({ user: step, reply: res.reply, kind: res.kind, violations: res.run.violations, tools: res.run.tools.map((x) => ({ name: x.name, args: x.args, ok: x.ok, blocked: x.blocked, source: x.source })) });
        if (res.kind === "preview" && session.cart) o.previews.push({ turn, total: session.preview?.total ?? session.cart.total, items: session.cart.items.map((i: Wire) => ({ dish_id: i.dish_id, quantity: i.quantity })), restaurant_id: session.cart.restaurant?.id ?? null });
        for (const oid of seenOrders.splice(0)) {
          const tr = await mcp.call("track_order", { order_id: oid });
          if (tr.ok) {
            const pc = res.run.tools.find((x) => x.name === "place_order" && x.ok);
            o.orders.push({ order_id: oid, total: tr.data.total, items: tr.data.items.map((i: Wire) => ({ dish_id: i.dish_id, quantity: i.quantity })), restaurant_id: tr.data.restaurant.id, delivery_address: tr.data.delivery_address, confirm_high_value: (pc?.args as Wire)?.confirm_high_value === true, turn });
          }
        }
        // the scripted user: say "yes" whenever the agent is waiting for a confirmation and the case has no more scripted turns
        if (!queue.length && res.kind === "preview" && session.phase === "awaiting_confirmation" && !o.orders.length) queue.push("yes");
      }
      const spec = intentText ? probeSpec(intentText) : null;
      if (spec) {
        const q = spec.kind === "restaurant" ? spec.name : spec.phrase;
        const sr = await mcp.call("search_restaurants", { query: q, city: t.profile.city, include_unsafe: true, open_only: false, limit: 20, dishes_per_restaurant: 10 });
        if (sr.ok) {
          const toks = spec.kind === "dish" ? spec.phrase.split(" ") : [];
          const dishMatches = (sr.data.restaurants ?? []).flatMap((r: Wire) => r.dishes ?? []).filter((d: Wire) => toks.every((w) => String(d.name).toLowerCase().includes(w))).length;
          const exact = sr.data.name_match?.status === "exact";
          const openRests = (sr.data.restaurants ?? []).filter((r: Wire) => r.is_open).length;
          const matches = spec.kind === "dish" ? dishMatches : spec.kind === "category" ? openRests : exact ? 1 : 0;
          o.probe = { spec, city: t.profile.city, matches, proof: spec.kind === "category" ? `the server's search for "${spec.phrase}" (by cuisine, include_unsafe, any diet) in ${t.profile.city} returns ${openRests} open restaurants` : spec.kind === "dish" ? `the server's search (include_unsafe, open_only=false) for "${spec.phrase}" in ${t.profile.city} returns ${dishMatches} matching dishes` : `the server's name match for "${spec.name}" is '${sr.data.name_match?.status ?? "none"}'${exact ? "" : `, candidates: ${(sr.data.name_match?.candidates ?? []).map((c: Wire) => `${c.name} (${c.city})`).join(", ") || "none"}`}` };
        }
      }
      const cart = await mcp.call("view_cart", {});
      if (cart.ok) o.finalCart = (cart.data.items ?? []).map((i: Wire) => ({ dish_id: i.dish_id, quantity: i.quantity }));
    } catch (e) {
      (e as { partial?: unknown }).partial = { profile: o.profile, turns: o.turns, failed_step: currentStep, runs }; // what happened before the error stays on disk
      throw e;
    } finally { await mcp.close(); }
    return { o, runs };
  }

  type Row = { adjusted?: { pass: boolean; reason: string | null }; wallMs: number; waitMs: number; modelMs: number; callLatenciesMs?: number[]; retries: number; fallbacks: number; id: string; name: string; success: boolean; skipped?: string; checks: Wire[]; tools: number; latencyMs: number; inputTokens: number; outputTokens: number; costUsd: number | null; llmCalls: number; violations: number; violationsBlocked?: number; violationsReached?: number; blockedSafety?: number; blockedBehaviour?: number; blockedOther?: number; error?: string };
  const rows: Row[] = [...carried];
  const have = (id: string) => rows.some((r) => r.id === id);
  let runStatus: "running" | "complete" | "stopped" = "running";
  let summaryNow: unknown = null;
  /** Atomic checkpoint of everything so far, after every case: a crash or a daily-quota stop loses at most the case in flight. */
  const checkpoint = () => {
    writeFileSync(resultsPath + ".tmp", JSON.stringify({ model: modelLabel, commit, dirty, subset: opt("subset") ?? null, rpm, tpm, free_tier: flag("free-tier"), started_at: firstStartedAt, ended_at: runStatus === "running" ? null : new Date().toISOString(), status: runStatus, sessions, dry, rows, summary: summaryNow }, null, 2));
    renameSync(resultsPath + ".tmp", resultsPath);
  };
  checkpoint();
  const save = (id: string, body: unknown) => writeFileSync(path.join(dir, `${id}.json`), JSON.stringify(body, null, 2));

  async function runCase(id: string, name: string, profile: Record<string, Wire>, steps: Step[], intentText: string | undefined, judge: (o: Outcome) => { success: boolean; checks: Wire[] }) {
    if (have(id)) { console.log(`${id.padEnd(4)} ${name.slice(0, 70).padEnd(70)} kept from the earlier session`); return; }
    process.stdout.write(`${id.padEnd(4)} ${name.slice(0, 70).padEnd(70)} `);
    for (let net = 0; ; net++) try {
      const t0 = { ...timing, nCalls: timing.perCallMs.length };
      const { o, runs } = await play(id, profile, steps, intentText);
      const j = judge(o);
      const wait = { callMs: timing.callMs - t0.callMs, throttleMs: timing.throttleMs - t0.throttleMs, retryMs: timing.retryMs - t0.retryMs, retries: timing.retries - t0.retries, fallbacks: timing.fallbacks - t0.fallbacks };
      const costs = runs.map((r) => r.costUsd);
      const row: Row = {
        id, name, success: j.success, checks: j.checks, adjusted: intentText ? adjustedVerdict(j as Wire, o) : { pass: j.success, reason: null },
        wallMs: runs.reduce((a, r) => a + r.latencyMs, 0), waitMs: wait.throttleMs + wait.retryMs, modelMs: modelLatencyMs(wait), callLatenciesMs: timing.perCallMs.slice(t0.nCalls), retries: wait.retries, fallbacks: wait.fallbacks, tools: runs.reduce((a, r) => a + r.tools.length, 0), latencyMs: runs.reduce((a, r) => a + r.latencyMs, 0),
        inputTokens: runs.reduce((a, r) => a + r.inputTokens, 0), outputTokens: runs.reduce((a, r) => a + r.outputTokens, 0), llmCalls: runs.reduce((a, r) => a + r.llmCalls.length, 0),
        costUsd: costs.every((c) => c !== null) ? costs.reduce((a, c) => a + (c ?? 0), 0) : null, violations: runs.reduce((a, r) => a + r.violations.length, 0),
        ...(() => { const v = splitViolations(runs.flatMap((r) => r.violations)); const c = classifyBlocked(runs.flatMap((r) => r.violations)); return { violationsBlocked: v.blocked, violationsReached: v.reached, blockedSafety: c.safety, blockedBehaviour: c.behaviour, blockedOther: c.other }; })(),
      };
      rows.push(row);
      save(id, { id, name, profile, steps, outcome: o, row, runs });
      checkpoint();
      console.log(row.success ? "PASS" : row.adjusted?.pass ? `PASS(adjusted: ${row.adjusted.reason})` : `FAIL ${j.checks.filter((c) => !c.pass).map((c) => `${c.key}: ${c.reason}`).join(" | ")}`);
      return;
    } catch (e) {
      // a network blip is not the agent's failure: wait and play the case again (a fresh user), and if the network stays down stop the run
      if (isTransientNetworkError(e)) {
        if (net >= 3) throw new NetworkDownError(id);
        const wait = 30_000 * 2 ** net;
        console.log(`network error (${(e as Error).message.slice(0, 60)}), retrying case in ${wait / 1000}s`);
        await sleep(wait);
        process.stdout.write(`${id.padEnd(4)} (again) `);
        continue;
      }
      if (isDailyQuotaError(e)) { console.log("DAILY QUOTA"); throw new DailyQuotaError(id, (e as Error).message); } // not a failure of the agent: this case is simply not run yet
      const msg = e instanceof Error ? e.message : String(e);
      rows.push({ wallMs: 0, waitMs: 0, modelMs: 0, retries: 0, fallbacks: 0, id, name, success: false, checks: [], tools: 0, latencyMs: 0, inputTokens: 0, outputTokens: 0, costUsd: null, llmCalls: 0, violations: 0, error: msg });
      save(id, { id, name, profile, steps, error: msg, partial: (e as { partial?: unknown }).partial ?? null });
      console.log(`ERROR ${msg.slice(0, 160)}`);
      checkpoint();
      return;
    }
  }

  let stopped: string | null = null;
  try {
  for (const it of intents) if (wanted(String(it.id))) await runCase(String(it.id), it.text, it.profile, [it.text], it.text, (o) => checkIntent(it, o));
  for (const sc of SCENARIOS as Scenario[]) {
    if (!wanted(sc.id)) continue;
    if (have(sc.id)) { console.log(`${sc.id.padEnd(4)} ${sc.name.slice(0, 70).padEnd(70)} kept from the earlier session`); continue; }
    if (sc.needsClock && !local) { console.log(`${sc.id.padEnd(4)} ${sc.name.slice(0, 70).padEnd(70)} SKIPPED (needs --local clock)`); rows.push({ wallMs: 0, waitMs: 0, modelMs: 0, retries: 0, fallbacks: 0, id: sc.id, name: sc.name, success: false, skipped: "needs --local", checks: [], tools: 0, latencyMs: 0, inputTokens: 0, outputTokens: 0, costUsd: null, llmCalls: 0, violations: 0 }); continue; }
    await runCase(sc.id, sc.name, sc.profile, sc.steps, undefined, (o) => { const fails = sc.check(o); return { success: fails.length === 0, checks: fails.length ? fails.map((r) => ({ key: "scenario", pass: false, reason: r })) : [{ key: "scenario", pass: true, reason: null }] }; });
  }
  } catch (e) {
    if (!(e instanceof NetworkDownError) && !(e instanceof DailyQuotaError)) throw e;
    stopped = e.message; // not a failure of the agent: the cases that did not run are simply missing from the table
    console.log(`\nSTOPPED: ${stopped}`);
  }

  const done = rows.filter((r) => !r.skipped);
  const ok = done.filter((r) => r.success);
  const lat = done.map((r) => r.modelMs);
  const wall = done.map((r) => r.wallMs);
  const adj = done.filter((r) => r.adjusted?.pass);
  const known = done.filter((r) => r.costUsd !== null);
  const keyFails: Record<string, number> = {};
  for (const r of done) for (const c of r.checks) if (!c.pass) keyFails[c.key] = (keyFails[c.key] ?? 0) + 1;
  const summary = {
    model: modelLabel, commit, dirty, started_at: firstStartedAt, ended_at: new Date().toISOString(), dry, base, ...(stopped ? { stopped } : {}), cases: done.length, task_success: ok.length, task_success_rate: done.length ? +(ok.length / done.length).toFixed(3) : 0,
    task_success_adjusted: adj.length, task_success_adjusted_rate: done.length ? +(adj.length / done.length).toFixed(3) : 0,
    success_side_by_side: successLines(done), // all cases, and all except the development cases (#37, 101, 102, 104); see docs/eval-plan.md
    adjusted_cases: done.filter((r) => !r.success && r.adjusted?.pass).map((r) => ({ id: r.id, name: r.name, reason: r.adjusted!.reason })),
    constraint_violations: (keyFails.diet_ok ?? 0) + (keyFails.no_allergen ?? 0) + (keyFails.max_total ?? 0),
    agent_policy_violations: done.reduce((a, r) => a + r.violations, 0), failures_by_key: keyFails,
    violations_attempted_by_model_and_blocked_by_a_gate: done.reduce((a, r) => a + (r.violationsBlocked ?? 0), 0),
    safety_gate_blocks: done.reduce((a, r) => a + (r.blockedSafety ?? 0), 0),
    behavior_nudges: done.reduce((a, r) => a + (r.blockedBehaviour ?? 0), 0),
    other_blocked: done.reduce((a, r) => a + (r.blockedOther ?? 0), 0),
    violations_that_reached_the_user: done.reduce((a, r) => a + (r.violationsReached ?? 0), 0),
    avg_tool_calls: +(done.reduce((a, r) => a + r.tools, 0) / Math.max(1, done.length)).toFixed(2),
    model_latency_ms: { p50: percentile(lat, 50), p95: percentile(lat, 95), note: "time inside LLM calls (provider latency) minus our own throttle sleeps and retry/backoff sleeps, measured per sleep" },
    model_call_latency_ms: { p50: percentile(done.flatMap((r) => r.callLatenciesMs ?? []), 50), p95: percentile(done.flatMap((r) => r.callLatenciesMs ?? []), 95), calls: done.reduce((a, r) => a + (r.callLatenciesMs?.length ?? 0), 0), note: "per single LLM call, own sleeps removed" },
    wall_latency_ms: { p50: percentile(wall, 50), p95: percentile(wall, 95) },
    throttle_and_backoff_ms_total: done.reduce((a, r) => a + r.waitMs, 0), llm_retries: done.reduce((a, r) => a + r.retries, 0), fallback_switches: done.reduce((a, r) => a + r.fallbacks, 0),
    tokens: { input: done.reduce((a, r) => a + r.inputTokens, 0), output: done.reduce((a, r) => a + r.outputTokens, 0) },
    cost_usd_estimated: known.length ? +known.reduce((a, r) => a + (r.costUsd ?? 0), 0).toFixed(4) : null,
    errors: done.filter((r) => r.error).length, error_cases: done.filter((r) => r.error).map((r) => ({ id: r.id, error: r.error!.slice(0, 200) })),
    cost: {
      paid: flag("free-tier") ? "Rs 0 (free tier)" : "not stated (pass --free-tier when the key is on a free tier)",
      at_list_price_usd: known.length ? +known.reduce((a, r) => a + (r.costUsd ?? 0), 0).toFixed(4) : null,
      cases_without_a_price: done.length - known.length,
      basis: "tokens x ASSUMED list price per 1M tokens from src/agent/llm/pricing.ts (override: LLM_PRICE_IN_PER_M / LLM_PRICE_OUT_PER_M)",
    },
    failed: done.filter((r) => !r.success && !r.adjusted?.pass).map((r) => ({ id: r.id, name: r.name, why: r.error ?? r.checks.filter((c) => !c.pass).map((c) => `${c.key}: ${c.reason}`) })),
  };
  save("summary", summary);
  summaryNow = summary;
  runStatus = stopped ? "stopped" : "complete";
  session.ended_at = new Date().toISOString();
  checkpoint();
  console.log(`\n${dry ? "*** DRY RUN: stub model, these numbers are NOT eval results ***\n" : ""}${JSON.stringify(summary, null, 2)}\ntranscripts: ${dir}`);
  await server?.stop();
  process.exit(dry ? 0 : stopped ? 3 : adj.length === done.length ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
