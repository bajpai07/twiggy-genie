// Creates (or leaves alone) the three documented test accounts. They are public, test-only logins for reviewers: no real data, no secrets.
// Usage: pnpm seed:personas
import { existsSync } from "node:fs";

export const PERSONAS = [
  { email: "veg.peanut@twiggy.test", password: "twiggy-demo-1", city: "Bengaluru", diet: "veg", allergens: ["peanut"], address: "12 MG Road, Bengaluru", default_budget: 400 },
  { email: "jain.gluten@twiggy.test", password: "twiggy-demo-2", city: "Mumbai", diet: "jain", allergens: ["gluten"], address: "4 Marine Drive, Mumbai", default_budget: 600 },
  { email: "nonveg.shellfish@twiggy.test", password: "twiggy-demo-3", city: "Chennai", diet: "nonveg", allergens: ["shellfish"], address: "7 Anna Salai, Chennai", default_budget: 800 },
];

async function main() {
  if (!process.env.DATABASE_URL && existsSync(".env.local")) process.loadEnvFile(".env.local");
  const { createDb } = await import("../src/db/client");
  const { signup, signupInput } = await import("../src/services/auth");
  const { db, pool } = createDb();
  const ctx = { db, now: () => new Date(), steps: (await import("../src/policy/order-status")).DEFAULT_STEP_SECONDS };
  try {
    for (const p of PERSONAS) {
      try {
        await signup(ctx, signupInput.parse(p));
        console.log(`created ${p.email}`);
      } catch (e) {
        if ((e as { details?: { field?: string } }).details?.field === "email") console.log(`exists  ${p.email}`);
        else throw e;
      }
    }
  } finally {
    await pool.end();
  }
}

if (process.argv[1]?.includes("seed-personas")) main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
