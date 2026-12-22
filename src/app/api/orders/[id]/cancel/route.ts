import { routeWithId } from "@/adapters/next";
import { rest } from "@/adapters/rest";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = routeWithId(rest.orderCancel);
