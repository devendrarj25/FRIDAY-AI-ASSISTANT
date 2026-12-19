/**
 * The pack cache under .cache/toolchain: a pack that a crash or a full disk left cut short, or that was damaged
 * afterwards, is a cache miss (deleted, fetched again), and a fresh pack is written beside its name and renamed.
 * Fake fetches and temp folders only; no network, no date, no Windows.
 */
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const stage = require_("../../scripts/stage-toolchain.cjs") as {
  stageBundledPacks: (input: {
    manifest: unknown;
    cacheDir: string;
    stageDir: string;
    fetchImpl: (url: string) => Promise<{ body: Buffer }>;
    offline?: boolean;
    log?: (line: string) => void;
  }) => Promise<{ staged: Array<{ id: string; file: string; bytes: number }> }>;
  stageAll: (input: {
    manifest: unknown;
    cacheDir: string;
    stageDir: string;
    fetchImpl: (url: string) => Promise<{ body: Buffer }>;
    log?: (line: string) => void;
    env?: Record<string, string | undefined>;
  }) => Promise<{ staged: Array<{ id: string; dest: string }>; wheelhouse: unknown }>;
  cacheComplete: (input: { manifest: unknown; cacheDir: string }) => {
    ok: boolean;
    missing: string[];
  };
  recordStamp: (result: unknown, tally: unknown, opts: { root: string }) => boolean;
  clearStamp: (opts: { root: string }) => boolean;
  pruneStaged: (input: {
    stageDir: string;
    packs: Array<{ id: string; dest: string }>;
    keepWheelhouse?: boolean;
  }) => string[];
};

const body = Buffer.from("a complete pack body");
const sha = createHash("sha256").update(body).digest("hex");
const manifest = {
  budgetBytes: 100,
  packs: [
    {
      id: "python-embed",
      tier: "bundled",
      sha256: sha,
      bytes: body.length,
      url: "https://primary.example/python.zip",
      license: "MIT",
    },
  ],
};

const roots: string[] = [];
const temp = () => {
  const root = mkdtempSync(path.join(tmpdir(), "friday-stage-cache-"));
  roots.push(root);
  return root;
};
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("a damaged pack in .cache/toolchain is a miss", () => {
  it("deletes a truncated cached pack, fetches it again and writes it through a .part file", async () => {
    const root = temp();
    const cacheDir = path.join(root, "cache");
    mkdirSync(cacheDir, { recursive: true });
    const cacheFile = path.join(cacheDir, `${sha}.bin`);
    writeFileSync(cacheFile, body.subarray(0, 5));
    const lines: string[] = [];
    let fetched = 0;
    const result = await stage.stageBundledPacks({
      manifest,
      cacheDir,
      stageDir: path.join(root, "resources"),
      log: (line) => lines.push(line),
      fetchImpl: async () => {
        fetched += 1;
        return { body };
      },
    });
    expect(fetched).toBe(1);
    expect(lines.join("\n")).toContain("incomplete or damaged");
    expect(readFileSync(cacheFile).equals(body)).toBe(true);
    expect(readFileSync(result.staged[0]!.file).equals(body)).toBe(true);
    expect(readdirSync(cacheDir).filter((name) => name.endsWith(".part"))).toEqual([]);
  });

  it("treats a same-size pack with the wrong bytes as a miss as well", async () => {
    const root = temp();
    const cacheDir = path.join(root, "cache");
    mkdirSync(cacheDir, { recursive: true });
    const cacheFile = path.join(cacheDir, `${sha}.bin`);
    writeFileSync(cacheFile, Buffer.alloc(body.length, 1));
    const result = await stage.stageBundledPacks({
      manifest,
      cacheDir,
      stageDir: path.join(root, "resources"),
      fetchImpl: async () => ({ body }),
    });
    expect(result.staged).toHaveLength(1);
    expect(readFileSync(cacheFile).equals(body)).toBe(true);
  });

  it("keeps a good cached pack and downloads nothing", async () => {
    const root = temp();
    const cacheDir = path.join(root, "cache");
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(path.join(cacheDir, `${sha}.bin`), body);
    const result = await stage.stageBundledPacks({
      manifest,
      cacheDir,
      stageDir: path.join(root, "resources"),
      offline: true,
      fetchImpl: async () => {
        throw new Error("network");
      },
    });
    expect(result.staged).toHaveLength(1);
  });

  it("still stops when a pack keeps failing after the fetch, and leaves no half pack behind", async () => {
    const root = temp();
    const cacheDir = path.join(root, "cache");
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(path.join(cacheDir, `${sha}.bin`), body.subarray(0, 3));
    await expect(
      stage.stageBundledPacks({
        manifest,
        cacheDir,
        stageDir: path.join(root, "resources"),
        fetchImpl: async () => ({ body: Buffer.from("wrong") }),
      }),
    ).rejects.toThrow(/SHA-256/);
    expect(existsSync(path.join(cacheDir, `${sha}.bin`))).toBe(false);
  });
});

