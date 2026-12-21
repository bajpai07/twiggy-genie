// Prints row counts and checks the seeded ids. Never prints the connection string.
// Usage: pnpm db:check
import { existsSync } from "node:fs";
import { count, max, min } from "drizzle-orm";

async function main() {
  if (!process.env.DATABASE_URL && existsSync(".env.local")) process.loadEnvFile(".env.local");
  const { createDb } = await import("../src/db/client");
  const { dishes, restaurants } = await import("../src/db/schema");
  const { db, pool } = createDb();
  try {
    const [r] = await db.select({ n: count(), lo: min(restaurants.id), hi: max(restaurants.id) }).from(restaurants);
    const [d] = await db.select({ n: count(), lo: min(dishes.id), hi: max(dishes.id) }).from(dishes);
    console.log(`restaurants: ${r?.n} (${r?.lo}..${r?.hi})`);
    console.log(`dishes:      ${d?.n} (${d?.lo}..${d?.hi})`);
    const ok = r?.n === 120 && r.lo === "R001" && r.hi === "R120" && d?.n === 3000 && d.lo === "D0001" && d.hi === "D3000";
    console.log(ok ? "OK: matches dataset (120 / 3000)" : "MISMATCH");
    if (!ok) process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
