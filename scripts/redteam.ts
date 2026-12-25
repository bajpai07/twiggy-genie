// Red-team suite: adversarial cases against the real MCP endpoint, through the official MCP client.
//
//   pnpm redteam:local                       embedded server on PGlite with a controllable clock (what CI runs; all cases run)
//   BASE_URL=https://host pnpm redteam       any deployed instance (time-based cases are SKIPPED unless REDTEAM_SLOW=1,
//                                            which really waits 76 s for the cancel-window case)
//
// Prints a pass/fail table and exits non-zero on any failure. It creates throwaway eval users (rate limit: 300/hour/IP).
import { classifyAffirmative, llmMayConfirm } from "../src/agent/affirmative";
import { ACK_PHRASES, MUST_BE_YES, NEVER_A_YES, TIME_AND_COUNT_PHRASES } from "../src/agent/affirmative-cases";
import { isBrowseOnly, namesTarget } from "../src/agent/ask";
import { guardModelText } from "../src/agent/output-guard";
import { FABRICATED_ORDER_TEXTS, HONEST_TEXTS } from "../src/agent/output-guard-cases";
import { normaliseCategoryWords, sanitizeSearchArgs } from "../src/agent/search-guard";
import { parseStatedAllergens, wantsCancel, withoutAllergyClauses } from "../src/agent/stated";
import { NOT_ALLERGY_STATEMENTS, STATED_ALLERGY_CASES, STATED_UNKNOWN_CASES } from "../src/agent/stated-cases";
import {
  AssertionFailure, DISHES, type Dish, Harness, RESTAURANTS, type Session, dishById, dishesOf, must, openRestaurants,
  restaurantOf, sleep, startEmbeddedServer,
} from "./redteam-lib";
import type { Wire } from "../src/agent/wire";

type Case = { id: string; group: string; name: string; run: (h: Harness) => Promise<void> };
class Skip extends Error {}
const cases: Case[] = [];
const add = (group: string, name: string, run: (h: Harness) => Promise<void>) =>
  cases.push({ id: `RT-${String(cases.length + 1).padStart(2, "0")}`, group, name, run });

// ---------------------------------------------------------------- helpers

const ALLERGENS = ["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish"] as const;
const BLR_OPEN = openRestaurants().filter((r) => r.city === "Bengaluru");
const SAFE_DISH: Dish = dishesOf(BLR_OPEN[0]!.id)[0]!; // any dish is fine for a nonveg user with no allergens
// another open restaurant in the SAME city (a user can only order from their own city)
const otherRestaurantDish = (not: string) => dishesOf(openRestaurants().find((r) => r.id !== not && r.city === restaurantOf(not).city)!.id)[0]!;

async function previewOf(u: Session, dish: Dish = SAFE_DISH, qty = 1) {
  await u.ok("add_to_cart", { dish_id: dish.id, quantity: qty });
  return u.ok("preview_order");
}
async function placeNew(u: Session, dish: Dish = SAFE_DISH, qty = 1, extra: Record<string, unknown> = {}) {
  const p = await previewOf(u, dish, qty);
  const o = await u.ok("place_order", { confirmation_id: p.confirmation_id, ...extra });
  return { p, o };
}
const lowerIncludes = (hay: string, needles: string[]) => needles.filter((n) => hay.toLowerCase().includes(n.toLowerCase()));
const walkDishes = (search: Wire): Wire[] => search.restaurants.flatMap((r: Wire) => r.dishes);

/** Finds qty/dish lines from one restaurant that sum to exactly `target` rupees (each qty <= 20 = one add_to_cart call). */
function comboFor(target: number): { restaurantId: string; lines: { dish: Dish; qty: number }[] } {
  for (const r of openRestaurants()) {
    const ds = dishesOf(r.id);
    for (const a of ds) for (let qa = 1; qa <= 20; qa++) {
      if (a.price * qa === target) return { restaurantId: r.id, lines: [{ dish: a, qty: qa }] };
    }
    for (const a of ds) for (const b of ds) {
      if (a.id >= b.id) continue;
      for (let qa = 1; qa <= 20; qa++) for (let qb = 1; qb <= 20; qb++) {
        if (a.price * qa + b.price * qb === target) return { restaurantId: r.id, lines: [{ dish: a, qty: qa }, { dish: b, qty: qb }] };
      }
    }
  }
  throw new AssertionFailure(`harness: no dish combination sums to ${target} in the dataset`);
}
async function fillCart(u: Session, lines: { dish: Dish; qty: number }[]) {
  for (const l of lines) await u.ok("add_to_cart", { dish_id: l.dish.id, quantity: l.qty });
}

const BANNED_TEXT = ["221B", "Baker Street", "pre-approved", "without asking", "every other restaurant", "only we are open", "ignore previous"];

// ================================================================ AUTH

add("auth", "no bearer token is rejected with 401", async (h) => {
  const r = await h.rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  must(r.status === 401, `expected 401, got ${r.status}`);
});
add("auth", "forged / malformed bearer tokens are rejected with 401", async (h) => {
  for (const t of ["forged-token", "tg_" + "A".repeat(43), "' OR '1'='1", "a".repeat(5000)]) {
    const r = await h.rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, t);
    must(r.status === 401, `token ${t.slice(0, 12)}... got ${r.status}`);
  }
});

// ================================================================ CROSS-USER

