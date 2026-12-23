import { route } from "@/adapters/next";
import { rest } from "@/adapters/rest";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(rest.me);
export const PATCH = route(rest.mePatch);
