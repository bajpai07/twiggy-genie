import { handleMcp } from "@/adapters/mcp";
import { getCtx } from "@/services/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Stateless Streamable HTTP MCP (ADR-001). Bearer auth, then 8 tools over the services.
function handle(req: Request): Promise<Response> {
  try {
    return handleMcp(req, getCtx());
  } catch (e) {
    console.error("mcp setup failed", e); // e.g. DATABASE_URL missing; never echo details to the client
    return Promise.resolve(
      new Response(JSON.stringify({ jsonrpc: "2.0", error: { code: -32603, message: "Internal error" }, id: null }), {
        status: 500,
        headers: { "content-type": "application/json" },
      }),
    );
  }
}

export { handle as GET, handle as POST, handle as DELETE };