describe("a pack the source gave no digest for (first seen)", () => {
  const firstSeen = {
    budgetBytes: 1000,
    packs: [
      {
        id: "get-pip",
        tier: "bundled",
        url: "https://primary.example/get-pip.py",
        version: "2026-12-01",
        digestSource: "first-seen",
        license: "MIT",
      },
    ],
  };

  it("is cached under the hash of what was read, and the size is measured, not pinned", async () => {
    const root = temp();
    const cacheDir = path.join(root, "cache");
    const result = await stage.stageBundledPacks({
      manifest: firstSeen,
      cacheDir,
      stageDir: path.join(root, "resources"),
      fetchImpl: async () => ({ body }),
    });
    expect(result.staged[0]).toMatchObject({ id: "get-pip", bytes: body.length, sha256: sha });
    expect(readFileSync(path.join(cacheDir, `${sha}.bin`)).equals(body)).toBe(true);
    expect((result as unknown as { sum: number }).sum).toBe(body.length);
  });

  it("stops when the measured tier goes over the budget", async () => {
    const root = temp();
    await expect(
      stage.stageBundledPacks({
        manifest: { ...firstSeen, budgetBytes: 3 },
        cacheDir: path.join(root, "cache"),
        stageDir: path.join(root, "resources"),
        fetchImpl: async () => ({ body }),
      }),
    ).rejects.toThrow(/exceeds budget 3/);
  });

  it("is only whole in the cache when the record names its hash and size", () => {
    const cacheDir = path.join(temp(), "cache");
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(path.join(cacheDir, `${sha}.bin`), body);
    expect(stage.cacheComplete({ manifest: firstSeen, cacheDir })).toEqual({
      ok: false,
      missing: ["get-pip"],
    });
    const record = { packs: { "get-pip": { sha256: sha, bytes: body.length } } };
    expect(
      (
        stage as unknown as {
          cacheComplete: (i: unknown) => { ok: boolean; missing: string[] };
        }
      ).cacheComplete({ manifest: firstSeen, cacheDir, record }),
    ).toEqual({ ok: true, missing: [] });
  });
});

