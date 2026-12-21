import { createDb } from "../db/client";
import type { Ctx } from "./context";

// One pool per server instance (reused across warm invocations on Vercel).
const g = globalThis as unknown as { __tgCtx?: Ctx };

/** Production context used by REST and MCP adapters. */
export function getCtx(): Ctx {
  if (!g.__tgCtx) g.__tgCtx = { db: createDb().db, now: () => new Date() };
  return g.__tgCtx;
}
