import { describe, expect, it } from "vitest";
import type { ChatMessage } from "./llm/types";
import { compactToolResults } from "./session";

describe("compactToolResults", () => {
  const big = (n: number) => "x".repeat(n);
  const tool = (id: string, content: string): ChatMessage => ({ role: "tool", toolCallId: id, name: "search_restaurants", content });
  it("stubs all but the last N long tool results and keeps short ones, order and ids", () => {
    const msgs: ChatMessage[] = [{ role: "user", content: "hi" }, tool("a", big(500)), tool("b", "short"), tool("c", big(500)), tool("d", big(500))];
    const out = compactToolResults(msgs, 2);
    expect(out.map((m) => (m.role === "tool" ? m.toolCallId : m.role))).toEqual(["user", "a", "b", "c", "d"]);
    expect((out[1] as any).content).toContain("omitted");
    expect((out[2] as any).content).toBe("short");
    expect((out[3] as any).content).toHaveLength(500);
    expect((out[4] as any).content).toHaveLength(500);
    expect((msgs[1] as any).content).toHaveLength(500); // the input is not mutated
  });
});
