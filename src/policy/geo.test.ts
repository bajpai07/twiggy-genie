import { describe, expect, it } from "vitest";
import { centroid, etaBreakdown, haversineKm, travelMinutes } from "./geo";

describe("geo / ETA", () => {
  it("haversine is 0 for the same point and ~111 km per degree of latitude", () => {
    expect(haversineKm({ lat: 12.9, lng: 77.6 }, { lat: 12.9, lng: 77.6 })).toBe(0);
    expect(haversineKm({ lat: 0, lng: 0 }, { lat: 1, lng: 0 })).toBeCloseTo(111.19, 1);
  });

  it("travel minutes = ceil(km * 3)", () => {
    expect(travelMinutes(0)).toBe(0);
    expect(travelMinutes(0.1)).toBe(1);
    expect(travelMinutes(2)).toBe(6);
    expect(travelMinutes(2.01)).toBe(7);
  });

  it("centroid is the mean lat/lng", () => {
    expect(centroid([{ lat: 10, lng: 20 }, { lat: 20, lng: 40 }])).toEqual({ lat: 15, lng: 30 });
  });

  it("centroid of nothing is an error, not NaN", () => {
    expect(() => centroid([])).toThrow();
  });

  it("every ETA exposes {prep, travel, total}", () => {
    expect(etaBreakdown(15, 7)).toEqual({ prep: 15, travel: 7, total: 22 });
  });

  it("cart ETA uses the MAX prep time of its items", () => {
    expect(etaBreakdown([10, 25, 18], 5)).toEqual({ prep: 25, travel: 5, total: 30 });
  });
});
