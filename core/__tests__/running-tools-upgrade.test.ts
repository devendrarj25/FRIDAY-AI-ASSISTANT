/**
 * Node.js and npm run `npm run setup`, so a newer release cannot be installed from inside it. Setup stages and checks the
 * installer, then starts a VISIBLE helper window that waits for the npm command to end and runs it as one Windows Installer
 * upgrade. Doctor and the build run on node.exe, which that upgrade replaces: they never wait for the helper, they say it
 * is still open and end (exit 75); only a CMD wait is safe.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync, utimesSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const upgrade = require_("../../scripts/running-tools-upgrade.cjs") as {
  MAX_WAIT_MS: number;
  pending: (file: string, o?: { now?: number; isAlive?: (pid: number) => boolean }) => number;
  reportResult: (o: { file: string; log: (line: string) => void }) => string[];
  waitForPending: (o: {
    file: string;
    result?: string;
    log: (line: string) => void;
    isAlive: (pid: number) => boolean;
    now: () => number;
    onBusy?: (code: number) => void;
  }) => boolean;
  BUSY_EXIT: number;
  RECOVER: string;
  COMMANDS: Record<string, string>;
  phaseLine: (phase: string, f: Record<string, string>) => string;
};
const temp: string[] = [];
afterEach(() => {
  for (const dir of temp.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const lockWith = (text: string) => {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-lock-"));
  temp.push(dir);
  const file = path.join(dir, "upgrade.lock");
  writeFileSync(file, text);
  return file;
};

describe("the update helper's lock", () => {
  it("reports a live helper and removes a stale lock, an old one and a damaged one", () => {
    const live = lockWith("4242");
    expect(upgrade.pending(live, { isAlive: () => true })).toBe(4242);
    expect(existsSync(live)).toBe(true);

    const gone = lockWith("4242");
    expect(upgrade.pending(gone, { isAlive: () => false })).toBe(0);
    expect(existsSync(gone)).toBe(false);

    const old = lockWith("4242");
    const longAgo = new Date(Date.now() - upgrade.MAX_WAIT_MS - 60_000);
    utimesSync(old, longAgo, longAgo);
    expect(upgrade.pending(old, { isAlive: () => true })).toBe(0);
    expect(existsSync(old)).toBe(false);

    const damaged = lockWith("not a pid");
    expect(upgrade.pending(damaged, { isAlive: () => true })).toBe(0);
    expect(upgrade.pending(path.join(tmpdir(), "friday-no-such-lock"))).toBe(0);
  });

  it("never waits for the helper (a node.exe waiter would hold the file it replaces): it says the window is open and ends with 75", () => {
    const file = lockWith("4242");
    const lines: string[] = [];
    const codes: number[] = [];
    const stopped = upgrade.waitForPending({
      file,
      result: path.join(tmpdir(), "friday-no-such-result"),
      log: (line) => lines.push(line),
      isAlive: () => true,
      now: () => Date.now(),
      onBusy: (code) => codes.push(code),
    });
    expect(stopped).toBe(true);
    expect(codes).toEqual([75]);
    expect(upgrade.BUSY_EXIT).toBe(75);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("update window from the last setup is still open");
    expect(lines[0]).toContain("run this command again");
    // The lock stays: the helper is alive and owns it.
    expect(existsSync(file)).toBe(true);
    const none = upgrade.waitForPending({
      file: path.join(tmpdir(), "friday-no-such-lock"),
      result: path.join(tmpdir(), "friday-no-such-result"),
      log: () => expect.fail("nothing to wait for"),
      isAlive: () => true,
      now: Date.now,
      onBusy: () => expect.fail("nothing is pending"),
    });
    expect(none).toBe(false);
    // A helper that has ended (or a lock from an older run) is not a reason to stop.
    const gone = lockWith("4242");
    expect(
      upgrade.waitForPending({
        file: gone,
        result: path.join(tmpdir(), "friday-no-such-result"),
        log: () => expect.fail("the helper is gone"),
        isAlive: () => false,
        now: Date.now,
        onBusy: () => expect.fail("the helper is gone"),
      }),
    ).toBe(false);
  });
});

describe("the update helper's result", () => {
  it("says once that an update took effect, and removes the result", () => {
    const file = lockWith("Node.js|26.5.1|26.13.1|0|26.13.1\r\nnpm|12.2.3|12.4.0|0|12.4.0\r\n");
    const lines: string[] = [];
    upgrade.reportResult({ file, log: (line) => lines.push(line) });
    expect(lines).toEqual([
      "[FRIDAY] ok       Node.js was updated from 26.5.1 to 26.13.1 after the last setup",
      "[FRIDAY] ok       npm was updated from 12.2.3 to 12.4.0 after the last setup",
    ]);
    expect(existsSync(file)).toBe(false);
    expect(upgrade.reportResult({ file, log: () => expect.fail("said twice") })).toEqual([]);
  });

  it("names the exit code, the version that still answers and the one command when an update did not take effect", () => {
    // The owner's PC on 2026-11-20: Node.js 26.5.1 stayed after setup promised 26.13.1.
    const file = lockWith("Node.js|26.5.1|26.13.1|-1978335212|26.5.1\n");
    const lines: string[] = [];
    upgrade.reportResult({ file, log: (line) => lines.push(line) });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("WARN");
    expect(lines[0]).toContain("Node.js 26.13.1 update after the last setup did not take effect");
    expect(lines[0]).toContain("exit code -1978335212");
    expect(lines[0]).toContain("Node.js answers 26.5.1");
    // The one command that works with no npm is named; the winget upgrade that removed Node.js is not.
    expect(lines[0]).toContain("scripts\\update-node.cmd");
    expect(lines[0]).toContain("scripts\\setup-windows.cmd");
    expect(lines[0]).not.toContain("winget upgrade");
    expect(lines[0]).toContain("friday-running-tools-upgrade.log");
    expect(existsSync(file)).toBe(false);
  });

  it("reports the result after waiting, and also when the helper had already ended", () => {
    const result = lockWith("npm|12.2.3|12.4.0|1|\n");
    const lines: string[] = [];
    const waited = upgrade.waitForPending({
      file: path.join(tmpdir(), "friday-no-such-lock"),
      result,
      log: (line) => lines.push(line),
      isAlive: () => true,
      now: Date.now,
    });
    expect(waited).toBe(false);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("npm answers nothing");
    expect(lines[0]).toContain("npm install --global npm@latest");
  });

  it("says what each phase of the safe upgrade ended with, and names the way back when Node.js is gone", () => {
    const lines: string[] = [];
    const file = lockWith(
      [
        "Node.js|26.15.0|26.15.1|0|26.15.1|updated|C:/t/log",
        "Node.js|26.15.0|26.15.1|3010|26.15.0|restart|C:/t/log",
        "Node.js|26.15.0|26.15.1|0|26.15.0|kept|C:/t/log",
        "Node.js|26.15.0|26.15.1|1602|26.15.0|declined|C:/t/log",
        "Node.js|26.15.0|26.15.1|1603|26.15.0|restored|C:/t/log",
        "Node.js|26.15.0|26.15.1|1603|26.15.1|bootstrapped|C:/t/log",
        "Node.js|26.15.0|26.15.1|1603||failed|C:/t/log",
      ].join("\r\n"),
    );
    upgrade.reportResult({ file, log: (line) => lines.push(line) });
    expect(lines).toHaveLength(7);
    expect(lines[0]).toContain("was updated from 26.15.0 to 26.15.1");
    expect(lines[1]).toContain("restart Windows to finish");
    expect(lines[2]).toContain("was kept");
    expect(lines[2]).toContain("nothing was changed");
    expect(lines[3]).toContain("permission prompt");
    expect(lines[3]).toContain("declined");
    expect(lines[4]).toContain("was put back and answers");
    expect(lines[5]).toContain("for this Windows user");
    expect(lines[6]).toContain("FAIL");
    expect(lines[6]).toContain("NOT installed");
    expect(lines[6]).toContain("scripts\\setup-windows.cmd");
    expect(lines[6]).toContain("needs no npm");
    for (const line of lines) expect(line).not.toContain("winget upgrade");
    // The lines of the older helper (five fields, no phase) still read as before.
    const old = lockWith("npm|11.0.0|11.1.0|0|11.1.0\n");
    const oldLines: string[] = [];
    upgrade.reportResult({ file: old, log: (line) => oldLines.push(line) });
    expect(oldLines).toEqual([
      "[FRIDAY] ok       npm was updated from 11.0.0 to 11.1.0 after the last setup",
    ]);
  });

  it("compares versions by number, not by text", () => {
    const at = (upgrade as unknown as { atLeast: (a: string, b: string) => boolean }).atLeast;
    expect(at("26.13.1", "26.9.0")).toBe(true);
    expect(at("26.5.1", "26.13.1")).toBe(false);
    expect(at("26.13.1", "26.13.1")).toBe(true);
    expect(at("", "1.0.0")).toBe(false);
  });
});
