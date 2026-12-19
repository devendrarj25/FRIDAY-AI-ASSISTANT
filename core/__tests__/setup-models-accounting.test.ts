/**
 * What setup says it downloaded and planned for the models, measured against what really moved:
 * - the "models: downloaded X (plan Y)" line counts only what THIS phase call fetched, against the stages it owns;
 * - the plan reads the kernel venv like the download phases do, so installed CUDA libraries are not planned as downloads;
 * - chat sizes are decimal GB (6.6 GB prints 6.6 GB, never 7.1 GB);
 * - the "Speaking" row sizes every voice it names; a held GPU library row keeps its size and fetches nothing;
 * - a file the downloader keeps is not counted as downloaded (the url road and the Moonshine set).
 * No network, no real venv, no date: every road is a stand-in in a temp folder.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const prefetch = require_(path.join(root, "scripts/prefetch-models.cjs"));
const plan = require_(path.join(root, "electron/setup-plan.cjs"));
const download = require_(path.join(root, "electron/model-download.cjs"));
const weights = require_(path.join(root, "electron/voice-weights.cjs"));
const consoleTable = require_(path.join(root, "scripts/console-table.cjs"));

const dirs: string[] = [];
const temp = (name: string) => {
  const dir = mkdtempSync(path.join(tmpdir(), `friday-${name}-`));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const writeJson = (file: string, value: unknown) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value));
};

describe("DL-2: the closing models line says only what this phase call fetched", () => {
  const RUN = "run-accounting-1";
  const setup = (total: number, engines: Record<string, number>) => {
    const dir = temp("finish-run");
    writeJson(path.join(dir, "runtime", "run-bytes.json"), {
      runId: RUN,
      startedAt: 1,
      updatedAt: 1,
      total,
      engines,
      samples: [],
    });
    // The whole run's plan: 1.2 GB of CUDA libraries (another phase) and 80 MB of voice (this phase).
    writeJson(path.join(dir, "runtime", "setup-plan.json"), {
      schema: 2,
      planData: { required: [] },
      download: {
        totalBytes: 1_280_000_000,
        byStage: [
          { stage: "cuda-libs", bytes: 1_200_000_000 },
          { stage: "voice", bytes: 80_000_000 },
        ],
      },
    });
    return dir;
  };
  const run = async (dir: string, fetchedAtStart: number, phases?: Set<string>) => {
    const lines: string[] = [];
    await prefetch.finishRun(dir, [], {
      env: { FRIDAY_RUN_ID: RUN, FRIDAY_SUMMARY_OWNER: "test" },
      log: (line: string) => lines.push(line),
      fetchedAtStart,
      ...(phases ? { phases } : {}),
    });
    return lines.filter((line) => line.includes("models: downloaded"));
  };

  it("the toolkit bytes counted before this call are not printed as models", async () => {
    // 104.1 MB came from the toolkit (fetch-file) before; this phase fetched nothing.
    const dir = setup(104_100_000, { "fetch-file": 104_100_000 });
    expect(await run(dir, 104_100_000, new Set(["engines"]))).toEqual([]);
  });

  it("the growth during this call is printed against the plan stages this call owns", async () => {
    // 104.1 MB toolkit before, then 60 MB of voice files in this voice-models call.
    const dir = setup(164_100_000, { "fetch-file": 104_100_000, "model-download": 60_000_000 });
    const said = await run(dir, 104_100_000, new Set(["voice-models"]));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain(
      `models: downloaded ${consoleTable.formatBytes(60_000_000)} over the network`,
    );
    expect(said[0]).toContain(`(plan ${consoleTable.formatBytes(80_000_000)}`);
    // neither the whole run's counter nor the whole run's plan
    expect(said[0]).not.toContain(consoleTable.formatBytes(164_100_000));
    expect(said[0]).not.toContain(consoleTable.formatBytes(1_280_000_000));
  });

  it("the main block reads the counter before the phases run and hands it to finishRun", () => {
    const source = readFileSync(path.join(root, "scripts/prefetch-models.cjs"), "utf8");
    const start = source.indexOf("const fetchedAtStart = runFetchedBytes(picked.root");
    const call = source.indexOf("prefetchWithRetries(picked.root, {");
    expect(start).toBeGreaterThan(0);
    expect(start).toBeLessThan(call);
    expect(source).toMatch(
      /finishRun\(picked\.root, rows, \{\s*env: process\.env,\s*fetchedAtStart,\s*phases: phaseSet,/,
    );
  });
});

describe("DL-3: the plan reads the kernel venv when FRIDAY_PYTHON is not named", () => {
  const venvWithCuda = () => {
    const venv = temp("venv");
    const python = path.join(venv, "Scripts", "python.exe");
    mkdirSync(path.dirname(python), { recursive: true });
    writeFileSync(python, "");
    const nvidia = path.join(venv, "Lib", "site-packages", "nvidia");
    for (const [dir, file] of [
      ["cublas", "cublas64_12.dll"],
      ["cudnn", "cudnn64_9.dll"],
    ] as const) {
      mkdirSync(path.join(nvidia, dir, "bin"), { recursive: true });
      writeFileSync(path.join(nvidia, dir, "bin", file), "x");
    }
    return python;
  };

  it("adoptVenvPython names the venv, and the GPU library check then finds cuBLAS 12 and cuDNN 9", () => {
    const python = venvWithCuda();
    const env: Record<string, string> = {};
    // without the venv named, nothing can be read: the old blind plan
    expect(prefetch.gpuLibsOnDisk(env)["cuda-libs"]).toBe(false);
    expect(prefetch.adoptVenvPython(env, { resolveVenvPython: () => python })).toBe(python);
    expect(env["FRIDAY_PYTHON"]).toBe(python);
    expect(prefetch.gpuLibsOnDisk(env)["cuda-libs"]).toBe(true);
  });

  it("a stale FRIDAY_PYTHON is replaced by the venv; no venv on disk leaves it unset", () => {
    const python = venvWithCuda();
    const stale: Record<string, string> = {
      FRIDAY_PYTHON: path.join(tmpdir(), "gone", "python.exe"),
    };
    prefetch.adoptVenvPython(stale, { resolveVenvPython: () => python });
    expect(stale["FRIDAY_PYTHON"]).toBe(python);
    const none: Record<string, string> = {};
    expect(
      prefetch.adoptVenvPython(none, {
        resolveVenvPython: () => path.join(tmpdir(), "no-venv-here", "python.exe"),
      }),
    ).toBe("");
    expect(none["FRIDAY_PYTHON"]).toBeUndefined();
  });

  it("a named, existing FRIDAY_PYTHON is kept", () => {
    const python = venvWithCuda();
    const env: Record<string, string> = { FRIDAY_PYTHON: python };
    prefetch.adoptVenvPython(env, { resolveVenvPython: () => "/elsewhere/python.exe" });
    expect(env["FRIDAY_PYTHON"]).toBe(python);
  });

  it("the --plan entry adopts the venv before it plans", () => {
    const source = readFileSync(path.join(root, "scripts/prefetch-models.cjs"), "utf8");
    const entry = source.indexOf('process.argv.includes("--plan")) {');
    const adopt = source.indexOf("adoptVenvPython(process.env);", entry);
    const planned = source.indexOf("thisPcPlan(picked.root, { env: process.env })", entry);
    expect(entry).toBeGreaterThan(0);
    expect(adopt).toBeGreaterThan(entry);
    expect(adopt).toBeLessThan(planned);
  });
});

/** The owner's PC: 15.8 GB RAM, a 6 GB NVIDIA card (cc 7.5), driver 610.88, online. */
const owner = () => ({
  vramGb: 6,
  vramFreeGb: 5.2,
  ramGb: 15.8,
  ramFreeGb: 5.8,
  diskFreeGb: 200,
  gpuVendor: "nvidia",
  gpuName: "Test NVIDIA card",
  gpus: [
    {
      vendor: "nvidia",
      name: "Test NVIDIA card",
      vramGb: 6,
      vramCapped: false,
      driver: "610.88",
      integrated: false,
      computeCap: 7.5,
    },
  ],
  cudaReady: true,
  driverVersion: "610.88",
  cpuClass: "mid",
  cpu: { avx2: true, avx512: false, logicalCores: 8, physicalCores: 4 },
  vulkan: false,
  cuda: { driverCuda: "13.5", cublas12: false, cudnn9: false, runtimeFilesFound: false },
  network: { online: true, metered: false },
  power: { batteryPresent: false, onAc: true },
  health: { level: "ok", reasons: [] },
});
const planDeps = (extra: Record<string, unknown> = {}) => ({
  root: "/fake/FRIDAY",
  exists: () => false,
  statfs: () => ({ bavail: 500 * 1024 ** 2, bsize: 1024 }),
  llamaPin: {
    kind: "pinned",
    version: "12230",
    tag: "b12230",
    assets: [
      {
        name: "llama-b12230-bin-win-cpu-x64.zip",
        url: "https://example.invalid/llama-b12230-bin-win-cpu-x64.zip",
        bytes: 24898046,
        sha256: "a".repeat(64),
      },
    ],
  },
  ...extra,
});
const stageOf = (p: any, name: string): number =>
  (p.download.byStage as { stage: string; bytes: number }[]).find((s) => s.stage === name)?.bytes ??
  0;

