/**
 * Checks what the MCP SDK does badly BEFORE the request reaches it, so a malformed request gets a clean JSON-RPC error instead of a raw
 * schema dump or a 500: `params` / `params.name` / `params.arguments` of the wrong type, a batch that is far too large, a huge body.
 * Valid requests are forwarded byte-for-byte equivalent. Runs after authentication.
 */
export const MAX_BATCH = 25;
export const MAX_BODY_CHARS = 256 * 1024;

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const rpcId = (m: unknown): string | number | null => (isObject(m) && (typeof m.id === "string" || typeof m.id === "number") ? m.id : null);
const rpcError = (id: string | number | null, code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });
const jsonResponse = (body: unknown, status: number) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** The reason a tools/call message is malformed, or null. Other methods are left to the SDK. */
function paramsProblem(m: unknown): string | null {
  if (!isObject(m) || m.method !== "tools/call") return null;
  if (!isObject(m.params)) return "params must be an object with a tool name";
  if (typeof m.params.name !== "string" || !m.params.name) return "params.name must be a non-empty string";
  if ("arguments" in m.params && m.params.arguments !== undefined && !isObject(m.params.arguments)) return "params.arguments must be an object";
  return null;
}

const rebuild = (req: Request, body: string) => {
  const headers = new Headers(req.headers);
  headers.delete("content-length");
  return new Request(req.url, { method: req.method, headers, body });
};

/** Returns a Response to send right away, or the request to hand to the transport plus a function that merges our own errors into its answer. */
export async function preflight(req: Request): Promise<{ response: Response } | { request: Request; finish: (res: Response) => Promise<Response> }> {
  const passthrough = (request: Request) => ({ request, finish: async (res: Response) => res });
  if (req.method !== "POST") return passthrough(req);
  const text = await req.text();
  if (text.length > MAX_BODY_CHARS) return { response: jsonResponse(rpcError(null, -32600, `Request too large (max ${MAX_BODY_CHARS} characters)`), 413) };
  let msg: unknown;
  try {
    msg = JSON.parse(text);
  } catch {
    return passthrough(rebuild(req, text)); // the SDK answers -32700 itself
  }
  if (Array.isArray(msg)) {
    if (msg.length > MAX_BATCH) return { response: jsonResponse(rpcError(null, -32600, `Batch too large (max ${MAX_BATCH} messages)`), 400) };
    const bad = new Map<number, string>();
    msg.forEach((m, i) => { const p = paramsProblem(m); if (p) bad.set(i, p); });
    if (!bad.size) return passthrough(rebuild(req, text));
    const errors = [...bad].map(([i, p]) => rpcError(rpcId(msg[i]), -32602, `Invalid params: ${p}`));
    const valid = msg.filter((_, i) => !bad.has(i));
    if (!valid.length) return { response: jsonResponse(errors, 200) };
    return {
      request: rebuild(req, JSON.stringify(valid)),
      finish: async (res) => {
        let answered: unknown[] = [];
        try { const j: unknown = await res.json(); answered = Array.isArray(j) ? j : [j]; } catch { /* no body (202): only notifications were valid */ }
        return jsonResponse([...answered, ...errors], 200);
      },
    };
  }
  const p = paramsProblem(msg);
  if (p) return { response: jsonResponse(rpcError(rpcId(msg), -32602, `Invalid params: ${p}`), 400) };
  return passthrough(rebuild(req, text));
}
