import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadRun, renderEvalSection } from "../scripts/readme-eval-lib";

const RUN1 = "docs/eval-results/final-gemini-3.5-flash-lite-2026-12-25";
const RUN2 = "docs/eval-results/run-2";
const history = [{ label: "Run 1 (fc33bfa)", dir: RUN1 }, { label: "Run 2 (c4da07b)", dir: RUN2 }, { label: "Run 3 (final code)", dir: "docs/eval-results/does-not-exist-yet" }];

describe("README eval section is generated from the result files", () => {
  const run2 = loadRun(RUN2);
  const text = renderEvalSection(run2, history);
  it("every headline number is the one in summary.json", () => {
    const s = run2.summary;
    expect(text).toContain(`\`${String(s.model).replace(/^[^/]+\//, "")}\``);
    expect(text).toContain(`\`${s.commit}\``);
    const all = s.success_side_by_side.all_cases, ex = s.success_side_by_side.excluding_development_cases;
    expect(text).toContain(`${all.strict}/${all.cases}`);
    expect(text).toContain(`${all.adjusted}/${all.cases}`);
    expect(text).toContain(`${ex.strict}/${ex.cases}`);
    expect(text).toContain(`${ex.adjusted}/${ex.cases}`);
    expect(text).toContain(`| Safety-gate blocks (the model tried, a code gate stopped it) | ${s.safety_gate_blocks} |`);
    expect(text).toContain(`| Violations that reached the user | ${s.violations_that_reached_the_user} |`);
    expect(text).toContain(`| Average tool calls per case | ${s.avg_tool_calls} |`);
    expect(text).toContain(s.cost.paid);
    expect(text).toContain(String(s.cost.at_list_price_usd));
  });
  it("lists every non-strict case with its reason, and shows the checker fix beside the original verdict", () => {
    const nonStrict = (run2.results.rows as { id: string; success: boolean }[]).filter((r) => !r.success);
    for (const r of nonStrict) expect(text).toMatch(new RegExp(`\\| ${r.id} `));
    expect(text).toContain(`(${nonStrict.length} of ${run2.summary.cases})`);
    expect(text).toMatch(/\| 31 chinese food, I am allergic to soy \| FAIL \| strict pass \|/);
    expect(text).toMatch(/\| 10 chinese food, I am allergic to soy \| FAIL \| FAIL \|/);
  });
  it("has the run history with originals and re-scored values, and a row for a run that does not exist yet", () => {
    expect(text).toContain("| Run 1 (fc33bfa) |");
    expect(text).toMatch(/\| Run 2 \(c4da07b\) \|.*changed: #31/);
    expect(text).toContain("| Run 3 (final code) | | | not run yet |");
  });
  it("explains strict vs adjusted and the development cases, and gives the reproduce command", () => {
    expect(text).toMatch(/\*\*Strict vs adjusted\.\*\*/);
    expect(text).toContain("**Development cases** (37, 101, 102, 104)");
    expect(text).toContain("LLM_PROVIDER=google LLM_MODEL=gemini-3.5-flash-lite pnpm eval:local -- --subset all --rpm 12 --tpm 200000 --rpd 500 --free-tier");
    expect(text).toContain("pnpm rescore docs/eval-results/run-2");
  });
  it("is deterministic and contains no secret-like text", () => {
    expect(renderEvalSection(loadRun(RUN2), history)).toBe(text);
    expect(text).not.toMatch(/AIza|gsk_|Bearer |sk-[A-Za-z0-9]|_API_KEY=[A-Za-z0-9]/);
  });
  it("works for a folder without a re-scored file (no extra column, no re-scored rows)", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "readme-eval-"));
    mkdirSync(dir, { recursive: true });
    const fake = loadRun(RUN2);
    writeFileSync(path.join(dir, "summary.json"), JSON.stringify(fake.summary));
    writeFileSync(path.join(dir, "results.json"), JSON.stringify(fake.results));
    const plain = renderEvalSection(loadRun(dir), [{ label: "Run X", dir }]);
    expect(plain).toContain("| Case | Status | Reason |");
    expect(plain).not.toContain("Re-scored with the checker fix:*");
    expect(plain).toContain("not re-scored");
  });
});