describe("a folder an older staging left behind never reaches the EXE", () => {
  const put = (stageDir: string, rel: string) => {
    const file = path.join(stageDir, ...rel.split("/"));
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "old");
  };

  it("stageAll removes every pack folder outside the bundled plan and the wheelhouse when it is off", async () => {
    const root = temp();
    const stageDir = path.join(root, "resources");
    for (const rel of [
      "toolchain/node-win/pack.bin",
      "toolchain/get-pip/pack.bin",
      "toolchain/wheelhouse/pack.bin",
      "speech/ggml-tiny/pack.bin",
      "speech/whisper-cpp/pack.bin",
      "speech/hand-dropped-model/ggml.bin",
    ])
      put(stageDir, rel);
    put(stageDir, "toolchain/LICENSE-NOTICES.txt");
    const lines: string[] = [];
    const result = await stage.stageAll({
      manifest,
      cacheDir: path.join(root, "cache"),
      stageDir,
      env: { FRIDAY_WHEELHOUSE: "0" },
      log: (line) => lines.push(line),
      fetchImpl: async () => ({ body }),
    });
    expect(result.wheelhouse).toBeNull();
    expect(result.staged.map((row) => row.id)).toEqual(["python-embed"]);
    expect(readdirSync(path.join(stageDir, "toolchain")).sort()).toEqual([
      "LICENSE-NOTICES.txt",
      "python-embed",
    ]);
    expect(existsSync(path.join(stageDir, "speech"))).toBe(true);
    expect(readdirSync(path.join(stageDir, "speech"))).toEqual([]);
    expect(lines.join("\n")).toContain("speech/ggml-tiny: not in the bundled plan");
    expect(readFileSync(path.join(stageDir, "toolchain", "LICENSE-NOTICES.txt"), "utf8")).toBe(
      "old",
    );
  });

  it("keeps the staged packs of the plan and the wheelhouse only when it is on", () => {
    const root = temp();
    const stageDir = path.join(root, "resources");
    for (const rel of [
      "toolchain/python-embed/pack.bin",
      "toolchain/wheelhouse/pack.bin",
      "speech/ggml-base/pack.bin",
      "speech/ggml-tiny/pack.bin",
    ])
      put(stageDir, rel);
    const packs = [
      { id: "python-embed", dest: "toolchain" },
      { id: "ggml-base", dest: "speech" },
    ];
    expect(stage.pruneStaged({ stageDir, packs, keepWheelhouse: true })).toEqual([
      "speech/ggml-tiny",
    ]);
    expect(existsSync(path.join(stageDir, "toolchain", "wheelhouse", "pack.bin"))).toBe(true);
    expect(stage.pruneStaged({ stageDir, packs })).toEqual(["toolchain/wheelhouse"]);
    expect(readdirSync(path.join(stageDir, "toolchain"))).toEqual(["python-embed"]);
    expect(readdirSync(path.join(stageDir, "speech"))).toEqual(["ggml-base"]);
    // A folder that is not there yet is nothing to prune.
    expect(stage.pruneStaged({ stageDir: path.join(root, "none"), packs })).toEqual([]);
  });
});

describe("the packs stamp is only for a complete cache", () => {
  const stampOf = (root: string) => {
    try {
      return JSON.parse(readFileSync(path.join(root, "runtime", "verified-stamps.json"), "utf8"));
    } catch {
      return {};
    }
  };

  it("cacheComplete names every bundled pack that is missing or cut short", () => {
    const cacheDir = path.join(temp(), "cache");
    mkdirSync(cacheDir, { recursive: true });
    expect(stage.cacheComplete({ manifest, cacheDir })).toEqual({
      ok: false,
      missing: ["python-embed"],
    });
    writeFileSync(path.join(cacheDir, `${sha}.bin`), body.subarray(0, 3));
    expect(stage.cacheComplete({ manifest, cacheDir }).ok).toBe(false);
    writeFileSync(path.join(cacheDir, `${sha}.bin`), body);
    expect(stage.cacheComplete({ manifest, cacheDir })).toEqual({ ok: true, missing: [] });
  });

  it("a failed staging clears an older exe-packs stamp instead of leaving it fresh", () => {
    const root = temp();
    const result = { staged: [{ id: "python-embed" }], skipped: false };
    expect(stage.recordStamp(result, {}, { root })).toBe(true);
    expect(stampOf(root)["exe-packs"]).toBeTruthy();
    expect(stage.clearStamp({ root })).toBe(true);
    expect(stampOf(root)["exe-packs"]).toBeUndefined();
  });

  it("the command-line failure handler clears the stamp and the cache check has a flag", () => {
    const src = readFileSync(path.join(__dirname, "../../scripts/stage-toolchain.cjs"), "utf8");
    const failure = src.slice(src.lastIndexOf("(err) => {"));
    expect(failure).toContain("clearStamp(");
    expect(src).toContain("--cache-complete");
  });
});

