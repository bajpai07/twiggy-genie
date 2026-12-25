/**
 * REST adapters. Each function is: authenticate -> parse input with the service's zod schema -> call ONE
 * service -> shape the response. No business rules live here. Next route files just forward to these,
 * which is also what lets the tests call them directly with an injected context.
 */
import { createHash } from "node:crypto";
import { ServiceError } from "../policy/errors";
import { createEvalUser, loginInput, login, profilePatchInput, publicProfile, signup, signupInput, updateProfile } from "../services/auth";
import { addToCart, addToCartInput, viewCart } from "../services/cart";
import { getMenu, menuInput, searchInput, searchRestaurants } from "../services/catalog";
import type { Ctx } from "../services/context";
import { cancelOrder, listOrders, orderIdInput, placeOrder, placeOrderInput, previewOrder, trackOrder } from "../services/orders";
import { LOGIN_LIMIT_PER_HOUR, assertNotRateLimited, clientKey, hitRateLimit } from "../services/rate-limit";
import { handle, json, parseInput, readJson, readJsonLenient, requireUser } from "./http";

type Params = { id: string };

const NUMBER_PARAMS = ["max_price", "min_rating", "max_eta_minutes", "limit", "dishes_per_restaurant"];
const BOOLEAN_PARAMS = ["veg", "open_only", "include_unsafe"];

/** Query strings are text: convert to numbers/booleans and let zod reject anything that does not fit. */
function searchParamsToObject(url: URL): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of url.searchParams) {
    if (NUMBER_PARAMS.includes(k)) out[k] = v.trim() === "" ? undefined : Number(v);
    else if (BOOLEAN_PARAMS.includes(k)) out[k] = v === "true" ? true : v === "false" ? false : v;
    else out[k] = v;
  }
  return out;
}

export const rest = {
  signup: (req: Request, ctx: Ctx) =>
    handle(async () => {
      const { user, token } = await signup(ctx, parseInput(signupInput, await readJson(req)));
      return json({ token, profile: publicProfile(user) }, 201);
    }),

  login: (req: Request, ctx: Ctx) =>
    handle(async () => {
      const input = parseInput(loginInput, await readJson(req));
      // Modest brute-force brake: per client IP AND email, so one attacker cannot hammer one account, and others are not locked out with it.
      // Only FAILED attempts count; a successful login never uses any of the allowance (but a blocked client cannot log in either).
      const key = `login:${clientKey(req)}:${createHash("sha256").update(input.email.toLowerCase()).digest("hex").slice(0, 16)}`;
      await assertNotRateLimited(ctx, key, LOGIN_LIMIT_PER_HOUR);
      const { user, token } = await login(ctx, input).catch(async (e: unknown) => {
        if (e instanceof ServiceError && e.code === "UNAUTHORIZED") await hitRateLimit(ctx, key, Number.MAX_SAFE_INTEGER);
        throw e;
      });
      return json({ token, profile: publicProfile(user) });
    }),

  /** Never 400: odd input is normalised and reported as warnings (ADR-008). */
  evalToken: (req: Request, ctx: Ctx) =>
    handle(async () => {
      await hitRateLimit(ctx, `eval_token:${clientKey(req)}`);
      const { user, token, warnings } = await createEvalUser(ctx, await readJsonLenient(req));
      return json({ token, profile: publicProfile(user), warnings });
    }),

  me: (req: Request, ctx: Ctx) =>
    handle(async () => json({ profile: publicProfile(await requireUser(req, ctx)) })),

  /** Edits the caller's own profile. The body can only hold profile fields; any open confirmation is voided. */
  mePatch: (req: Request, ctx: Ctx) =>
    handle(async () => {
      const user = await requireUser(req, ctx);
      return json({ profile: publicProfile(await updateProfile(ctx, user, parseInput(profilePatchInput, await readJson(req)))) });
    }),

  meOrders: (req: Request, ctx: Ctx) =>
    handle(async () => {
      const user = await requireUser(req, ctx);
      const limit = Number(new URL(req.url).searchParams.get("limit") ?? 20);
      return json(await listOrders(ctx, user, Number.isFinite(limit) ? limit : 20));
    }),

  search: (req: Request, ctx: Ctx) =>
    handle(async () => {
      const user = await requireUser(req, ctx);
      return json(await searchRestaurants(ctx, user, parseInput(searchInput, searchParamsToObject(new URL(req.url)))));
    }),

  menu: (req: Request, ctx: Ctx, params?: Params) =>
    handle(async () => {
      const user = await requireUser(req, ctx);
      const include_unsafe = new URL(req.url).searchParams.get("include_unsafe") === "true";
      return json(await getMenu(ctx, user, parseInput(menuInput, { restaurant_id: params?.id, include_unsafe })));
    }),

  cartGet: (req: Request, ctx: Ctx) =>
    handle(async () => json(await viewCart(ctx, await requireUser(req, ctx)))),

  cartAdd: (req: Request, ctx: Ctx) =>
    handle(async () => {
      const user = await requireUser(req, ctx);
      return json(await addToCart(ctx, user, parseInput(addToCartInput, await readJson(req))));
    }),

  /** The body is deliberately ignored: nothing the client sends can change the address or total. */
  preview: (req: Request, ctx: Ctx) =>
    handle(async () => json(await previewOrder(ctx, await requireUser(req, ctx)))),

  place: (req: Request, ctx: Ctx) =>
    handle(async () => {
      const user = await requireUser(req, ctx);
      const order = await placeOrder(ctx, user, parseInput(placeOrderInput, await readJson(req)));
      return json(order, order.idempotent_replay ? 200 : 201);
    }),

  orderGet: (req: Request, ctx: Ctx, params?: Params) =>
    handle(async () => {
      const user = await requireUser(req, ctx);
      return json(await trackOrder(ctx, user, parseInput(orderIdInput, { order_id: params?.id })));
    }),

  orderCancel: (req: Request, ctx: Ctx, params?: Params) =>
    handle(async () => {
      const user = await requireUser(req, ctx);
      return json(await cancelOrder(ctx, user, parseInput(orderIdInput, { order_id: params?.id })));
    }),
};
