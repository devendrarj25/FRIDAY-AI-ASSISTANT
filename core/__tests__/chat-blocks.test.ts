/**
 * Chat message blocks: fenced code is split out of plain text so the chat can
 * give it a Copy button. No markdown library, plain text stays plain.
 */
import { describe, expect, it } from "vitest";
import {
  answerBlocks,
  answerPieces,
  inlineOf,
  safeHref,
  splitChatBlocks,
} from "../../src/lib/friday/chat-blocks";

describe("splitChatBlocks", () => {
  it("returns nothing for empty text and one text block for prose", () => {
    expect(splitChatBlocks("")).toEqual([]);
    expect(splitChatBlocks("Hello, sir.\nAll systems nominal.")).toEqual([
      { kind: "text", text: "Hello, sir.\nAll systems nominal." },
    ]);
  });

  it("splits a fenced block with its language between prose", () => {
    const blocks = splitChatBlocks("Run this:\n```bash\nnpm ci\nnpm test\n```\nThen report.");
    expect(blocks).toEqual([
      { kind: "text", text: "Run this:" },
      { kind: "code", lang: "bash", code: "npm ci\nnpm test", closed: true },
      { kind: "text", text: "Then report." },
    ]);
  });

  it("accepts tilde fences and a fence with no language", () => {
    expect(splitChatBlocks("~~~\nx = 1\n~~~")).toEqual([
      { kind: "code", lang: "", code: "x = 1", closed: true },
    ]);
    expect(splitChatBlocks("```\n\n```")).toEqual([
      { kind: "code", lang: "", code: "", closed: true },
    ]);
  });

  it("runs an unclosed fence (a streaming reply) to the end", () => {
    expect(splitChatBlocks("Here:\n```ts\nconst a = 1;\nconst b")).toEqual([
      { kind: "text", text: "Here:" },
      { kind: "code", lang: "ts", code: "const a = 1;\nconst b", closed: false },
    ]);
  });

  it("keeps shorter or different fences inside a longer one (nested backticks)", () => {
    const text = "````md\nUse:\n```js\nlog()\n```\n~~~\n````\nafter";
    expect(splitChatBlocks(text)).toEqual([
      { kind: "code", lang: "md", code: "Use:\n```js\nlog()\n```\n~~~", closed: true },
      { kind: "text", text: "after" },
    ]);
  });

  it("leaves inline backticks and a backtick info string as prose", () => {
    expect(splitChatBlocks("Use `npm ci` and ``a`` here.")).toEqual([
      { kind: "text", text: "Use `npm ci` and ``a`` here." },
    ]);
    expect(splitChatBlocks("```not`a fence")).toEqual([{ kind: "text", text: "```not`a fence" }]);
  });

  it("handles very long text in one linear pass", () => {
    const chunk = "line of prose\n```py\nprint(1)\n```\n";
    const text = chunk.repeat(5000);
    const blocks = splitChatBlocks(text);
    expect(blocks.filter((b) => b.kind === "code")).toHaveLength(5000);
    expect(blocks.filter((b) => b.kind === "text")).toHaveLength(5000);
    const huge = splitChatBlocks(`\`\`\`\n${"x".repeat(200_000)}`);
    expect(huge).toHaveLength(1);
    expect(huge[0]).toMatchObject({ kind: "code", closed: false });
  });
});

