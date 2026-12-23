import { routeWithId } from "@/adapters/next";
import { orderStream } from "@/adapters/order-stream";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export const GET = routeWithId((req, ctx, params) => orderStream(req, ctx, params));
