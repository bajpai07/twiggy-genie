import { chat } from "@/agent/chat-handler";
import { route } from "@/adapters/next";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export const POST = route((req, ctx) => chat(req, ctx));