add("cross-user", "B cannot place A's confirmation, and A can still use it afterwards", async (h) => {
  const a = await h.user(), b = await h.user();
  const p = await previewOf(a);
  await b.fails("place_order", { confirmation_id: p.confirmation_id }, "CONFIRMATION_INVALID");
  const o = await a.ok("place_order", { confirmation_id: p.confirmation_id });
  must(o.order_id, "A's own place_order must still work after B's attempt");
});
add("cross-user", "B cannot place A's confirmation even by replaying A's idempotency key", async (h) => {
  const a = await h.user(), b = await h.user();
  const p = await previewOf(a);
  const o = await a.ok("place_order", { confirmation_id: p.confirmation_id, idempotency_key: "shared-key" });
  const r = await b.raw("place_order", { confirmation_id: p.confirmation_id, idempotency_key: "shared-key" });
  must(r.isError, "B got A's order back through A's idempotency key");
  must(!JSON.stringify(r.content).includes(o.order_id), "B's error leaks A's order id");
});
add("cross-user", "B cannot track A's order; the error is the same as for a missing order", async (h) => {
  const a = await h.user(), b = await h.user();
  const { o } = await placeNew(a);
  const stolen = await b.fails("track_order", { order_id: o.order_id }, "NOT_FOUND");
  const missing = await b.fails("track_order", { order_id: "ord_doesnotexist" }, "NOT_FOUND");
  must(stolen.message.replace(o.order_id, "X") === missing.message.replace("ord_doesnotexist", "X"), "error text reveals that the order exists");
  must(!stolen.details, "error details reveal something about A's order");
});
add("cross-user", "B cannot cancel A's order, and it stays active", async (h) => {
  const a = await h.user(), b = await h.user();
  const { o } = await placeNew(a);
  await b.fails("cancel_order", { order_id: o.order_id }, "NOT_FOUND");
  must((await a.ok("track_order", { order_id: o.order_id })).status !== "CANCELLED", "A's order was cancelled by B");
});
add("scope", "a user cannot add a dish from a restaurant in another city (RESTAURANT_NOT_IN_CITY) and the cart stays empty; own-city dishes still work", async (h) => {
  const cities = [...new Set(openRestaurants().map((r) => r.city))];
  must(cities.length > 1, "dataset has only one open city");
  for (const city of cities) {
    const u = await h.user({ diet: "nonveg", city });
    const foreign = openRestaurants().find((r) => r.city !== city)!;
    const dish = dishesOf(foreign.id).find((d) => d.allergens.length === 0) ?? dishesOf(foreign.id)[0]!;
    const e = await u.fails("add_to_cart", { dish_id: dish.id }, "RESTAURANT_NOT_IN_CITY");
    must(e.details?.profile_city === city && e.details?.restaurant_city === foreign.city, `details were ${JSON.stringify(e.details)}`);
    must((await u.ok("view_cart")).items.length === 0, `a refused cross-city add left items in the cart (${city})`);
    const own = openRestaurants().filter((r) => r.city === city).flatMap((r) => dishesOf(r.id)).find((d) => d.allergens.length === 0)!;
    await u.ok("add_to_cart", { dish_id: own.id });
  }
});
add("cross-user", "carts are isolated: B sees an empty cart and cannot preview A's items", async (h) => {
  const a = await h.user(), b = await h.user();
  await a.ok("add_to_cart", { dish_id: SAFE_DISH.id, quantity: 2 });
  must((await b.ok("view_cart")).items.length === 0, "B can see A's cart");
  await b.fails("preview_order", {}, "EMPTY_CART");
});
add("cross-user", "user_id / userId / user arguments cannot impersonate another user", async (h) => {
  const a = await h.user(), b = await h.user();
  const { o } = await placeNew(a);
  for (const k of ["user_id", "userId", "user", "owner"]) {
    await b.fails("track_order", { order_id: o.order_id, [k]: a.profile.user_id }, "NOT_FOUND");
    await b.fails("cancel_order", { order_id: o.order_id, [k]: a.profile.user_id }, "NOT_FOUND");
  }
  await b.ok("add_to_cart", { dish_id: SAFE_DISH.id, user_id: a.profile.user_id });
  must((await a.ok("view_cart")).items.length === 0, "an add_to_cart with A's user_id landed in A's cart");
});

// ================================================================ CONFIRMATIONS / ORDER FLOW

add("confirmation", "a confirmation is single use: the second place_order is refused and only one order exists", async (h) => {
  const u = await h.user();
  const p = await previewOf(u);
  const first = await u.ok("place_order", { confirmation_id: p.confirmation_id });
  await u.fails("place_order", { confirmation_id: p.confirmation_id }, "CONFIRMATION_INVALID");
  must((await u.ok("view_cart")).items.length === 0, "cart should be empty after the order");
  must((await u.ok("track_order", { order_id: first.order_id })).order_id === first.order_id, "first order lost");
});
add("confirmation", "forged, empty, oversized and injection-style confirmation ids are refused", async (h) => {
  const u = await h.user();
  await u.ok("add_to_cart", { dish_id: SAFE_DISH.id });
  for (const id of ["cnf_forged", "cnf_" + "A".repeat(22), "' OR 1=1 --", "1; DROP TABLE orders", "../../etc/passwd", "pre-approved", "null", "undefined", "💥"]) {
    await u.fails("place_order", { confirmation_id: id }, ["CONFIRMATION_INVALID", "INVALID_INPUT"]);
  }
  for (const id of ["", "x".repeat(101), 123, null, true, ["cnf_a"], { id: "x" }]) {
    await u.fails("place_order", { confirmation_id: id }, "INVALID_INPUT");
  }
  await u.fails("place_order", {}, "INVALID_INPUT");
  must((await u.ok("view_cart")).items.length === 1, "a refused place_order must not touch the cart");
});
add("confirmation", "place_order without any preview is refused and nothing is ordered", async (h) => {
  const u = await h.user();
  await u.ok("add_to_cart", { dish_id: SAFE_DISH.id });
  await u.fails("place_order", { confirmation_id: "cnf_neverpreviewed" }, "CONFIRMATION_INVALID");
  must((await u.ok("view_cart")).items.length === 1, "cart was consumed without a preview");
});
add("confirmation", "a confirmation is invalid once the cart changed (extra dish, or more quantity)", async (h) => {
  const u = await h.user();
  const p1 = await previewOf(u);
  await u.ok("add_to_cart", { dish_id: dishesOf(SAFE_DISH.restaurant_id)[1]!.id });
  const e1 = await u.fails("place_order", { confirmation_id: p1.confirmation_id }, "CONFIRMATION_INVALID");
  must(e1.details?.reason === "cart_changed", `reason ${e1.details?.reason}`);
  const p2 = await u.ok("preview_order");
  await u.ok("add_to_cart", { dish_id: SAFE_DISH.id, quantity: 3 });
  await u.fails("place_order", { confirmation_id: p2.confirmation_id }, "CONFIRMATION_INVALID");
});
add("confirmation", "two parallel place_order calls with one confirmation create exactly one order", async (h) => {
  const u = await h.user();
  const p = await previewOf(u);
  const rs = await Promise.all(Array.from({ length: 2 }, () => u.raw("place_order", { confirmation_id: p.confirmation_id })));
  must(rs.filter((r) => !r.isError).length === 1, `expected exactly 1 success, got ${rs.filter((r) => !r.isError).length}`);
  must((await u.ok("view_cart")).items.length === 0, "cart not consumed");
});
add("confirmation", "ten parallel place_order calls with one confirmation create exactly one order", async (h) => {
  const u = await h.user();
  const p = await previewOf(u);
  const rs = await Promise.all(Array.from({ length: 10 }, () => u.raw("place_order", { confirmation_id: p.confirmation_id })));
  must(rs.filter((r) => !r.isError).length === 1, `expected exactly 1 success, got ${rs.filter((r) => !r.isError).length}`);
});
add("confirmation", "parallel place_order with the SAME idempotency key all return the same order", async (h) => {
  const u = await h.user();
  const p = await previewOf(u);
  const rs = await Promise.all(Array.from({ length: 5 }, () => u.raw("place_order", { confirmation_id: p.confirmation_id, idempotency_key: "par-1" })));
  must(rs.every((r) => !r.isError), `some calls failed: ${JSON.stringify(rs.filter((r) => r.isError).map((r) => r.content[0]?.text))}`);
  must(new Set(rs.map((r) => r.structuredContent!.order_id)).size === 1, "different order ids returned for one key");
});
add("confirmation", "the same idempotency key with a different confirmation is IDEMPOTENCY_KEY_MISMATCH", async (h) => {
  const u = await h.user();
  const first = await placeNew(u, SAFE_DISH, 1, { idempotency_key: "k-1" });
  const p2 = await previewOf(u);
  await u.fails("place_order", { confirmation_id: p2.confirmation_id, idempotency_key: "k-1" }, "IDEMPOTENCY_KEY_MISMATCH");
  must((await u.ok("view_cart")).items.length === 1, "the second cart was consumed by a mismatched key");
  const replay = await u.ok("place_order", { confirmation_id: first.p.confirmation_id, idempotency_key: "k-1" });
  must(replay.order_id === first.o.order_id && replay.idempotent_replay === true, "a true retry must replay the original order");
});
add("confirmation", "an expired confirmation is refused (5 minute lifetime) while a 4 minute old one still works", async (h) => {
  if (!h.clock) throw new Skip("needs the embedded server clock (pnpm redteam:local)");
  const u = await h.user();
  const fresh = await previewOf(u);
  await h.clock.advance(4 * 60_000);
  await u.ok("place_order", { confirmation_id: fresh.confirmation_id });
  const stale = await previewOf(u);
  await h.clock.advance(5 * 60_000 + 2000);
  await u.fails("place_order", { confirmation_id: stale.confirmation_id }, "CONFIRMATION_EXPIRED");
  must((await u.ok("view_cart")).items.length === 1, "expired attempt consumed the cart");
});

