import { getCtx } from "../services/runtime";
import type { Ctx } from "../services/context";
import { handle } from "./http";

type Fn = (req: Request, ctx: Ctx, params?: { id: string }) => Promise<Response>;

/** Binds an adapter to the production context. getCtx() runs inside handle(), so a missing DATABASE_URL is a clean 500. */
export const route = (fn: Fn) => (req: Request) => handle(async () => fn(req, getCtx()));

export const routeWithId = (fn: Fn) => (req: Request, c: { params: Promise<{ id: string }> }) =>
  handle(async () => fn(req, getCtx(), await c.params));
