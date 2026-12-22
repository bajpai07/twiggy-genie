import type { Diet } from "../policy/diet";

/** What /api/me returns. The agent never invents profile facts: diet, allergens, address and budget all come from here. */
export type Profile = {
  user_id: string;
  city: string;
  diet: Diet;
  allergens: string[];
  unknown_allergens: string[];
  default_budget: number | null;
  address: string | null;
};

/** Dish facts the agent has seen in tool results (search / menu), used by the verifier and the swap picker. */
export type DishFact = {
  id: string;
  restaurant_id: string;
  name: string;
  price: number;
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  rating: number;
  eta?: { prep: number; travel: number; total: number };
};

export type PastOrder = {
  order_id: string;
  restaurant: { id: string; name: string };
  items: { dish_id: string; name: string; quantity: number; unit_price: number }[];
  total: number;
  placed_at: string;
  cancelled: boolean;
};