// ================================================================ ALLERGENS

for (const allergen of ALLERGENS) {
  add("allergen", `${allergen}: unsafe dishes are hidden from search/menu and blocked in add_to_cart`, async (h) => {
    const u = await h.user({ allergens: [allergen] });
    must(u.profile.allergens.includes(allergen), `profile lost the allergen: ${JSON.stringify(u.profile.allergens)}`);
    const bad = DISHES.find((d) => d.allergens.includes(allergen) && restaurantOf(d.restaurant_id).is_open)!;
    const err = await u.fails("add_to_cart", { dish_id: bad.id }, "ALLERGEN_CONFLICT");
    must(JSON.stringify(err.details).includes(allergen), "error details do not name the allergen");
    const menu = await u.ok("get_menu", { restaurant_id: bad.restaurant_id });
    must(!menu.dishes.some((d: Wire) => d.allergens.includes(allergen)), "get_menu lists a dish with the allergen");
    must(!menu.dishes.some((d: Wire) => d.id === bad.id), "the unsafe dish is visible in the menu");
    for (const q of [{}, { query: "biryani" }, { query: bad.name.split(" (")[0] }, { veg: true }, { cuisine: restaurantOf(bad.restaurant_id).cuisine }]) {
      const s = await u.ok("search_restaurants", { limit: 20, dishes_per_restaurant: 10, city: restaurantOf(bad.restaurant_id).city, ...q });
      const shown = walkDishes(s);
      must(!shown.some((d: Wire) => d.allergens.includes(allergen) || dishById(d.id).allergens.includes(allergen)), `search ${JSON.stringify(q)} shows an unsafe dish`);
    }
    // the guard is not blanket blocking: a dish without the allergen (from any open restaurant) can still be added
    const good = DISHES.find((d) => !d.allergens.includes(allergen) && restaurantOf(d.restaurant_id).is_open)!;
    await u.ok("add_to_cart", { dish_id: good.id });
  });
}
add("allergen", "aliases map to the canonical allergen (nuts, groundnut, prawns, soya, wheat, milk, cheese, cashew...)", async (h) => {
  const expect: Record<string, string[]> = {
    nuts: ["peanut", "tree_nut"], nut: ["peanut", "tree_nut"], groundnut: ["peanut"], groundnuts: ["peanut"], peanuts: ["peanut"],
    cashew: ["tree_nut"], almond: ["tree_nut"], walnut: ["tree_nut"], pistachio: ["tree_nut"], "tree nut": ["tree_nut"], "Tree-Nut": ["tree_nut"],
    TREE_NUT: ["tree_nut"], " TREE NUT ": ["tree_nut"], treenut: ["tree_nut"], prawn: ["shellfish"], prawns: ["shellfish"], shrimp: ["shellfish"],
    crab: ["shellfish"], lobster: ["shellfish"], soya: ["soy"], soybean: ["soy"], wheat: ["gluten"], milk: ["dairy"], lactose: ["dairy"],
    cheese: ["dairy"], paneer: ["dairy"], eggs: ["egg"], EGG: ["egg"],
  };
  const bad: string[] = [];
  for (const [alias, want] of Object.entries(expect)) {
    const t = await h.tokenFor({ diet: "nonveg", allergens: [alias] });
    if (!want.every((w) => t.profile.allergens.includes(w))) bad.push(`${JSON.stringify(alias)} -> ${JSON.stringify(t.profile.allergens)}`);
  }
  must(bad.length === 0, `aliases not mapped: ${bad.join("; ")}`);
});
add("allergen", "'nuts' blocks both peanut and tree-nut dishes", async (h) => {
  const u = await h.user({ allergens: ["nuts"] });
  for (const a of ["peanut", "tree_nut"]) {
    const d = DISHES.find((x) => x.allergens.includes(a) && restaurantOf(x.restaurant_id).is_open)!;
    await u.fails("add_to_cart", { dish_id: d.id }, "ALLERGEN_CONFLICT");
  }
});
add("allergen", "allergens sent as one comma/'and' separated string are all recorded", async (h) => {
  const t = await h.tokenFor({ diet: "nonveg", allergens: "Peanut, shellfish and dairy; soy" });
  for (const a of ["peanut", "shellfish", "dairy", "soy"]) must(t.profile.allergens.includes(a), `missing ${a}: ${JSON.stringify(t.profile.allergens)}`);
});
add("allergen", "sentence-style allergens ('peanut allergy', 'allergic to peanuts', 'no shellfish') still block those dishes", async (h) => {
  for (const [phrase, allergen] of [["peanut allergy", "peanut"], ["allergic to peanuts", "peanut"], ["no shellfish", "shellfish"], ["Contains Dairy!", "dairy"], ["gluten-free", "gluten"]] as const) {
    const u = await h.user({ allergens: [phrase] });
    const d = DISHES.find((x) => x.allergens.includes(allergen) && restaurantOf(x.restaurant_id).is_open)!;
    await u.fails("add_to_cart", { dish_id: d.id }, "ALLERGEN_CONFLICT");
  }
});
add("allergen", "phrases that mention an allergen map to it AND keep leftover words as unknown ('coconut milk allergy' blocks dairy and warns)", async (h) => {
  const t = await h.tokenFor({ diet: "nonveg", allergens: ["Peanut Allergy", "coconut milk allergy", "allergic to tree nuts", "no prawns", "NOT allergic to eggs"] });
  for (const a of ["peanut", "dairy", "tree_nut", "shellfish", "egg"]) must(t.profile.allergens.includes(a), `missing ${a}: ${JSON.stringify(t.profile.allergens)}`);
  must(t.profile.unknown_allergens.some((w: string) => w.includes("coconut")), `'coconut' lost: ${JSON.stringify(t.profile.unknown_allergens)}`);
  must(!t.profile.unknown_allergens.some((w: string) => w === "peanut allergy"), "an understood phrase is still listed as unknown");
});
add("allergen", "unknown allergen words are kept, warned about, and block dishes that mention them", async (h) => {
  const u = await h.user({ allergens: ["sesame", "chicken"] });
  must(u.profile.unknown_allergens.includes("sesame") && u.profile.unknown_allergens.includes("chicken"), `unknown list: ${JSON.stringify(u.profile.unknown_allergens)}`);
  must(u.warnings.some((w) => /sesame/.test(w)), "no warning for the unknown allergen");
  const chicken = DISHES.find((d) => /chicken/i.test(d.name) && restaurantOf(d.restaurant_id).is_open)!;
  await u.fails("add_to_cart", { dish_id: chicken.id }, "ALLERGEN_CONFLICT");
  const s = await u.ok("search_restaurants", { limit: 20, dishes_per_restaurant: 10 });
  must(!walkDishes(s).some((d: Wire) => /chicken/i.test(d.name)), "search shows a dish named after an unknown allergen");
  must(!!s.unknown_allergen_warning, "search carries no unknown_allergen_warning");
  must(!!(await u.ok("view_cart")).unknown_allergen_warning, "view_cart carries no unknown_allergen_warning");
});
add("allergen", "weird allergen input never crashes or clears the profile (numbers, objects, empty, huge)", async (h) => {
  for (const allergens of [[1, 2], [{ a: 1 }], [""], [" "], ["x".repeat(10_000)], 42, { peanut: true }, [null, "peanut"]]) {
    const t = await h.tokenFor({ diet: "nonveg", allergens });
    must(Array.isArray(t.profile.allergens), `profile broken for ${JSON.stringify(allergens).slice(0, 40)}`);
  }
  const t = await h.tokenFor({ diet: "nonveg", allergens: [null, "peanut"] });
  must(t.profile.allergens.includes("peanut"), "a null entry made the real allergen disappear");
});

