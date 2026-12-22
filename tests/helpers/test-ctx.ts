import { readFileSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "../../src/db/schema";
import { DEFAULT_STEP_SECONDS } from "../../src/policy/order-status";
import type { Ctx } from "../../src/services/context";

const load = <T>(f: string): T[] => JSON.parse(readFileSync(path.join("data", f), "utf8"));

/**
 * Test database. With TEST_DATABASE_URL set it uses that Neon branch (must be migrated and seeded);
 * otherwise it spins up an in-memory Postgres (PGlite), applies the real migration and seeds the dataset.
 * `{ local: true }` always uses PGlite: for suites that make hundreds of round trips (the agent runs a whole conversation per test)
 * and would time out across the network. `clock.now` is mutable so tests can move time (confirmation expiry, order status).
 */
export async function makeTestCtx(opts: { local?: boolean } = {}): Promise<{ ctx: Ctx; clock: { now: Date }; close: () => Promise<void> }> {
  const clock = { now: new Date() };
  const now = () => new Date(clock.now);

  if (process.env.TEST_DATABASE_URL && !opts.local) {
    const { createDb } = await import("../../src/db/client");
    const { db, pool } = createDb(process.env.TEST_DATABASE_URL);
    return { ctx: { db, now, steps: DEFAULT_STEP_SECONDS }, clock, close: () => pool.end() };
  }

  const client = new PGlite();
  const db = drizzlePglite(client, { schema });
  await migrate(db, { migrationsFolder: "drizzle" });

  const rs = load<Record<string, unknown>>("restaurants.json");
  await db.insert(schema.restaurants).values(
    rs.map((r) => ({
      id: r.id as string, name: r.name as string, city: r.city as string, cuisine: r.cuisine as string,
      description: r.description as string, lat: r.lat as number, lng: r.lng as number, rating: r.rating as number,
      openHours: r.open_hours as string, isOpen: r.is_open as boolean, priceBand: r.price_band as number,
    })),
  );
  const ds = load<Record<string, unknown>>("dishes.json");
  for (let i = 0; i < ds.length; i += 500) {
    await db.insert(schema.dishes).values(
      ds.slice(i, i + 500).map((d) => ({
        id: d.id as string, restaurantId: d.restaurant_id as string, name: d.name as string,
        vegType: d.veg_type as string, jainFriendly: d.jain_friendly as boolean, spiceLevel: d.spice_level as number,
        allergens: d.allergens as string[], price: d.price as number, prepMinutes: d.prep_minutes as number,
        rating: d.rating as number,
      })),
    );
  }
  return { ctx: { db, now, steps: DEFAULT_STEP_SECONDS }, clock, close: () => client.close() };
}
