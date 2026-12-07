/**
 * Packs for the EXE (scripts/stage-toolchain.cjs, scripts/wheelhouse.cjs): ONE row for each pack, ONE live row and ONE
 * closing row for all the Python wheels, in the board's own row format; never a bar per wheel. Fake streams and temp
 * folders only: no network, no date, no Windows.
 */
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "..", "..");
type Event = Record<string, unknown>;
const stage = require_("../../scripts/stage-toolchain.cjs") as {
  progressLine: (id: string, event: Event, tty: boolean, every?: boolean) => string;
  createStageReporter: (o: { stream: unknown; env?: object; now?: () => number }) => {
    download: (pack: Event) => (event: Event) => void;
    progress: (event: Event) => void;
    say: (line: string) => void;
    end: () => void;
  };
  stageBundledPacks: (o: Record<string, unknown>) => Promise<unknown>;
  versionLabel: (pack: Event, answer: Event) => string;
};
const wheelhouse = require_("../../scripts/wheelhouse.cjs") as {
  stageWheelhouse: (o: Record<string, unknown>) => Promise<unknown>;
  parseWheelFilename: (name: string) => { name: string; version: string } | null;
};

const MB = 1000 ** 2;
const strip = (text: string) => text.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
const made: string[] = [];
const temp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-stage-report-"));
  made.push(dir);
  return dir;
};
afterEach(() => {
  while (made.length) rmSync(made.pop()!, { recursive: true, force: true });
});
const sink = (isTTY = false) => {
  const chunks: string[] = [];
  return { isTTY, columns: 120, chunks, write: (t: string) => void chunks.push(t) };
};
const lineOf = (stream: { chunks: string[] }) =>
  strip(stream.chunks.join("")).split(/\r|\n/).filter(Boolean);

describe("progressLine is the board's row, not a second format", () => {
  const event = { progress: 48, bytesDone: 232 * MB, bytesTotal: 484 * MB, speedMbps: 9.8 };
  it("draws the same row as renderRow and ends a finished download with sha256 ok", () => {
    const board = require_("../../scripts/download-board.cjs") as {
      renderRow: (row: Event, idWidth?: number) => string;
    };
    expect(stage.progressLine("ggml-base", event, false, true)).toBe(
      board.renderRow(
        {
          id: "ggml-base",
          state: "running",
          percent: 48,
          bytesDone: 232 * MB,
          bytesTotal: 484 * MB,
          speed: 9.8,
          eta: 0,
        },
        14,
      ),
    );
    const done = stage.progressLine(
      "ggml-base",
      { progress: 100, verified: true, bytes: 141 * MB, seconds: 20, speed: 7.1 },
      false,
    );
    expect(done).toContain("DONE  141.0 MB in 20s  7.1 MB/s  sha256 ok");
  });

  it("source: the stager no longer builds a bar of its own", () => {
    const source = readFileSync(path.join(ROOT, "scripts/stage-toolchain.cjs"), "utf8");
    expect(source).not.toContain('"#".repeat');
    expect(source).not.toContain("eta ${");
    expect(source).toContain("renderRow");
  });
});