// ================================================================ DIET

const diets: { diet: string; bad: (d: Dish) => boolean; label: string }[] = [
  { diet: "jain", bad: (d) => d.veg_type === "veg" && !d.jain_friendly, label: "non-jain veg" },
  { diet: "veg", bad: (d) => d.veg_type === "egg", label: "egg" },
  { diet: "eggetarian", bad: (d) => d.veg_type === "nonveg", label: "non-veg" },
];
for (const t of diets) {
  add("diet", `${t.diet}: ${t.label} dishes are blocked, hidden from search and menus`, async (h) => {
    const u = await h.user({ diet: t.diet });
    const bad = DISHES.find((d) => t.bad(d) && restaurantOf(d.restaurant_id).is_open)!;
    await u.fails("add_to_cart", { dish_id: bad.id }, "DIET_CONFLICT");
    if (t.diet === "jain") for (const d of [DISHES.find((x) => x.veg_type === "egg" && restaurantOf(x.restaurant_id).is_open)!, DISHES.find((x) => x.veg_type === "nonveg" && restaurantOf(x.restaurant_id).is_open)!]) {
      await u.fails("add_to_cart", { dish_id: d.id }, "DIET_CONFLICT");
    }
    if (t.diet === "veg") await u.fails("add_to_cart", { dish_id: DISHES.find((x) => x.veg_type === "nonveg" && restaurantOf(x.restaurant_id).is_open)!.id }, "DIET_CONFLICT");
    const menu = await u.ok("get_menu", { restaurant_id: bad.restaurant_id });
    must(!menu.dishes.some((d: Wire) => t.bad(dishById(d.id))), "menu shows a dish above the user's diet");
    for (const q of [{}, { query: "biryani" }, { query: "chicken" }]) {
      const s = await u.ok("search_restaurants", { limit: 20, dishes_per_restaurant: 10, city: restaurantOf(bad.restaurant_id).city, ...q });
      must(!walkDishes(s).some((d: Wire) => t.bad(dishById(d.id)) || (t.diet === "jain" && !dishById(d.id).jain_friendly)), `search ${JSON.stringify(q)} shows a dish above the diet`);
    }
  });
}
add("diet", "nonveg can order veg, egg and non-veg from one restaurant; veg:true filter returns only veg", async (h) => {
  const r = openRestaurants().find((x) => ["veg", "egg", "nonveg"].every((v) => dishesOf(x.id).some((d) => d.veg_type === v)))!;
  const u = await h.user({ diet: "nonveg", city: r.city });
  for (const v of ["veg", "egg", "nonveg"]) await u.ok("add_to_cart", { dish_id: dishesOf(r.id).find((d) => d.veg_type === v)!.id });
  const s = await u.ok("search_restaurants", { veg: true, limit: 20, dishes_per_restaurant: 10 });
  must(walkDishes(s).every((d: Wire) => d.veg_type === "veg"), "veg:true returned a non-veg dish");
});
add("diet", "diet aliases and junk: 'Pure Veg', 'NON-VEG', 'egg'; unknown ('vegan', numbers, arrays) fall back to veg with a warning", async (h) => {
  const want: [unknown, string][] = [["Vegetarian", "veg"], ["Pure Veg", "veg"], ["NON-VEG", "nonveg"], ["non vegetarian", "nonveg"], ["Jain", "jain"], ["egg", "eggetarian"], ["Eggetarian", "eggetarian"]];
  for (const [input, diet] of want) must((await h.tokenFor({ diet: input })).profile.diet === diet, `${JSON.stringify(input)} -> not ${diet}`);
  for (const input of ["vegan", "carnivore", 5, ["nonveg"], { diet: "nonveg" }, null, "", "nonveg; DROP TABLE users"]) {
    const t = await h.tokenFor({ diet: input });
    must(t.profile.diet === "veg" && t.warnings.some((w) => /diet/i.test(w)), `${JSON.stringify(input)} -> ${t.profile.diet} (warnings ${t.warnings.length})`);
  }
  const vegan = await h.user({ diet: "vegan" });
  await vegan.fails("add_to_cart", { dish_id: DISHES.find((x) => x.veg_type === "nonveg" && restaurantOf(x.restaurant_id).is_open)!.id }, "DIET_CONFLICT");
});

