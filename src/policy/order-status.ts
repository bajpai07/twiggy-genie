export const ORDER_STATUSES = [
  "PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED",
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export type StepSeconds = { placed: number; accepted: number; preparing: number; out_for_delivery: number };

/** Fast by default: ~3.25 min total; the cancel window (PLACED + ACCEPTED) is 75 s. */
export const DEFAULT_STEP_SECONDS: StepSeconds = { placed: 30, accepted: 45, preparing: 60, out_for_delivery: 60 };

const FLOW = [
  ["PLACED", "placed"],
  ["ACCEPTED", "accepted"],
  ["PREPARING", "preparing"],
  ["OUT_FOR_DELIVERY", "out_for_delivery"],
] as const;

const positive = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;

/** Reads STATUS_STEPS (JSON, seconds) and SIM_SPEED (divisor). Bad values fall back to defaults. */
export function parseStatusConfig(env: { STATUS_STEPS?: string; SIM_SPEED?: string }): StepSeconds {
  const steps = { ...DEFAULT_STEP_SECONDS };
  if (env.STATUS_STEPS) {
    try {
      const raw: unknown = JSON.parse(env.STATUS_STEPS);
      if (raw && typeof raw === "object") {
        for (const k of Object.keys(steps) as (keyof StepSeconds)[]) {
          const v = (raw as Record<string, unknown>)[k];
          if (positive(v)) steps[k] = v;
        }
      }
    } catch {
      /* keep defaults */
    }
  }
  const speed = Number(env.SIM_SPEED);
  if (env.SIM_SPEED && positive(speed)) {
    for (const k of Object.keys(steps) as (keyof StepSeconds)[]) steps[k] = steps[k] / speed;
  }
  return steps;
}

export type StatusResult = {
  status: OrderStatus;
  nextStatus: OrderStatus | null;
  nextStatusAt: Date | null;
};

/** Pure function of time: there is no background worker (ADR-002). */
export function deriveStatus(input: {
  placedAt: Date;
  cancelledAt: Date | null;
  now: Date;
  steps: StepSeconds;
}): StatusResult {
  if (input.cancelledAt) return { status: "CANCELLED", nextStatus: null, nextStatusAt: null };
  const elapsed = (input.now.getTime() - input.placedAt.getTime()) / 1000;
  let boundary = 0;
  for (let i = 0; i < FLOW.length; i++) {
    const [status, key] = FLOW[i]!;
    boundary += input.steps[key];
    if (elapsed < boundary) {
      const next = i + 1 < FLOW.length ? FLOW[i + 1]![0] : "DELIVERED";
      return {
        status,
        nextStatus: next,
        nextStatusAt: new Date(input.placedAt.getTime() + boundary * 1000),
      };
    }
  }
  return { status: "DELIVERED", nextStatus: null, nextStatusAt: null };
}

/** Cancellation is allowed only before PREPARING. */
export function canCancel(status: OrderStatus): boolean {
  return status === "PLACED" || status === "ACCEPTED";
}