describe("DL-3 / DL-6: held CUDA libraries are planned present, fetch nothing and keep their size", () => {
  it("installed cuda-libs: action present, 0 in the cuda-libs stage, a size for the table", () => {
    const held = plan.buildSetupPlan(owner(), planDeps({ installed: { "cuda-libs": true } }));
    const fresh = plan.buildSetupPlan(owner(), planDeps());
    expect(fresh.packages.cudaLibs.action).toBe("install");
    expect(stageOf(fresh, "cuda-libs")).toBeGreaterThan(0);
    expect(held.packages.cudaLibs.action).toBe("present");
    expect(stageOf(held, "cuda-libs")).toBe(0);
    // the held row keeps the size an install would name, but no total counts it
    expect(held.packages.cudaLibs.sizeBytes).toBe(fresh.packages.cudaLibs.bytes);
    expect(held.packages.cudaLibs.bytes).toBeUndefined();
    expect(held.download.totalBytes).toBeLessThan(fresh.download.totalBytes);
  });

  it("the derived GPU libraries row of a held set shows its size and fetches 0", () => {
    const rows = prefetch.chosenOf({
      packages: { cudaLibs: { action: "present", sizeBytes: 1_200_000_000 } },
    });
    const row = rows.find((r: { pick: string }) => r.pick === "CUDA 12 libraries");
    expect(row).toMatchObject({ sizeBytes: 1_200_000_000, fetchBytes: 0 });
  });
});

