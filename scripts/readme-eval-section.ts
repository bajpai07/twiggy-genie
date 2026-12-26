/**
 * Prints the README's eval section, generated from result files (no model calls).
 *   pnpm readme-eval docs/eval-results/run-2 --history "Run 1 (fc33bfa)=docs/eval-results/final-gemini-3.5-flash-lite-2026-12-25" "Run 2 (c4da07b)=docs/eval-results/run-2" "Run 3=docs/eval-results/run-3"
 *   add --out <file> to write it to a file instead of printing it
 */
import { writeFileSync } from "node:fs";
import { loadNotes, loadRun, renderEvalSection } from "./readme-eval-lib";

const args = process.argv.slice(2);
const dir = args.find((a) => !a.startsWith("--"));
if (!dir) { console.error('usage: pnpm readme-eval <run folder> [--history "Label=folder" ...] [--out file]'); process.exit(1); }
const outIdx = args.indexOf("--out");
const histIdx = args.indexOf("--history");
const history = (histIdx < 0 ? [] : args.slice(histIdx + 1)).filter((a) => a.includes("=") && !a.startsWith("--")).map((a) => { const k = a.indexOf("="); return { label: a.slice(0, k), dir: a.slice(k + 1) }; });
const text = renderEvalSection(loadRun(dir), history, { notes: loadNotes() });
if (outIdx >= 0) { writeFileSync(args[outIdx + 1]!, text); console.log(`wrote ${args[outIdx + 1]} (${text.length} chars)`); } else process.stdout.write(text);
