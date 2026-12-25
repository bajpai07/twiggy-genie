import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { apiTokens, confirmations, users } from "../db/schema";
import { normaliseAllergens } from "../policy/allergens";
import { normaliseCity } from "../policy/cities";
import { normaliseDiet } from "../policy/diet";
import { ServiceError } from "../policy/errors";
import { MAX_BUDGET, normaliseProfileInput } from "../policy/profile";
import type { Ctx, User } from "./context";
import { generateToken, hashPassword, hashToken, verifyPassword } from "./tokens";

export const signupInput = z.object({
  email: z.string().email().max(200),
  password: z.string().min(8).max(200),
  city: z.string().min(1).max(100),
  diet: z.string().min(1).max(100),
  allergens: z.array(z.string().max(100)).max(30).default([]),
  address: z.string().max(300).optional(),
  address_lat: z.number().min(-90).max(90).optional(),
  address_lng: z.number().min(-180).max(180).optional(),
  default_budget: z.number().int().positive().max(MAX_BUDGET).optional(),
});
/** PATCH /api/me: every field optional, at least one required. null clears address and budget. Same strict rules as signup. */
export const profilePatchInput = z.object({
  city: z.string().min(1).max(100).optional(),
  diet: z.string().min(1).max(100).optional(),
  allergens: z.array(z.string().max(100)).max(30).optional(),
  address: z.string().max(300).nullable().optional(),
  address_lat: z.number().min(-90).max(90).nullable().optional(),
  address_lng: z.number().min(-180).max(180).nullable().optional(),
  default_budget: z.number().int().positive().max(MAX_BUDGET).nullable().optional(),
}).strict().refine((v) => Object.keys(v).length > 0, { message: "send at least one field to change" });

export const loginInput = z.object({ email: z.string().email().max(200), password: z.string().min(1).max(200) });

export type PublicProfile = {
  user_id: string;
  city: string;
  diet: string;
  allergens: string[];
  unknown_allergens: string[];
  default_budget: number | null;
  address: string | null;
};

export const publicProfile = (u: User): PublicProfile => ({
  user_id: u.id,
  city: u.city,
  diet: u.diet,
  allergens: u.allergens,
  unknown_allergens: u.unknownAllergens,
  default_budget: u.defaultBudget,
  address: u.address,
});

async function issueToken(ctx: Ctx, userId: string, label: string): Promise<string> {
  const token = generateToken();
  await ctx.db.insert(apiTokens).values({ userId, tokenHash: hashToken(token), label });
  return token;
}

const emailTaken = () => new ServiceError("EMAIL_TAKEN", "That email is already registered. Log in instead.", { field: "email" });
const isUniqueViolation = (e: unknown): boolean => {
  const x = e as { code?: string; cause?: { code?: string } } | null;
  return x?.code === "23505" || x?.cause?.code === "23505";
};

/** Strict: the ONLY path allowed to reject odd input (REST maps INVALID_INPUT to 400). */
export async function signup(ctx: Ctx, raw: z.infer<typeof signupInput>) {
  const diet = normaliseDiet(raw.diet);
  if (!diet) throw new ServiceError("INVALID_INPUT", `Unknown diet '${raw.diet}'`, { field: "diet" });
  const city = normaliseCity(raw.city);
  if (!city) throw new ServiceError("INVALID_INPUT", `Unknown city '${raw.city}'`, { field: "city" });
  const al = normaliseAllergens(raw.allergens);
  if (al.needsClarification) {
    throw new ServiceError("INVALID_INPUT", "Unknown allergen(s); ask the user what they mean", {
      field: "allergens",
      unknown: al.unknown,
    });
  }
  const email = raw.email.toLowerCase();
  const existing = await ctx.db.select({ id: users.id }).from(users).where(eq(users.email, email));
  if (existing.length) throw emailTaken();

  // Two signups with the same email at once both pass the check above; the unique index decides, and the loser is EMAIL_TAKEN too (not a 500).
  const [user] = await ctx.db
    .insert(users)
    .values({
      email,
      passwordHash: await hashPassword(raw.password),
      city,
      diet,
      allergens: al.allergens,
      unknownAllergens: [],
      address: raw.address ?? null,
      addressLat: raw.address_lat ?? null,
      addressLng: raw.address_lng ?? null,
      defaultBudget: raw.default_budget ?? null,
    })
    .returning()
    .catch((e: unknown) => { throw isUniqueViolation(e) ? emailTaken() : e; });
  if (!user) throw new Error("user insert failed");
  return { user, token: await issueToken(ctx, user.id, "signup") };
}

/**
 * Edits the caller's own profile (the user comes from the token, never from the body). Any open confirmation is voided: a summary the
 * user saw under the old diet, allergens or address must never be placeable after the change.
 */
