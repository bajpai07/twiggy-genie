/** Structured error codes shared by services, REST and MCP adapters. */
export const ERROR_CODES = [
  "INVALID_INPUT",
  "UNAUTHORIZED",
  "NOT_FOUND",
  "ALLERGEN_CONFLICT",
  "DIET_CONFLICT",
  "RESTAURANT_CLOSED",
  "RESTAURANT_NOT_IN_CITY",
  "EMAIL_TAKEN",
  "CART_RESTAURANT_MISMATCH",
  "EMPTY_CART",
  "CONFIRMATION_EXPIRED",
  "CONFIRMATION_INVALID",
  "HIGH_VALUE_ACK_REQUIRED",
  "CANNOT_CANCEL",
  "IDEMPOTENCY_KEY_MISMATCH",
  "RATE_LIMITED",
  "INTERNAL_ERROR",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export class ServiceError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "ServiceError";
  }
  toJSON() {
    return { code: this.code, message: this.message, details: this.details };
  }
}
