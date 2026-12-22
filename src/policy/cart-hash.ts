import { createHash } from "node:crypto";

export type CartLine = { dishId: string; quantity: number; unitPrice: number };

/**
 * Fingerprint of a cart. A confirmation is bound to this hash, so any change to the dishes,
 * quantities, prices or restaurant after preview invalidates the confirmation.
 */
export function cartHash(restaurantId: string, lines: readonly CartLine[]): string {
  const canon = [...lines]
    .sort((a, b) => a.dishId.localeCompare(b.dishId))
    .map((l) => [l.dishId, l.quantity, l.unitPrice]);
  return createHash("sha256").update(JSON.stringify([restaurantId, canon])).digest("hex");
}

/**
 * Fingerprint of a place_order request: confirmation id + the cart hash that confirmation was bound to.
 * Stored with an idempotency key: same key + same fingerprint = replay; same key + different fingerprint = mismatch.
 */
export function requestFingerprint(confirmationId: string, cartHashValue: string): string {
  return createHash("sha256").update(JSON.stringify([confirmationId, cartHashValue])).digest("hex");
}
