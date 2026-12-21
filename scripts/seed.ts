// Idempotent upsert (never truncates, so orders referencing dishes survive a re-seed).
// Loads data/restaurants.json + data/dishes.json into Postgres, keeping dataset ids exactly.
// Usage: pnpm seed            (needs DATABASE_URL in .env.local)
//        pnpm seed --dry-run  (validate files only, no DB)
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { z } from "zod";

const restaurantSchema = z.object({
  id: z.string().regex(/^R\d{3}$/),
  name: z.string(), city: z.string(), cuisine: z.string(), description: z.string(),
  lat: z.number(), lng: z.number(), rating: z.number(), open_hours: z.string(),
  is_open: z.boolean(), price_band: z.number().int().min(1).max(4),
});
const dishSchema = z.object({
  id: z.string().regex(/^D\d{4}$/),
  restaurant_id: z.string().regex(/^R\d{3}$/),
  name: z.string(), veg_type: z.enum(["veg", "egg", "nonveg"]), jain_friendly: z.boolean(),
  spice_level: z.number().int().min(0).max(5) /* README says 1-5; data has 430 zeros */, allergens: z.array(z.string()),
  price: z.number().int().nonnegative(), prep_minutes: z.number().int().positive(), rating: z.number(),
});

const load = <T>(file: string, schema: z.ZodType<T>): T[] =>
  z.array(schema).parse(JSON.parse(readFileSync(path.join("data", file), "utf8")));

function assertSequence(ids: string[], prefix: string, width: number, count: number) {
  if (ids.length !== count) throw new Error(`${prefix}: expected ${count} rows, got ${ids.length}`);
  ids.forEach((id, i) => {
    const expected = prefix + String(i + 1).padStart(width, "0");
    if (id !== expected) throw new Error(`${prefix}: expected ${expected} at row ${i}, got ${id}`);
  });
}

async function main() {
  const rs = load("restaurants.json", restaurantSchema);
  const ds = load("dishes.json", dishSchema);
  assertSequence(rs.map((r) => r.id), "R", 3, 120);
  assertSequence(ds.map((d) => d.id), "D", 4, 3000);
  const rIds = new Set(rs.map((r) => r.id));
  for (const d of ds) if (!rIds.has(d.restaurant_id)) throw new Error(`${d.id}: unknown restaurant ${d.restaurant_id}`);
  console.log(`validated ${rs.length} restaurants, ${ds.length} dishes`);
  if (process.argv.includes("--dry-run")) return;

  if (existsSync(".env.local")) process.loadEnvFile(".env.local");
  const { createDb } = await import("../src/db/client");
  const { restaurants, dishes } = await import("../src/db/schema");
  const { sql } = await import("drizzle-orm");
  const { db, pool } = createDb();
  try {
    await db.transaction(async (tx) => {
      await tx.insert(restaurants).values(rs.map((r) => ({
        id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, description: r.description,
        lat: r.lat, lng: r.lng, rating: r.rating, openHours: r.open_hours, isOpen: r.is_open, priceBand: r.price_band,
      }))).onConflictDoUpdate({
        target: restaurants.id,
        set: {
          name: sql`excluded.name`, city: sql`excluded.city`, cuisine: sql`excluded.cuisine`,
          description: sql`excluded.description`, lat: sql`excluded.lat`, lng: sql`excluded.lng`,
          rating: sql`excluded.rating`, openHours: sql`excluded.open_hours`, isOpen: sql`excluded.is_open`,
          priceBand: sql`excluded.price_band`,
        },
      });
      for (let i = 0; i < ds.length; i += 500) {
        await tx.insert(dishes).values(ds.slice(i, i + 500).map((d) => ({
          id: d.id, restaurantId: d.restaurant_id, name: d.name, vegType: d.veg_type, jainFriendly: d.jain_friendly,
          spiceLevel: d.spice_level, allergens: d.allergens, price: d.price, prepMinutes: d.prep_minutes, rating: d.rating,
        }))).onConflictDoUpdate({
          target: dishes.id,
          set: {
            restaurantId: sql`excluded.restaurant_id`, name: sql`excluded.name`, vegType: sql`excluded.veg_type`,
            jainFriendly: sql`excluded.jain_friendly`, spiceLevel: sql`excluded.spice_level`,
            allergens: sql`excluded.allergens`, price: sql`excluded.price`,
            prepMinutes: sql`excluded.prep_minutes`, rating: sql`excluded.rating`,
          },
        });
      }
    });
    console.log("seeded");
  } finally {
    await pool.end();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
