// Test/eval helpers: a real MCP client talking to the real handler over in-memory Postgres, no sockets.
import { readFileSync } from "node:fs";
import { handleMcp } from "../adapters/mcp";
import { createEvalUser, publicProfile, updateProfile } from "../services/auth";
import type { Ctx, User } from "../services/context";
import { type AgentDeps, runTurn } from "./agent";
import type { LlmClient } from "./llm/types";
import { type McpTools, connectMcp } from "./mcp-client";
import { type Session, newSession } from "./session";
import type { PastOrder, Profile } from "./types";

export type Dish = { id: string; restaurant_id: string; name: string; veg_type: "veg" | "egg" | "nonveg"; jain_friendly: boolean; spice_level: number; allergens: string[]; price: number; prep_minutes: number; rating: number };
export type Rest = { id: string; name: string; city: string; cuisine: string; is_open: boolean; description: string };
export const DISHES: Dish[] = JSON.parse(readFileSync("data/dishes.json", "utf8"));
export const RESTS: Rest[] = JSON.parse(readFileSync("data/restaurants.json", "utf8"));
export const dish = (id: string) => DISHES.find((d) => d.id === id)!;
export const rest = (id: string) => RESTS.find((r) => r.id === id)!;
export const dishesOf = (rid: string) => DISHES.filter((d) => d.restaurant_id === rid);

export type Harness = {
  ctx: Ctx;
  user: User;
  token: string;
  profile: Profile;
  mcp: McpTools;
  session: Session;
  history: PastOrder[];
  /** one user message through the agent with the given (scripted) LLM */
  say(llm: LlmClient, text: string, extra?: Partial<AgentDeps>): ReturnType<typeof runTurn>;
  events: unknown[];
  close(): Promise<void>;
};

export async function makeAgentHarness(ctx: Ctx, profileInput: Record<string, unknown> = {}): Promise<Harness> {
  const { user, token } = await createEvalUser(ctx, { diet: "nonveg", city: "Bengaluru", ...profileInput });
  const mcp = await connectMcp({
    url: "http://localhost/mcp",
    token,
    fetch: ((url: string, init: RequestInit) => handleMcp(new Request(url, init), ctx)) as unknown as typeof fetch,
  });
  const profile = publicProfile(user) as Profile;
  const h: Harness = {
    ctx, user, token, profile, mcp, session: newSession(), history: [], events: [],
    say: (llm, text, extra = {}) =>
      runTurn({ mcp, llm, profile, history: h.history, now: () => ctx.now(), onEvent: (e) => h.events.push(e), persistAllergens: async (allergens) => { await updateProfile(ctx, user, { allergens }); }, ...extra }, h.session, text),
    close: () => mcp.close(),
  };
  return h;
}
