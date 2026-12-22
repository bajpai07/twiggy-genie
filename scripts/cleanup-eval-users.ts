// Deletes eval users (users.is_eval) older than N days that never placed an order, plus old rate-limit rows.
// Their tokens, carts, cart items and confirmations go with them (ON DELETE CASCADE). Never prints the connection string.
// Usage: pnpm cleanup:eval [--days 7] [--dry-run]
import { existsSync } from "node:fs";

async function main() {
  if (!process.env.DATABASE_URL && existsSync(".env.local")) process.loadEnvFile(".env.local");
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const di = args.indexOf("--days");
  const days = di >= 0 ? Number(args[di + 1]) : 7;
  if (!Number.isFinite(days) || days < 1) throw new Error("--days must be a number >= 1");

  const { createDb } = await import("../src/db/client");
  const { cleanupEvalUsers } = await import("../src/services/cleanup");
  const { db, pool } = createDb();
  try {
    const r = await cleanupEvalUsers(db, new Date(), days, dryRun);
    console.log(`${dryRun ? "[dry-run] would delete" : "deleted"} ${r.users} eval users older than ${days} days with no orders; ${r.rateLimitRows} old rate-limit rows`);
  } finally {
    await pool.end();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
