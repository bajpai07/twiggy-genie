import { describe, expect, it } from "vitest";
import { generateToken, hashPassword, hashToken, verifyPassword } from "./tokens";

describe("tokens", () => {
  it("generates unguessable tg_ tokens and stores only a sha256 hash", () => {
    const a = generateToken();
    const b = generateToken();
    expect(a).toMatch(/^tg_[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(b);
    expect(hashToken(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashToken(a)).toBe(hashToken(a));
    expect(hashToken(a)).not.toContain(a);
  });
});

describe("passwords", () => {
  it("verifies the right password and rejects the wrong one", async () => {
    const h = await hashPassword("correct horse");
    expect(h).not.toContain("correct horse");
    expect(await verifyPassword("correct horse", h)).toBe(true);
    expect(await verifyPassword("wrong", h)).toBe(false);
    expect(await verifyPassword("x", "garbage")).toBe(false);
  });
});