describe("the mirrors of a staged pack come from its source row at run time", () => {
  const rowMirrors = (
    stage as unknown as { rowMirrors: (pack: unknown, deps?: unknown) => string[] }
  ).rowMirrors;
  const toolSources = {
    rows: {
      Row: {
        download: {
          urlTemplate: "https://primary.example/{version}/x.zip",
          mirrors: [
            "https://allowed.example/{version}/x.zip",
            "http://allowed.example/{version}/x.zip",
            "https://other.example/{version}/x.zip",
            "https://allowed.example/{tag}/x.zip",
          ],
        },
      },
    },
  };

  it("fills the row's templates with the resolved version, https and allowed hosts only", () => {
    const urls = rowMirrors(
      { id: "p", sourceRow: "Row", version: "1.2.3", url: "https://primary.example/1.2.3/x.zip" },
      { toolSources, hosts: ["allowed.example"] },
    );
    expect(urls).toEqual(["https://allowed.example/1.2.3/x.zip"]);
  });

  it("lists nothing for a pack that is not resolved or has no row", () => {
    const deps = { toolSources, hosts: ["allowed.example"] };
    expect(rowMirrors({ id: "p", sourceRow: "Row", version: null }, deps)).toEqual([]);
    expect(rowMirrors({ id: "p", sourceRow: "None", version: "1.0.0" }, deps)).toEqual([]);
  });

  it("puts them behind the primary address in the stage plan", () => {
    const plan = (stage as unknown as { stagePlan: (m: unknown, d?: unknown) => any }).stagePlan(
      {
        budgetBytes: 0,
        packs: [
          {
            id: "p",
            tier: "bundled",
            sourceRow: "Row",
            version: "1.2.3",
            url: "https://primary.example/1.2.3/x.zip",
          },
        ],
      },
      { toolSources, hosts: ["allowed.example"] },
    );
    expect(plan.packs[0].urls).toEqual([
      "https://primary.example/1.2.3/x.zip",
      "https://allowed.example/1.2.3/x.zip",
    ]);
  });
});

describe("a build resolves the interpreter series from the registry before it picks the packs", () => {
  const stageApi = stage as unknown as {
    resolvePolicy: (input: {
      root: string;
      versions: Record<string, unknown>;
      offline?: boolean;
      fitModule?: {
        resolve: (input: Record<string, unknown>) => Promise<{ minor: string }>;
      } | null;
    }) => Promise<{ pythonChosen: string; pythonPrefer: string[] }>;
  };
  const versions = {
    pythonMinimum: "3.12.10",
    pythonPrefer: ["3.15", "3.14", "3.13", "3.12"],
    pythonFallback: "3.14",
  };

  it("asks python-fit first, with the data root, and cuts the candidates at its answer", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const policy = await stageApi.resolvePolicy({
      root: "/data/root",
      versions,
      fitModule: {
        resolve: async (input) => {
          calls.push(input);
          return { minor: "3.15" };
        },
      },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.["root"]).toBe("/data/root");
    expect(policy.pythonChosen).toBe("3.15");
    expect(policy.pythonPrefer[0]).toBe("3.15");
  });

  it("reads the kept answer after python-fit wrote it, and never trusts a series that is not a candidate", async () => {
    const root = temp();
    const { mkdirSync: mk, writeFileSync: wf } = await import("node:fs");
    const write = (minor: string) => {
      mk(path.join(root, "cache"), { recursive: true });
      wf(
        path.join(root, "cache", "python-fit.json"),
        JSON.stringify({
          schema: 1,
          minor,
          checkedAt: "2026-12-04T10:00:00.000Z",
          inputs: "0123456789abcdef",
        }),
      );
    };
    write("3.15");
    const fitModule = { resolve: async () => ({ minor: "3.15" }) };
    expect((await stageApi.resolvePolicy({ root, versions, fitModule })).pythonChosen).toBe("3.15");
    write("3.99");
    const lifted = await stageApi.resolvePolicy({ root, versions, fitModule: null });
    expect(lifted.pythonChosen).toBe("3.14");
    expect(lifted.pythonPrefer).not.toContain("3.15");
  });

  it("falls back to pythonFallback when python-fit throws or the build is offline", async () => {
    const boom = {
      resolve: async () => {
        throw new Error("down");
      },
    };
    expect(
      (await stageApi.resolvePolicy({ root: temp(), versions, fitModule: boom })).pythonChosen,
    ).toBe("3.14");
    let asked = 0;
    const counting = {
      resolve: async (input: Record<string, unknown>) => {
        asked += 1;
        expect(input["offline"]).toBe(true);
        return { minor: "3.14" };
      },
    };
    await stageApi.resolvePolicy({ root: temp(), versions, offline: true, fitModule: counting });
    expect(asked).toBe(1);
  });

  it("beforePack and resolvePacks both go through it, not through a bare versionPolicy()", () => {
    const source = readFileSync(
      path.resolve(import.meta.dirname, "../../scripts/stage-toolchain.cjs"),
      "utf8",
    );
    expect(source).toContain("await resolvePolicy(");
    expect(source).not.toMatch(/packApi\.versionPolicy\(readVersions\(\)\)/);
    expect(source).not.toMatch(/policy \|\| packApi\.versionPolicy\(\)/);
  });
});

