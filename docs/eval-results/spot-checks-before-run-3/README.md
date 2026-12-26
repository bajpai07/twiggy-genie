# Pre-run check before run 3 (development measurement, 7 requests; NOT a final result)

`gemini-3.5-flash-lite`, no fallback, 3 cases (103, 101, 104), 7 model requests (cap 20), 0 retries, 0 errors, commit `84e0a19`.
Made only to avoid spending a full run on an obvious bug in the #103 fix. Not part of any final table; the final result is `../run-3/`.

| Case | strict | adjusted | note |
|---|---|---|---|
| 103 kuch meetha chahiye 150 ke andar | PASS | PASS | searched `query: "dessert"` with `max_price: 150`, previewed a Rs 124 Rasmalai and placed it after the yes (run 2: "meetha is on no menu") |
| 101 ek spicy paneer biryani chahiye 300 ke andar, peanut nahi | FAIL | PASS | no paneer biryani exists in Bengaluru (proof recorded); same as run 2 |
| 104 do log ke liye chicken biryani order karo | PASS | PASS | same as run 2 |
