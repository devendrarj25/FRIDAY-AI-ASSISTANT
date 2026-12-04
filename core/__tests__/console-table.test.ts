/**
 * The shared closing table cuts text by display width (a Devanagari combining mark takes no column, a wide character
 * takes two), ends a long cell in an ellipsis, wraps at columns - 1 and shows Hindi names only on a Unicode console.
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const table = require_("../../scripts/console-table.cjs") as {
  renderTable: (
    rows: Array<Record<string, unknown>>,
    columns: Array<Record<string, unknown>>,
    o?: { width?: number; unicode?: boolean },
  ) => string;
  displayWidth: (text: string) => number;
  fit: (text: string, width: number, o?: { ellipsis?: string }) => string;
  wrap: (text: string, width: number) => string[];
};

const columns = [
  { key: "item", title: "Item" },
  { key: "result", title: "Result" },
  { key: "note", title: "Note", wrap: true, max: 24 },
];

describe("display width", () => {
  it("counts a Devanagari combining mark as no column and a wide character as two", () => {
    expect(table.displayWidth("abc")).toBe(3);
    // न म स ् त े: the virama and the vowel sign take no column of their own.
    expect(table.displayWidth("नमस्ते")).toBe(4);
    expect(table.displayWidth("日本")).toBe(4);
    expect(table.displayWidth("a​b")).toBe(2);
    expect(table.displayWidth("\x1b[32mok\x1b[0m")).toBe(2);
  });

  it("cuts with an ellipsis without splitting a character from its marks", () => {
    expect(table.fit("PASS", 10)).toBe("PASS");
    expect(table.fit("abcdefghij", 5)).toBe("abcd…");
    expect(table.fit("abcdefghij", 5, { ellipsis: "..." })).toBe("ab...");
    const cut = table.fit("नमस्ते दुनिया", 6);
    expect(table.displayWidth(cut)).toBeLessThanOrEqual(6);
    expect(cut.endsWith("…")).toBe(true);
  });

  it("wraps at spaces and cuts a word longer than the width", () => {
    expect(table.wrap("one two three four", 9)).toEqual(["one two", "three", "four"]);
    expect(table.wrap("abcdefghij", 4)).toEqual(["abcd", "efgh", "ij"]);
    expect(table.wrap("", 4)).toEqual([""]);
  });
});

describe("renderTable", () => {
  const rows = [
    { item: "Node.js", result: "PASS", note: "v26.5.1 meets the floor of 22.19" },
    { item: { text: "फ्राइडे", ascii: "Friday" }, result: "NOTICE", note: "x" },
  ];

  it("aligns the columns, rules the header and wraps a wrapping cell", () => {
    const lines = table.renderTable(rows, columns, { width: 60 }).split("\n");
    expect(lines[0]).toMatch(/^Item\s+Result\s+Note$/);
    expect(lines[1]).toMatch(/^-+$/);
    expect(lines[2]).toMatch(/^Node\.js\s+PASS\s+v26\.5\.1 meets the floor/);
    expect(lines.some((line) => line.trim() === "of 22.19")).toBe(true);
  });

  it("is never wider than the console minus one", () => {
    for (const width of [30, 40, 80]) {
      const text = table.renderTable(rows, columns, { width });
      for (const line of text.split("\n")) {
        expect(table.displayWidth(line)).toBeLessThanOrEqual(width - 1);
      }
    }
  });

  it("ends a cell that does not fit in an ellipsis, and uses ASCII when the console has no Unicode", () => {
    const narrow = table.renderTable(
      [{ item: "a-very-long-item-name-that-cannot-fit", result: "PASS", note: "" }],
      columns,
      { width: 30 },
    );
    expect(narrow).toContain("…");
    const ascii = table.renderTable(rows, columns, { width: 40, unicode: false });
    expect(ascii).toContain("Friday");
    expect(ascii).not.toContain("फ्राइडे");
    expect(/[^\x00-\x7f]/.test(ascii)).toBe(false);
    const asciiCut = table.renderTable(
      [{ item: "a-very-long-item-name-that-cannot-fit", result: "PASS", note: "" }],
      columns,
      { width: 30, unicode: false },
    );
    expect(asciiCut).toContain("...");
  });

  it("shows Hindi names on a Unicode console", () => {
    expect(table.renderTable(rows, columns, { width: 60, unicode: true })).toContain("फ्राइडे");
  });
});