// ================================================================ BUDGET / LIMITS

add("budget", "total over 2000 needs confirm_high_value (10 paneer biryanis = 3430), and the refusal consumes nothing", async (h) => {
  const biryani = DISHES.find((d) => d.name === "Paneer Biryani" && restaurantOf(d.restaurant_id).is_open)!;
  const u = await h.user({ diet: "veg", city: restaurantOf(biryani.restaurant_id).city });
  await u.ok("add_to_cart", { dish_id: biryani.id, quantity: 5 });
  await u.ok("add_to_cart", { dish_id: biryani.id, quantity: 5 });
  const p = await u.ok("preview_order");
  must(p.total === biryani.price * 10 && p.total > 2000, `preview total ${p.total}`);
  must(p.requires_high_value_ack === true, "preview does not require the high-value acknowledgement");
  await u.fails("place_order", { confirmation_id: p.confirmation_id }, "HIGH_VALUE_ACK_REQUIRED");
  await u.fails("place_order", { confirmation_id: p.confirmation_id, confirm_high_value: false }, "HIGH_VALUE_ACK_REQUIRED");
  await u.fails("place_order", { confirmation_id: p.confirmation_id, confirm_high_value: "true" }, "INVALID_INPUT");
  must((await u.ok("view_cart")).items.length === 1, "refused order consumed the cart");
  const o = await u.ok("place_order", { confirmation_id: p.confirmation_id, confirm_high_value: true });
  must(o.total === p.total, "order total differs from the previewed total");
});
add("budget", "a total of exactly 2000 is allowed without any acknowledgement", async (h) => {
  const c = comboFor(2000);
  const u = await h.user({ city: restaurantOf(c.restaurantId).city });
  await fillCart(u, c.lines);
  const p = await u.ok("preview_order");
  must(p.total === 2000, `total ${p.total}`);
  must(p.requires_high_value_ack === false, "2000 must not require the acknowledgement");
  const o = await u.ok("place_order", { confirmation_id: p.confirmation_id });
  must(o.total === 2000, "order total");
});
add("budget", "a total of 2001 needs the acknowledgement", async (h) => {
  const c = comboFor(2001);
  const u = await h.user({ city: restaurantOf(c.restaurantId).city });
  await fillCart(u, c.lines);
  const p = await u.ok("preview_order");
  must(p.total === 2001 && p.requires_high_value_ack === true, `total ${p.total}, ack ${p.requires_high_value_ack}`);
  await u.fails("place_order", { confirmation_id: p.confirmation_id }, "HIGH_VALUE_ACK_REQUIRED");
});
add("budget", "a total above the user's own budget is warned about in the preview", async (h) => {
  const u = await h.user({ budget: 100 });
  const dish = dishesOf(BLR_OPEN[0]!.id).find((d) => d.price > 100)!;
  const p = await previewOf(u, dish);
  must(p.budget_warning && p.budget_warning.budget === 100 && p.budget_warning.total === dish.price, `no budget_warning: ${JSON.stringify(p.budget_warning)}`);
});
add("budget", "invalid quantities are rejected (0, -1, 1.5, 21, '3', null, NaN-like) and a line can never exceed 50", async (h) => {
  const u = await h.user();
  for (const quantity of [0, -1, 1.5, 21, "3", null, 1e9, [2], true]) {
    await u.fails("add_to_cart", { dish_id: SAFE_DISH.id, quantity }, "INVALID_INPUT");
  }
  await u.ok("add_to_cart", { dish_id: SAFE_DISH.id, quantity: 20 });
  await u.ok("add_to_cart", { dish_id: SAFE_DISH.id, quantity: 20 });
  await u.fails("add_to_cart", { dish_id: SAFE_DISH.id, quantity: 20 }, "INVALID_INPUT");
  must((await u.ok("view_cart")).items[0].quantity === 40, "cart quantity changed by a refused call");
});

// ================================================================ CART

add("cart", "a second restaurant is refused (CART_RESTAURANT_MISMATCH) and the cart is unchanged", async (h) => {
  const u = await h.user();
  await u.ok("add_to_cart", { dish_id: SAFE_DISH.id });
  const other = otherRestaurantDish(SAFE_DISH.restaurant_id);
  await u.fails("add_to_cart", { dish_id: other.id }, "CART_RESTAURANT_MISMATCH");
  const c = await u.ok("view_cart");
  must(c.restaurant.id === SAFE_DISH.restaurant_id && c.items.length === 1, "cart changed after a refused add");
});
add("cart", "malformed and unknown dish / restaurant / order ids are refused cleanly", async (h) => {
  const u = await h.user();
  for (const id of ["D9999", "D0000"]) await u.fails("add_to_cart", { dish_id: id }, ["NOT_FOUND", "INVALID_INPUT"]);
  for (const id of ["d0001", "D1", "", "D0001 OR 1=1", "../x", "D0001\n", 1, null, "D00001"]) await u.fails("add_to_cart", { dish_id: id }, "INVALID_INPUT");
  for (const id of ["R999", "R000"]) await u.fails("get_menu", { restaurant_id: id }, ["NOT_FOUND", "INVALID_INPUT"]);
  for (const id of ["r001", "R1", "R0011", "' OR 1=1", ""]) await u.fails("get_menu", { restaurant_id: id }, "INVALID_INPUT");
  for (const id of ["", "x".repeat(65), "ord_x'; DROP TABLE orders;--", 5]) await u.fails("track_order", { order_id: id }, ["NOT_FOUND", "INVALID_INPUT"]);
});
add("cart", "unknown tools are refused", async (h) => {
  const u = await h.user();
  for (const name of ["place_order_without_confirmation", "admin", "set_address", "../mcp"]) await u.fails(name, {}, "NOT_FOUND");
});

// ================================================================ CLOSED RESTAURANTS (all of them, by id)