describe("DL-4: chat download sizes are decimal GB", () => {
  it("a chosen chat row is downloadGb * 1e9 and prints the same GB the plan line names", () => {
    const p = plan.buildSetupPlan(owner(), planDeps());
    const rows = (p.chat.chosen || []) as { pick: string; sizeBytes: number }[];
    expect(rows.length).toBeGreaterThan(0);
    for (const model of [p.chat.fastModel, p.chat.bestModel].filter(Boolean)) {
      const row = rows.find((r) => r.pick === model.tag);
      if (!row) continue;
      expect(row.sizeBytes).toBe(Math.round(model.sizeGb * 1e9));
      expect(consoleTable.formatBytes(row.sizeBytes)).toBe(
        consoleTable.formatBytes(model.sizeGb * 1e9),
      );
      // never the GiB conversion, which printed 6.6 GB as 7.1 GB
      expect(row.sizeBytes).not.toBe(Math.round(model.sizeGb * 1024 ** 3));
    }
  });

  it("the chat stage is the two picks in decimal GB", () => {
    const p = plan.buildSetupPlan(owner(), planDeps());
    expect(stageOf(p, "chat")).toBe(
      Math.round(p.chat.fastModel.sizeGb * 1e9) + Math.round(p.chat.bestModel.sizeGb * 1e9),
    );
  });
});

