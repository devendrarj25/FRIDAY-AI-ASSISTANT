/** The search in the Chat history menu: the name of a saved chat or any word said in it, all words must be there. */
import { describe, expect, it } from "vitest";
import { findChats } from "../../src/components/friday/ChatHistoryMenus";
import type { Session } from "../../src/lib/friday/chat-history";

const chat = (id: string, title: string, ...lines: string[]): Session => ({
  id,
  title,
  at: 0,
  messages: lines.map((text, i) => ({
    id: `${id}${i}`,
    role: i % 2 ? "friday" : "user",
    text,
    at: i,
  })),
});
const all = [
  chat("a", "Goa trip", "Hotel kaunsa?", "The one near the beach."),
  chat("b", "Bills", "Bijli ka bill", "Paid on Monday."),
];

describe("finding a saved chat", () => {
  it("looks in the name and in what was said, in any case and order", () => {
    expect(findChats(all, "BEACH hotel").map((s) => s.id)).toEqual(["a"]);
    expect(findChats(all, "bill").map((s) => s.id)).toEqual(["b"]);
    expect(findChats(all, "goa bill")).toEqual([]);
  });
  it("shows every chat for an empty search", () => {
    expect(findChats(all, "  ")).toBe(all);
  });
});
