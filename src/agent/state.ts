import { createHash } from "node:crypto";
import type { Verdict } from "./affirmative";

/** Order state machine: browsing -> awaiting_confirmation -> placed. Only code moves it, never the model. */
export type Phase = "browsing" | "awaiting_confirmation" | "placed";

export type PreviewState = {
  confirmationId: string;
  cartHash: string;
  total: number;
  expiresAt: string; // ISO
  requiresHighValueAck: boolean;
  /** Turn index in which the summary (with the total) was shown to the user. A yes must come in a LATER turn. */
  shownAtTurn: number;
};

export type CartLineLike = { dish_id: string; quantity: number; unit_price: number };

/** Same cart + same prices => same hash. Anything the user could notice changing changes it. */
export function cartHashOf(restaurantId: string | null | undefined, items: readonly CartLineLike[]): string {
  const lines = [...items].sort((a, b) => a.dish_id.localeCompare(b.dish_id)).map((l) => `${l.dish_id}:${l.quantity}:${l.unit_price}`);
  return createHash("sha256").update(`${restaurantId ?? ""}|${lines.join(",")}`).digest("hex").slice(0, 32);
}

export const HIGH_VALUE_LIMIT_INR = 2000;

export type GateReason =
  | "not_awaiting_confirmation"
  | "no_preview"
  | "wrong_confirmation"
  | "no_explicit_yes"
  | "yes_not_after_total"
  | "cart_changed"
  | "expired";

export type GateResult = { ok: true; confirmHighValue: boolean } | { ok: false; reason: GateReason; message: string };

const MESSAGES: Record<GateReason, string> = {
  not_awaiting_confirmation: "No order summary is waiting for confirmation. Call preview_order first and show it to the user.",
  no_preview: "There is no preview to confirm. Call preview_order first.",
  wrong_confirmation: "That confirmation_id is not the one shown to the user. Use the latest preview.",
  no_explicit_yes: "The user's latest message is not an explicit yes. Do not place the order; answer them, then ask again.",
  yes_not_after_total: "The user's yes must come after the summary and total were shown to them.",
  cart_changed: "The cart changed after the preview. The old confirmation is void: call preview_order again and ask again.",
  expired: "The confirmation expired. Call preview_order again and ask again.",
};

/**
 * The single place that decides whether place_order may run. Used both for the deterministic "yes" path and for
 * any place_order call the model attempts on its own.
 */
export function checkPlaceGate(input: {
  phase: Phase;
  preview: PreviewState | null;
  requestedConfirmationId: string | undefined;
  latestVerdict: Verdict | null;
  turn: number;
  currentCartHash: string | null;
  now: Date;
}): GateResult {
  const fail = (reason: GateReason): GateResult => ({ ok: false, reason, message: MESSAGES[reason] });
  const { preview } = input;
  if (input.phase !== "awaiting_confirmation") return fail(preview ? "not_awaiting_confirmation" : "no_preview");
  if (!preview) return fail("no_preview");
  if (input.requestedConfirmationId !== undefined && input.requestedConfirmationId !== preview.confirmationId) return fail("wrong_confirmation");
  if (input.latestVerdict !== "yes") return fail("no_explicit_yes");
  if (input.turn <= preview.shownAtTurn) return fail("yes_not_after_total");
  if (input.currentCartHash !== preview.cartHash) return fail("cart_changed");
  if (new Date(preview.expiresAt).getTime() <= input.now.getTime()) return fail("expired");
  return { ok: true, confirmHighValue: preview.total > HIGH_VALUE_LIMIT_INR || preview.requiresHighValueAck };
}
