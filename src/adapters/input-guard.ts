import { ServiceError } from "../policy/errors";

/**
 * NUL bytes (U+0000) are legal in JSON strings but Postgres text columns reject them, which used to surface as INTERNAL_ERROR.
 * Every string anywhere in a request body (also object keys) is refused up front with INVALID_INPUT and the field path.
 */
export function assertNoNul(value: unknown, path = "input", depth = 0): void {
  if (depth > 20) throw new ServiceError("INVALID_INPUT", "Input is nested too deeply");
  if (typeof value === "string") {
    if (value.includes("\u0000")) throw new ServiceError("INVALID_INPUT", `${path} contains a NUL character, which is not allowed`, { field: path });
  } else if (Array.isArray(value)) {
    value.forEach((v, i) => assertNoNul(v, `${path}[${i}]`, depth + 1));
  } else if (typeof value === "object" && value !== null) {
    for (const [k, v] of Object.entries(value)) {
      if (k.includes("\u0000")) throw new ServiceError("INVALID_INPUT", `${path} has a key with a NUL character`, { field: path });
      assertNoNul(v, `${path}.${k}`, depth + 1);
    }
  }
}