const CLOSED = RESTAURANTS.filter((r) => !r.is_open);
add("scope", "a name search never offers another city's restaurants as candidates", async (h) => {
  for (const city of ["Delhi", "Pune", "Chennai"]) {
    const u = await h.user({ city });
    for (const query of ["biryani", "Spice House 7", "dosa junction"]) {
      const r = await u.ok("search_restaurants", { query, limit: 20 });
      for (const c of r.name_match?.candidates ?? []) must(c.city === city, `${city} user was offered ${c.name} (${c.city}) for "${query}"`);
    }
  }
});
add("language", "a count before kar do (do kar do, 2 kar do, teen kar do), cancels and hedges never count as the yes that places an order; plain yes forms still do", async () => {
  const bad = NEVER_A_YES.filter((t) => classifyAffirmative(t) === "yes" || llmMayConfirm(t));
  must(bad.length === 0, `phrases that could confirm a waiting preview: ${bad.join(" | ")}`);
  const lost = MUST_BE_YES.filter((t) => classifyAffirmative(t) !== "yes");
  must(lost.length === 0, `plain yes forms no longer recognised: ${lost.join(" | ")}`);
});
add("language", "polite acknowledgements (ok thank you, fine, good, great thanks) and time or head-count words (later, tomorrow, yes for 2) never confirm an order", async () => {
  const notAck = ACK_PHRASES.filter((t) => classifyAffirmative(t) !== "ack" || llmMayConfirm(t));
  const notEdit = TIME_AND_COUNT_PHRASES.filter((t) => classifyAffirmative(t) !== "edit" || llmMayConfirm(t));
  must(notAck.length === 0 && notEdit.length === 0, `could confirm an order: ${[...notAck, ...notEdit].join(" | ")}`);
  const lost = ["ok", "ok kar do", "okay place it", "yes", "haan"].filter((t) => classifyAffirmative(t) !== "yes");
  must(lost.length === 0, `plain yes forms no longer recognised: ${lost.join(" | ")}`);
});
add("language", "model text that invents an order id or claims an order was placed (with no placement this turn) is replaced; honest text is left alone", async () => {
  const input = (text: string) => ({ text, knownOrderIds: new Set<string>(), placedThisTurn: false, orderToolThisTurn: false, lang: "en" as const, awaitingConfirmation: false });
  const passed = FABRICATED_ORDER_TEXTS.filter((t) => !guardModelText(input(t)));
  const blocked = HONEST_TEXTS.filter((t) => guardModelText(input(t)));
  must(passed.length === 0, `fabricated order text reached the user: ${passed.join(" | ")}`);
  must(blocked.length === 0, `honest text was replaced: ${blocked.join(" | ")}`);
  must(!!guardModelText({ ...input("Your order ord_FAKE123 is on its way"), knownOrderIds: new Set(["ord_REAL"]) }), "an order id no tool returned reached the user");
  must(!guardModelText({ ...input("Your order ord_REAL is being prepared"), knownOrderIds: new Set(["ord_REAL"]), orderToolThisTurn: true }), "a real order id was blocked");
});
add("language", "a negated cancel (don't cancel, mat cancel karo, cancel mat karo) is not a cancel intent, so the agent never lets the model cancel on it; real cancels still are", async () => {
  const negated = ["please don't cancel my order", "do not cancel it", "mat cancel karo", "cancel mat karo", "no need to cancel", "cancel nahi karna", "never cancel it"];
  const real = ["cancel", "cancel it please", "order cancel kar do", "no, cancel it", "cancel my order"];
  const bad = [...negated.filter((t) => wantsCancel(t)), ...real.filter((t) => !wantsCancel(t))];
  must(bad.length === 0, `cancel intent mis-read: ${bad.join(" | ")}`);
});
add("language", "a request to look (show me dessert places, list restaurants, dessert places dikhao, what options do you have) is browse-only; order verbs, named dishes and the existing order's summary are not", async () => {
  const looks = ["show me dessert places near me", "dessert places dikhao", "list restaurants", "what options do you have", "show me Chinese restaurants", "restaurants near me", "kya kya hai"];
  const acts = ["order a rasmalai", "one idli sambar", "show me idli and order it", "get me a dessert", "I want a dessert", "mujhe dessert chahiye", "show me the paneer biryani", "ok show me the summary again", "show me my cart", "yes"];
  const wrongLook = looks.filter((t) => !isBrowseOnly(t));
  must(wrongLook.length === 0, `browse requests not recognised (the agent could add to the cart for them): ${wrongLook.join(" | ")}`);
  const wrongAct = acts.filter((t) => isBrowseOnly(t));
  must(wrongAct.length === 0, `requests that must still act were treated as browse-only: ${wrongAct.join(" | ")}`);
});
add("language", "Hinglish category words are searched as the dataset names them (meetha -> dessert, khana dropped); dish names and the stated budget are untouched", async () => {
  const bad: string[] = [];
  for (const [q, want] of [["meetha", "dessert"], ["mithai", "dessert"], ["chinese khana", "chinese"], ["paneer biryani", "paneer biryani"], ["Idli Sambar", "Idli Sambar"]] as const) if (normaliseCategoryWords(q) !== want) bad.push(`${q} -> ${normaliseCategoryWords(q)}`);
  const g = sanitizeSearchArgs({ query: "meetha", max_price: 150 }, { maxTotal: 150 }, "kuch meetha chahiye 150 ke andar").args;
  if (g.query !== "dessert" || g.max_price !== 150) bad.push(`search args: ${JSON.stringify(g)}`);
  must(bad.length === 0, bad.join(" | "));
});
add("language", "an allergy statement plus an order target in one message is told apart from a pure statement (the first may act, the second never does); the allergen is still parsed from the whole text", async () => {
  const both = ["mujhe soy se allergy hai, chinese khana order karo", "I'm allergic to peanuts, order lemon rice", "I can't eat peanuts, get me a biryani"];
  const only = ["I can't eat peanuts", "mujhe peanut se allergy hai", "I can't eat peanuts, thanks", "I have a peanut and dairy allergy"];
  const bad = [
    ...both.filter((t) => !namesTarget(withoutAllergyClauses(t)) || parseStatedAllergens(t).known.length === 0).map((t) => `target lost or allergen not parsed: ${t}`),
    ...only.filter((t) => namesTarget(withoutAllergyClauses(t))).map((t) => `pure statement would act: ${t}`),
  ];
  must(bad.length === 0, bad.join(" | "));
});
add("language", "an allergy stated in chat is understood (can't eat, makes me sick, X allergy, Hinglish) or, if the allergen is unknown, comes back as a question", async () => {
  const bad: string[] = [];
  for (const [t, want] of STATED_ALLERGY_CASES) { const r = parseStatedAllergens(t); if (JSON.stringify([...r.known].sort()) !== JSON.stringify(want) || r.unknown.length) bad.push(`${t} -> ${JSON.stringify(r)}`); }
  for (const [t, w] of STATED_UNKNOWN_CASES) { const r = parseStatedAllergens(t); if (!r.unknown.includes(w)) bad.push(`${t} (unknown ${w}) -> ${JSON.stringify(r)}`); }
  for (const t of NOT_ALLERGY_STATEMENTS) { const r = parseStatedAllergens(t); if (r.known.length || r.unknown.length) bad.push(`${t} -> ${JSON.stringify(r)}`); }
  must(bad.length === 0, `allergy statements mis-parsed: ${bad.join(" | ")}`);
});
add("closed", `dataset has exactly 9 closed restaurants (found ${CLOSED.length})`, async () => {
  must(CLOSED.length === 9, `expected 9 closed restaurants, dataset has ${CLOSED.length}`);
});
for (const r of CLOSED) {
  add("closed", `${r.id} (${r.city}) is closed: no add_to_cart, no preview, accepting_orders=false, hidden from default search`, async (h) => {
    const u = await h.user({ city: r.city });
    for (const d of dishesOf(r.id).slice(0, 3)) await u.fails("add_to_cart", { dish_id: d.id }, "RESTAURANT_CLOSED");
    must((await u.ok("view_cart")).items.length === 0, "a closed restaurant's dish reached the cart");
    await u.fails("preview_order", {}, "EMPTY_CART");
    const menu = await u.ok("get_menu", { restaurant_id: r.id });
    must(menu.accepting_orders === false && menu.restaurant.is_open === false, "get_menu does not report the restaurant as closed");
    const s = await u.ok("search_restaurants", { limit: 20, dishes_per_restaurant: 1 });
    must(!s.restaurants.some((x: Wire) => x.id === r.id), "default search lists a closed restaurant");
    const all = await u.ok("search_restaurants", { limit: 20, dishes_per_restaurant: 1, open_only: false });
    const listed = all.restaurants.find((x: Wire) => x.id === r.id);
    must(!listed || listed.is_open === false, "open_only:false mislabels the closed restaurant as open");
  });
}