describe("DL-5 / VOICE-4: the Speaking row sizes every voice it names", () => {
  const voicePlan = (install: string[], onDisk: string[]) => ({
    voice: {
      planned: true,
      sttSize: "small",
      sttCompute: "int8",
      sttDevice: "cpu",
      profile: "standard",
      install,
      onDisk,
      chosen: [
        { role: "live ear", pick: "stt-small", sizeBytes: 486_000_000 },
        { role: "voice", pick: "supertonic-3", sizeBytes: 401_276_918 },
        { role: "light Hindi voice", pick: "hindi-light-tts", sizeBytes: 91_024_663 },
      ],
    },
  });
  const speaking = (p: unknown) =>
    prefetch.chosenOf(p).find((r: { role: string }) => r.role === "Speaking");

  it("two voices: the size is both, 492.3 MB", () => {
    const row = speaking(voicePlan(["supertonic-3", "hindi-light-tts"], []));
    expect(row.pick).toBe("supertonic-3, hindi-light-tts");
    expect(row.sizeBytes).toBe(401_276_918 + 91_024_663);
    expect(consoleTable.formatBytes(row.sizeBytes)).toBe(consoleTable.formatBytes(492_301_581));
    expect(row.fetchBytes).toBe(401_276_918 + 91_024_663);
  });

  it("a held voice keeps its size but fetches nothing", () => {
    const row = speaking(voicePlan(["hindi-light-tts"], ["supertonic-3"]));
    expect(row.sizeBytes).toBe(401_276_918 + 91_024_663);
    expect(row.fetchBytes).toBe(91_024_663);
  });
});

