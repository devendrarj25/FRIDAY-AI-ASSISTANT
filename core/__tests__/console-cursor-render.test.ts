/**
 * The console does not blink or flicker: the cursor is hidden while a live row or board redraws and shown again on every way
 * out, a message above a live row is one write, a download row is cut to the console, speeds read in one unit and are never
 * `0.0 MB/s`, a resumed download says what was fetched now, the ALL line is honest when no size is known, the stage head bar
 * matches setup, and Doctor's probes and the PowerShell waits run under a live row. Fake streams, clocks and processes only.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const probe: any = require_("../../scripts/console-probe.cjs");
const ui: any = require_("../../scripts/live-console.cjs");
const board: any = require_("../../scripts/download-board.cjs");
const table: any = require_("../../scripts/console-table.cjs");
const fetchFile: any = require_("../../scripts/fetch-file.cjs");
const plain = (text: string) => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
const HIDE = "\x1b[?25l";
const SHOW = "\x1b[?25h";
const VT = { WT_SESSION: "x" };

function fakeTty(columns = 100) {
  const out: string[] = [];
  return { out, isTTY: true, columns, write: (t: string) => void out.push(t) };
}

describe("hideCursor, showCursor and restoreConsole", () => {
  it("hides once on a terminal with escape sequences and shows again once", () => {
    const stream = fakeTty();
    expect(probe.hideCursor(stream, VT)).toBe(true);
    expect(probe.hideCursor(stream, VT)).toBe(true);
    expect(stream.out).toEqual([HIDE]);
    probe.showCursor(stream);
    probe.showCursor(stream);
    expect(stream.out).toEqual([HIDE, SHOW]);
  });

  it("writes nothing to a log file, a pipe or a console without escape sequences", () => {
    const pipe = { isTTY: false, write: () => assertNever() };
    expect(probe.hideCursor(pipe, VT)).toBe(false);
    const dumb = fakeTty();
    expect(probe.hideCursor(dumb, { TERM: "dumb" })).toBe(false);
    expect(dumb.out).toEqual([]);
  });

  it("on exit, a crash or a signal the erasers run, then the colour is reset and the cursor shown", () => {
    const stream = fakeTty();
    const proc: any = new EventEmitter();
    proc.platform = "win32";
    proc.exit = (code: number) => void (proc.exited = code);
    let erased = 0;
    probe.hideCursor(stream, VT, { proc, erase: () => (erased += 1) });
    expect(proc.listenerCount("exit")).toBe(1);
    expect(proc.listenerCount("uncaughtExceptionMonitor")).toBe(1);
    expect(proc.listenerCount("SIGBREAK")).toBe(1);
    proc.emit("uncaughtExceptionMonitor", new Error("boom"));
    expect(erased).toBe(1);
    expect(stream.out.at(-1)).toBe(`\x1b[0m${SHOW}`);
    // A second restore has nothing left to do.
    proc.emit("exit", 1);
    expect(stream.out.filter((t) => t.endsWith(SHOW))).toHaveLength(1);
    // Ctrl+C with no other handler ends the process the way Node.js would, with the cursor back.
    probe.hideCursor(stream, VT, { proc });
    proc.emit("SIGINT");
    expect(proc.exited).toBe(130);
    expect(stream.out.at(-1)).toBe(`\x1b[0m${SHOW}`);
  });

  it("holds a frame in synchronized output only where the terminal honours it", () => {
    expect(probe.synchronized("x", { WT_SESSION: "1" })).toBe("\x1b[?2026hx\x1b[?2026l");
    expect(probe.synchronized("x", {})).toBe("x");
  });
});

function assertNever(): never {
  throw new Error("must not write");
}

describe("the live line", () => {
  it("hides the cursor on start, shows it on stop, before the closing line", () => {
    const stream = fakeTty();
    const live = new ui.LiveLine({ stream, env: VT, frames: ["x"], now: () => 0 });
    live.start("pip");
    expect(stream.out[0]).toBe(HIDE);
    live.stop("done");
    const joined = stream.out.join("");
    expect(joined.indexOf(SHOW)).toBeGreaterThan(-1);
    expect(joined.indexOf(SHOW)).toBeLessThan(joined.indexOf("done\n"));
  });

  it("prints a message above the row in ONE write (erase, text, new frame), so the row is never blank", () => {
    const stream = fakeTty();
    const live = new ui.LiveLine({ stream, env: VT, frames: ["x"], now: () => 0 });
    live.start("pip");
    stream.out.length = 0;
    live.write("collected numpy");
    expect(stream.out).toHaveLength(1);
    const text = stream.out[0]!;
    expect(text.startsWith("\x1b[?2026h\r\x1b[K")).toBe(true);
    expect(plain(text)).toContain("collected numpy\n");
    expect(text.endsWith("\x1b[?2026l")).toBe(true);
    live.stop();
  });

  it("wipes a frozen frame when the process ends while a row is drawn", () => {
    const stream = fakeTty();
    const proc: any = new EventEmitter();
    const live = new ui.LiveLine({ stream, env: VT, frames: ["x"], now: () => 0 });
    probe.hideCursor(stream, VT, { proc, erase: live.wipe });
    live.start("pip");
    stream.out.length = 0;
    probe.restoreConsole();
    expect(stream.out.join("")).toContain("\r\x1b[K");
    expect(stream.out.join("")).toContain(SHOW);
  });
});

describe("the download board", () => {
  const make = () => {
    const stream = fakeTty(100);
    let clock = 0;
    const b = new board.DownloadBoard({
      stream,
      env: VT,
      now: () => clock,
      intervalMs: 250,
    });
    return { stream, b, tick: (ms: number) => (clock += ms) };
  };

  it("hides the cursor on the first draw and shows it when it stops", () => {
    const { stream, b } = make();
    b.start([{ id: "node", approxBytes: 30e6 }]);
    expect(stream.out[0]).toBe(HIDE);
    expect(stream.out.filter((t) => t === HIDE)).toHaveLength(1);
    b.stop();
    expect(stream.out.at(-1)).toBe(SHOW);
  });

  it("a message above the board is ONE write: board taken down, message, board drawn again", () => {
    const { stream, b, tick } = make();
    b.start([{ id: "node", approxBytes: 30e6 }]);
    tick(1000);
    stream.out.length = 0;
    b.say("[FRIDAY] mirror changed");
    expect(stream.out).toHaveLength(1);
    expect(stream.out[0]).toContain("\x1b[2A\x1b[J");
    expect(plain(stream.out[0]!)).toContain("[FRIDAY] mirror changed\n");
    expect(plain(stream.out[0]!)).toContain("ALL");
    b.stop();
  });

  it("the ALL line with no known size shows bytes and speed, no `0 B/0 B` and no percent", () => {
    const { b, tick } = make();
    b.start([{ id: "model" }]);
    tick(1000);
    b.update("model", { done: 123.4e6, total: null, speedBps: 12.3e6, phase: "downloading" });
    const text = board.renderOverall(b.total(), 100);
    expect(text).toContain("123.4 MB");
    expect(text).toContain("12.3 MB/s");
    expect(text).not.toContain("0 B/0 B");
    expect(text).not.toMatch(/\d+%/);
    b.stop();
  });

  it("the ALL percent follows the true share when a real size replaces a guess, only moves forward while the total holds, and is not 100% before every file is ready", () => {
    const { b, tick } = make();
    b.start([
      { id: "a", approxBytes: 100e6 },
      { id: "b", approxBytes: 100e6 },
    ]);
    tick(1000);
    b.update("a", { bytesDone: 50e6, bytesTotal: 0, progress: 50, speedMbps: 5 });
    const first = b.total().percent;
    // The real size is far bigger than the guess: the step is further from done than the guess said, and the bar says so
    // (the old high-water mark would have kept 25%; the true share is 50 of 500 MB).
    expect(first).toBeCloseTo(0.25, 5);
    b.update("a", { bytesDone: 50e6, bytesTotal: 400e6, progress: 12.5, speedMbps: 5 });
    expect(b.total().percent).toBeCloseTo(50e6 / 500e6, 5);
    // While the total holds still the bar only moves forward, and a reading that steps back does not pull it back.
    b.update("a", { bytesDone: 100e6, bytesTotal: 400e6, progress: 25, speedMbps: 5 });
    const ahead = b.total().percent;
    expect(ahead).toBeCloseTo(100e6 / 500e6, 5);
    b.update("a", { bytesDone: 90e6, bytesTotal: 400e6, progress: 22.5, speedMbps: 5 });
    expect(b.total().percent).toBeGreaterThanOrEqual(ahead);
    // A guess that was too small is not 100% while the file still arrives.
    const small = make();
    small.b.start([{ id: "x", approxBytes: 10e6 }]);
    small.b.update("x", { bytesDone: 30e6, bytesTotal: 0, progress: 0, speedMbps: 5 });
    expect(small.b.total().bytesTotal).toBeGreaterThanOrEqual(30e6);
    expect(small.b.total().percent).toBeLessThan(1);
    small.b.stop();
    b.stop();
  });
});

describe("speeds and times in rows", () => {
  it("a slow link reads in KB/s, never 0.0 MB/s, on the live row and on the closing row", () => {
    expect(board.speedText(0.03)).toBe("30.0 KB/s");
    expect(board.speedText(12.34)).toBe("12.3 MB/s");
    const live = board.renderRow(
      {
        id: "node",
        state: "running",
        percent: 3,
        bytesDone: 1.2e6,
        bytesTotal: 40e6,
        speed: 0.03,
        eta: 1300,
      },
      16,
    );
    expect(live).toContain("30.0 KB/s");
    expect(live).not.toContain("0.0 MB/s");
    const done = board.renderRow(
      { id: "node", state: "done", bytesTotal: 1.2e6, seconds: 40, sha: true },
      16,
    );
    expect(done).toContain("30.0 KB/s");
    const coloured = board.paint(live, "running");
    expect(coloured).toContain("\x1b[35m30.0 KB/s");
  });

  it("the last fraction of a second reads `<1s left`, not `0s left`", () => {
    const row = board.renderRow(
      {
        id: "node",
        state: "running",
        percent: 99,
        bytesDone: 39e6,
        bytesTotal: 40e6,
        speed: 40,
        eta: 0.3,
      },
      16,
    );
    expect(row).toContain("<1s left");
    expect(row).not.toContain(" 0s left");
  });

  it("a resumed download says how much was fetched now and how much was already there", () => {
    const row = board.renderRow(
      {
        id: "model",
        state: "done",
        bytesTotal: 820e6,
        kept: 790e6,
        seconds: 3,
        speed: 10,
        sha: true,
      },
      16,
    );
    expect(row).toContain("820.0 MB (30.0 MB new) in 3s");
    expect(row).toContain("10.0 MB/s");
    expect(
      board.renderRow(
        {
          id: "model",
          state: "done",
          bytesTotal: 820e6,
          kept: 790e6,
          seconds: 3,
          speed: 10,
          sha: true,
        },
        16,
        70,
      ),
    ).toContain("30.0 MB new in 3s");
    const whole = board.renderRow(
      { id: "model", state: "done", bytesTotal: 820e6, seconds: 3, speed: 273 },
      16,
    );
    expect(whole).not.toContain("resumed");
  });
});

describe("the direct download row (fetch-file)", () => {
  it("is cut to the console so a narrow window never wraps it, and hides the cursor", () => {
    const stream = fakeTty(70);
    let clock = 0;
    const draw = fetchFile.makeReporter(
      "python-installer.exe",
      stream,
      { ...VT, FRIDAY_COLUMNS: "70" },
      () => clock,
    );
    draw({ bytesDone: 0, bytesTotal: 1.2e9 });
    clock = 1000;
    draw({ bytesDone: 820e6, bytesTotal: 1.2e9 });
    expect(stream.out[0]).toBe(HIDE);
    const rows = stream.out
      .filter((t) => t.startsWith("\r"))
      .map((t) => plain(t.replace(/^\r/, "").replace("\x1b[K", "")));
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(table.displayWidth(row), row).toBeLessThanOrEqual(69);
  });

  it("the live speed uses 1,000,000 bytes per MB, the same unit as the closing speed", () => {
    const stream = fakeTty(100);
    let clock = 0;
    const draw = fetchFile.makeReporter("node.msi", stream, { ...VT }, () => clock);
    for (let step = 0; step <= 3; step += 1) {
      clock = step * 1000;
      draw({ bytesDone: step * 100e6, bytesTotal: 1e9 });
    }
    const last = plain(stream.out.filter((t) => t.startsWith("\r")).at(-1)!);
    expect(last).toContain("100.0 MB/s");
  });

  it("a resumed file's closing row separates this run's bytes from the kept part", () => {
    const stream = fakeTty(100);
    let clock = 0;
    const draw = fetchFile.makeReporter("node.msi", stream, { ...VT }, () => clock);
    draw({ bytesDone: 790e6, bytesTotal: 820e6 });
    clock = 3000;
    draw({ bytesDone: 820e6, bytesTotal: 820e6 }, "done", { sha: true });
    expect(plain(stream.out.join(""))).toContain("820.0 MB (30.0 MB new) in 3s");
  });
});

describe("the stage head of Doctor and the build", () => {
  it("draws the same bar as the setup head: up to 24 cells, what the line has left", () => {
    const head = plain(ui.colorize("[FRIDAY] doctor 4/10: speech, voice and chat models"));
    const cells = (head.match(/▬/g) || []).length;
    expect(cells).toBeGreaterThan(12);
    expect(cells).toBeLessThanOrEqual(24);
    expect(table.displayWidth(head)).toBeLessThanOrEqual(table.lineWidth());
    const short = plain(ui.colorize("[FRIDAY] build 3/13: pack"));
    expect((short.match(/▬/g) || []).length).toBe(24);
  });
});

describe("Doctor's probes run under a live row", () => {
  it("captureLive resolves the captured output of a child and never rejects", async () => {
    const doctor: any = require_("../../scripts/doctor.cjs");
    const result = await doctor.captureLive(
      "checking",
      "-e",
      ["console.log(JSON.stringify({rows: []}))"],
      { env: { ...process.env, FRIDAY_ACTIVITY: "0" } },
    );
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ rows: [] });
    const missing = await doctor.captureLive("checking", "/no/such/script.cjs", [], {
      env: { ...process.env, FRIDAY_ACTIVITY: "0" },
    });
    expect(missing.status).not.toBe(0);
  });
});

describe("setup-windows.ps1 waits", () => {
  const ps1 = readFileSync("scripts/setup-windows.ps1", "utf8");
  const wait = ps1.slice(
    ps1.indexOf("function Wait-InstallerProcess"),
    ps1.indexOf("# Exit codes of installers"),
  );

  it("hides the cursor and restores it in a finally, cuts the row to the console and wipes with ESC[K", () => {
    expect(wait).toContain("[Console]::CursorVisible = $false");
    expect(wait).toMatch(/finally \{[^]*CursorVisible = \$true/);
    expect(wait).toContain("Get-LineWidth");
    expect(wait).toContain("[char]27");
    expect(wait).toContain("FRIDAY_CODEPAGE");
    expect(wait).not.toMatch(/\$erase = 78/);
  });

  it("the winget fallback of a PC without Node.js runs under the same live row", () => {
    const fallback = ps1.slice(
      ps1.indexOf("function Invoke-WingetQuiet"),
      ps1.indexOf("function Repair-Winget") > 0 ? ps1.indexOf("# winget is missing") : undefined,
    );
    expect(fallback).toContain("Start-Process -FilePath 'winget.exe'");
    expect(fallback).toContain("Wait-InstallerProcess $process $Label");
    expect(fallback).toContain("$script:InstallerTimedOut");
  });

  it("stays 7-bit ASCII with CRLF line ends", () => {
    expect(/[^\x00-\x7f]/.test(ps1)).toBe(false);
    expect(ps1.split("\n").every((line) => line === "" || line.endsWith("\r"))).toBe(true);
  });
});
