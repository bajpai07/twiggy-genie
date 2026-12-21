import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import type * as schema from "../db/schema";

/** Any drizzle Postgres database (Neon pool in production, PGlite in tests). */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

/** Everything a service needs. Injected so tests control the database and the clock. */
export type Ctx = { db: Db; now: () => Date };

export type User = typeof schema.users.$inferSelect;
