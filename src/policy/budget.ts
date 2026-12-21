export const MAX_ORDER_TOTAL_INR = 2000;

export type BudgetResult =
  | { ok: true }
  | { ok: false; reason: "invalid_amount" }
  | { ok: false; reason: "over_order_limit" | "over_user_budget"; limit: number };

/** The 2000 rupee hard limit always wins; a tighter user budget applies on top. */
export function checkBudget(total: number, userBudget?: number): BudgetResult {
  if (!Number.isFinite(total) || total < 0) return { ok: false, reason: "invalid_amount" };
  if (total > MAX_ORDER_TOTAL_INR) {
    return { ok: false, reason: "over_order_limit", limit: MAX_ORDER_TOTAL_INR };
  }
  if (userBudget !== undefined && total > userBudget) {
    return { ok: false, reason: "over_user_budget", limit: userBudget };
  }
  return { ok: true };
}
