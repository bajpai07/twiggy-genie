export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Liveness only: no DB call, so it stays green even if Neon is cold.
export function GET() {
  return Response.json({ status: "ok", service: "twiggy-genie", time: new Date().toISOString() });
}