describe("the prose of an answer", () => {
  it("reads headings, lists with their depth and tasks, quotes and rules", () => {
    expect(
      answerBlocks(
        "## Plan\nFirst line\nsecond line\n- one\n  - deeper\n- [x] done\n2. two\n> said\n> again\n\n---\nend",
      ),
    ).toEqual([
      { k: "heading", level: 2, text: "Plan" },
      { k: "text", text: "First line\nsecond line" },
      {
        k: "list",
        items: [
          { depth: 0, marker: "•", text: "one" },
          { depth: 1, marker: "•", text: "deeper" },
          { depth: 0, marker: "•", text: "done", done: true },
          { depth: 0, marker: "2.", text: "two" },
        ],
      },
      { k: "quote", text: "said\nagain" },
      { k: "rule" },
      { k: "text", text: "end" },
    ]);
  });

  it("reads a table with its alignment, and leaves a lone bar as text", () => {
    expect(
      answerBlocks("| Item | Price |\n|---|--:|\n| Chai | 20 |\n| Vada \\| pav | 30 |"),
    ).toEqual([
      {
        k: "table",
        head: ["Item", "Price"],
        align: ["left", "right"],
        rows: [
          ["Chai", "20"],
          ["Vada | pav", "30"],
        ],
      },
    ]);
    expect(answerBlocks("a | b")).toEqual([{ k: "text", text: "a | b" }]);
  });

  it("keeps code out of the prose rules", () => {
    expect(answerBlocks("```\n# not a heading\n- not a list\n```")).toEqual([
      { k: "code", lang: "", code: "# not a heading\n- not a list", closed: true },
    ]);
  });

  it("reads bold, italic, struck, code and links inside a line", () => {
    expect(
      inlineOf("**Kal** *9 baje* ~~8~~ `npm ci` [docs](https://a.b/c) https://x.y/z."),
    ).toEqual([
      { t: "bold", kids: [{ t: "text", text: "Kal" }] },
      { t: "text", text: " " },
      { t: "italic", kids: [{ t: "text", text: "9 baje" }] },
      { t: "text", text: " " },
      { t: "strike", kids: [{ t: "text", text: "8" }] },
      { t: "text", text: " " },
      { t: "code", text: "npm ci" },
      { t: "text", text: " " },
      { t: "link", href: "https://a.b/c", kids: [{ t: "text", text: "docs" }] },
      { t: "text", text: " " },
      { t: "link", href: "https://x.y/z", kids: [{ t: "text", text: "https://x.y/z" }] },
      { t: "text", text: "." },
    ]);
  });

  it("leaves half-open markers, sums, names and raw HTML as they were written", () => {
    for (const line of [
      "**half",
      "`half",
      "2 * 3 * 4",
      "snake_case_name and __init__file",
      "<b>bold</b><img src=x onerror=alert(1)>",
    ])
      expect(inlineOf(line), line).toEqual([{ t: "text", text: line }]);
  });

  it("makes a link only of a web or mail address", () => {
    expect(safeHref("https://example.com/a?b=1")).toBe("https://example.com/a?b=1");
    expect(safeHref("mailto:a@b.c")).toBe("mailto:a@b.c");
    for (const bad of [
      "javascript:alert(1)",
      "file:///C:/x",
      "data:text/html,x",
      "/etc",
      "ms-settings:",
    ])
      expect(safeHref(bad), bad).toBeNull();
    expect(inlineOf("[click](javascript:alert)")).toEqual([
      { t: "text", text: "[click](javascript:alert)" },
    ]);
  });
});

describe("the pieces of a growing answer", () => {
  const full =
    "Intro line\n\n- a\n- b\n\n```ts\nconst a = 1;\n\nconst b = 2;\n```\nAfter\n\n| a | b |\n|---|---|\n| 1 | 2 |\n";

  it("cuts after blank lines and closed fences, never inside code, and loses nothing", () => {
    const pieces = answerPieces(full);
    expect(pieces.join("").replace(/\s/g, "")).toBe(full.replace(/\s/g, ""));
    expect(pieces.filter((p) => p.includes("const a")).every((p) => p.includes("const b"))).toBe(
      true,
    );
    expect(pieces).toHaveLength(5);
  });

  it("never changes a piece once the next one has begun", () => {
    let before: string[] = [];
    for (let end = 1; end <= full.length; end += 1) {
      const now = answerPieces(full.slice(0, end));
      expect(now.slice(0, Math.max(0, before.length - 1))).toEqual(before.slice(0, -1));
      before = now;
    }
  });

  it("shows the same blocks as the whole text read at once", () => {
    expect(answerPieces(full).flatMap(answerBlocks)).toEqual(answerBlocks(full));
  });
});
