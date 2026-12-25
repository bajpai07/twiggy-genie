import { ZodError } from "zod";
import { type ErrorCode, ServiceError } from "../policy/errors";

/** HTTP status per structured error code (exhaustive: adding a code without a status fails typecheck). */
export const HTTP_STATUS: Record<ErrorCode, number> = {
  INVALID_INPUT: 400,
  UNAUTHORIZED: 401,
  NOT_FOUND: 404,
  ALLERGEN_CONFLICT: 409,
  DIET_CONFLICT: 409,
  RESTAURANT_CLOSED: 409,
  RESTAURANT_NOT_IN_CITY: 409,
  EMAIL_TAKEN: 409,
  CART_RESTAURANT_MISMATCH: 409,
  EMPTY_CART: 409,
  CONFIRMATION_INVALID: 409,
  HIGH_VALUE_ACK_REQUIRED: 409,
  CANNOT_CANCEL: 409,
  IDEMPOTENCY_KEY_MISMATCH: 409,
  CONFIRMATION_EXPIRED: 410,
  RATE_LIMITED: 429,
  INTERNAL_ERROR: 500,
};

export type ErrorPayload = { code: ErrorCode; message: string; details?: Record<string, unknown> };

/** Turns anything thrown into the one error shape every adapter returns. Unknown errors never leak details. */
export function toErrorPayload(e: unknown): ErrorPayload {
  if (e instanceof ServiceError) return { code: e.code, message: e.message, ...(e.details ? { details: e.details } : {}) };
  if (e instanceof ZodError) {
    return {
      code: "INVALID_INPUT",
      message: e.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; "),
      details: { issues: e.issues.map((i) => ({ path: i.path.join("."), message: i.message })) },
    };
  }
  console.error("unexpected error", e);
  return { code: "INTERNAL_ERROR", message: "Internal error" };
}
