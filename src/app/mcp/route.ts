import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Stateless Streamable HTTP MCP (ADR-001): a fresh server + transport per request, no session ids.
// Tools are registered later as thin adapters over src/services.
async function handle(req: Request): Promise<Response> {
  const server = new McpServer({ name: "twiggy-genie", version: "0.1.0" });
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  return transport.handleRequest(req);
}

export { handle as GET, handle as POST, handle as DELETE };
