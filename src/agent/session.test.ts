import { describe, expect, it } from "vitest";
import type { ChatMessage } from "./llm/types";
import { MAX_HISTORY_CHARS, compactToolResults, trimMessages } from "./session";
import type { Wire } from "./wire";

describe("compactToolResults", () => {
  const big = (n: number) => "x".repeat(n);
  const tool = (id: string, content: string): ChatMessage => ({ role: "tool", toolCallId: id, name: "search_restaurants", content });
  it("stubs all but the last N long tool results and keeps short ones, order and ids", () => {
    const msgs: ChatMessage[] = [{ role: "user", content: "hi" }, tool("a", big(500)), tool("b", "short"), tool("c", big(500)), tool("d", big(500))];
    const out = compactToolResults(msgs, 2);
    expect(out.map((m) => (m.role === "tool" ? m.toolCallId : m.role))).toEqual(["user", "a", "b", "c", "d"]);
    expect((out[1] as Wire).content).toContain("omitted");
    expect((out[2] as Wire).content).toBe("short");
    expect((out[3] as Wire).content).toHaveLength(500);
    expect((out[4] as Wire).content).toHaveLength(500);
    expect((msgs[1] as Wire).content).toHaveLength(500); // the input is not mutated
  });
});

describe("trimMessages (the session comes back from the client, so its size is capped server-side)", () => {
  const turn = (i: number, size: number): ChatMessage[] => [{ role: "user", content: `q${i}` }, { role: "assistant", content: "a".repeat(size) }];
  it("caps the number of messages and starts on a user message", () => {
    const msgs = Array.from({ length: 40 }, (_, i) => turn(i, 5)).flat();
    const out = trimMessages(msgs);
    expect(out.length).toBeLessThanOrEqual(30);
    expect(out[0]!.role).toBe("user");
  });
  it("caps the total characters by dropping whole oldest turns, keeping the newest", () => {
    const msgs = Array.from({ length: 10 }, (_, i) => turn(i, 20_000)).flat();
    const out = trimMessages(msgs);
    expect(out.reduce((n, m) => n + (m as { content: string }).content.length, 0)).toBeLessThanOrEqual(MAX_HISTORY_CHARS);
    expect(out[0]!.role).toBe("user");
    expect((out.at(-2) as { content: string }).content).toBe("q9");
  });
  it("never drops the only turn, even if it is huge, and leaves small histories untouched", () => {
    const one = turn(0, MAX_HISTORY_CHARS * 2);
    expect(trimMessages(one)).toEqual(one);
    const small = turn(1, 10);
    expect(trimMessages(small)).toEqual(small);
  });
});
