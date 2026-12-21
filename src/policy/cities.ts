export const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"] as const;
export type City = (typeof CITIES)[number];
export const DEFAULT_CITY: City = "Bengaluru";

const ALIASES: Record<string, City> = {
  bangalore: "Bengaluru", bengaluru: "Bengaluru", blr: "Bengaluru",
  mumbai: "Mumbai", bombay: "Mumbai",
  delhi: "Delhi", "new delhi": "Delhi", "ncr": "Delhi",
  hyderabad: "Hyderabad", hyd: "Hyderabad",
  chennai: "Chennai", madras: "Chennai",
  pune: "Pune", poona: "Pune",
};

export function normaliseCity(input: string): City | null {
  return ALIASES[input.trim().toLowerCase().replace(/\s+/g, " ")] ?? null;
}