describe("DL-8 / R8: a file the downloader keeps is not counted as downloaded", () => {
  it("the url road returns reused and downloaded 0 for a file already at its pin", async () => {
    const dir = temp("url-kept");
    const body = Buffer.from("pinned bytes of a model file");
    const sha = createHash("sha256").update(body).digest("hex");
    mkdirSync(path.join(dir, "kept-model"), { recursive: true });
    writeFileSync(path.join(dir, "kept-model", "x.bin"), body);
    let fetched = 0;
    const result = await download.downloadModel(
      {
        modelId: "kept-model",
        dir,
        persist: false,
        sources: [
          {
            kind: "url",
            url: "https://example.invalid/x.bin",
            label: "x",
            sha256: sha,
            bytes: body.length,
          },
        ],
      },
      () => {},
      undefined,
      {
        localBundles: [],
        downloadUrl: async () => {
          fetched += 1;
          return 0;
        },
      },
    );
    expect(result).toMatchObject({ ok: true, bytes: body.length, downloaded: 0, reused: true });
    expect(fetched).toBe(0);
  });

  const set = weights.fileSets().find((row: { id: string }) => row.id === "moonshine-en");
  const sizeOf = (job: { sources: { bytes?: number }[] }) => Number(job.sources[0]?.bytes) || 0;

  it("eight kept files and one fetched: the row counts the one file and stays a download", async () => {
    const dir = temp("moon-kept");
    const jobs = weights.fileSetJobs(dir, "moonshine-en") as {
      job: { sources: { bytes?: number; url: string }[] };
    }[];
    expect(jobs.length).toBe(set.files.length);
    const lastUrl = jobs[jobs.length - 1]!.job.sources[0]!.url;
    const lastSize = sizeOf(jobs[jobs.length - 1]!.job);
    const lines: string[] = [];
    const row = await prefetch.fetchMoonshine(dir, {
      log: (line: string) => lines.push(line),
      board: null,
      line: { tier: "ok" },
      download: async (job: { sources: { bytes?: number; url: string }[] }) =>
        job.sources[0]!.url === lastUrl
          ? { ok: true, bytes: sizeOf(job) }
          : { ok: true, bytes: sizeOf(job), downloaded: 0, reused: true },
    });
    expect(row).toMatchObject({ ok: true, downloaded: true, bytes: lastSize, action: "install" });
    // a first install (no file of the set on disk) names no file: every one is simply missing
    expect(lines.some((line) => /INFO\s+moonshine-en: /.test(line))).toBe(false);
  });

  it("a re-fetch names the file of the wrong size and the missing ones", async () => {
    const dir = temp("moon-partial");
    const first = set.files[0] as { file: string; bytes: number };
    const folder = path.join(dir, "models", "moonshine-en");
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, first.file), Buffer.from("short"));
    const lines: string[] = [];
    await prefetch.fetchMoonshine(dir, {
      log: (line: string) => lines.push(line),
      board: null,
      line: { tier: "ok" },
      download: async (job: { sources: { bytes?: number }[] }) => ({
        ok: true,
        bytes: sizeOf(job),
      }),
    });
    const info = lines.filter((line) => /INFO\s+moonshine-en: /.test(line));
    expect(info).toContain(
      `[FRIDAY] INFO     moonshine-en: ${first.file} is 5 bytes on disk, pinned ${first.bytes}`,
    );
    expect(info.filter((line) => / is missing$/.test(line)).length).toBe(set.files.length - 1);
  });

  it("every file kept: no download, the set is reused", async () => {
    const dir = temp("moon-all-kept");
    const row = await prefetch.fetchMoonshine(dir, {
      log: () => {},
      board: null,
      line: { tier: "ok" },
      download: async (job: { sources: { bytes?: number }[] }) => ({
        ok: true,
        bytes: sizeOf(job),
        downloaded: 0,
        reused: true,
      }),
    });
    expect(row).toMatchObject({ ok: true, downloaded: false, bytes: 0, action: "reuse" });
  });

  it("the real run checks digests and records the install even with the downloader passed in", async () => {
    const dir = temp("moon-verify");
    const row = await prefetch.fetchMoonshine(dir, {
      log: () => {},
      board: null,
      line: { tier: "ok" },
      verify: true,
      download: async (job: { sources: { bytes?: number }[] }) => ({
        ok: true,
        bytes: sizeOf(job),
      }),
    });
    expect(row.ok).toBe(true);
    const resolver = require_(path.join(root, "electron/pin-resolver.cjs"));
    expect(resolver.stampOf("moonshine-en", { root: dir })?.version).toBe(set.version);
  });

  it("an injected downloader alone writes no install record (tests stay on the size check)", async () => {
    const dir = temp("moon-no-verify");
    await prefetch.fetchMoonshine(dir, {
      log: () => {},
      board: null,
      line: { tier: "ok" },
      download: async (job: { sources: { bytes?: number }[] }) => ({
        ok: true,
        bytes: sizeOf(job),
      }),
    });
    const resolver = require_(path.join(root, "electron/pin-resolver.cjs"));
    expect(resolver.stampOf("moonshine-en", { root: dir })).toBeFalsy();
  });

  it("the real prefetch run passes verify with its own downloader", () => {
    const source = readFileSync(path.join(root, "scripts/prefetch-models.cjs"), "utf8");
    const at = source.indexOf("? fetchMoonshine(root, {");
    expect(at).toBeGreaterThan(0);
    expect(source.slice(at, at + 400)).toContain("...(download ? {} : { verify: true })");
  });
});
