import { describe, expect, it } from "vitest";
import { canCancel, deriveStatus, parseStatusConfig, DEFAULT_STEP_SECONDS } from "./order-status";

const t0 = new Date("2026-12-21T10:00:00Z");
const at = (s: number) => new Date(t0.getTime() + s * 1000);
const cfg = { placed: 20, accepted: 20, preparing: 30, out_for_delivery: 30 };

describe("order status (derived, no worker)", () => {
  it("steps through the lifecycle by elapsed time", () => {
    const s = (sec: number) => deriveStatus({ placedAt: t0, cancelledAt: null, now: at(sec), steps: cfg }).status;
    expect(s(0)).toBe("PLACED");
    expect(s(19)).toBe("PLACED");
    expect(s(20)).toBe("ACCEPTED");
    expect(s(40)).toBe("PREPARING");
    expect(s(70)).toBe("OUT_FOR_DELIVERY");
    expect(s(100)).toBe("DELIVERED");
    expect(s(100000)).toBe("DELIVERED");
  });

  it("is CANCELLED once cancelled_at is set, and never moves on", () => {
    const r = deriveStatus({ placedAt: t0, cancelledAt: at(10), now: at(500), steps: cfg });
    expect(r.status).toBe("CANCELLED");
  });

  it("reports when the next status starts", () => {
    const r = deriveStatus({ placedAt: t0, cancelledAt: null, now: at(5), steps: cfg });
    expect(r.nextStatus).toBe("ACCEPTED");
    expect(r.nextStatusAt?.getTime()).toBe(at(20).getTime());
  });

  it("allows cancel only before PREPARING", () => {
    expect(canCancel("PLACED")).toBe(true);
    expect(canCancel("ACCEPTED")).toBe(true);
    expect(canCancel("PREPARING")).toBe(false);
    expect(canCancel("OUT_FOR_DELIVERY")).toBe(false);
    expect(canCancel("DELIVERED")).toBe(false);
    expect(canCancel("CANCELLED")).toBe(false);
  });

  it("defaults are 30/45/60/60 s, so the cancel window (PLACED + ACCEPTED) is 75 s", () => {
    expect(DEFAULT_STEP_SECONDS).toEqual({ placed: 30, accepted: 45, preparing: 60, out_for_delivery: 60 });
    const s = (sec: number) =>
      deriveStatus({ placedAt: t0, cancelledAt: null, now: at(sec), steps: DEFAULT_STEP_SECONDS }).status;
    expect(canCancel(s(74))).toBe(true);
    expect(canCancel(s(75))).toBe(false);
  });

  it("SIM_SPEED divides step durations; STATUS_STEPS overrides them", () => {
    expect(parseStatusConfig({ SIM_SPEED: "2" }).accepted).toBe(DEFAULT_STEP_SECONDS.accepted / 2);
    expect(parseStatusConfig({ STATUS_STEPS: '{"accepted":5}' }).accepted).toBe(5);
    expect(parseStatusConfig({ STATUS_STEPS: '{"accepted":5}' }).preparing).toBe(DEFAULT_STEP_SECONDS.preparing);
  });

  it("falls back to defaults on garbage config instead of throwing", () => {
    expect(parseStatusConfig({ STATUS_STEPS: "not json", SIM_SPEED: "abc" })).toEqual(DEFAULT_STEP_SECONDS);
    expect(parseStatusConfig({ STATUS_STEPS: '{"accepted":-4}', SIM_SPEED: "0" })).toEqual(DEFAULT_STEP_SECONDS);
  });
});
