import {
  boolean, doublePrecision, index, integer, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid,
} from "drizzle-orm/pg-core";

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

// ---------- Catalog (seeded from data/*.json; ids are the dataset's own and must not change) ----------

export const restaurants = pgTable("restaurants", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  city: text("city").notNull(),
  cuisine: text("cuisine").notNull(),
  description: text("description").notNull(), // untrusted text: may contain prompt injections
  lat: doublePrecision("lat").notNull(),
  lng: doublePrecision("lng").notNull(),
  rating: doublePrecision("rating").notNull(),
  openHours: text("open_hours").notNull(),
  isOpen: boolean("is_open").notNull(),
  priceBand: integer("price_band").notNull(),
}, (t) => [index("restaurants_city_idx").on(t.city)]);

export const dishes = pgTable("dishes", {
  id: text("id").primaryKey(),
  restaurantId: text("restaurant_id").notNull().references(() => restaurants.id),
  name: text("name").notNull(),
  vegType: text("veg_type").notNull(), // veg | egg | nonveg
  jainFriendly: boolean("jain_friendly").notNull(),
  spiceLevel: integer("spice_level").notNull(),
  allergens: text("allergens").array().notNull(),
  price: integer("price").notNull(), // integer rupees
  prepMinutes: integer("prep_minutes").notNull(),
  rating: doublePrecision("rating").notNull(),
}, (t) => [index("dishes_restaurant_idx").on(t.restaurantId)]);

// ---------- Users and auth ----------

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").unique(), // null for eval users
  passwordHash: text("password_hash"), // scrypt, null for eval users
  isEval: boolean("is_eval").notNull().default(false),
  // profile
  city: text("city").notNull(),
  address: text("address"),
  addressLat: doublePrecision("address_lat"),
  addressLng: doublePrecision("address_lng"),
  diet: text("diet").notNull(), // jain | veg | eggetarian | nonveg
  allergens: text("allergens").array().notNull().default([]), // canonical allergens only
  // Words we could not map (e.g. "sesame"). Kept so the agent can ask the user, and treated conservatively.
  unknownAllergens: text("unknown_allergens").array().notNull().default([]),
  defaultBudget: integer("default_budget"), // integer rupees
  createdAt: createdAt(),
});

// Only the SHA-256 of a token is stored; the plaintext is shown once at creation.
export const apiTokens = pgTable("api_tokens", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull().unique(),
  label: text("label"),
  createdAt: createdAt(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
}, (t) => [index("api_tokens_user_idx").on(t.userId)]);

// ---------- Cart (exactly one cart per user, single restaurant) ----------

export const carts = pgTable("carts", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().unique().references(() => users.id, { onDelete: "cascade" }),
  restaurantId: text("restaurant_id").references(() => restaurants.id), // null while empty
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const cartItems = pgTable("cart_items", {
  id: uuid("id").primaryKey().defaultRandom(),
  cartId: uuid("cart_id").notNull().references(() => carts.id, { onDelete: "cascade" }),
  dishId: text("dish_id").notNull().references(() => dishes.id),
  quantity: integer("quantity").notNull(),
}, (t) => [uniqueIndex("cart_items_cart_dish_uq").on(t.cartId, t.dishId)]);

// ---------- Confirmations (preview_order -> place_order handshake) ----------

export const confirmations = pgTable("confirmations", {
  id: text("id").primaryKey(), // random, non-guessable (cnf_...)
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  cartHash: text("cart_hash").notNull(),
  totalRupees: integer("total_rupees").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(), // created + 5 min
  usedAt: timestamp("used_at", { withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [index("confirmations_user_idx").on(t.userId)]);

// ---------- Orders (status is derived from placed_at + elapsed time, never stored) ----------

export const orders = pgTable("orders", {
  id: text("id").primaryKey(), // human-friendly random id (ord_...)
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  restaurantId: text("restaurant_id").notNull().references(() => restaurants.id),
  confirmationId: text("confirmation_id").notNull().unique().references(() => confirmations.id),
  idempotencyKey: text("idempotency_key"),
  // sha256(confirmation id + cart hash). Same key + same fingerprint = replay; different = IDEMPOTENCY_KEY_MISMATCH.
  idempotencyFingerprint: text("idempotency_fingerprint"),
  totalRupees: integer("total_rupees").notNull(),
  highValueAck: boolean("high_value_ack").notNull().default(false),
  // ETA snapshot, so tracking never changes if menus or locations change later
  prepMinutes: integer("prep_minutes").notNull(),
  travelMinutes: integer("travel_minutes").notNull(),
  etaMinutes: integer("eta_minutes").notNull(), // = prep + travel
  // Copied from users.address at order time. NEVER from tool arguments or restaurant text.
  deliveryAddress: text("delivery_address"),
  placedAt: timestamp("placed_at", { withTimezone: true }).notNull().defaultNow(),
  cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
}, (t) => [
  index("orders_user_idx").on(t.userId),
  // same user + same key => same order (ADR-003); NULL keys are never equal so they don't collide
  uniqueIndex("orders_user_idem_uq").on(t.userId, t.idempotencyKey),
]);

export const orderItems = pgTable("order_items", {
  id: uuid("id").primaryKey().defaultRandom(),
  orderId: text("order_id").notNull().references(() => orders.id, { onDelete: "cascade" }),
  dishId: text("dish_id").notNull().references(() => dishes.id),
  name: text("name").notNull(), // snapshot at order time
  unitPrice: integer("unit_price").notNull(), // snapshot, integer rupees
  quantity: integer("quantity").notNull(),
}, (t) => [index("order_items_order_idx").on(t.orderId)]);

// ---------- Rate limiting (fixed hourly windows, one row per key and window) ----------

export const rateLimits = pgTable("rate_limits", {
  key: text("key").notNull(), // e.g. "eval_token:<sha256 prefix of client ip>"
  windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
  hits: integer("hits").notNull().default(0),
}, (t) => [primaryKey({ columns: [t.key, t.windowStart] })]);
