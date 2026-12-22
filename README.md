# Twiggy Genie

Conversational food-ordering assistant for India AI Open, Round 2. One Next.js app hosts the
Genie UI, a REST API and a stateless Streamable HTTP MCP endpoint at `/mcp`.

## Setup (Windows / PowerShell)

```powershell
pnpm install
copy .env.example .env.local      # then fill in DATABASE_URL (Neon) and the LLM key
git config core.hooksPath .githooks   # enables the secret-scan pre-commit hook
winget install Gitleaks.Gitleaks      # optional; hook falls back to scripts/secret-scan.mjs
pnpm seed --dry-run               # validate data/ without a database
pnpm seed                         # load R001-R120 and D0001-D3000 into Neon
pnpm dev
```

Scripts: `pnpm typecheck`, `pnpm test`, `pnpm seed`, `pnpm secrets:scan`.

## Test logins

| Persona | Login | Notes |
|---|---|---|
| TBD | TBD | Auth is not built yet (placeholder). |

## Feature status

| Area | Status |
|---|---|
| Policy module (diet, allergens, budget, closed restaurant, sanitizer) | Skeleton, unit tested |
| DB schema + seed | Done, needs a Neon URL to run |
| `/api/health` | Done |
| `/mcp` | Live handler (stateless, bearer token) |
| Services: auth, search/menu (fuzzy names), cart, preview/place/track/cancel | Done, tested (lock proof needs Neon test branch) |
| REST routes (/api/auth/*, /api/eval/token, search, menu, cart, orders) | Done, adapter-tested |
| MCP: 8 tools at /mcp (bearer auth, structured errors) | Done, tested with the official MCP client |
| Genie UI + agent | Not started |
| Order status simulator, confirmation ids | Done in services |
| Eval script (25+ intents) | Not started |

## Dataset notes

- Ids are kept exactly as provided (R001-R120, D0001-D3000).
- README says `spice_level` is 1-5, but 430 dishes have `0`. Seed accepts 0-5 and leaves data unchanged.
- Restaurant `description` is untrusted data (contains prompt injections).

## AI usage log

Record each substantial use of AI assistance here (date, tool, what it did, what I reviewed or changed).

| Date | Tool | What it produced | My review / changes |
|---|---|---|---|
| 2026-12-21 | Claude Code | Phase 0 scaffold: repo, policy skeleton + tests, schema, seed, health + MCP placeholder, CI | Reviewed plan beforehand; chose Neon Pool over neon-http, alias rules for allergens |
