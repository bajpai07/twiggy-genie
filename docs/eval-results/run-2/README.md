# Run 2: the final eval result

`gemini/gemini-3.5-flash-lite`, no fallback model, `--subset all` (56 cases: 40 dataset + 5 Hinglish + S1-S11), `--rpm 12 --tpm 200000 --rpd 500 --free-tier`.
Commit `61b133d`, clean tree (`dirty: false`). Code under test is `c4da07b`; `git diff c4da07b 61b133d -- src data scripts tests` is empty (docs only).
Made on 2026-12-25 (run 1: same day, earlier code `fc33bfa`, folder `../final-gemini-3.5-flash-lite-2026-12-25/`). Reported as it came out, see docs/eval-plan.md.

Files: `summary.json` (all totals), `results.json` (per-case checkpoint), `console.log`, one `<case id>.json` transcript per case.
The `idempotency_key` UUIDs in the transcripts are the only thing a secret scanner flags; they are covered by the narrow allowlist in `.gitleaks.toml`.
