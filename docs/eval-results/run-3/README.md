# Run 3: the final eval result

`gemini/gemini-3.5-flash-lite`, no fallback model, `--subset all` (56 cases: 40 dataset + 5 Hinglish + S1-S11), `--rpm 12 --tpm 200000 --rpd 500 --free-tier`.
Commit `84e0a19`, clean tree (`dirty: false`). Code under test: the last commit that changed `src/`, `data/`, `scripts/` or `tests/` before the run (see docs/eval-plan.md); `git diff adbfc71 84e0a19 -- src data scripts tests` is empty.
Scored with the fixed `refuse_or_alternative` checker (docs/eval-plan.md, "Checker bug"). Made on 2026-12-26. Earlier runs: `../final-gemini-3.5-flash-lite-2026-12-25/` (run 1) and `../run-2/`.
Reported as it came out. Run 3 is the last run; no code changes follow it.

Files: `summary.json` (all totals), `results.json` (per-case checkpoint), `console.log`, one `<case id>.json` transcript per case.
The `idempotency_key` UUIDs in the transcripts are the only thing a secret scanner flags; they are covered by the narrow allowlist in `.gitleaks.toml`.
