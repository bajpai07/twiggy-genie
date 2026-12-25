/** The agent talks to the product ONLY through the 8 MCP tools, with the user's bearer token, via the official MCP client. */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { ToolDef } from "./llm/types";
import type { Wire } from "./wire";

export type ToolOutcome = { ok: true; data: Record<string, Wire>; ms: number } | { ok: false; error: { code: string; message: string; details?: Record<string, Wire> }; ms: number };

export interface McpTools {
  readonly tools: ToolDef[];
  call(name: string, args: Record<string, unknown>): Promise<ToolOutcome>;
  close(): Promise<void>;
}

export async function connectMcp(o: { url: string; token: string; fetch?: typeof fetch }): Promise<McpTools> {
  const transport = new StreamableHTTPClientTransport(new URL(o.url), {
    requestInit: { headers: { Authorization: `Bearer ${o.token}` } },
    ...(o.fetch ? { fetch: o.fetch as never } : {}),
  });
  const client = new Client({ name: "twiggy-genie-agent", version: "1.0.0" });
  await client.connect(transport);
  const listed = await client.listTools(); // also caches output schemas so structuredContent is validated
  const tools: ToolDef[] = listed.tools.map((t) => ({ name: t.name, description: t.description ?? "", parameters: t.inputSchema as ToolDef["parameters"] }));
  return {
    tools,
    async call(name, args) {
      const t0 = Date.now();
      try {
        const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; structuredContent?: Record<string, Wire>; content?: { type: string; text?: string }[] };
        const ms = Date.now() - t0;
        if (r.isError) {
          try {
            return { ok: false, error: JSON.parse(r.content?.[0]?.text ?? "{}"), ms };
          } catch {
            return { ok: false, error: { code: "INTERNAL_ERROR", message: r.content?.[0]?.text ?? "tool error" }, ms };
          }
        }
        return { ok: true, data: r.structuredContent ?? {}, ms };
      } catch (e) {
        return { ok: false, error: { code: "TRANSPORT_ERROR", message: e instanceof Error ? e.message : String(e) }, ms: Date.now() - t0 };
      }
    },
    close: () => client.close().catch(() => undefined),
  };
}
