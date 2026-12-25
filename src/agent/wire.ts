/**
 * Untyped JSON as it arrives over the wire: MCP tool results (validated by the server's outputSchema, so the shape is known to the
 * server but not re-declared here), JSON-RPC payloads in tests, and eval result rows. Naming it keeps every use greppable
 * and is the only place `any` is allowed in this repo.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the one deliberate escape hatch, see the comment above
export type Wire = any;
