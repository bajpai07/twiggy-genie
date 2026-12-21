import { createDb } from "../db/client";
import { parseStatusConfig } from "../policy/order-status";
import type { Ctx } from "./context";

// One pool per server instance (reused across warm invocations on Vercel).
const g = globalThis as unknown as { __tgCtx?: Ctx };

/** Production context used by REST and MCP adapters. */
export function getCtx(): Ctx {
  if (!g.__tgCtx) g.__tgCtx = { db: createDb().db, now: () => new Date(), steps: parseStatusConfig({ STATUS_STEPS: process.env.STATUS_STEPS, SIM_SPEED: process.env.SIM_SPEED }) };
  return g.__tgCtx;
}