describe("the python wheels row says what arrived, how fast, and what was kept", () => {
  const api = require_("../../scripts/stage-toolchain.cjs") as {
    createStageReporter: (o: Record<string, unknown>) => {
      progress: (event: Record<string, unknown>) => void;
      end: () => void;
    };
  };
  const MB = 1000 ** 2;
  const sink = () => {
    const chunks: string[] = [];
    return { isTTY: false, columns: 160, chunks, write: (t: string) => void chunks.push(t) };
  };
  const strip = (t: string) => t.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

  it("3 wheels fetched out of 74 read `212.7 MB (0.9 MB new)` with the speed of the fetched bytes over the fetch time", () => {
    const out = sink();
    const reporter = api.createStageReporter({ stream: out, env: {} });
    reporter.progress({
      kind: "done",
      count: 74,
      bytes: 212.7 * MB,
      downloaded: 3,
      downloadedBytes: 0.9 * MB,
      seconds: 3,
      fetchSeconds: 0.5,
    });
    const line = strip(out.chunks.join("")).trim().split("\n").at(-1) ?? "";
    expect(line).toContain("python wheels");
    expect(line).toContain("DONE");
    // On a console of up to 81 columns the board shows the fetched part (`900.0 KB new in 3s`), never the whole 212.7 MB as if
    // it arrived in 3 s; the wider form is pinned through the board's own doneDetail below.
    expect(line).toContain("900.0 KB new in 3s");
    expect(line).not.toContain("212.7 MB in 3s");
    // 0.9 MB in the 0.5 s of the fetches, never 212.7 MB over 3 s or 0.9 MB over the whole step.
    expect(line).toContain("1.8 MB/s");
    expect(line).toContain("sha256 ok");
    expect(line).not.toContain("0.3 MB/s");
  });

  it("without a fetch time the step time is used, and all-cached wheels stay one KEPT row", () => {
    const out = sink();
    const reporter = api.createStageReporter({ stream: out, env: {} });
    reporter.progress({
      kind: "done",
      count: 74,
      bytes: 212.7 * MB,
      downloaded: 3,
      downloadedBytes: 0.9 * MB,
      seconds: 3,
    });
    expect(strip(out.chunks.join(""))).toContain("0.3 MB/s");
    const kept = sink();
    const again = api.createStageReporter({ stream: kept, env: {} });
    again.progress({
      kind: "done",
      count: 74,
      bytes: 212.7 * MB,
      downloaded: 0,
      downloadedBytes: 0,
      seconds: 1,
    });
    const text = strip(kept.chunks.join(""));
    expect(text).toContain("KEPT");
    expect(text).toContain("74 wheels  212.7 MB  copied from cache");
    expect(text).not.toContain("new)");
  });

  it("the row it hands the board carries the kept bytes, so a wide row reads `212.7 MB (900.0 KB new)`", () => {
    const board = require_("../../scripts/download-board.cjs") as {
      renderRow: (row: Record<string, unknown>, idWidth?: number, width?: number) => string;
    };
    const out = sink();
    const reporter = api.createStageReporter({ stream: out, env: { FRIDAY_PROGRESS: "lines" } });
    reporter.progress({
      kind: "done",
      count: 74,
      bytes: 212.7 * MB,
      downloaded: 3,
      downloadedBytes: 0.9 * MB,
      seconds: 3,
      fetchSeconds: 0.5,
    });
    const record =
      out.chunks
        .join("")
        .split("\n")
        .find((line) => line.includes("FRIDAYDONE")) ?? "";
    const done = JSON.parse(record.slice(record.indexOf("{")));
    expect(done).toMatchObject({ bytes: 212.7 * MB, kept: 212.7 * MB - 0.9 * MB, seconds: 3 });
    // The speed is the fetched bytes over the fetch time: (bytes - kept) / fetchSeconds.
    expect(Number(done.speed)).toBeCloseTo((done.bytes - done.kept) / 1e6 / 0.5, 6);
    const wide = board.renderRow(
      {
        id: "python wheels",
        state: "done",
        bytesTotal: done.bytes,
        kept: done.kept,
        seconds: done.seconds,
        speed: done.speed,
        sha: true,
        items: done.items,
        note: done.note,
      },
      14,
      200,
    );
    expect(wide).toContain("212.7 MB (900.0 KB new) in 3s");
    expect(wide).toContain("1.8 MB/s");
    expect(wide).toContain("71 from cache");
  });

  it("the live host gets the kept bytes in the closing record", () => {
    const out = sink();
    const reporter = api.createStageReporter({
      stream: out,
      env: { FRIDAY_PROGRESS: "lines" },
    });
    reporter.progress({
      kind: "done",
      count: 74,
      bytes: 212.7 * MB,
      downloaded: 3,
      downloadedBytes: 0.9 * MB,
      seconds: 3,
      fetchSeconds: 0.5,
    });
    const record =
      out.chunks
        .join("")
        .split("\n")
        .find((line) => line.includes("FRIDAYDONE")) ?? "";
    expect(record).toContain("python wheels");
    const json = JSON.parse(record.slice(record.indexOf("{")));
    expect(json.kept).toBe(212.7 * MB - 0.9 * MB);
    expect(json.bytes).toBe(212.7 * MB);
  });
});

