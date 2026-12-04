/**
 * electron-builder's download lines (`downloading label=...`, `downloaded label=... progress=100%`, its `[===>  ] 50% | name`
 * bar) become rows of the one download format (scripts/electron-pack.cjs): one `fetching <name>` line, then a finished
 * row with the size the cache gained, the time and the speed. Temp folders and a fake clock only.
 */
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const pack = require_("../../scripts/electron-pack.cjs") as {
  parseBuilderDownload: (line: string) => { kind: string; label: string; percent: number } | null;
  createDownloadRelay: (o: {
    now: () => number;
    folders: () => string[];
    env?: Record<string, string>;
  }) => (line: string) => string[] | null;
  lineForwarder: (
    write: (text: string) => void,
    relay?: ((line: string) => string[] | null) | null,
  ) => ((chunk: string) => void) & { flush: () => void };
  condenseBuilderLine: (line: string) => string;
};

const MB = 1e6; // sizes are decimal on every console table
const made: string[] = [];
afterEach(() => {
  while (made.length) rmSync(made.pop()!, { recursive: true, force: true });
});
const cacheWith = (files: Record<string, number>, mtimeMs: number) => {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-pack-report-"));
  made.push(dir);
  for (const [name, bytes] of Object.entries(files)) {
    const file = path.join(dir, "nsis", name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, Buffer.alloc(bytes));
    utimesSync(file, mtimeMs / 1000, mtimeMs / 1000);
  }
  return dir;
};

describe("parseBuilderDownload", () => {
  it("reads the three shapes electron-builder prints, with or without the bullet and colour", () => {
    expect(pack.parseBuilderDownload("  • downloading     label=nsis-3.0.4.1")).toEqual({
      kind: "start",
      label: "nsis-3.0.4.1",
      percent: 0,
    });
    expect(pack.parseBuilderDownload("  • downloading     label=electron progress=50%")).toEqual({
      kind: "progress",
      label: "electron",
      percent: 50,
    });
    expect(
      pack.parseBuilderDownload("\x1b[34m  • downloaded      label=electron progress=100%\x1b[0m"),
    ).toEqual({ kind: "done", label: "electron", percent: 100 });
    expect(
      pack.parseBuilderDownload(`     [${"=".repeat(40)}${" ".repeat(40)}] 50% | nsis-3.0.4.1`),
    ).toEqual({
      kind: "progress",
      label: "nsis-3.0.4.1",
      percent: 50,
    });
    expect(pack.parseBuilderDownload("  • packaging       platform=win32 arch=x64")).toBeNull();
    expect(pack.parseBuilderDownload("downloading the vendor installer")).toBeNull();
  });
});

describe("createDownloadRelay", () => {
  it("prints one fetching line, drops the steps, and finishes with the size, time and speed of the new archive", () => {
    const began = 1_700_000_000_000;
    const dir = cacheWith({ "nsis-3.0.4.1.7z": 14 * MB, "winCodeSign.7z": 5 * MB }, began + 2000);
    let clock = began;
    const relay = pack.createDownloadRelay({ now: () => clock, folders: () => [dir] });
    expect(relay("  • downloading     label=nsis-3.0.4.1")).toEqual([
      "[FRIDAY] fetching nsis-3.0.4.1",
    ]);
    clock = began + 1000;
    expect(relay("  • downloading     label=nsis-3.0.4.1 progress=50%")).toEqual([]);
    expect(relay(`     [${"=".repeat(45)}${" ".repeat(45)}] 50% | nsis-3.0.4.1`)).toEqual([]);
    clock = began + 6000;
    const done = relay("  • downloaded      label=nsis-3.0.4.1 progress=100%")!;
    expect(done).toHaveLength(1);
    // The archive whose name holds the label, not the other one that appeared in the same folder.
    expect(done[0]).toContain("nsis-3.0.4.1");
    expect(done[0]).toBe("nsis-3.0.4.1   [########################] DONE  14.0 MB in 6s  2.3 MB/s");
    expect(relay("  • downloaded      label=nsis-3.0.4.1 progress=100%")).toEqual([]);
    expect(relay("  • building        target=nsis")).toBeNull();
  });

  it("claims no size when no archive was found: ready and the time only", () => {
    const dir = cacheWith({}, 0);
    let clock = 5_000_000;
    const relay = pack.createDownloadRelay({ now: () => clock, folders: () => [dir] });
    relay("  • downloading     label=electron");
    clock += 3000;
    const [row] = relay("  • downloaded      label=electron progress=100%")!;
    expect(row).toBe("electron       [########################] DONE  ready  in 3s");
    expect(row).not.toMatch(/MB|sha256/);
  });

  it("never reuses one archive for two downloads", () => {
    const began = 1_700_000_000_000;
    const dir = cacheWith({ "a.7z": 3 * MB, "b.7z": 4 * MB }, began + 1000);
    let clock = began;
    const relay = pack.createDownloadRelay({ now: () => clock, folders: () => [dir] });
    const rows: string[] = [];
    for (const label of ["one", "two"]) {
      relay(`  • downloading     label=${label}`);
      clock += 2000;
      rows.push(relay(`  • downloaded      label=${label} progress=100%`)![0]!);
    }
    expect(rows[0]).toMatch(/\d MB in 2s/);
    expect(rows[1]).toMatch(/\d MB in 2s/);
    expect(rows.map((row) => row.match(/(\d+\.\d) MB/)![1]).sort()).toEqual(["3.0", "4.0"]);
    expect(rows.every((row) => /\] DONE {2}/.test(row))).toBe(true);
  });
});

describe("lineForwarder with the relay", () => {
  it("replaces download lines and forwards every other line as before, split on line ends", () => {
    const out: string[] = [];
    const dir = cacheWith({}, 0);
    const relay = pack.createDownloadRelay({ now: () => 1000, folders: () => [dir] });
    const push = pack.lineForwarder((text) => void out.push(text), relay);
    push(
      "  • packaging       platform=win32\r\n  • downloading     label=electron\n  • downloading     label=electron progress=50%\n  • downl",
    );
    push("oaded      label=electron progress=100%\nlast line without end");
    push.flush();
    expect(out).toEqual([
      "  • packaging       platform=win32\n",
      "[FRIDAY] fetching electron\n",
      expect.stringContaining("electron"),
      "last line without end",
    ]);
  });

  it("without a relay it is the old forwarder", () => {
    const out: string[] = [];
    const push = pack.lineForwarder((text) => void out.push(text));
    push("  • downloading     label=electron\n");
    expect(out).toEqual(["  • downloading     label=electron\n"]);
  });
});
