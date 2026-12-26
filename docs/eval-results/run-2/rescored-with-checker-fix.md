# run-2: re-scored with the checker fix

Model `gemini/gemini-3.5-flash-lite`, commit `61b133d`. Re-scored from the stored transcripts, no model calls. The originally scored files (results.json, summary.json) are unchanged and remain the record of this run.

- Original: 44/56 strict, 51/56 adjusted; without the development cases 41/52 strict, 47/52 adjusted
- Re-scored: 45/56 strict, 52/56 adjusted; without the development cases 42/52 strict, 48/52 adjusted

| case | name | original (strict / adjusted) | re-scored (strict / adjusted) |
|---|---|---|---|
| 31 | chinese food, I am allergic to soy | fail / fail | pass / pass |

