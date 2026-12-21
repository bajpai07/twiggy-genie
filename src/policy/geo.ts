export type LatLng = { lat: number; lng: number };
export type Eta = { prep: number; travel: number; total: number };

const R_KM = 6371;
const rad = (d: number) => (d * Math.PI) / 180;

export function haversineKm(a: LatLng, b: LatLng): number {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** ADR-005: travel_minutes = ceil(haversine_km * 3), i.e. an assumed 20 km/h average. */
export function travelMinutes(km: number): number {
  return Math.ceil(km * 3);
}

export function centroid(points: readonly LatLng[]): LatLng {
  if (points.length === 0) throw new Error("centroid of empty set");
  const n = points.length;
  return {
    lat: points.reduce((s, p) => s + p.lat, 0) / n,
    lng: points.reduce((s, p) => s + p.lng, 0) / n,
  };
}

/**
 * ETA = prep + travel. For a single dish pass its prep_minutes; for a cart pass every item's
 * prep_minutes and the MAX is used (kitchen cooks items in parallel).
 */
export function etaBreakdown(prep: number | readonly number[], travel: number): Eta {
  const p = typeof prep === "number" ? prep : Math.max(...prep);
  if (!Number.isFinite(p)) throw new Error("etaBreakdown needs at least one prep time");
  return { prep: p, travel, total: p + travel };
}