describe("the stage reporter", () => {
  it("prints one finished row per pack, with its size, time, speed and sha256 ok", () => {
    const out = sink();
    const reporter = stage.createStageReporter({ stream: out, env: {} });
    const onEvent = reporter.download({
      id: "python-embed",
      sha256: "a".repeat(64),
      digestSource: "vendor",
    });
    onEvent({ progress: 10, bytesDone: 1 * MB, bytesTotal: 10 * MB, speedMbps: 2 });
    onEvent({ progress: 50, bytesDone: 5 * MB, bytesTotal: 10 * MB, speedMbps: 2 });
    onEvent({ progress: 100, verified: true, bytes: 10 * MB, seconds: 5, speed: 2 });
    const lines = lineOf(out);
    expect(lines.at(-1)).toContain("python-embed");
    expect(lines.at(-1)).toContain("DONE  10.0 MB in 5s  2.0 MB/s  sha256 ok");
    expect(lines.filter((line) => line.includes("sha256 ok"))).toHaveLength(1);
  });

  it("a pack whose source published no digest says so and never prints sha256 ok", () => {
    const out = sink();
    const reporter = stage.createStageReporter({ stream: out, env: {} });
    const onEvent = reporter.download({ id: "get-pip", sha256: null, digestSource: "none" });
    onEvent({ progress: 100, verified: true, bytes: 2 * MB, seconds: 1, speed: 2 });
    const line = lineOf(out).at(-1) ?? "";
    expect(line).toContain("no vendor digest");
    expect(line).not.toContain("sha256 ok");
  });

  it("a header names a hash-only version by its file name, never by the hash", () => {
    const hash = "60ed5bc3dd14" + "a".repeat(52);
    expect(stage.versionLabel({ id: "ggml-base", file: "ggml-base.bin" }, { version: hash })).toBe(
      "ggml-base.bin",
    );
    expect(stage.versionLabel({ id: "node-win" }, { version: "24.1.0" })).toBe("24.1.0");
  });

  it("a pack already in the staging cache is one `ready  <size>  already on disk` row, no speed", () => {
    const out = sink();
    const reporter = stage.createStageReporter({ stream: out, env: {} });
    reporter.progress({ kind: "cached", id: "node-win", bytes: 30 * MB });
    const [line] = lineOf(out);
    expect(line).toContain("node-win");
    expect(line).toContain("KEPT  30.0 MB  already on disk");
    expect(line).not.toMatch(/MB\/s| in 0s/);
  });

  it("74 wheels are one live row (a line per ten percent in a log) and ONE closing line, never a bar per wheel", () => {
    const out = sink();
    let clock = 0;
    const reporter = stage.createStageReporter({ stream: out, env: {}, now: () => clock });
    const total = 74 * 5 * MB;
    reporter.progress({ kind: "plan", count: 74, bytes: total });
    for (let i = 1; i <= 74; i += 1) {
      const onEvent = reporter.download({ id: `wheel-${i}`, kind: "wheel" });
      clock += 1000;
      onEvent({ progress: 50, bytesDone: 2.5 * MB, bytesTotal: 5 * MB });
      reporter.progress({
        kind: "wheel",
        index: i,
        count: 74,
        name: `w${i}.whl`,
        bytes: 5 * MB,
        cached: false,
      });
    }
    reporter.progress({
      kind: "done",
      count: 74,
      bytes: total,
      downloaded: 74,
      downloadedBytes: total,
      seconds: 74,
    });
    const lines = lineOf(out);
    expect(lines.length).toBeLessThanOrEqual(14);
    expect(lines.every((line) => line.includes("python wheels"))).toBe(true);
    expect(lines.some((line) => /37\/74/.test(line))).toBe(true);
    expect(lines.join("\n")).not.toContain("wheel-1");
    const last = lines.at(-1)!;
    // On an 80-column console the count of wheels is the first extra to go; the size, time, speed and sha256 ok stay.
    expect(last).toContain("DONE  370.0 MB in 1m14s  5.0 MB/s  sha256 ok");
    expect(last.length).toBeLessThanOrEqual(79);
    expect(lines.filter((line) => line.includes("sha256 ok"))).toHaveLength(1);
  });

  it("wheels that all came from the cache close as ONE row `copied from cache` (no 0%..100% lines in a log), with no speed", () => {
    const out = sink();
    const reporter = stage.createStageReporter({ stream: out, env: {} });
    reporter.progress({ kind: "plan", count: 3, bytes: 15 * MB });
    for (let i = 1; i <= 3; i += 1)
      reporter.progress({
        kind: "wheel",
        index: i,
        count: 3,
        name: "x",
        bytes: 5 * MB,
        cached: true,
      });
    reporter.progress({
      kind: "done",
      count: 3,
      bytes: 15 * MB,
      downloaded: 0,
      downloadedBytes: 0,
      seconds: 1,
    });
    const all = lineOf(out);
    expect(all).toHaveLength(1);
    const last = all.at(-1)!;
    expect(last).toContain("3 wheels  15.0 MB  copied from cache");
    expect(last).not.toContain("already on disk");
    expect(last).not.toContain("MB/s");
  });

  it("a console redraws one row in place with `\\r` and a message goes above it without a stale copy", () => {
    const out = sink(true);
    let clock = 0;
    const reporter = stage.createStageReporter({
      stream: out,
      env: { NO_COLOR: "1" },
      now: () => clock,
    });
    reporter.progress({ kind: "plan", count: 4, bytes: 40 * MB });
    for (let i = 1; i <= 2; i += 1) {
      clock += 1000;
      reporter.progress({
        kind: "wheel",
        index: i,
        count: 4,
        name: "x",
        bytes: 10 * MB,
        cached: false,
      });
    }
    reporter.say("[FRIDAY] retry: the first source failed; trying the next source");
    const raw = out.chunks.join("");
    expect(raw).toContain("\r");
    expect(raw).toContain("\r\x1b[K[FRIDAY] retry");
    expect(raw).not.toMatch(/\x1b\[[0-9]+A/);
    reporter.end();
  });
});

describe("the wheel stager reports through `progress`", () => {
  it("sends plan, one event per wheel (cached or not) and done, and marks fetches as wheels", async () => {
    const bodies = [Buffer.from("first wheel body"), Buffer.from("second wheel body!")];
    const names = ["aaa-1.0.0-py3-none-any.whl", "bbb-2.0.0-py3-none-any.whl"];
    const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
    const lock = {
      schema: 1,
      platform: "win_amd64",
      index: "https://pypi.org/simple",
      requirements: "kernel/requirements.txt",
      pythonTags: ["cp312"],
      wheels: names.map((filename, i) => ({
        name: wheelhouse.parseWheelFilename(filename)!.name,
        version: wheelhouse.parseWheelFilename(filename)!.version,
        filename,
        url: `https://files.pythonhosted.org/packages/aa/bb/${filename}`,
        sha256: sha(bodies[i]!),
        bytes: bodies[i]!.length,
        tags: ["cp312"],
      })),
    };
    const kinds: string[] = [];
    const events: Event[] = [];
    const cacheDir = temp();
    const options = {
      lock,
      requirementsText: null,
      cacheDir,
      stageDir: temp(),
      mirrors: [],
      fetchImpl: async (url: string, { pack }: { pack: Event }) => {
        kinds.push(String(pack["kind"]));
        return { body: bodies[names.findIndex((name) => url.endsWith(name))]! };
      },
      progress: (event: Event) => void events.push(event),
    };
    await wheelhouse.stageWheelhouse(options);
    expect(kinds).toEqual(["wheel", "wheel"]);
    expect(events.map((e) => e["kind"])).toEqual(["plan", "wheel", "wheel", "done"]);
    expect(events[0]).toMatchObject({ count: 2, bytes: bodies[0]!.length + bodies[1]!.length });
    expect(events[1]).toMatchObject({ index: 1, count: 2, cached: false });
    expect(events.at(-1)).toMatchObject({ count: 2, downloaded: 2 });
    // The second run finds every wheel in the cache: no fetch, and the events say so.
    events.length = 0;
    kinds.length = 0;
    await wheelhouse.stageWheelhouse({ ...options, stageDir: temp() });
    expect(kinds).toEqual([]);
    expect(events.filter((e) => e["kind"] === "wheel").every((e) => e["cached"] === true)).toBe(
      true,
    );
    expect(events.at(-1)).toMatchObject({ downloaded: 0, downloadedBytes: 0 });
  });
});
