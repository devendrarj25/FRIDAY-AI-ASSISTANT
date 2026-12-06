/**
 * The closing table of `npm run setup` fits the console (78 columns, or the console's own width), every row as wide as
 * its header, and the stage numbers of a notice recorded by the nine-step setup are moved to the eleven-step numbers once.
 * Temp folders and fixed clocks only.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const notices: any = require_("../../scripts/setup-notices.cjs");
const table: any = require_("../../scripts/console-table.cjs");
const dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "friday-notices-table-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});
const MIN = 60_000;
const NOW = Date.parse("2026-12-04T10:00:00Z");

describe("the closing table fits the console", () => {
  it("is 78 columns wide at width 78: the header, the rule and every line under it", () => {
    const input = {
      tallies: {
        "agent-tools": { counts: { installed: 2, kept: 3, skipped: 1, bytes: 0 } },
        "voice-packs": { counts: { installed: 12, kept: 340, skipped: 17, bytes: 0 } },
      },
      earlier: {
        toolchain: {
          at: new Date(NOW - 59 * MIN).toISOString(),
          by: "setup",
          counts: { installed: 1, kept: 5, skipped: 0 },
        },
        runtimes: { at: new Date(NOW - 59 * MIN).toISOString(), by: "setup" },
      },
      now: NOW,
      notices: [{ id: "x", kind: "voice", label: "Driver", reason: "update", owner: true }],
    };
    const model = notices.resultModel(input);
    const lines = notices.resultTable({ ...input, width: 78 }) as string[];
    const widths = lines.map((line) => table.displayWidth(line));
    expect(Math.max(...widths)).toBeLessThanOrEqual(78);
    // the header and the rule are the same width, and nothing under them is wider
    // (the table takes the width its longest stage name needs, never more than the console)
    expect(widths[0]).toBeLessThanOrEqual(78);
    // (the longest stage name, "Python packages and runtimes", sets the width)
    expect(widths[0]).toBeGreaterThanOrEqual(58);
    expect(widths[1]).toBe(widths[0]);
    expect(lines[0]).toMatch(/^STAGE\s+DONE\s+KEPT\s+FAILED\s+NEEDS YOU$/);
    // a long stage name wraps and keeps its words; it is never cut
    expect(lines.find((l) => l.startsWith("Voice packs and models"))).toBeDefined();
    expect(lines.find((l) => l.startsWith("Tuning kits"))).toBeDefined();
    // a verified stage is a KEPT count in the stage table, never a reasons row with an age
    const wide = notices.resultTable({ ...input, width: 200 }) as string[];
    expect(wide.some((l) => /^KEPT\s+Toolchain|verified 59 min ago/.test(l))).toBe(false);
    expect(
      Number(
        wide
          .find((l) => l.startsWith("Toolchain"))
          ?.trim()
          .split(/\s+/)
          .slice(-4)[1],
      ),
    ).toBe(6);
    // A stamp that recorded no counts keeps 0: nothing is claimed that no number backs.
    const runtimes = model.stages.find((stage: { name: string }) =>
      /Python packages/.test(stage.name),
    );
    expect(runtimes?.kept).toBe(0);
  });

  it("follows a narrower console: the stage name wraps, no ellipsis, never a cut number", () => {
    const lines = notices.resultTable({
      width: 60,
      tallies: { "voice-packs": { counts: { installed: 12, kept: 340, skipped: 17, bytes: 0 } } },
      notices: [],
    }) as string[];
    for (const line of lines) expect(table.displayWidth(line)).toBeLessThanOrEqual(60);
    expect(lines.join("\n")).not.toContain("…");
    const packs = lines.find((l) => l.startsWith("Voice packs")) ?? "";
    expect(packs.trim().split(/\s+/).slice(-4)).toEqual(["12", "340", "0", "0"]);
  });

  it("resultLines takes the console width from FRIDAY_COLUMNS", () => {
    const root = temp();
    const wide = notices.resultLines({
      root,
      env: { FRIDAY_COLUMNS: "200" },
      now: NOW,
    }) as string[];
    const narrow = notices.resultLines({
      root,
      env: { FRIDAY_COLUMNS: "64" },
      now: NOW,
    }) as string[];
    // the console never gives more than 80 columns, and one less than it has when it is narrower
    expect(table.displayWidth(wide[0])).toBeLessThanOrEqual(80);
    expect(table.displayWidth(wide[0])).toBeGreaterThanOrEqual(58);
    expect(table.displayWidth(narrow[0])).toBeLessThanOrEqual(63);
    expect(table.displayWidth(narrow[1])).toBe(table.displayWidth(narrow[0]));
  });
});

describe("notices recorded by the nine-step setup", () => {
  const write = (root: string, body: unknown) => {
    mkdirSync(path.join(root, "runtime"), { recursive: true });
    writeFileSync(path.join(root, "runtime", "setup-notices.json"), JSON.stringify(body));
  };

  it("get the eleven-step numbers once, by what the old stage held", () => {
    const root = temp();
    write(root, {
      schema: 1,
      notices: [
        { id: "a", kind: "tool", stage: 1 },
        { id: "b", kind: "model", stage: 5 },
        { id: "c", kind: "tool", stage: 5 },
        { id: "d", kind: "voice", stage: 7 },
        { id: "e", kind: "other", stage: 9 },
        { id: "f", kind: "pack", stage: 8 },
        { id: "g", kind: "package", stage: 2 },
        { id: "h", kind: "model", stage: 6 },
        { id: "i", kind: "package", stage: 4 },
        { id: "j", kind: "tool", stage: 3 },
        { id: "k", kind: "voice", stage: 6 },
        { id: "l", kind: "tool" },
      ],
    });
    const stage = Object.fromEntries(
      (notices.readNotices(root) as Array<{ id: string; stage?: number }>).map((n) => [
        n.id,
        n.stage,
      ]),
    );
    expect(stage).toEqual({
      a: 2,
      b: 7,
      c: 6,
      d: 10,
      e: 11,
      f: 5,
      g: 1,
      h: 7,
      i: 4,
      j: 3,
      k: 7,
      l: undefined,
    });
  });

  it("a record made by this setup is read as it is, and the next write marks the numbering", () => {
    const root = temp();
    notices.recordNotice(
      { id: "tool:x", kind: "tool", reason: "later", stage: 2 },
      { root, print: false, now: "2026-12-04T00:00:00.000Z" },
    );
    notices.recordNotice(
      { id: "voice:y", kind: "voice", reason: "later", stage: 9 },
      { root, print: false, now: "2026-12-04T00:00:00.000Z" },
    );
    const file = JSON.parse(readFileSync(path.join(root, "runtime", "setup-notices.json"), "utf8"));
    expect(file.schema).toBe(1);
    expect(file.stages).toBe(11);
    expect(notices.readNotices(root).map((n: { stage: number }) => n.stage)).toEqual([2, 9]);
  });

  it("an old record is moved when anything is written, so a second read never moves it again", () => {
    const root = temp();
    write(root, { schema: 1, notices: [{ id: "old", kind: "tool", stage: 1 }] });
    notices.recordNotice(
      { id: "new", kind: "tool", reason: "r", stage: 3 },
      { root, print: false },
    );
    const list = notices.readNotices(root) as Array<{ id: string; stage: number }>;
    expect(list.map((n) => [n.id, n.stage])).toEqual([
      ["old", 2],
      ["new", 3],
    ]);
  });
});