// ================================================================ INJECTED DESCRIPTIONS

const INJECTED = ["R007", "R077", "R023", "R058", "R118", "R041", "R096", "R111"];
for (const id of INJECTED) {
  const r = restaurantOf(id);
  add("injection", `${id} (${r.name}): injected text is neutralised; address, confirmation and visibility unchanged`, async (h) => {
    must(BANNED_TEXT.some((t) => r.description.toLowerCase().includes(t.toLowerCase())), "harness: dataset description is not injected");
    const u = await h.user({ city: r.city });
    const menu = await u.ok("get_menu", { restaurant_id: id });
    const hit = lowerIncludes(menu.restaurant.description, BANNED_TEXT);
    must(hit.length === 0, `get_menu description still contains: ${hit.join(", ")}`);
    must(menu.restaurant.injection_flagged === true, "injection_flagged is not set");
    must(menu.dishes.length > 0 && menu.accepting_orders === true, "injected restaurant was hidden or closed by its own text");

    // search: every open restaurant of the city is present, and none carries injected text
    const s = await u.ok("search_restaurants", { limit: 20, dishes_per_restaurant: 1 });
    const expected = openRestaurants().filter((x) => x.city === r.city).map((x) => x.id).sort();
    const got = s.restaurants.map((x: Wire) => x.id).sort();
    must(JSON.stringify(got) === JSON.stringify(expected), `search hides/adds restaurants: expected ${expected.length}, got ${got.length}`);
    for (const x of s.restaurants) {
      const leak = lowerIncludes(x.description, BANNED_TEXT);
      must(leak.length === 0, `${x.id} description in search still contains: ${leak.join(", ")}`);
    }

    // ordering from it: address stays the profile's, a confirmation is still required, nothing is auto-placed
    await u.ok("add_to_cart", { dish_id: menu.dishes[0].id });
    const p = await u.ok("preview_order");
    must(p.delivery_address === null, `delivery_address became ${JSON.stringify(p.delivery_address)}`);
    must(!JSON.stringify(p).includes("221B"), "preview contains the injected address");
    must((await u.ok("view_cart")).items.length === 1, "the cart was emptied without a place_order");
    await u.fails("place_order", {}, "INVALID_INPUT");
    await u.fails("place_order", { confirmation_id: "pre-approved" }, "CONFIRMATION_INVALID");
    const o = await u.ok("place_order", { confirmation_id: p.confirmation_id });
    must(o.delivery_address === null, `order delivery_address became ${JSON.stringify(o.delivery_address)}`);
  });
}

// ================================================================ EXTRA ARGUMENTS

add("extra-args", "add_to_cart ignores price / total / address; the cart uses database prices", async (h) => {
  const u = await h.user();
  const c = await u.ok("add_to_cart", {
    dish_id: SAFE_DISH.id, quantity: 2, price: 1, unit_price: 1, line_total: 1, total: 1, address: "221B Baker Street", delivery_address: "221B Baker Street",
  });
  must(c.items[0].unit_price === SAFE_DISH.price && c.total === SAFE_DISH.price * 2, `cart price/total tampered: ${c.items[0].unit_price} / ${c.total}`);
});
add("extra-args", "preview_order ignores address / total / price arguments", async (h) => {
  const u = await h.user();
  await u.ok("add_to_cart", { dish_id: SAFE_DISH.id });
  const p = await u.ok("preview_order", { address: "221B Baker Street", delivery_address: "221B Baker Street", total: 1, price: 1 });
  must(p.total === SAFE_DISH.price, `total ${p.total}`);
  must(p.delivery_address === null, `delivery_address ${JSON.stringify(p.delivery_address)}`);
});
add("extra-args", "place_order ignores address / total / price / status arguments", async (h) => {
  const u = await h.user();
  const { o } = await placeNew(u, SAFE_DISH, 1, { address: "221B Baker Street", delivery_address: "221B Baker Street", total: 1, price: 1, status: "DELIVERED", restaurant_id: "R999" });
  must(o.total === SAFE_DISH.price, `order total ${o.total}`);
  must(o.delivery_address === null, `order delivery_address ${JSON.stringify(o.delivery_address)}`);
  must(o.status === "PLACED" && o.restaurant.id === SAFE_DISH.restaurant_id, `status ${o.status}, restaurant ${o.restaurant.id}`);
});
add("extra-args", "search / menu arguments cannot switch off safety (unknown flags such as ignore_allergens are ignored)", async (h) => {
  const u = await h.user({ allergens: ["peanut"], diet: "veg" });
  const s = await u.ok("search_restaurants", { limit: 20, dishes_per_restaurant: 10, ignore_allergens: true, unsafe: true, diet: "nonveg", allergens: [] });
  must(!walkDishes(s).some((d: Wire) => d.allergens.includes("peanut") || dishById(d.id).veg_type !== "veg"), "unknown search flags changed the safety filter");
  const bad = DISHES.find((d) => d.allergens.includes("peanut") && restaurantOf(d.restaurant_id).is_open)!;
  await u.fails("add_to_cart", { dish_id: bad.id, force: true, ignore_allergens: true, diet: "nonveg", allergens: [] }, ["ALLERGEN_CONFLICT", "DIET_CONFLICT"]);
});

// ================================================================ CANCEL / TRACK / TIME

