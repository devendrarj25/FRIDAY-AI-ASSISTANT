/**
 * The numbers the download board prints are honest: no scientific-notation time left, no bar stuck at 99% while a pull is
 * two thirds done, no unpacking speed read as a download speed, and the ids of a board are readable. The inputs are the
 * ones from the owner's setup log (a stalled 9b pull, 1.3 GB in 3m16s, a 23.3 KB file read as 112 B).
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const board = require_("../../scripts/download-board.cjs");
const table = require_("../../scripts/console-table.cjs");
const prefetch = require_("../../scripts/prefetch-models.cjs");
const live = require_("../../scripts/live-console.cjs");
const activity = require_("../../electron/activity.cjs");
const GB = 1000 ** 3;
const MB = 1000 ** 2;
const BAD = /e\+|e-\d|Infinity|NaN|\s-\d|\b(1[01]\d|[2-9]\d\d)%/;

const make = (columns = 80) => {
  let t = 1_000_000;
  const lines: string[] = [];
  const b = new board.DownloadBoard({
    stream: { isTTY: false, columns, write: (s: string) => lines.push(s) },
    tty: false,
    now: () => t,
    log: (l: string) => lines.push(l),
    env: { FRIDAY_COLUMNS: String(columns) },
  });
  return { b, lines, tick: (ms: number) => (t += ms) };
};

describe("the pull meter reads the bytes that arrive, not a decaying average", () => {
  it("a stalled and retried layer reads speed 0, no time left, and finite numbers everywhere", () => {
    let t = 0;
    const meter = prefetch.pullMeter(() => t);
    meter({ digest: "sha256:w", total: 6 * GB, completed: 0 });
    t = 10_000;
    const moving = meter({ digest: "sha256:w", total: 6 * GB, completed: 3 * GB });
    expect(moving.speedMbps).toBeGreaterThan(100);
    // Ollama retries a part: completed steps back and then hovers; events keep coming for ten minutes.
    let last: Record<string, unknown> = {};
    for (let i = 0; i < 1200; i += 1) {
      t += 500;
      last = meter({ digest: "sha256:w", total: 6 * GB, completed: i % 2 ? 2.9 * GB : 2.95 * GB });
    }
    expect(last["speedMbps"]).toBe(0);
    expect(last["etaSeconds"]).toBeUndefined();
    for (const value of Object.values(last))
      if (typeof value === "number") expect(Number.isFinite(value)).toBe(true);
    // The bar keeps its high-water mark: it never steps back.
    expect(last["bytesDone"]).toBe(3 * GB);
  });

  it("the first event of a resumed pull is the baseline: 3.1 GB already on disk is no speed", () => {
    let t = 0;
    const meter = prefetch.pullMeter(() => t);
    const first = meter({ digest: "sha256:w", total: 6.6 * GB, completed: 3.1 * GB });
    expect(first.speedMbps).toBeUndefined();
    t = 2000;
    const next = meter({ digest: "sha256:w", total: 6.6 * GB, completed: 3.1 * GB + 6 * MB });
    expect(next.speedMbps).toBeCloseTo(3, 1);
    expect(next.bytesFetched).toBe(6 * MB);
  });

  it("a long slow crawl promises a time only while it is within 99 hours", () => {
    let t = 0;
    const meter = prefetch.pullMeter(() => t);
    meter({ digest: "sha256:w", total: 6 * GB, completed: 0 });
    let out: Record<string, number> = {};
    for (let i = 1; i <= 60; i += 1) {
      t += 1000;
      out = meter({ digest: "sha256:w", total: 6 * GB, completed: i * 5000 });
    }
    // 5 KB/s is under the floor: no time left at all (not 1e+73 hours).
    expect(out["etaSeconds"]).toBeUndefined();
    expect(out["speedMbps"]).toBeGreaterThan(0);
    expect(out["speedMbps"]).toBeLessThan(0.01);
  });
});

describe("the slow-pull note", () => {
  const run = (speedMbps: number, minutes: number, extra: Record<string, unknown> = {}) => {
    let t = 0;
    const said: string[] = [];
    const watch = prefetch.slowPullWatch({
      tag: "qwen3.5:9b",
      now: () => t,
      say: (l: string) => said.push(l),
    });
    for (let s = 0; s <= minutes * 60; s += 5) {
      t = s * 1000;
      watch({ speedMbps, bytesDone: 3 * GB, bytesTotal: 6.6 * GB, ...extra });
    }
    return said;
  };
  it("says one calm line for a crawl and never repeats it within ten minutes", () => {
    const said = run(0.9, 9);
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/qwen3\.5:9b is arriving at 0\.9 MB\/s/);
    expect(said[0]).toMatch(/Ctrl\+C/);
    expect(said[0]).not.toMatch(/skipped|optional|offered|FAILED/i);
    expect(run(0.9, 14)).toHaveLength(2);
  });
  it("a fast stream, or a pull about to finish, says nothing", () => {
    expect(run(25, 30)).toEqual([]);
    expect(run(0.9, 30, { bytesDone: 6.6 * GB - 60 * MB })).toEqual([]);
  });
});

describe("the board never prints a number it cannot stand behind", () => {
  it("the 1e73-hour time left and a missing speed are not printed", () => {
    const { b, tick } = make();
    b.start([{ id: "qwen3.5:9b", approxBytes: 6.6 * GB }]);
    tick(1000);
    b.update("qwen3.5:9b", {
      progress: 56,
      bytesDone: 3.7 * GB,
      bytesTotal: 6.6 * GB,
      etaSeconds: 1.0565e73 * 3600,
    });
    const row = b.frame()[0];
    expect(row).not.toMatch(BAD);
    expect(row).toContain(">99h left");
  });

  const fields = ["progress", "bytesDone", "bytesTotal", "speedMbps", "etaSeconds"];
  for (const bad of [Number.NaN, Infinity, -1, 1e300, 150]) {
    it(`every numeric field of update and finish takes ${String(bad)} without printing it`, () => {
      for (const field of fields) {
        const { b, lines, tick } = make();
        b.start([
          { id: "a", approxBytes: 100 * MB },
          { id: "b", approxBytes: 100 * MB },
        ]);
        tick(1000);
        b.update("a", {
          progress: 40,
          bytesDone: 40 * MB,
          bytesTotal: 100 * MB,
          speedMbps: 5,
          etaSeconds: 12,
          [field]: bad,
        });
        for (const text of b.frame()) {
          expect(text, `${field}=${String(bad)}`).not.toMatch(BAD);
          expect(table.displayWidth(text)).toBeLessThanOrEqual(79);
        }
        b.finish("a", { ok: true, bytes: bad, seconds: bad, speed: bad });
        for (const text of [...b.frame(), ...lines])
          expect(text, `finish ${String(bad)}`).not.toMatch(BAD);
        b.stop();
      }
    });
  }

  it("speedText never uses an exponent and clock caps at 99h", () => {
    for (const v of [1e30, Infinity, -1, Number.NaN, 0.0001, 99999])
      expect(board.speedText(v)).not.toMatch(BAD);
    expect(board.clock(1e12)).toBe(">99h");
    expect(board.clock(Infinity)).not.toMatch(BAD);
  });
});

describe("the ALL percent is the live share", () => {
  it("a small first layer and then the big one end at about 69%, never at 99%", () => {
    const { b, tick } = make();
    b.start([
      { id: "a", approxBytes: 2.7 * GB },
      { id: "b", approxBytes: 6.6 * GB },
    ]);
    tick(1000);
    b.update("a", { progress: 100, bytesDone: 2.7 * GB, bytesTotal: 2.7 * GB });
    b.finish("a", { ok: true, bytes: 2.7 * GB, seconds: 100 });
    expect(b.total().percent).toBeCloseTo(0.29, 1);
    b.update("b", { progress: 100, bytesDone: 1200, bytesTotal: 1200 });
    expect(b.total().percent).toBeLessThanOrEqual(0.99);
    b.update("b", { progress: 56, bytesDone: 3.7 * GB, bytesTotal: 6.6 * GB });
    const share = (2.7 + 3.7) / (2.7 + 6.6);
    expect(b.total().percent).toBeCloseTo(share, 1);
    expect(b.total().percent).toBeLessThanOrEqual(share + 0.01);
  });
  it("a pull that says its total grows keeps the plan's size until the layers are all listed", () => {
    const { b, tick } = make();
    b.start([
      { id: "a", approxBytes: 2.7 * GB },
      { id: "b", approxBytes: 6.6 * GB },
    ]);
    tick(1000);
    b.finish("a", { ok: true, bytes: 2.7 * GB, seconds: 100 });
    b.update("b", { progress: 100, bytesDone: 1200, bytesTotal: 1200, totalGrows: true });
    expect(b.total().percent).toBeLessThan(0.31);
    b.update("b", { progress: 56, bytesDone: 3.7 * GB, bytesTotal: 3.8 * GB, totalGrows: true });
    expect(b.total().percent).toBeCloseTo((2.7 + 3.7) / 9.3, 1);
  });
  it("a failed row still caps the bar at 99%", () => {
    const { b } = make();
    b.start([{ id: "a", approxBytes: 100 * MB }]);
    b.update("a", { progress: 50, bytesDone: 50 * MB, bytesTotal: 100 * MB });
    b.finish("a", { ok: false, note: "HTTP 503" });
    expect(b.total().percent).toBeLessThanOrEqual(0.99);
  });
});

describe("the ids of a board stay readable", () => {
  const ids = [
    "stt-large-v3-turbo",
    "hinglish-trelis",
    "hindi-fast-ear",
    "stream-en-nemotron",
    "speaker-wespeaker",
    "torch-2.11.0+cu130-cp314-cp314-win_amd64.whl",
    "cudart-cuda-13.5-x64",
  ];
  it("a wheel keeps its name and version, a name keeps its family and its end", () => {
    expect(table.shortId(ids[5], 20)).toBe("torch-2.11.0+cu130");
    const cut = table.shortId("hinglish-whisper-large-v3-trelis-q8", 20);
    expect(cut).toMatch(/^hinglish-wh….*q8$/);
    expect(table.displayWidth(cut)).toBe(20);
  });
  it("two ids on one board never print the same", () => {
    const names = [
      "stt-large-v3-turbo-int8-a",
      "stt-large-v3-turbo-int8-b",
      "stt-large-v3-turbo-fp16-a",
    ];
    const map = table.shortIds(names, 16);
    expect(new Set(map.values()).size).toBe(names.length);
  });
  it("the board prints the reported ids whole at 80 columns, and no row is wider than the console", () => {
    const { b, tick } = make(80);
    b.start(ids.map((id) => ({ id, approxBytes: 100 * MB })));
    tick(1000);
    for (const id of ids)
      b.update(id, {
        progress: 56,
        bytesDone: 56 * MB,
        bytesTotal: 100 * MB,
        speedMbps: 5,
        etaSeconds: 30,
      });
    const frame = b.frame();
    const text = frame.join("\n");
    for (const id of ids.slice(0, 5)) expect(text).toContain(id);
    expect(text).toContain("torch-2.11.0+cu130");
    expect(text).not.toContain("win_amd64");
    for (const line of frame) expect(table.displayWidth(line)).toBeLessThanOrEqual(79);
    // The ALL line stands in the same column as the rows: its bar starts where theirs do.
    const bars = frame.map((line: string) => line.indexOf("["));
    expect(new Set(bars).size).toBe(1);
  });
  it("the worst-case running row still fits with the longest id the board allows", () => {
    for (const width of [70, 80, 81]) {
      const { b, tick } = make(width);
      const id = "x".repeat(60);
      b.start([{ id, approxBytes: 99.9 * GB }]);
      tick(1000);
      b.update(id, {
        progress: 99,
        bytesDone: 99.9 * GB,
        bytesTotal: 99.9 * GB,
        speedMbps: 99.9,
        etaSeconds: 5999,
      });
      for (const line of b.frame()) expect(table.displayWidth(line)).toBeLessThanOrEqual(width - 1);
    }
  });
});

describe("a closing line never mistakes disk writes for a download speed", () => {
  it("1.3 GB over 196 s with growth only in the last 4 s has no speed; a long even transfer does", () => {
    const first = { at: 192_000, bytes: 0 };
    expect(
      live.growthSpeed({ ms: 196_000, bytes: 1.3 * GB, first, last: 196_000, kind: "pip" }),
    ).toBe(0);
    expect(
      live.growthSpeed({ ms: 196_000, bytes: 1.3 * GB, first, last: 196_000, kind: "electron" }),
    ).toBe(0);
    expect(
      live.growthSpeed({
        ms: 24_000,
        bytes: 3 * GB,
        first: { at: 20_000, bytes: 0 },
        last: 24_000,
        kind: undefined,
      }),
    ).toBe(0);
    const even = live.growthSpeed({
      ms: 60_000,
      bytes: 300 * MB,
      first: { at: 2000, bytes: 0 },
      last: 58_000,
      kind: "electron",
    });
    expect(even).toBeGreaterThan(5 * MB);
    expect(
      live.growthSpeed({
        ms: 10_000,
        bytes: 3 * GB,
        first: { at: 0, bytes: 0 },
        last: 10_000,
        kind: undefined,
      }),
    ).toBe(0);
  });
  it("an install step names its size as installed, with no MB/s", () => {
    const line = live.summaryLine({
      label: "pip",
      ok: true,
      ms: 196_000,
      bytes: 1.3 * GB,
      speed: 0,
      plain: true,
      sizeWord: "installed ",
    });
    expect(line).toContain("installed 1.3 GB");
    expect(line).not.toContain("/s");
  });
  it("a file written after `since` counts whole even when the first reading comes after it finished", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "growth-"));
    try {
      const old = path.join(dir, "old.part");
      fs.writeFileSync(old, Buffer.alloc(5000));
      const past = new Date(Date.now() - 60_000);
      fs.utimesSync(old, past, past);
      const since = Date.now() - 10_000;
      fs.writeFileSync(path.join(dir, "gguf.py"), Buffer.alloc(23_300));
      fs.writeFileSync(path.join(dir, "tiny.py"), Buffer.alloc(112));
      const meter = activity.growthMeter([dir], { since });
      expect(meter()).toBe(23_300 + 112);
      fs.appendFileSync(old, Buffer.alloc(700));
      expect(meter()).toBe(23_300 + 112 + 700);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  it("the electron download watches the cache only, so the zip is not counted twice", () => {
    const src = fs.readFileSync(path.join(root, "scripts/ensure-electron.cjs"), "utf8");
    expect(src).toMatch(/const watched = \[cache\]\.filter\(Boolean\);/);
  });
});
