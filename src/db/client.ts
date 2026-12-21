import { Pool, neonConfig } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-serverless";
import ws from "ws";
import * as schema from "./schema";

// Pool (WebSocket) rather than neon-http: place_order needs interactive transactions. See ADR-006.
// Use the POOLED connection string (host contains "-pooler").
neonConfig.webSocketConstructor = ws;

export function createDb(connectionString = process.env.DATABASE_URL) {
  if (!connectionString) throw new Error("DATABASE_URL is not set");
  const pool = new Pool({ connectionString });
  return { db: drizzle(pool, { schema }), pool };
}