describe("the closing summary counts the packs and the wheels, in one helper the build and the command line share", () => {
  const api = require_("../../scripts/stage-toolchain.cjs") as {
    stageSummary: (r: unknown) => string;
  };
  it("adds the wheelhouse to the packs, and leaves it out when it is off", () => {
    const staged = new Array(5).fill({ bytes: 1 });
    expect(
      api.stageSummary({
        staged,
        sum: 212_600_000,
        wheelhouse: { wheels: 74, bytes: 212_600_000 },
      }),
    ).toBe("5 packs and 74 Python wheels (425.2 MB)");
    expect(api.stageSummary({ staged, sum: 212_600_000, wheelhouse: null })).toBe(
      "5 packs (212.6 MB)",
    );
  });

  it("the command line run uses it", () => {
    const source = readFileSync(
      path.resolve(import.meta.dirname, "../../scripts/stage-toolchain.cjs"),
      "utf8",
    );
    expect(source).toContain("stageSummaryParts(result)");
    expect(source).toContain("for the EXE are ready (${size}); the build reuses them");
  });
});

describe("electron-builder's pass reuses what the build's toolchain step staged in the same run", () => {
  type Result = {
    staged: Array<Record<string, unknown>>;
    sum: number;
    reused?: boolean;
    skipped?: boolean;
  };
  const api = require_("../../scripts/stage-toolchain.cjs") as {
    beforePack: (o: Record<string, unknown>, deps: Record<string, unknown>) => Promise<Result>;
    reuseStaged: (o: Record<string, unknown>) => Result | null;
    stageRecordOf: (r: unknown, o: Record<string, unknown>) => Record<string, unknown>;
    stageRowsSeen: (env: Record<string, string>) => { clear: () => void };
  };
  const wheels = require_("../../scripts/wheelhouse.cjs") as {
    stageWheelhouse: (
      o: Record<string, unknown>,
    ) => Promise<{ file: string; wheels: number; bytes: number }>;
  };
  const sink = () => {
    const chunks: string[] = [];
    return { isTTY: false, columns: 120, chunks, write: (t: string) => void chunks.push(t) };
  };
  const setup = () => {
    const stageDir = temp();
    const runId = `test-${process.pid}-${Math.random().toString(36).slice(2, 10)}`;
    const env = { FRIDAY_RUN_ID: runId } as Record<string, string>;
    const counts = { stage: 0, refresh: 0 };
    const file = path.join(stageDir, "toolchain", "python-embed", "pack.bin");
    const stageFn = async () => {
      counts.stage += 1;
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, body);
      return {
        staged: [
          {
            id: "python-embed",
            file,
            bytes: body.length,
            dest: "toolchain",
            sha256: sha,
            cached: true,
          },
        ],
        sum: body.length,
        budget: 100,
        wheelhouse: null,
      };
    };
    const deps = {
      env,
      manifest: { packs: [], wheelhouse: null },
      stageDir,
      stage: stageFn,
      refresh: async () => {
        counts.refresh += 1;
        return { refreshed: false, reason: "offline", checked: "" };
      },
      root: "",
      policy: {},
      stream: sink(),
    };
    return { deps, counts, file, env };
  };

  it("a second pass with the packager context and matching files stages nothing and reads no lock", async () => {
    const { deps, counts, env } = setup();
    try {
      const first = await api.beforePack({ buildPhase: true }, deps);
      expect(first.staged).toHaveLength(1);
      expect(counts.stage).toBe(1);
      const out = sink();
      const second = await api.beforePack(
        { packager: {}, appOutDir: "x" },
        { ...deps, stream: out },
      );
      expect(second.reused).toBe(true);
      expect(second.staged[0]).toMatchObject({ id: "python-embed", sha256: sha });
      expect(counts.stage).toBe(1);
      expect(counts.refresh).toBe(0);
      expect(out.chunks.join("")).toContain("1 pack ready (");
      // The packing pass is the last of the run: the marker is gone, so a later run stages in full again.
      const third = await api.beforePack({ packager: {} }, deps);
      expect(third.reused).toBeUndefined();
      expect(counts.stage).toBe(2);
    } finally {
      api.stageRowsSeen(env).clear();
    }
  });

  it("a staged file that changed since, or no record from the build step, means a full pass", async () => {
    const { deps, counts, file, env } = setup();
    try {
      await api.beforePack({ buildPhase: true }, deps);
      writeFileSync(file, Buffer.from("a complete pack bodY"));
      const second = await api.beforePack({ packager: {} }, deps);
      expect(second.reused).toBeUndefined();
      expect(counts.stage).toBe(2);
      // The command line run (Doctor, setup) leaves no record: electron-builder's pass after it stages in full.
      await api.beforePack({}, deps);
      await api.beforePack({ packager: {} }, deps);
      expect(counts.stage).toBe(4);
    } finally {
      api.stageRowsSeen(env).clear();
    }
  });

  it("the wheelhouse is checked wheel by wheel against the lock as it is now", async () => {
    const stageDir = temp();
    const wheelBody = Buffer.from("wheel body");
    const lock = {
      schema: 1,
      checked: "2026-12-01",
      platform: "win_amd64",
      pythonTags: ["cp312"],
      wheels: [
        {
          name: "yaml-x",
          version: "1.0",
          filename: "yaml_x-1.0-py3-none-any.whl",
          url: "https://files.pythonhosted.org/yaml_x-1.0-py3-none-any.whl",
          sha256: createHash("sha256").update(wheelBody).digest("hex"),
          bytes: wheelBody.length,
          tags: ["cp312"],
        },
      ],
    };
    const staged = await wheels.stageWheelhouse({
      lock,
      requirementsText: "yaml-x>=1.0\n",
      cacheDir: path.join(stageDir, "..", path.basename(stageDir) + "-cache"),
      stageDir,
      mirrors: [],
      fetchImpl: async () => ({ body: wheelBody }),
    });
    roots.push(path.join(stageDir, "..", path.basename(stageDir) + "-cache"));
    const recorded = api.stageRecordOf(
      { staged: [], sum: 0, budget: 0, wheelhouse: staged },
      { stageDir, lock },
    );
    const reuse = (o: Record<string, unknown>) =>
      api.reuseStaged({
        recorded,
        stageDir,
        requirementsText: "yaml-x>=1.0\n",
        wheelhouseOn: true,
        ...o,
      });
    expect(reuse({ lock })).toMatchObject({ reused: true, wheelhouse: { wheels: 1 } });
    // Another lock (a refresh in between), the wheelhouse switched off, or another staging folder: no reuse.
    const moved = { ...lock, wheels: [{ ...lock.wheels[0], sha256: "f".repeat(64) }] };
    expect(reuse({ lock: moved })).toBeNull();
    expect(reuse({ lock, wheelhouseOn: false })).toBeNull();
    expect(reuse({ lock, stageDir: temp() })).toBeNull();
    // A wheelhouse damaged after the build step is caught by the digest check.
    const zip = readFileSync(staged.file);
    const at = zip.indexOf(wheelBody);
    zip[at] = (zip[at] ?? 0) ^ 0xff;
    writeFileSync(staged.file, zip);
    expect(reuse({ lock })).toBeNull();
  });
});
