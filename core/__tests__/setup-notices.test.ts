/**
 * Setup notices (scripts/setup-notices.cjs): a failed download is recorded as a notice and never stops a step.
 * Pure: a temp folder, an injected clock, no network.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const notices = require_(path.join(root, "scripts/setup-notices.cjs"));

const made: string[] = [];
function tempRoot() {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-notices-"));
  made.push(dir);
  return dir;
}
afterEach(() => {
  while (made.length) rmSync(made.pop() as string, { recursive: true, force: true });
});

describe("setup notices", () => {
  it("is not strict unless the owner asks, with any of the three flags", () => {
    expect(notices.isStrict({})).toBe(false);
    expect(notices.isStrict({ FRIDAY_PREFETCH_STRICT: "0" })).toBe(false);
    expect(notices.isStrict({ FRIDAY_SETUP_STRICT: "1" })).toBe(true);
    expect(notices.isStrict({ FRIDAY_PREFETCH_STRICT: "1" })).toBe(true);
    expect(notices.isStrict({ FRIDAY_PREFETCH_TOOLKIT_STRICT: "1" })).toBe(true);
  });

  it("records a notice, prints one line that says it is not a stop, and replaces by id", () => {
    const dir = tempRoot();
    const lines: string[] = [];
    const line = notices.recordNotice(
      {
        id: "model:hinglish-ear",
        kind: "model",
        label: "Hinglish ear",
        reason: "download failed",
        installManagerId: "hinglish-ear",
      },
      { root: dir, now: "2026-01-01T00:00:00.000Z", log: (l: string) => lines.push(l) },
    );
    expect(line).toContain("NOTICE Hinglish ear: download failed");
    expect(line).toContain("Not a stop");
    expect(line).toContain("Install Manager / Models");
    expect(lines).toEqual([line]);
    notices.recordNotice(
      { id: "model:hinglish-ear", kind: "model", reason: "still failing" },
      { root: dir, now: "2026-01-02T00:00:00.000Z", print: false },
    );
    const list = notices.readNotices(dir);
    expect(list).toHaveLength(1);
    expect(list[0].reason).toBe("still failing");
    const file = JSON.parse(readFileSync(path.join(dir, "runtime", "setup-notices.json"), "utf8"));
    expect(file.schema).toBe(1);
  });

  it("clears a notice once the item is installed and reads an absent or broken file as empty", () => {
    const dir = tempRoot();
    expect(notices.readNotices(dir)).toEqual([]);
    notices.recordNotice(
      { id: "tool:ffmpeg", kind: "tool", reason: "x" },
      { root: dir, print: false },
    );
    expect(notices.clearNotice("tool:ffmpeg", { root: dir })).toBe(true);
    expect(notices.clearNotice("tool:ffmpeg", { root: dir })).toBe(false);
    expect(notices.readNotices(dir)).toEqual([]);
  });

  it("never throws on bad input and keeps one line per entry", () => {
    const dir = tempRoot();
    expect(notices.recordNotice(null, { root: dir })).toBe("");
    expect(notices.recordNotice({ reason: "no id" }, { root: dir })).toBe("");
    const line = notices.recordNotice(
      { id: "a", reason: "two\nlines\r\nhere", kind: "nonsense" },
      { root: dir, print: false },
    );
    expect(line.split("\n")).toHaveLength(1);
    expect(notices.readNotices(dir)[0].kind).toBe("other");
  });

  it("strips every control character, so a hostile reason cannot repaint the console", () => {
    const dir = tempRoot();
    const hostile = "a\x1b[2Jb\x07c\x7fd\x85e f g\ttab\x00z";
    const hasControl = (text: string) =>
      [...text].some((ch) => {
        const code = ch.codePointAt(0) as number;
        return code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029;
      });
    const line = notices.recordNotice(
      { id: "id\x1b[31mxxx", label: hostile, reason: hostile, repair: hostile },
      { root: dir, print: false },
    );
    expect(hasControl(line)).toBe(false);
    expect(line).toContain("[2J");
    for (const entry of notices.readNotices(dir)) {
      for (const value of Object.values(entry as Record<string, string>)) {
        expect(hasControl(value)).toBe(false);
      }
    }
  });

  it("summarises open notices and says nothing when there are none", () => {
    expect(notices.summaryLines([])).toEqual([]);
    const lines = notices.summaryLines([
      { id: "a", label: "A", reason: "r", installManagerId: "a-row" },
    ]);
    expect(lines[0]).toContain("does not stop the build");
    expect(lines[1]).toContain("A: r (a-row)");
  });
});

describe("the setup-notices CLI that setup-windows.ps1 calls", () => {
  const cli = path.join(root, "scripts/setup-notices.cjs");
  const run = (dir: string, ...args: string[]) =>
    spawnSync(process.execPath, [cli, ...args, "--root", dir], { encoding: "utf8" });

  it("parses --name value pairs and a flag with no value", () => {
    expect(notices.parseCliArgs(["--id", "tool:git", "--repair", "--kind", "tool"])).toEqual({
      id: "tool:git",
      repair: "",
      kind: "tool",
    });
  });

  it("records a notice in the same file the app reads and clears it again, always exiting 0", () => {
    const dir = tempRoot();
    const recorded = run(
      dir,
      "record",
      "--id",
      "tool:FFmpeg",
      "--kind",
      "tool",
      "--label",
      "FFmpeg",
      "--reason",
      "could not be installed",
      "--repair",
      "npm run doctor",
      "--install-manager-id",
      "ffmpeg",
    );
    expect(recorded.status).toBe(0);
    expect(recorded.stdout).toBe("");
    const list = notices.readNotices(dir);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      id: "tool:FFmpeg",
      kind: "tool",
      label: "FFmpeg",
      reason: "could not be installed",
      installManagerId: "ffmpeg",
      repair: "npm run doctor",
    });
    // A second record with the same id replaces it, it does not add a line.
    run(dir, "record", "--id", "tool:FFmpeg", "--kind", "tool", "--reason", "still missing");
    expect(notices.readNotices(dir)).toHaveLength(1);
    expect(notices.readNotices(dir)[0].reason).toBe("still missing");
    const cleared = run(dir, "clear", "--id", "tool:FFmpeg");
    expect(cleared.status).toBe(0);
    expect(notices.readNotices(dir)).toEqual([]);
  });

  it("exits 0 and writes nothing for a missing id, an unknown command or no arguments", () => {
    const dir = tempRoot();
    for (const args of [["record", "--reason", "x"], ["frobnicate", "--id", "a"], [], ["clear"]]) {
      const out = run(dir, ...args);
      expect(out.status, args.join(" ")).toBe(0);
    }
    expect(notices.readNotices(dir)).toEqual([]);
  });

  it("runCli reports what it did and never throws, and requiring the file runs nothing", () => {
    const dir = tempRoot();
    expect(notices.runCli(["record", "--id", "pack:p", "--kind", "pack", "--root", dir])).toBe(
      "recorded",
    );
    expect(notices.runCli(["clear", "--id", "pack:p", "--root", dir])).toBe("cleared");
    expect(notices.runCli(["clear", "--id", "pack:p", "--root", dir])).toBe("unchanged");
    expect(notices.runCli(["record"])).toBe("ignored");
    expect(typeof notices.runCli).toBe("function");
  });
});

describe("the closing table pads by display width (scripts/console-table.cjs), ASCII unchanged", () => {
  const table = require_(path.join(root, "scripts/console-table.cjs"));

  it("pad is padEnd and padStart for ASCII, and counts a Devanagari mark as no column", () => {
    for (const text of ["", "a", "STAGE", "kept (verified 3 min ago)"]) {
      expect(table.pad(text, 44, "left")).toBe(text.padEnd(44));
      expect(table.pad(text, 9, "right")).toBe(text.padStart(9));
    }
    expect(table.displayWidth("हिन्दी")).toBe(3);
    expect(table.pad("हिन्दी", 8, "left")).toBe("हिन्दी     ");
  });

  it("the stage rows keep their widths, and a wrapped Hindi row breaks by the columns it takes", () => {
    const lines = notices.resultTable({ width: 78 }) as string[];
    // 78 columns, the width of the rule: five number columns (DONE, KEPT, SKIPPED, FAILED, NEEDS YOU) and the stage name
    // with the rest; the header is 78 wide because NEEDS YOU is right-aligned on the last column.
    expect(lines[0]).toMatch(/^STAGE\s+DONE\s+KEPT\s+SKIPPED\s+FAILED\s+NEEDS YOU$/);
    // the table is as wide as its longest stage name needs (never over the console width), and the rule matches the header
    const headWidth = table.displayWidth(lines[0] as string);
    expect(headWidth).toBeLessThanOrEqual(78);
    expect(headWidth).toBeGreaterThanOrEqual(70);
    expect(lines[1]).toBe("-".repeat(headWidth));
    // every stage row ends on the same column (right-aligned numbers) and no line is wider than the table
    const rows = lines.filter((line) => /\d+\s+\d+\s+\d+\s+\d+\s+\d+$/.test(line));
    expect(rows).toHaveLength(11);
    expect(new Set(rows.map((line) => table.displayWidth(line))).size).toBe(1);
    expect(lines.every((line) => table.displayWidth(line) <= 78)).toBe(true);
    const word = "हिन्दी";
    const wrapped = notices.wrap(`${word} ${word} ${word} ${word} ${word}`, 20) as string[];
    expect(wrapped.every((line) => table.displayWidth(line) <= 20)).toBe(true);
    expect(wrapped.join(" ")).toBe(Array(5).fill(word).join(" "));
  });
});