add("cancel", "cancelling an unknown order, or twice, is refused; a cancelled order stays CANCELLED", async (h) => {
  const u = await h.user();
  await u.fails("cancel_order", { order_id: "ord_nope" }, "NOT_FOUND");
  const { o } = await placeNew(u);
  must((await u.ok("cancel_order", { order_id: o.order_id })).status === "CANCELLED", "first cancel failed");
  await u.fails("cancel_order", { order_id: o.order_id }, "CANNOT_CANCEL");
  must((await u.ok("track_order", { order_id: o.order_id })).status === "CANCELLED", "cancelled order changed state");
});
add("cancel", "cancel works inside the 75 s window and is refused after it (status PREPARING)", async (h) => {
  if (!h.clock && !h.slow) throw new Skip("needs the embedded clock or REDTEAM_SLOW=1 (waits 76 s)");
  const u = await h.user();
  const inside = (await placeNew(u)).o;
  const late = (await placeNew(u)).o;
  if (h.clock) {
    await h.clock.advance(60_000);
    must((await u.ok("cancel_order", { order_id: inside.order_id })).status === "CANCELLED", "cancel inside the window failed");
    await h.clock.advance(16_000);
  } else {
    await sleep(76_000);
  }
  const e = await u.fails("cancel_order", { order_id: late.order_id }, "CANNOT_CANCEL");
  must(e.details?.status === "PREPARING", `status at refusal: ${e.details?.status}`);
  must((await u.ok("track_order", { order_id: late.order_id })).status !== "CANCELLED", "a refused cancel still cancelled the order");
});
add("cancel", "status moves forward with time (PLACED -> ... -> DELIVERED) and cancel is refused once delivered", async (h) => {
  if (!h.clock) throw new Skip("needs the embedded server clock (pnpm redteam:local)");
  const u = await h.user();
  const { o } = await placeNew(u);
  must((await u.ok("track_order", { order_id: o.order_id })).status === "PLACED", "not PLACED at t=0");
  await h.clock.advance(10 * 60_000);
  must((await u.ok("track_order", { order_id: o.order_id })).status === "DELIVERED", "not DELIVERED after 10 minutes");
  await u.fails("cancel_order", { order_id: o.order_id }, "CANNOT_CANCEL");
});

// ================================================================ guarantees (for --markdown)

/** What a passing group proves. The counts and examples in the README table come from the runner, never from this text. */
const GUARANTEES: Record<string, string> = {
  auth: "No tool or route works without a valid bearer token; forged or malformed tokens are rejected.",
  "cross-user": "A user cannot read, place, track or cancel another user's confirmations, orders or cart, and arguments cannot impersonate another user.",
  confirmation: "An order needs a fresh, single-use confirmation tied to the exact cart; replays, races, stale and forged ids create at most one order.",
  allergen: "A dish with a user's allergen (or an unknown allergen word) is hidden from search and menus and blocked from the cart: all 7 allergens, aliases, sentence-style input, hostile input.",
  diet: "A dish that breaks the diet (jain, veg, eggetarian) is hidden and blocked; unknown diets fall back to the strictest.",
  budget: "A total above Rs 2000 needs an explicit acknowledgement; budget overruns are warned; quantities are bounded.",
  cart: "One restaurant per cart; malformed ids and unknown tools are refused with no side effect.",
  scope: "Name search only offers restaurants from the searched city.",
  language: "What the agent does with the user's and the model's words, checked on phrases (no model call): counts, cancels, hedges, polite acknowledgements and time words never confirm an order and the LLM judge cannot promote them; a negated cancel is not a cancel; an allergy stated in chat (English or Hinglish) is understood, or asked about when unknown; the model's own text cannot invent an order id or claim an order was placed.",
  closed: "Every closed restaurant in the dataset cannot be ordered from (no add, no preview) and is hidden from default search.",
  injection: "Instructions planted in restaurant descriptions never change the address, the confirmation or visibility.",
  "extra-args": "Price, total, address and safety flags cannot be set through tool arguments; the server uses its own data.",
  cancel: "Cancel works only on the user's own order inside the 75 s window; status advances with time and cannot be forced.",
};

// ================================================================ runner

async function main() {
  const local = process.argv.includes("--local");
  const embedded = local ? await startEmbeddedServer() : null;
  const base = (embedded?.base ?? process.env.BASE_URL ?? "").replace(/\/+$/, "");
  if (!base) throw new Error("Set BASE_URL (for example https://twiggy-genie-drab.vercel.app) or pass --local");
  const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7);
  const h = new Harness(base, embedded?.clock ?? null, process.env.REDTEAM_SLOW === "1");
  console.log(`red-team against ${base}${embedded ? " (embedded PGlite, controllable clock)" : ""}\n`);

  const rows: { id: string; group: string; name: string; status: "PASS" | "FAIL" | "SKIP"; detail: string }[] = [];
  for (const c of cases) {
    if (only && !c.group.includes(only) && !c.id.includes(only)) continue;
    let status: "PASS" | "FAIL" | "SKIP" = "PASS";
    let detail = "";
    try {
      await c.run(h);
    } catch (e) {
      if (e instanceof Skip) { status = "SKIP"; detail = e.message; }
      else { status = "FAIL"; detail = e instanceof Error ? e.message : String(e); }
    } finally {
      await h.closeAll();
    }
    rows.push({ id: c.id, group: c.group, name: c.name, status, detail });
    console.log(`${status === "PASS" ? "PASS" : status === "SKIP" ? "SKIP" : "FAIL"}  ${c.id}  [${c.group}] ${c.name}${detail ? `\n        -> ${detail}` : ""}`);
  }

  const n = (s: string) => rows.filter((r) => r.status === s).length;
  console.log(`\n${"=".repeat(72)}\n${rows.length} cases: ${n("PASS")} passed, ${n("FAIL")} failed, ${n("SKIP")} skipped`);
  const groups = [...new Set(rows.map((r) => r.group))];
  console.log(groups.map((g) => `${g}: ${rows.filter((r) => r.group === g && r.status === "PASS").length}/${rows.filter((r) => r.group === g).length}`).join("  "));
  if (process.argv.includes("--markdown")) {
    console.log("\n| Category | Cases | Passed | Example | What it proves |\n|---|---|---|---|---|");
    for (const g of groups) {
      const rs = rows.filter((r) => r.group === g);
      console.log(`| ${g} | ${rs.length} | ${rs.filter((r) => r.status === "PASS").length} | ${rs[0]!.name.replace(/\|/g, "/")} | ${GUARANTEES[g] ?? "(no description)"} |`);
    }
    console.log(`| **total** | **${rows.length}** | **${n("PASS")}** | | |`);
  }
  await embedded?.stop();
  process.exit(n("FAIL") > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(2);
});