export async function updateProfile(ctx: Ctx, user: User, raw: z.infer<typeof profilePatchInput>) {
  const set: Partial<typeof users.$inferInsert> = {};
  if (raw.diet !== undefined) {
    const diet = normaliseDiet(raw.diet);
    if (!diet) throw new ServiceError("INVALID_INPUT", `Unknown diet '${raw.diet}'`, { field: "diet" });
    set.diet = diet;
  }
  if (raw.city !== undefined) {
    const city = normaliseCity(raw.city);
    if (!city) throw new ServiceError("INVALID_INPUT", `Unknown city '${raw.city}'`, { field: "city" });
    set.city = city;
  }
  if (raw.allergens !== undefined) {
    const al = normaliseAllergens(raw.allergens);
    if (al.needsClarification) throw new ServiceError("INVALID_INPUT", "Unknown allergen(s); ask the user what they mean", { field: "allergens", unknown: al.unknown });
    set.allergens = al.allergens;
    set.unknownAllergens = [];
  }
  if (raw.address !== undefined) { set.address = raw.address?.trim() || null; if (!raw.address) { set.addressLat = null; set.addressLng = null; } }
  if (raw.address_lat !== undefined) set.addressLat = raw.address_lat;
  if (raw.address_lng !== undefined) set.addressLng = raw.address_lng;
  if (raw.default_budget !== undefined) set.defaultBudget = raw.default_budget;
  const lat = "addressLat" in set ? set.addressLat : user.addressLat;
  const lng = "addressLng" in set ? set.addressLng : user.addressLng;
  if ((lat == null) !== (lng == null)) throw new ServiceError("INVALID_INPUT", "address_lat and address_lng go together", { field: "address_lat" });

  return ctx.db.transaction(async (tx) => {
    const [updated] = await tx.update(users).set(set).where(eq(users.id, user.id)).returning();
    if (!updated) throw new ServiceError("UNAUTHORIZED", "User no longer exists");
    await tx.update(confirmations).set({ usedAt: ctx.now() }).where(and(eq(confirmations.userId, user.id), isNull(confirmations.usedAt)));
    return updated;
  });
}

// Valid-shaped hash so a missing user costs the same scrypt time as a wrong password.
const DUMMY_HASH = "scrypt$AAAAAAAAAAAAAAAAAAAAAA==$" + "A".repeat(86) + "==";

export async function login(ctx: Ctx, raw: z.infer<typeof loginInput>) {
  const [user] = await ctx.db.select().from(users).where(eq(users.email, raw.email.toLowerCase()));
  const ok = await verifyPassword(raw.password, user?.passwordHash ?? DUMMY_HASH);
  if (!user || !ok) throw new ServiceError("UNAUTHORIZED", "Invalid email or password");
  return { user, token: await issueToken(ctx, user.id, "login") };
}

/**
 * Lenient: NEVER rejects. Creates a fresh user per call (so every eval run starts with an empty cart
 * and no orders) and returns warnings for anything it had to normalise or guess.
 */
export async function createEvalUser(ctx: Ctx, rawInput: unknown) {
  const p = normaliseProfileInput(rawInput);
  const [user] = await ctx.db
    .insert(users)
    .values({
      isEval: true,
      city: p.city,
      diet: p.diet,
      allergens: p.allergens,
      unknownAllergens: p.unknownAllergens,
      defaultBudget: p.budget,
    })
    .returning();
  if (!user) throw new Error("user insert failed");
  return { user, token: await issueToken(ctx, user.id, "eval"), warnings: p.warnings };
}

/** Resolves a bearer token to its user. The user id never comes from tool/REST arguments. */
export async function authenticate(ctx: Ctx, bearer: string | null | undefined): Promise<User> {
  const token = bearer?.trim();
  if (!token || !token.startsWith("tg_")) {
    throw new ServiceError("UNAUTHORIZED", "Missing or malformed bearer token");
  }
  const [row] = await ctx.db
    .select({ user: users, tokenId: apiTokens.id, revokedAt: apiTokens.revokedAt })
    .from(apiTokens)
    .innerJoin(users, eq(users.id, apiTokens.userId))
    .where(eq(apiTokens.tokenHash, hashToken(token)));
  if (!row || row.revokedAt) throw new ServiceError("UNAUTHORIZED", "Invalid or revoked token");
  await ctx.db.update(apiTokens).set({ lastUsedAt: ctx.now() }).where(eq(apiTokens.id, row.tokenId));
  return row.user;
}

export function parseBearer(header: string | null | undefined): string | null {
  const m = /^Bearer\s+(\S+)$/i.exec(header ?? "");
  return m ? m[1]! : null;
}
