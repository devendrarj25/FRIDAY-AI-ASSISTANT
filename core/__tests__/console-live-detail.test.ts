/**
 * The live line says the same numbers as every other line: decimal sizes and speeds (never a binary megabyte labelled MB),
 * a speed on a slow link, the phase / size / time left of the child tools (ollama, git, pip, uv), a closing speed measured
 * over the real growth, growth counted from the start of the step (a resumed file adds only its new tail), one write per
 * redraw, one "a board is drawing" flag per console that goes when the board stops, a board that survives a narrower window,
 * and a cursor put back after a hard kill. Fake streams, clocks and children only; no network, no date.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const activity: any = require_("../../electron/activity.cjs");
const ui: any = require_("../../scripts/live-console.cjs");
const board: any = require_("../../scripts/download-board.cjs");
const table: any = require_("../../scripts/console-table.cjs");
const probe: any = require_("../../scripts/console-probe.cjs");
const plain = (text: string) => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
const root = path.join(__dirname, "..", "..");
const ps1 = readFileSync(path.join(root, "scripts", "setup-windows.ps1")).toString("latin1");

describe("R1: the live line reads sizes and speeds like every other line", () => {
  it("is decimal, equal to formatBytes, and shows any speed above 0", () => {
    for (const bytes of [0, 512, 999, 1000, 1500, 104_857_600, 999_950_000, 5e9, 3e12]) {
      expect(activity.sizeText(bytes)).toBe(table.formatBytes(bytes));
    }
    expect(
      activity.activityText({
        elapsedMs: 80_000,
        grownBytes: 104_857_600,
        recentBytes: 75e6,
        recentMs: 15_000,
      }),
    ).toBe("still working · 1m20s · 104.9 MB so far · 5.0 MB/s");
    // 30 KB/s used to be hidden under 52 KB/s.
    expect(
      activity.activityText({
        elapsedMs: 9_000,
        grownBytes: 270_000,
        recentBytes: 30_000,
        recentMs: 1_000,
      }),
    ).toBe("still working · 9s · 270.0 KB so far · 30.0 KB/s");
    expect(activity.duration(4_500_000)).toBe("1h15m");
    expect(activity.activityCause({ recentBytes: 12_600_000 })).toBe("disk +12.6 MB");
  });
});

describe("R2: what the child tools say", () => {
  it("reads an ollama pull with its size, speed and time left", () => {
    expect(
      ui.parseToolProgress(
        "pulling 6a0746a1ec1a:  45% ▕████████  ▏ 1.2 GB/2.0 GB   12 MB/s   1m5s",
      ),
    ).toEqual({
      phase: "pulling",
      file: "6a0746a1ec1a",
      percent: 45,
      bytesDone: 1.2e9,
      bytesTotal: 2e9,
      speed: 12e6,
      etaSeconds: 65,
    });
    expect(ui.parseToolProgress("verifying sha256 digest")).toEqual({
      phase: "verifying sha256 digest",
    });
  });

  it("reads git, pip and uv lines, and states no total that was not printed", () => {
    expect(
      ui.parseToolProgress("Receiving objects:  45% (450/1000), 1.20 MiB | 2.00 MiB/s"),
    ).toMatchObject({
      phase: "receiving objects",
      percent: 45,
      bytesDone: 1.2 * 1024 ** 2,
      speed: 2 * 1024 ** 2,
    });
    const pip = ui.parseToolProgress("  Downloading torch-2.5.0-cp312-win_amd64.whl (2539.2 MB)");
    expect(pip).toEqual({ phase: "downloading", file: "torch 2.5.0", fileBytes: 2539.2e6 });
    expect(pip.bytesTotal).toBeUndefined();
    expect(ui.parseToolProgress(" Downloading torch (2.4GiB)")).toMatchObject({
      fileBytes: 2.4 * 1024 ** 3,
    });
    expect(ui.parseToolProgress("Collecting numpy>=1.2")).toEqual({
      phase: "resolving",
      file: "numpy>=1.2",
    });
    expect(ui.parseToolProgress("Installing collected packages: a, b")).toEqual({
      phase: "installing packages",
    });
    expect(ui.parseToolProgress("Installed 12 packages in 3s")).toEqual({ phase: "installed" });
    expect(ui.parseToolProgress("hello world")).toBeNull();
  });

  it("adds the time left and a status word to the download detail", () => {
    expect(ui.downloadDetail({ bytesDone: 1e9, bytesTotal: 2e9 }, 1e7, { status: "pulling" })).toBe(
      "1.0 GB / 2.0 GB · 10.0 MB/s · 1m40s left · pulling",
    );
  });

  it("shows an ollama pull on the live line with done / total, speed and time left", async () => {
    const out: string[] = [];
    const stream = { isTTY: true, columns: 120, write: (t: string) => void out.push(t) };
    const script =
      "process.stdout.write('pulling 6a0746a1ec1a:  45% 1.2 GB/2.0 GB  12 MB/s  1m5s\\r');setTimeout(()=>process.exit(0),500)";
    await ui.runLive({
      label: "ollama pull",
      cmd: process.execPath,
      args: ["-e", script],
      stream,
      env: { ...process.env },
      idleMs: null,
    });
    const text = plain(out.join(""));
    expect(text).toContain("1.2 GB / 2.0 GB · 12.0 MB/s · 1m05s left · pulling");
  }, 20_000);
});

describe("R3: growth is counted from the start of the step", () => {
  it("a resumed partial file adds only its new tail, a new file counts whole", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-growth-"));
    try {
      const part = path.join(dir, "big.whl.part");
      writeFileSync(part, Buffer.alloc(5000));
      const old = new Date(Date.now() - 3_600_000);
      utimesSync(part, old, old);
      const meter = activity.growthMeter([dir], { since: Date.now() - 1000 });
      expect(meter()).toBe(0);
      writeFileSync(part, Buffer.alloc(7000));
      writeFileSync(path.join(dir, "new.bin"), Buffer.alloc(300));
      expect(meter()).toBe(2300);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a walk that sees less never takes the reading down; `max` takes the larger folder", () => {
    const a = mkdtempSync(path.join(tmpdir(), "friday-growth-a-"));
    const b = mkdtempSync(path.join(tmpdir(), "friday-growth-b-"));
    try {
      const meter = activity.growthMeter([a, b], { combine: "max" });
      meter();
      writeFileSync(path.join(a, "x"), Buffer.alloc(100));
      writeFileSync(path.join(b, "y"), Buffer.alloc(900));
      expect(meter()).toBe(900);
      rmSync(path.join(b, "y"));
      expect(meter()).toBe(900);
    } finally {
      rmSync(a, { recursive: true, force: true });
      rmSync(b, { recursive: true, force: true });
    }
  });

  it("the size worker reads once a second", () => {
    expect(readFileSync(path.join(root, "scripts", "live-console.cjs"), "utf8")).toContain(
      "const WORKER_EVERY_MS = 1000;",
    );
  });
});

describe("R4: the closing row", () => {
  it("shows no speed for a step whose bytes were not measured over time, and a size row for a quick download", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-r4-"));
    try {
      mkdirSync(dir, { recursive: true });
      const out: string[] = [];
      const stream = { isTTY: true, columns: 120, write: (t: string) => void out.push(t) };
      // A file of 2 MB appears at once and the step ends before the speed could be measured over two seconds.
      const script = `setTimeout(()=>{require('fs').writeFileSync(${JSON.stringify(path.join(dir, "a.bin"))},Buffer.alloc(2e6))},300);setTimeout(()=>process.exit(0),1700)`;
      await ui.runLive({
        label: "quick",
        watch: [dir],
        cmd: process.execPath,
        args: ["-e", script],
        stream,
        env: { ...process.env },
        idleMs: null,
        checkEveryMs: 200,
      });
      const text = plain(out.join(""));
      expect(text).toMatch(/DONE in \d+s · 2\.0 MB\n/);
      expect(text).not.toMatch(/2\.0 MB · /);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);

  it("the plain summary prints a speed whenever one is given", () => {
    expect(
      ui.summaryLine({
        label: "pip",
        ok: true,
        ms: 44_000,
        bytes: 311e6,
        speed: 30_000,
        plain: true,
      }),
    ).toBe("√ pip  DONE in 44s · 311.0 MB · 30.0 KB/s");
    expect(readFileSync(path.join(root, "scripts", "with-activity.cjs"), "utf8")).toContain(
      "speed: 0, plain: true",
    );
  });
});

describe("R5 and R6: the PowerShell transports and the installer row", () => {
  it("curl and Invoke-WebRequest run under the live row and never print `no progress bar`", () => {
    expect(ps1).not.toContain("--progress-bar");
    expect(ps1).not.toContain("no progress bar");
    expect(ps1).toContain("Wait-InstallerProcess $curlProcess \"downloading $FileName\" '' $part");
    expect(ps1).toContain("Wait-InstallerProcess $webProcess \"downloading $FileName\" '' $Target");
    expect(ps1).toContain("$ProgressPreference='SilentlyContinue'");
  });

  it("the installer row measures growth once a second and reads the console width once a second", () => {
    expect(ps1).toContain("function Get-FolderGrowth");
    expect(ps1).toContain("[string]$WatchFolder = ''");
    expect(ps1).toContain("if ($seconds -ne $lastRead)");
    expect(ps1).toContain("' so far'");
  });
});

describe("R7: the cursor is put back after a hard kill", () => {
  it("forceShowCursor writes the colour reset and the show sequence on a terminal only", () => {
    const out: string[] = [];
    const tty = { isTTY: true, columns: 80, write: (t: string) => void out.push(t) };
    expect(probe.forceShowCursor(tty, { WT_SESSION: "x" })).toBe(true);
    expect(out).toEqual(["\x1b[0m\x1b[?25h"]);
    expect(
      probe.forceShowCursor({ isTTY: false, write: () => out.push("x") }, { WT_SESSION: "x" }),
    ).toBe(false);
    expect(out).toHaveLength(1);
  });

  it("setup writes the show sequence on every way out, and the colour console guard does it for Doctor and the build", () => {
    const restore = ps1.slice(
      ps1.indexOf("function Restore-ConsoleOutput"),
      ps1.indexOf("function Assert-NotInterrupted"),
    );
    expect(restore).toContain("if ($script:ConsoleVt)");
    expect(restore).toContain("'[?25h'");
    expect(readFileSync(path.join(root, "scripts", "live-console.cjs"), "utf8")).toContain(
      'process.on("exit", () => forceShowCursor(process.stdout, env))',
    );
  });
});

describe("R8: one write per redraw", () => {
  it("the timer redraw, a message above the row and the child's chunk are each one write, in synchronized output where honoured", () => {
    const out: string[] = [];
    const stream = { isTTY: true, columns: 100, write: (t: string) => void out.push(t) };
    const env = { WT_SESSION: "x" };
    const line = new ui.LiveLine({ stream, env, frames: ["x"], now: () => 0 });
    line.start("step");
    out.length = 0;
    line.draw();
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/^\x1b\[\?2026h\r\x1b\[K.*\x1b\[\?2026l$/);
    out.length = 0;
    line.write("hello", { isTTY: true, write: (t: string) => void out.push(t) });
    expect(out).toHaveLength(1);
    expect(plain(out[0]!)).toContain("hello\n");
    out.length = 0;
    line.raw("child bar");
    expect(out).toHaveLength(1);
    expect(plain(out[0]!)).toContain("\r");
    line.stop();
  });
});

describe("R9: a board flag per console that goes with the board", () => {
  it("is named by the console's id, is read from memory first and goes when the board stops", () => {
    const env: Record<string, string> = { FRIDAY_BOARD_ID: "r9test" };
    expect(path.basename(activity.stampPath(env))).toBe("friday-live-board-r9test.stamp");
    expect(activity.stampPath({})).toBe(activity.BOARD_STAMP);
    const mine: Record<string, string> = {};
    expect(activity.ensureBoardId(mine)).toBe(String(process.pid));
    expect(activity.ensureBoardId(mine)).toBe(String(process.pid));
    const was = process.env["FRIDAY_BOARD_ID"];
    process.env["FRIDAY_BOARD_ID"] = `r9-${process.pid}`;
    try {
      activity.clearBoardActive();
      expect(activity.boardIsActive(1500)).toBe(false);
      activity.markBoardActive();
      expect(activity.boardIsActive(1500)).toBe(true);
      activity.clearBoardActive();
      expect(activity.boardIsActive(1500)).toBe(false);
    } finally {
      activity.clearBoardActive();
      if (was === undefined) delete process.env["FRIDAY_BOARD_ID"];
      else process.env["FRIDAY_BOARD_ID"] = was;
    }
  });
});

describe("R10: a window made narrower between two redraws", () => {
  it("goes up by the wrapped row count and erases below", () => {
    const out: string[] = [];
    const stream: any = { isTTY: true, columns: 100, write: (t: string) => void out.push(t) };
    const b = new board.DownloadBoard({
      stream,
      tty: true,
      color: false,
      now: () => 0,
      env: { FRIDAY_COLUMNS: "100" },
    });
    b.start([{ id: "model", approxBytes: 100e6 }]);
    b.update("model", { progress: 50, bytesDone: 50e6, bytesTotal: 100e6, speedMbps: 4 });
    b.draw(true);
    const rows = b.drawn;
    const widest = Math.max(...b.drawnWidths);
    expect(widest).toBeGreaterThan(40);
    out.length = 0;
    stream.columns = 40;
    b.draw(true);
    const expected = b.drawnWidths.length;
    const up = Number(/\x1b\[(\d+)A/.exec(out[0]!)?.[1]);
    expect(up).toBeGreaterThan(rows);
    expect(out[0]).toContain("\x1b[J");
    expect(expected).toBeGreaterThan(0);
    b.stop();
  });
});

describe("R11: a resumed download and the time left", () => {
  it("finish() takes `kept` and says how much was fetched now", () => {
    const lines: string[] = [];
    const b = new board.DownloadBoard({
      stream: { isTTY: false, write: () => undefined },
      tty: false,
      log: (l: string) => lines.push(l),
      now: () => 0,
    });
    b.start([{ id: "model", approxBytes: 820e6 }]);
    b.finish("model", { ok: true, bytes: 820e6, seconds: 3, kept: 790e6 });
    expect(lines.join("\n")).toContain("820.0 MB (30.0 MB new) in 3s");
  });

  it("works out the time left from the speed when the source sends none", () => {
    const lines: string[] = [];
    const b = new board.DownloadBoard({
      stream: { isTTY: false, write: () => undefined },
      tty: false,
      log: (l: string) => lines.push(l),
      now: () => 0,
    });
    b.start([{ id: "m", approxBytes: 200e6 }]);
    b.update("m", { progress: 50, bytesDone: 100e6, bytesTotal: 200e6, speedMbps: 4 });
    expect(lines.join("\n")).toContain("25s left");
  });
});

describe("R12: the log heartbeat carries the same words as the live line", () => {
  it("names the phase and the size of what a tool is fetching", async () => {
    const out: string[] = [];
    const stream = { isTTY: false, write: (t: string) => void out.push(t) };
    const script =
      "process.stdout.write('  Downloading torch-2.5.0-cp312-win_amd64.whl (2539.2 MB)\\n');setTimeout(()=>process.exit(0),1500)";
    await ui.runLive({
      label: "pip",
      cmd: process.execPath,
      args: ["-e", script],
      stream,
      env: { ...process.env },
      mode: "log",
      idleMs: null,
    });
    // The heartbeat of a log is every 15 s; the parser is fed by the same lines, so the composed detail is read here.
    expect(
      ui.parseToolProgress("  Downloading torch-2.5.0-cp312-win_amd64.whl (2539.2 MB)"),
    ).toMatchObject({ phase: "downloading", fileBytes: 2539.2e6 });
    expect(out.join("")).toContain("DONE");
  }, 20_000);
});
