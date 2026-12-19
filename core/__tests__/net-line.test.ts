/**
 * This PC's line, as the download engines read it: the tier comes from what was measured (the files this run already
 * fetched, else the host probe), the knobs come from config/net-line-tiers.json, and the byte counter that feeds it never
 * counts what a resumed file already had. Fixtures only: no network, a temp root.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
type Profile = {
  tier: string;
  bps: number;
  measured: boolean;
  source: string;
  stallMs: number;
  retries: number;
  connections: number;
  deferOptional: number | null;
  useHubClient: boolean;
  hfXetHighPerformance: boolean;
  answerTimeoutMs: number;
};
const netLine = require_("../../electron/net-line.cjs") as {
  lineProfile: (root: string, o?: Record<string, unknown>) => Profile;
  tierOf: (bps: number) => string;
  sampledBps: (samples: unknown[], config?: Record<string, unknown>, now?: number) => number;
  concurrentReadings: (
    samples: Record<string, number>[],
  ) => { bytes: number; seconds: number; bps: number; end: number }[];
  tiersConfig: () => Record<string, unknown>;
};
const runBytes = require_("../../electron/run-bytes.cjs") as {
  add: (engine: string, bytes: number, o?: Record<string, unknown>) => number;
  sample: (engine: string, s: Record<string, unknown>, o?: Record<string, unknown>) => boolean;
  counter: (
    engine: string,
    o?: Record<string, unknown>,
  ) => {
    update: (done: number) => number;
    finish: (o: Record<string, unknown>) => number;
  };
  read: (o?: Record<string, unknown>) => {
    runId: string;
    total: number;
    engines: Record<string, number>;
    samples: { engine: string; bytes: number; seconds: number }[];
  };
  flush: (o?: Record<string, unknown>) => boolean;
  fileOf: (root: string) => string;
};

const roots: string[] = [];
const fresh = () => {
  const dir = mkdtempSync(join(tmpdir(), "net-line-"));
  roots.push(dir);
  return dir;
};
afterEach(() => {
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
});
const MB = 1_000_000;

describe("lineProfile tiers", () => {
  it("a PC nothing was measured on is an ordinary line, never a guess at slow", () => {
    const got = netLine.lineProfile(fresh(), { env: {} });
    expect(got.tier).toBe("ok");
    expect(got.measured).toBe(false);
    expect(got.source).toBe("none");
  });

  it("the tier follows the speed of the finished files: fast, ok, slow, crawl", () => {
    const at = (bytes: number, seconds: number) =>
      netLine.lineProfile(fresh(), { env: {}, samples: [{ bytes, seconds }] });
    expect(at(80 * MB, 4).tier).toBe("fast"); // 20 MB/s
    expect(at(40 * MB, 20).tier).toBe("ok"); // 2 MB/s
    expect(at(12 * MB, 24).tier).toBe("slow"); // 0.5 MB/s
    expect(at(12 * MB, 360).tier).toBe("crawl"); // 33 KB/s
    expect(at(12 * MB, 360).source).toBe("downloads");
  });

  it("a file under a megabyte says nothing about the line", () => {
    const got = netLine.lineProfile(fresh(), {
      env: {},
      samples: [{ bytes: 20_000, seconds: 40 }],
    });
    expect(got.measured).toBe(false);
    expect(got.tier).toBe("ok");
  });

  it("a slower line waits longer, asks again more often and opens fewer connections", () => {
    const fast = netLine.lineProfile(fresh(), { env: { FRIDAY_LINE_TIER: "fast" } });
    const crawl = netLine.lineProfile(fresh(), { env: { FRIDAY_LINE_TIER: "crawl" } });
    expect(crawl.stallMs).toBeGreaterThan(fast.stallMs);
    expect(crawl.retries).toBeGreaterThan(fast.retries);
    expect(crawl.connections).toBeLessThan(fast.connections);
    expect(crawl.useHubClient).toBe(false);
    expect(crawl.deferOptional).not.toBeNull();
    expect(fast.deferOptional).toBeNull();
    expect(crawl.answerTimeoutMs).toBeGreaterThanOrEqual(fast.answerTimeoutMs);
  });

  it("the probe of the start of setup is the second source, a front page is not a speed", () => {
    const now = 1_000_000;
    const probe = {
      hosts: {
        "github.com": { ok: true, page: true, bps: 90 * MB, at: now },
        "objects.githubusercontent.com": { ok: true, bps: 300_000, at: now },
      },
    };
    const got = netLine.lineProfile(fresh(), { env: {}, probe, now: () => now });
    expect(got.tier).toBe("slow");
    expect(got.source).toBe("probe");
  });

  it("an old probe answer is ignored", () => {
    const now = 100 * 24 * 3600 * 1000;
    const probe = { hosts: { h: { ok: true, bps: 50 * MB, at: 1 } } };
    expect(netLine.lineProfile(fresh(), { env: {}, probe, now: () => now }).source).toBe("none");
  });

  it("the owner can pin the tier or say the line speed, and the pin wins over a measurement", () => {
    const samples = [{ bytes: 80 * MB, seconds: 4 }];
    expect(netLine.lineProfile(fresh(), { env: { FRIDAY_LINE_TIER: "slow" }, samples }).tier).toBe(
      "slow",
    );
    const said = netLine.lineProfile(fresh(), { env: { FRIDAY_LINE_MBPS: "0.2" }, samples });
    expect(said.tier).toBe("crawl");
    expect(said.source).toBe("owner");
  });

  it("a reading of another day says nothing about this line, with or without a run id", () => {
    const day = 24 * 3600 * 1000;
    const now = 90 * day;
    const old = [{ bytes: 12 * MB, seconds: 360, at: now - 60 * day }];
    expect(netLine.lineProfile(fresh(), { env: {}, samples: old, now: () => now }).source).toBe(
      "none",
    );
    const recent = [{ bytes: 12 * MB, seconds: 360, at: now - 60_000 }];
    expect(netLine.lineProfile(fresh(), { env: {}, samples: recent, now: () => now }).tier).toBe(
      "crawl",
    );
    // From the record on disk, no run id: a sample written long ago does not set the tier of a download made today.
    const root = fresh();
    runBytes.sample(
      "model-download",
      { id: "big", bytes: 12 * MB, seconds: 360 },
      { root, now: () => 1_000 },
    );
    expect(netLine.lineProfile(root, { env: {}, now: () => 1_000 + 30 * day }).source).toBe("none");
  });

  it("reads the files of the run under <root>/runtime when no readings are given", () => {
    const root = fresh();
    const o = { root, runId: "setup-test-run" };
    runBytes.sample("model-download", { id: "big", bytes: 12 * MB, seconds: 360 }, o);
    const got = netLine.lineProfile(root, { env: { FRIDAY_RUN_ID: "setup-test-run" } });
    expect(got.tier).toBe("crawl");
  });
});

describe("the line speed is the line's, not the slowest file's", () => {
  const S = 1000;
  // Samples as run-bytes writes them: the bytes a file fetched now, its own seconds, and the time it ended (`at`).
  const tierOf = (samples: Record<string, number>[], now = 10_000 * S) =>
    netLine.lineProfile(fresh(), { env: {}, samples, now: () => now });

  it("one large fast transfer is not pulled down by newer small files from slow hosts", () => {
    // stt-large-v3-turbo, 1.6 GB at 11.9 MB/s, then ExifTool from one slow host, moonshine, smart-turn, a 30 MB wheel.
    const got = tierOf([
      { bytes: 1600 * MB, seconds: 1600 / 11.9, at: 1000 * S },
      { bytes: 10 * MB, seconds: 10 / 0.09, at: 2000 * S },
      { bytes: 60 * MB, seconds: 60 / 0.1, at: 3000 * S },
      { bytes: 8.7 * MB, seconds: 8.7 / 0.6, at: 4000 * S },
      { bytes: 30 * MB, seconds: 30 / 2, at: 5000 * S },
    ]);
    expect(got.tier).toBe("fast");
    expect(got.bps).toBeGreaterThanOrEqual(11 * MB);
    expect(got.source).toBe("downloads");
  });

  it("files fetched side by side are read together: eight 20 MB files sharing a 10 MB/s line are not slow", () => {
    // Each file alone reads 1.25 MB/s; together they moved 160 MB in 16 s.
    const parallel = Array.from({ length: 8 }, (_, i) => ({
      bytes: 20 * MB,
      seconds: 16,
      at: 5000 * S + i * 10,
    }));
    const got = tierOf(parallel);
    expect(["fast", "ok"]).toContain(got.tier);
    expect(got.bps).toBeGreaterThanOrEqual(9 * MB);
    // The same files without a time to place them still read as an ordinary line, never slow.
    const untimed = tierOf(parallel.map(({ bytes, seconds }) => ({ bytes, seconds })));
    expect(untimed.tier).toBe("ok");
  });

  it("a line that is slow for every large file stays slow (no false fast)", () => {
    const slow = Array.from({ length: 6 }, (_, i) => ({
      bytes: 200 * MB,
      seconds: 200 / 0.4,
      at: (1000 + i * 600) * S,
    }));
    const got = tierOf(slow);
    expect(got.tier).toBe("slow");
    expect(got.bps).toBeLessThan(0.5 * MB);
  });

  it("one fast small file among slow ones does not make the line fast; the high quantile follows most files", () => {
    // Ten sequential 20 MB files at 0.5 MB/s and one at 20 MB/s: no sustained (100 MB) proof, so the line stays slow.
    const files = Array.from({ length: 10 }, (_, i) => ({
      bytes: 20 * MB,
      seconds: 40,
      at: (1000 + i * 100) * S,
    }));
    files.push({ bytes: 20 * MB, seconds: 1, at: 3000 * S });
    expect(tierOf(files).tier).toBe("slow");
  });

  it("joins only transfers that overlapped in time", () => {
    const readings = netLine.concurrentReadings([
      { bytes: 10 * MB, seconds: 10, at: 100 * S },
      { bytes: 10 * MB, seconds: 10, at: 105 * S },
      { bytes: 10 * MB, seconds: 5, at: 200 * S },
    ]);
    expect(readings).toHaveLength(2);
    expect(readings[0]!.bytes).toBe(20 * MB);
    expect(readings[0]!.seconds).toBe(15);
    expect(readings[1]!.bps).toBe(2 * MB);
  });

  it("the tier table names the new knobs and the code keeps safe fallbacks for them", () => {
    const table = JSON.parse(
      readFileSync(join(import.meta.dirname, "../../config/net-line-tiers.json"), "utf8"),
    ) as Record<string, unknown>;
    expect(Number(table["sampleQuantile"])).toBeGreaterThan(0.5);
    expect(Number(table["sampleQuantile"])).toBeLessThanOrEqual(1);
    expect(Number(table["sampleLargeBytes"])).toBeGreaterThan(Number(table["sampleMinBytes"]));
    // A table without the new keys still gives an answer (the module's fallback values).
    const bare = {
      ...netLine.tiersConfig(),
      sampleQuantile: undefined,
      sampleLargeBytes: undefined,
    };
    expect(netLine.sampledBps([{ bytes: 40 * MB, seconds: 20 }], bare, 0)).toBe(2 * MB);
  });
});

describe("run-bytes counts only the network bytes of this run", () => {
  it("a resumed file adds only the growth above what it already had", () => {
    const root = fresh();
    const o = { root, runId: "run-a" };
    const count = runBytes.counter("model-download", { resumedFrom: 30 * MB, ...o });
    count.update(30 * MB); // the part that was already on disk
    count.update(40 * MB);
    count.update(40 * MB); // the same reading twice adds nothing
    expect(count.finish({ id: "model", seconds: 10 })).toBe(10 * MB);
    const got = runBytes.read(o);
    expect(got.total).toBe(10 * MB);
    expect(got.engines["model-download"]).toBe(10 * MB);
    expect(got.samples).toHaveLength(1);
    expect(got.samples[0]!.bytes).toBe(10 * MB);
  });

  it("a step of many small files never pushes the large transfers out of the record the line is read from", () => {
    const root = fresh();
    const o = { root, runId: "run-keep" };
    runBytes.sample("model-download", { id: "stt-large", bytes: 1600 * MB, seconds: 134 }, o);
    // a wheel pool: many files below the line reader's smallest sample, then a few counted ones
    for (let i = 0; i < 60; i += 1)
      runBytes.sample("fetch-file", { id: `wheel-${i}`, bytes: 2 * MB, seconds: 1 }, o);
    runBytes.sample("fetch-file", { id: "torch", bytes: 200 * MB, seconds: 20 }, o);
    const kept = runBytes.read(o).samples as { id?: string; bytes: number }[];
    expect(kept).toHaveLength(40);
    expect(kept.map((one) => one.id)).toContain("stt-large");
    expect(kept[kept.length - 1]!.id).toBe("torch");
    // the large one still decides the tier of this run
    expect(netLine.lineProfile(root, { env: { FRIDAY_RUN_ID: "run-keep" } }).tier).toBe("fast");
  });

  it("when every sample counts, the newest are kept", () => {
    const root = fresh();
    const o = { root, runId: "run-newest" };
    for (let i = 0; i < 50; i += 1)
      runBytes.sample("fetch-file", { id: `big-${i}`, bytes: 20 * MB, seconds: 2 }, o);
    const kept = runBytes.read(o).samples as { id?: string }[];
    expect(kept).toHaveLength(40);
    expect(kept[0]!.id).toBe("big-10");
    expect(kept[39]!.id).toBe("big-49");
  });

  it("engines are summed apart and nonsense counts nothing", () => {
    const root = fresh();
    const o = { root, runId: "run-b" };
    expect(runBytes.add("a", 5 * MB, o)).toBe(5 * MB);
    expect(runBytes.add("b", 2 * MB, o)).toBe(2 * MB);
    expect(runBytes.add("a", -3, o)).toBe(0);
    expect(runBytes.add("a", Number.NaN, o)).toBe(0);
    const got = runBytes.read(o);
    expect(got.engines).toEqual({ a: 5 * MB, b: 2 * MB });
    expect(got.total).toBe(7 * MB);
  });

  it("a new run id starts a new record", () => {
    const root = fresh();
    runBytes.add("a", 5 * MB, { root, runId: "run-1" });
    runBytes.flush({ root, runId: "run-1" });
    expect(runBytes.read({ root, runId: "run-2" }).total).toBe(0);
    runBytes.add("a", MB, { root, runId: "run-2" });
    runBytes.flush({ root, runId: "run-2" });
    const doc = JSON.parse(readFileSync(runBytes.fileOf(root), "utf8"));
    expect(doc.runId).toBe("run-2");
    expect(doc.total).toBe(MB);
  });

  it("bytes gathered while the record cannot be written are kept for the next write", () => {
    const root = fresh();
    const fs = require_("node:fs");
    let failing = true;
    const flaky = {
      ...fs,
      renameSync: (...a: unknown[]) => {
        if (failing) throw Object.assign(new Error("busy"), { code: "EBUSY" });
        return fs.renameSync(...a);
      },
    };
    const o = { root, runId: "run-f", fs: flaky, now: () => 5_000_000 };
    runBytes.add("a", 4000, o);
    expect(runBytes.flush(o)).toBe(false);
    failing = false;
    runBytes.add("a", 1000, { ...o, now: () => 6_000_000 });
    expect(runBytes.read(o).total).toBe(5000);
  });

  it("a lock another process holds is waited for, never bypassed: the bytes stay for the next flush", () => {
    const fs = require_("node:fs");
    const root = fresh();
    const o = { root, runId: "run-l", now: () => 9_000_000, lockWaitMs: 60 };
    runBytes.add("a", 3000, o);
    runBytes.flush(o);
    expect(runBytes.read(o).total).toBe(3000);
    const lock = `${runBytes.fileOf(root)}.lock`;
    fs.writeFileSync(lock, ""); // another process is writing right now
    runBytes.add("a", 2000, { ...o, now: () => 9_100_000 });
    expect(runBytes.flush(o)).toBe(false);
    expect(runBytes.read(o).total).toBe(3000);
    fs.rmSync(lock, { force: true });
    expect(runBytes.flush(o)).toBe(true);
    expect(runBytes.read(o).total).toBe(5000);
  });

  it("a lock file Windows is still deleting (EPERM on create) is busy, not a reason to write without the lock", () => {
    const fs = require_("node:fs");
    const root = fresh();
    let refusals = 2;
    const pending = {
      ...fs,
      openSync: (...a: unknown[]) => {
        if (String(a[0]).endsWith(".lock") && refusals > 0) {
          refusals -= 1;
          throw Object.assign(new Error("operation not permitted"), { code: "EPERM" });
        }
        return (fs.openSync as (...b: unknown[]) => number)(...a);
      },
    };
    const o = { root, runId: "run-w", fs: pending, now: () => 9_000_000 };
    runBytes.add("a", 1000, o);
    runBytes.flush(o);
    expect(refusals).toBe(0);
    expect(runBytes.read(o).total).toBe(1000);
  });

  it("two processes that count at once lose no byte", async () => {
    const root = fresh();
    const { spawn } = require_("node:child_process");
    const module_ = JSON.stringify(require_.resolve("../../electron/run-bytes.cjs"));
    const code = `const rb = require(${module_});
      for (let i = 0; i < 100; i += 1) rb.add("e", 1000, { root: ${JSON.stringify(root)}, runId: "run-p", now: () => i * 3000 });
      rb.flush({ root: ${JSON.stringify(root)}, runId: "run-p" });`;
    await Promise.all(
      [1, 2, 3, 4].map(
        () => new Promise((resolve) => spawn(process.execPath, ["-e", code]).on("close", resolve)),
      ),
    );
    expect(runBytes.read({ root, runId: "run-p" }).total).toBe(400_000);
  }, 30_000);

  it("writes are gathered: a burst of small counts is not a burst of file writes", () => {
    const root = fresh();
    let writes = 0;
    const fs = require_("node:fs");
    const counting = {
      ...fs,
      writeFileSync: (...a: unknown[]) => {
        writes += 1;
        return fs.writeFileSync(...a);
      },
    };
    let at = 1_000_000;
    const o = { root, runId: "run-c", fs: counting, now: () => at };
    for (let i = 0; i < 50; i += 1) {
      at += 10;
      runBytes.add("a", 1000, o);
    }
    expect(writes).toBeLessThanOrEqual(2);
    expect(runBytes.read(o).total).toBe(50_000);
  });
});
