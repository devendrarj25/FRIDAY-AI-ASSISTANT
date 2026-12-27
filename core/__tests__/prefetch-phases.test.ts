/**
 * The model step runs in phases, in the owner's order: engines (llama.cpp, Ollama, the Ollama update), the two Ollama chat
 * models, the other local models, the voice packs, the voice models, the weights. Each phase can run alone
 * (`--phase a,b`), every job names its own phase, a phase that was verified a short while ago prints one line, and the plan
 * is one aligned table printed once. A fake downloader, a fake Ollama and a temp folder only: nothing here touches the
 * network, a GPU or a real PC.
 */
import { afterEach, describe, expect, it, vi, afterAll } from "vitest";
import { createRequire } from "node:module";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  truncateSync,
  utimesSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { seedResolved } from "./helpers/resolved-fixture";

const resolvedFixture = seedResolved();
afterAll(() => resolvedFixture.restore());

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const prefetch = require_(path.join(root, "scripts/prefetch-models.cjs"));
const stamp = require_(path.join(root, "scripts/verified-stamp.cjs"));
const source = readFileSync(path.join(root, "scripts/prefetch-models.cjs"), "utf8");

const dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-phases-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const quiet = {
  CI: "",
  GITHUB_ACTIONS: "",
  FRIDAY_PREFETCH: "1",
  FRIDAY_PREFETCH_MOONSHINE: "0",
  FRIDAY_PREFETCH_TTS: "0",
  FRIDAY_PREFETCH_LLAMACPP: "0",
  FRIDAY_AUTO_INSTALL: "1",
  FRIDAY_MODEL_FRESHNESS: "0",
  FRIDAY_SETUP_UPDATE: "0",
  FRIDAY_GPU_FINGERPRINT: "test-gpu",
};

// What the resolver stores for the engine releases: config keeps no tag, address or digest of them.
const RELEASES = {
  pins: {
    llamacpp: {
      ok: true,
      tag: "b12774",
      url: "https://github.com/ggml-org/llama.cpp/releases/download/b12774/llama-b12774-bin-win-cpu-x64.zip",
      sha256: "a".repeat(64),
      size: 25_288_075,
      assetName: "llama-b12774-bin-win-cpu-x64.zip",
    },
    ollama: {
      ok: true,
      tag: "v0.9.0",
      url: "https://github.com/ollama/ollama/releases/download/v0.9.0/OllamaSetup.exe",
      sha256: "b".repeat(64),
      size: 1_000_000,
      assetName: "OllamaSetup.exe",
    },
  },
};

describe("the phase list", () => {
  it("is the owner's order, and --phase / --voice read it", () => {
    expect(prefetch.PHASES).toEqual([
      "engines",
      "ollama-models",
      "local-models",
      "voice-runtimes",
      "voice-packs",
      "voice-models",
    ]);
    expect(prefetch.parsePhases([]).phases).toBeNull();
    expect([...prefetch.parsePhases(["--phase", "voice-models,engines"]).phases].sort()).toEqual([
      "engines",
      "voice-models",
    ]);
    // `weights` is not a phase any more: it is an unknown name, and runs nothing
    expect(prefetch.parsePhases(["--phase=weights"]).unknown).toEqual(["weights"]);
    expect([...prefetch.parsePhases(["--voice"]).phases]).toEqual(["voice-packs", "voice-models"]);
    const odd = prefetch.parsePhases(["--phase", "engines,nonsense,runtimes"]);
    expect(odd.unknown).toEqual(["nonsense"]);
    expect(odd.runtimes).toBe(true);
    // like scripts/setup-python.cjs: an empty value is refused, and a flag after --phase is not a phase name
    expect(prefetch.parsePhases(["--phase", ""]).unknown).toEqual(["(empty)"]);
    expect(prefetch.parsePhases(["--phase="]).unknown).toEqual(["(empty)"]);
    expect(prefetch.parsePhases(["--phase"]).unknown).toEqual(["(empty)"]);
    const flag = prefetch.parsePhases(["--phase", "--force"]);
    expect(flag.unknown).toEqual(["(empty)"]);
    expect([...flag.phases]).toEqual([]);
    expect(prefetch.parsePhases(["--phase", "engines", "--force"]).unknown).toEqual([]);
  });

  it("every prefetchPlan job names its phase itself; nothing is defaulted", () => {
    const dir = temp();
    const lists = [
      prefetch.prefetchPlan(dir, { ...quiet, FRIDAY_PREFETCH_LLAMACPP: "1" }, "win32", RELEASES),
      prefetch.prefetchPlan(dir, { ...quiet, FRIDAY_PREFETCH_LLAMACPP: "1" }, "linux", RELEASES),
      prefetch.prefetchPlan(dir, { ...quiet, FRIDAY_PREFETCH_TTS: "1" }, "win32", RELEASES),
    ];
    const seen = new Map<string, string>();
    for (const jobs of lists) {
      expect(jobs.length).toBeGreaterThan(0);
      for (const job of jobs) {
        expect(Object.hasOwn(job, "phase"), job.id).toBe(true);
        expect(prefetch.PHASES, job.id).toContain(job.phase);
        seen.set(job.kind, job.phase);
      }
    }
    expect(seen.get("archive")).toBe("engines");
    expect(seen.get("installer")).toBe("engines");
    expect(seen.get("chat")).toBe("local-models");
    expect(seen.get("pinned")).toBe("voice-packs");
    expect(seen.get("stt")).toBe("voice-models");
    expect(seen.get("tts")).toBe("voice-models");
    // the source never falls back to a phase for a job that has none
    expect(source).not.toMatch(/\.phase\s*(\|\||\?\?)/);
  });

  it("the turbo ear is optional with its fallback only where the plan lists it as the final pass", () => {
    const optional = prefetch.voiceModelJob(temp(), "faster-whisper-large-v3-turbo");
    expect(optional.id).toBe("stt-large-v3-turbo");
    expect(optional.optional).toBe(true);
    expect(optional.fallback).toBeTruthy();
    expect(optional.failureLine({ error: "offline" })).toContain("faster-whisper-large-v3-turbo");
    const live = prefetch.voiceModelJob(temp(), "faster-whisper-large-v3-turbo", {
      required: true,
    });
    expect(live.optional).toBeUndefined();
    expect(live.phase).toBe("voice-models");
  });
});

/** A Windows run with a fake Ollama that holds `held`, a fake downloader and the order of everything that happened. */
async function runAll(
  opts: {
    phases?: string[];
    env?: Record<string, string>;
    held?: string[];
    stamps?: Record<string, unknown>;
    download?: (job: { modelId: string }) => Promise<Record<string, unknown>>;
    latest?: () => Promise<unknown>;
    platform?: string;
    dir?: string;
    extra?: Record<string, unknown>;
  } = {},
) {
  const dir = opts.dir || temp();
  const events: string[] = [];
  const lines: string[] = [];
  const rows = await prefetch.prefetch(dir, {
    env: { ...quiet, ...opts.env },
    platform: opts.platform || "win32",
    totalGb: 16,
    policyRoot: dir,
    log: (line: string) => lines.push(line),
    ...(opts.phases ? { phases: opts.phases } : {}),
    ...(opts.stamps ? { stamps: opts.stamps } : {}),
    latest: opts.latest || (async () => null),
    ...(opts.extra || {}),
    probe: {
      totalRamGb: 16,
      freeRamGb: 2,
      cpuThreads: 8,
      gpu: { name: "", vramGb: 0, source: "test", cudaRuntimeReady: false },
    },
    facts: {
      vramGb: null,
      vramFreeGb: null,
      ramGb: 16,
      ramFreeGb: 2,
      diskFreeGb: 200,
      gpuVendor: null,
      gpuName: null,
      gpus: [],
      cudaReady: false,
      cpuClass: "mid",
      cpu: { avx2: true, avx512: false, logicalCores: 8, physicalCores: 4 },
      vulkan: false,
      cuda: { driverCuda: null, cublas12: null, cudnn9: null, runtimeFilesFound: null },
      network: { online: true, metered: false },
      power: { batteryPresent: false, onAc: true },
      health: { level: "ok", reasons: [] },
    },
    installedModels: (opts.held || []).map((name) => ({ name, size: 1 })),
    core: false,
    download:
      opts.download ||
      (async (job: { modelId: string }) => {
        events.push(`download ${job.modelId}`);
        return { ok: true, source: "test", bytes: 1000 };
      }),
    ollama: {
      find: () => ({ exe: "C:/Ollama/ollama.exe", version: "0.40.4" }),
      fetch: async () => ({
        ok: true,
        json: async () => ({ models: (opts.held || []).map((name) => ({ name })) }),
      }),
      pull: async (tag: string) => {
        events.push(`pull ${tag}`);
        return { ok: true };
      },
      signed: async () => ({ ok: true }),
      runInstaller: async () => {
        events.push("update installed");
        return { ok: true };
      },
      startOllama: () => {},
      waitMs: 1,
      answers: async () => ({ ok: true }),
    },
  });
  return { rows, events, lines, text: lines.join("\n"), dir };
}

describe("the order of work", () => {
  it("engines and the Ollama update first, then the two chat models, then voice packs, then voice models", async () => {
    const newest = {
      tag: "v9.9.9",
      url: "https://github.com/ollama/ollama/releases/download/v9.9.9/OllamaSetup.exe",
      sha256: "a".repeat(64),
      bytes: 1_600_000_000,
      source: "live",
    };
    const r = await runAll({
      env: { FRIDAY_SETUP_UPDATE: "1", FRIDAY_OLLAMA_UPDATE_NEWEST: "1" },
      latest: async () => newest,
    });
    const at = (name: string) => r.events.findIndex((event) => event === name);
    const update = at("update installed");
    const pulls = r.events.filter((event) => event.startsWith("pull "));
    expect(update).toBeGreaterThanOrEqual(0);
    // fast first, then best (the plan's pair); there is no voice twin pull any more
    expect(pulls).toHaveLength(2);
    expect(pulls[0]).toBe("pull gemma4:e2b-it-qat");
    expect(pulls[1]).toBe("pull gemma4:e4b-it-qat");
    const firstPull = at(pulls[0] as string);
    const firstPack = r.events.findIndex((event) =>
      /^download (smart-turn|silero-vad)/.test(event),
    );
    const firstEar = r.events.findIndex((event) => /^download (base|small|tiny)$/.test(event));
    expect(update).toBeLessThan(firstPull);
    expect(at(pulls[1] as string)).toBeGreaterThan(firstPull);
    expect(firstPack).toBeGreaterThan(at(pulls[pulls.length - 1] as string));
    expect(firstEar).toBeGreaterThan(firstPack);
    // the rows come in the same order
    const ids = r.rows.map((row: { id: string }) => row.id);
    expect(ids.indexOf("gemma4:e4b-it-qat")).toBeLessThan(ids.indexOf("smart-turn"));
    expect(ids.indexOf("smart-turn")).toBeLessThan(ids.indexOf("stt-base"));
  });

  it("a phase named alone runs only that phase", async () => {
    const r = await runAll({ phases: ["voice-packs"] });
    const ids = r.rows.map((row: { id: string }) => row.id);
    expect(ids.length).toBeGreaterThan(0);
    expect(ids).toEqual(expect.arrayContaining(["smart-turn", "silero-vad", "wake-embed"]));
    expect(ids.some((id: string) => id.startsWith("stt-") || id === "supertonic-3")).toBe(false);
    expect(r.events.some((event) => event.startsWith("pull "))).toBe(false);
    expect(r.events.some((event) => /download (base|small)$/.test(event))).toBe(false);
    const ollamaOnly = await runAll({ phases: ["ollama-models"] });
    expect(ollamaOnly.events.every((event) => event.startsWith("pull "))).toBe(true);
    expect(ollamaOnly.events.map((event) => event)).toContain("pull gemma4:e4b-it-qat");
  });

  it("a phase run alone says ready (size) for what is already there", async () => {
    const dir = temp();
    const gguf = path.join(dir, "models", "qwen3-4b");
    mkdirSync(gguf, { recursive: true });
    writeFileSync(path.join(gguf, "q.gguf"), "");
    truncateSync(path.join(gguf, "q.gguf"), 5 * 1024 ** 2);
    const r = await runAll({
      dir,
      phases: ["local-models"],
      platform: "linux",
      env: { FRIDAY_PREFETCH_CHAT: "1", FRIDAY_PREFETCH_OLLAMA: "0" },
    });
    expect(r.text).toMatch(/ok +qwen3-4b found on disk; not downloaded again \(ready, 5\.2 MB\)/);
    expect(r.events.filter((event) => event.startsWith("download"))).toEqual([]);
  });
});

describe("a runner already held is kept, not zero", () => {
  it("a phase with no row still tallies the items verified present as kept", () => {
    const dir = temp();
    prefetch.tallyPhase(dir, "engines", [], { held: 2 });
    prefetch.tallyPhase(dir, "ollama-models", [], {});
    const tally = stamp.readTally({ root: dir }) as Record<string, { counts: { kept: number } }>;
    expect(tally["engines"]?.counts.kept).toBe(2);
    expect(tally["ollama-models"]?.counts.kept).toBe(0);
  });
});

describe("a phase verified a short while ago is one line", () => {
  const phaseRun = (dir: string, stamps: Record<string, unknown>, env = {}, ok = true) =>
    runAll({
      dir,
      phases: ["local-models"],
      platform: "linux",
      stamps,
      env: { FRIDAY_PREFETCH_CHAT: "1", FRIDAY_PREFETCH_OLLAMA: "0", ...env },
      ...(ok
        ? {}
        : { download: async () => ({ ok: false, error: "no route" }) as Record<string, unknown> }),
    });
  const ggufDir = (dir: string) => path.join(dir, "models", "qwen3-4b");
  const put = (dir: string) => {
    mkdirSync(ggufDir(dir), { recursive: true });
    writeFileSync(path.join(ggufDir(dir), "q.gguf"), "x");
  };
  const t0 = Date.parse("2026-11-29T10:00:00Z");

  /**
   * Every gate of stampers.fresh, read back from disk, so a failure on another machine names the gate that said "run it":
   * the stamp (recorded, fingerprint, age), the open notices, the ledger items and the inventory with each entry's status.
   */
  const gates = (dir: string, now: number) => {
    const ledger = require_(path.join(root, "scripts/setup-ledger.cjs"));
    const notices = require_(path.join(root, "scripts/setup-notices.cjs"));
    const fingerprint = prefetch
      .phaseStamps(dir, {
        env: quiet,
        stamps: { now },
        presence: async () => ({ ok: true, count: 1 }),
      })
      .fingerprint("local-models");
    const read = (file: string) => {
      try {
        return JSON.parse(readFileSync(path.join(dir, "runtime", file), "utf8"));
      } catch (error) {
        return String(error);
      }
    };
    const inventory = ledger.readInventory({ root: dir });
    return JSON.stringify(
      {
        recordedStamp: read("verified-stamps.json")?.["local-models"] ?? null,
        freshWithoutFingerprint: stamp.fresh("local-models", 360, {
          root: dir,
          now,
          fingerprint: null,
        }),
        fingerprintNow: fingerprint,
        openNotices: notices.readNotices(dir),
        movedInStage: ledger.movedInStage("local-models", { root: dir }),
        ledgerItems: ledger.readLedger({ root: dir }).items,
        inventory: Object.fromEntries(
          Object.entries(inventory.entries).map(([id, entry]) => [
            id,
            {
              entry,
              status: ledger.inventoryStatus(id, { root: dir }),
              contentsNow: ledger.folderContentsOf((entry as { path: string }).path),
            },
          ]),
        ),
      },
      null,
      1,
    );
  };

  it("prints `ok  <phase>  verified N min ago (n present)` and does no work", async () => {
    const dir = temp();
    put(dir);
    const first = await phaseRun(dir, { now: t0 });
    expect(first.text).toContain("found on disk");
    // the stamp is really there (null would pass a `toBeDefined`)
    const hit = stamp.fresh("local-models", 360, { root: dir, now: t0 + 1000, fingerprint: null });
    expect(hit, gates(dir, t0 + 1000)).toMatchObject({ minutes: 0, by: "setup" });
    const again = await phaseRun(dir, { now: t0 + 14 * 60_000 });
    const why = `${again.text}\n${gates(dir, t0 + 14 * 60_000)}`;
    expect(again.text, why).toContain("[FRIDAY] ok  local-models  verified 14 min ago (1 present)");
    expect(again.text, why).not.toContain("found on disk");
    expect(again.rows, why).toEqual([]);
  });

  it("stays one line when the models folder's own write time moves later with nothing in it changed (NTFS)", async () => {
    // Windows brings a folder's write time up to date lazily: the folder the ledger recorded reads another time a few
    // minutes later though nothing in it moved. That is not a changed model, so the phase is still one line.
    const dir = temp();
    put(dir);
    await phaseRun(dir, { now: t0 });
    const later = new Date(Date.now() + 120_000);
    utimesSync(path.join(dir, "models"), later, later);
    utimesSync(ggufDir(dir), later, later);
    const again = await phaseRun(dir, { now: t0 + 14 * 60_000 });
    const why = `${again.text}\n${gates(dir, t0 + 14 * 60_000)}`;
    expect(again.text, why).toContain("[FRIDAY] ok  local-models  verified 14 min ago (1 present)");
    expect(again.rows, why).toEqual([]);
    // what the ledger guards still runs the phase: another model folder put next to it is a change of the folder
    mkdirSync(path.join(dir, "models", "another"), { recursive: true });
    const moved = await phaseRun(dir, { now: t0 + 15 * 60_000 });
    expect(moved.text).toContain("found on disk");
    expect(moved.text).not.toContain("verified 15 min ago");
  });

  it("runs again with --force, FRIDAY_FORCE=1, when stale, or when a file is gone", async () => {
    const dir = temp();
    put(dir);
    await phaseRun(dir, { now: t0 });
    const forced = await phaseRun(dir, { now: t0 + 60_000, force: true });
    expect(forced.text).toContain("found on disk");
    const env = await phaseRun(dir, { now: t0 + 60_000 }, { FRIDAY_FORCE: "1" });
    expect(env.text).toContain("found on disk");
    // older than FRIDAY_VERIFIED_MINUTES (default 360)
    const stale = await phaseRun(dir, { now: t0 + 362 * 60_000 });
    expect(stale.text).toContain("found on disk");
    const short = await phaseRun(
      dir,
      { now: t0 + 362 * 60_000 + 61 * 60_000 },
      {
        FRIDAY_VERIFIED_MINUTES: "30",
      },
    );
    expect(short.text).toContain("found on disk");
    // a file that disappeared is noticed by the stat check even with a fresh stamp
    await phaseRun(dir, { now: t0 });
    rmSync(ggufDir(dir), { recursive: true, force: true });
    const missing = await phaseRun(dir, { now: t0 + 60_000 }, {}, false);
    expect(missing.text).not.toContain("verified");
    expect(missing.text).toContain("was not downloaded");
  });

  it("a changed PC, folder or phase gives another fingerprint, and the stamp of another one is not fresh", async () => {
    const dir = temp();
    const pc = { ramGb: 16, gpu: { name: "card", vramGb: 6, computeCap: 7.5, driver: "610.1" } };
    const stampsOf = (folder: string, thePc: unknown) =>
      prefetch.phaseStamps(folder, {
        env: quiet,
        stamps: { now: t0 },
        pc: thePc,
        presence: async () => ({ ok: true, count: 1 }),
      });
    const base = stampsOf(dir, pc).fingerprint("voice-models");
    expect(stampsOf(dir, pc).fingerprint("voice-models")).toBe(base);
    expect(
      stampsOf(dir, { ...pc, gpu: { ...pc.gpu, name: "new card" } }).fingerprint("voice-models"),
    ).not.toBe(base);
    expect(stampsOf(dir, { ...pc, ramGb: 32 }).fingerprint("voice-models")).not.toBe(base);
    expect(stampsOf(temp(), pc).fingerprint("voice-models")).not.toBe(base);
    expect(stampsOf(dir, pc).fingerprint("voice-packs")).not.toBe(base);
    // a stamp recorded under one fingerprint is not fresh for another
    const here = stampsOf(dir, pc);
    expect(here.settle("voice-models", [{ id: "a", ok: true, downloaded: true }])).toBe(true);
    expect(await here.fresh("voice-models")).toContain("ok  voice-models  verified");
    expect(await stampsOf(dir, { ...pc, ramGb: 32 }).fresh("voice-models")).toBe("");
  });

  it("records the stamp only when every row is ok, and deletes it when one is not", async () => {
    const dir = temp();
    const failed = await phaseRun(dir, { now: t0 }, {}, false);
    expect(failed.rows.some((row: { ok: boolean }) => !row.ok)).toBe(true);
    const file = path.join(dir, "runtime", "verified-stamps.json");
    const read = () => {
      try {
        return JSON.parse(readFileSync(file, "utf8"));
      } catch {
        return {};
      }
    };
    expect(read()["local-models"]).toBeUndefined();
    put(dir);
    await phaseRun(dir, { now: t0 });
    expect(read()["local-models"]).toBeDefined();
    rmSync(ggufDir(dir), { recursive: true, force: true });
    await phaseRun(dir, { now: t0 + 60_000 }, {}, false);
    expect(read()["local-models"]).toBeUndefined();
  });
});

describe("the Ollama chat models are rows of the board", () => {
  it("each pull is one row with its size, elapsed time and the verified mark, and thinking is recorded off", async () => {
    const finished: Array<[string, Record<string, unknown>]> = [];
    const updates: string[] = [];
    const board = {
      rows: new Map([
        ["qwen3.5:2b", {}],
        ["qwen3.5:4b", {}],
      ]),
      update: (id: string) => updates.push(id),
      finish: (id: string, outcome: Record<string, unknown>) => finished.push([id, outcome]),
      say: () => {},
    };
    const rows = await prefetch.ensureOllama(temp(), null, {
      log: () => {},
      deps: {
        fetch: async () => ({ ok: true, json: async () => ({ models: [] }) }),
        board,
        skipAnswerCheck: true,
        chat: {
          action: "pull",
          tag: "qwen3.5:4b",
          settings: { think: false },
          fastModel: { tag: "qwen3.5:2b", sizeGb: 2.7, device: "cpu" },
          bestModel: { tag: "qwen3.5:4b", sizeGb: 3.4, device: "cpu" },
        },
        pull: async (_tag: string, o: { onEvent: (e: unknown) => void }) => {
          o.onEvent({ progress: 50, bytesDone: 1, bytesTotal: 2 * 1024 ** 3 });
          return { ok: true };
        },
      },
    });
    expect(
      rows.filter((row: { ok: boolean }) => row.ok).map((row: { id: string }) => row.id),
    ).toEqual(["ollama", "qwen3.5:2b", "qwen3.5:4b"]);
    expect(finished.map(([id]) => id)).toEqual(["qwen3.5:2b", "qwen3.5:4b"]);
    for (const [, outcome] of finished) {
      expect(outcome).toMatchObject({ ok: true, sha: true, note: "thinking off" });
      expect(outcome["bytes"]).toBe(2 * 1024 ** 3);
      expect(Number(outcome["seconds"])).toBeGreaterThan(0);
    }
    expect(updates).toEqual(["qwen3.5:2b", "qwen3.5:4b"]);
  });

  it("the pair is the light and fast model first, then the best, once each, and there is no voice twin pull", () => {
    const pull = prefetch.chatPullPlan({
      action: "pull",
      tag: "qwen3.5:4b",
      fastModel: { tag: "qwen3.5:4b", sizeGb: 3.4 },
      bestModel: { tag: "qwen3.5:9b", sizeGb: 6.6 },
      voice: { tag: "qwen3.5:0.8b", sizeGb: 1 },
    });
    expect(pull.map((model: { tag: string }) => model.tag)).toEqual(["qwen3.5:4b", "qwen3.5:9b"]);
    expect(prefetch.chatPullPlan({ action: "keep", tag: "x" })).toEqual([]);
    const same = prefetch.chatPullPlan({
      action: "pull",
      tag: "a",
      fastModel: { tag: "a" },
      bestModel: { tag: "a" },
    });
    expect(same).toHaveLength(1);
  });
});

describe("the plan is one aligned table, printed once", () => {
  const plan = {
    pc: {
      ramGb: 15.8,
      diskFreeGb: 120,
      online: true,
      gpu: { name: "NVIDIA GeForce RTX 2060", vramGb: 6, computeCap: 7.5, driver: "610.88" },
      avx2: true,
      avx512: false,
      vulkan: false,
    },
    llama: {
      action: "install",
      install: { backend: "cuda" },
      reason:
        "the CUDA 13 build fits this card (6 GB of video memory, compute 7.5) and steps down to Vulkan or the CPU build when its health check fails",
    },
    chat: {
      action: "pull",
      tag: "qwen3.5:9b",
      fastModel: { tag: "qwen3.5:4b", sizeGb: 3.4, device: "gpu" },
      bestModel: { tag: "qwen3.5:9b", sizeGb: 6.6, device: "cpu" },
      voice: { tag: "qwen3.5:0.8b", sizeGb: 1, device: "gpu" },
      tier: "gpu-6",
      tierReason: "gpu-6 (a 6 GB card): chosen by the TOTAL video memory, never by what is free",
      upgrade: { tag: "qwen3.5:9b", note: "quality mode, part of it on the CPU" },
      speedGate: { minTokPerS: 4, fallbackBest: "qwen3.5:2b" },
    },
    packages: {
      cudaLibs: { action: "install", reason: "cuBLAS 12 and cuDNN 9 are installed by setup" },
      ort: { action: "install", installNow: "gpu", reason: "the GPU build of ONNX Runtime" },
    },
    skipped: [{ id: "stt-large-v3", reason: "needs a PC with more memory" }],
    downloadBytes: 9 * 1024 ** 3,
  };

  it("has the one-line header of this PC and ITEM, CHOICE, WHY rows within 100 columns", () => {
    const lines = [
      prefetch.planHeader(plan),
      ...prefetch.formatItems(prefetch.planItems(plan, { root: temp() }), { width: 100 }),
    ];
    // the machine in plain words (compute and driver, not cc and drv ids), on one line when the console is wide enough
    expect(lines[0]).toBe(
      "This PC  RAM 15.8 GB total | RTX 2060 6 GB (compute 7.5, driver 610) | AVX2 | no Vulkan",
    );
    expect(lines[1]).toMatch(/^ITEM +CHOICE +WHY$/);
    expect(lines[2]).toMatch(/^-+$/);
    expect(Math.max(...lines.map((line: string) => line.length))).toBeLessThanOrEqual(99);
    const row = (name: string) => lines.find((line: string) => line.startsWith(name)) as string;
    const cell = (name: string) => row(name).split(/ {2,}/)[1]!.trim();
    expect(cell("llama.cpp")).toBe("install cuda");
    expect(cell("Chat fast")).toBe("pull qwen3.5:4b");
    expect(cell("Chat best")).toBe("pull qwen3.5:9b");
    // no voice twin row, even when an older plan still carries one: the tier, the offer and the speed gate have rows
    expect(lines.some((line: string) => line.startsWith("Voice twin"))).toBe(false);
    expect(cell("Chat tier")).toBe("a 6 GB card tier");
    // an upgrade offer is a plan decision (data): no row of it
    expect(lines.some((line: string) => line.startsWith("Chat upgrade"))).toBe(false);
    expect(cell("Speed gate")).toBe("4 tokens/s on the CPU");
    expect(cell("Download now")).toBe("9.7 GB");
    // a long reason wraps under the WHY column and is never cut
    const at = lines.findIndex((line: string) => line.startsWith("llama.cpp"));
    expect(lines[at + 1]).toMatch(/^ {20,}\S/);
    expect(lines.join(" ").replace(/\s+/g, " ")).toContain("when its health check fails");
    // at the console's own width (80 at most) the header wraps and no line passes it
    const narrow = prefetch.planTable(plan, {
      root: temp(),
      env: { FRIDAY_COLUMNS: "80" },
      scope: "engines",
    });
    expect(narrow[0]).toMatch(/^This PC RAM 15\.8 GB total/);
    for (const line of narrow) expect(line.length, line).toBeLessThanOrEqual(79);
    expect(lines.join("\n")).not.toContain("…");
  });

  it("the whole plan prints as 'This PC' and one 'What this PC gets' table within 79 columns, naming nothing it does not get", () => {
    const withPicks = {
      ...plan,
      voice: {
        planned: true,
        profile: "balanced",
        sttSize: "small",
        sttCompute: "int8",
        sttDevice: "cuda",
        speechBudgetGb: 4,
        install: ["supertonic-3"],
        onDisk: [],
        skipped: [{ id: "stt-large-v3", reason: "needs more memory" }],
        optional: ["x"],
        downloadBytes: 1,
      },
      offered: [{ id: "qwen3.5:9b", reason: "a better model" }],
    };
    const lines: string[] = prefetch.planTable(withPicks, {
      root: temp(),
      env: { FRIDAY_COLUMNS: "80" },
    });
    expect(lines[0]).toBe("This PC");
    expect(lines).toContain("What this PC gets");
    const at = lines.indexOf("What this PC gets");
    expect(lines[at + 1]).toMatch(/^ROLE\s+PICK\s+WHERE\s+SIZE$/);
    for (const role of ["Chat fast", "Chat best", "Runner", "Listening", "Speaking", "Plan total"])
      expect(
        lines.some((line) => line.startsWith(role)),
        role,
      ).toBe(true);
    for (const line of lines) expect(line.length, line).toBeLessThanOrEqual(79);
    expect(lines.join("\n")).not.toMatch(
      /\b(skipp?ed|optional|offered|on demand|left out|turned off|unsupported|not in this PC)/i,
    );
    expect(lines.join("\n")).not.toContain("stt-large-v3");
    expect(prefetch.decisionsOf(withPicks).map((d: { id: string }) => d.id)).toEqual(
      expect.arrayContaining(["stt-large-v3", "qwen3.5:9b"]),
    );
  });

  it("a PC with no card says so in the header", () => {
    const { gpu: _gone, ...pc } = plan.pc;
    const header = prefetch.planHeader({ ...plan, pc: { ...pc, vulkan: true } });
    expect(header).toBe("This PC  RAM 15.8 GB total | no GPU | AVX2 | Vulkan");
  });

  it("is printed once per command, and the long INFO list only under FRIDAY_VERBOSE=1", () => {
    prefetch.resetPlanPrinted();
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    expect(prefetch.printPlan(plan, { log: console.log, env: {} })).toBe(true);
    const first = spy.mock.calls.length;
    expect(first).toBeGreaterThan(5);
    expect(prefetch.printPlan(plan, { log: console.log, env: {} })).toBe(false);
    expect(spy.mock.calls.length).toBe(first);
    expect(spy.mock.calls.map((call) => String(call[0])).join("\n")).not.toContain("INFO");
    prefetch.resetPlanPrinted();
    const lines: string[] = [];
    prefetch.printPlan(plan, {
      log: (line: string) => lines.push(line),
      env: { FRIDAY_VERBOSE: "1" },
    });
    prefetch.printPlan(plan, { log: (line: string) => lines.push(line), env: {} });
    expect(lines.filter((line) => line.startsWith("This PC")).length).toBe(2);
    expect(lines.some((line) => line.includes("INFO"))).toBe(true);
  });

  it("says how long the download takes at the measured line, and says nothing about a line it did not measure", () => {
    const big = { ...plan, downloadBytes: 12_000_000_000 };
    const line = prefetch.planEtaLine(big, { line: { measured: true, bps: 10_000_000 } });
    expect(line).toMatch(
      /^Time at this line {2}about 20m\d\ds for 12(?:\.0)? GB at 10 MB\/s, as measured here$/,
    );
    expect(prefetch.planEtaLine(big, { line: { measured: false, bps: 10_000_000 } })).toBe("");
    expect(prefetch.planEtaLine(big, { line: { measured: true, bps: 0 } })).toBe("");
    const none = { ...plan, downloadBytes: 0 };
    expect(prefetch.planEtaLine(none, { line: { measured: true, bps: 10_000_000 } })).toBe("");
    // an owner-pinned speed is a measured line: the printed plan carries the line
    prefetch.resetPlanPrinted();
    const lines: string[] = [];
    prefetch.printPlan(big, {
      log: (text: string) => lines.push(text),
      env: { FRIDAY_LINE_MBPS: "10" },
    });
    expect(lines.at(-1)).toMatch(/^Time at this line/);
  });

  it("--plan --delta prints only the rows that changed since the recorded plan", () => {
    const record = { table: prefetch.planItems(plan, { root: temp() }) };
    const same = prefetch.planDelta(plan, record, { root: temp() });
    expect(same[0]).toContain("This PC");
    // the header wraps at the console width: the line that says nothing changed is the last one
    expect(same[same.length - 1]).toMatch(/^no change since the last plan/);
    const moved = {
      ...plan,
      packages: { ...plan.packages, cudaLibs: { action: "present", reason: "already here" } },
    };
    const lines = prefetch.planDelta(moved, record, { root: temp() });
    expect(lines.join("\n")).toContain("CUDA libraries");
    expect(lines.join("\n")).not.toContain("llama.cpp");
    expect(lines.join("\n")).not.toContain("Chat fast");
    // with nothing recorded the whole table is printed
    expect(prefetch.planDelta(plan, null, { root: temp() })).toEqual(
      prefetch.planTable(plan, { root: temp() }),
    );
  });

  it("a scoped table prints only the rows of its step, and each later delta prints the rest once", () => {
    const own = { root: temp() };
    const text = (scope: string) => prefetch.planTable(plan, { ...own, scope }).join("\n");
    // step 4: the Python rows ride with the disk, line and total rows; the GPU rows are step 5
    const runtimes = text("runtimes");
    expect(runtimes).toContain("Download now");
    expect(runtimes).not.toContain("CUDA libraries");
    expect(runtimes).not.toContain("ONNX Runtime");
    expect(runtimes).not.toContain("Chat fast");
    // step 5: the CUDA libraries and the ONNX Runtime row, nothing else
    const gpu = text("gpu");
    expect(gpu).toContain("CUDA libraries");
    expect(gpu).toContain("ONNX Runtime");
    expect(gpu).not.toContain("llama.cpp");
    expect(gpu).not.toContain("Chat fast");
    // step 6: llama.cpp
    const engines = text("engines");
    expect(engines).toContain("llama.cpp");
    expect(engines).not.toContain("CUDA libraries");
    // step 7: the chat rows; step 8: the voice rows (a speech size this PC does not get is in no row)
    const chat = text("models");
    expect(chat).toContain("Chat fast");
    expect(chat).not.toContain("stt-large-v3");
    expect(chat).not.toContain("CUDA libraries");
    expect(text("voice")).not.toContain("stt-large-v3");
    expect(text("voice")).not.toContain("Chat fast");
    // what each step printed is recorded as printed: the next table shows the rest, never a row twice
    const items = prefetch.planItems(plan, own) as { item: string; choice: string }[];
    const printed = (pattern: RegExp) => items.filter((row) => pattern.test(row.item));
    const afterStep4 = { table: items, printed: printed(/Disk|Download now/) };
    const step5 = prefetch.planDelta(plan, afterStep4, { ...own, scope: "gpu", quiet: true });
    expect(step5.join("\n")).toContain("CUDA libraries");
    expect(step5.join("\n")).not.toContain("Chat fast");
    const afterStep6 = { table: items, printed: printed(/Disk|Download now|CUDA|ONNX|llama/) };
    const step7 = prefetch
      .planDelta(plan, afterStep6, { ...own, scope: "models", quiet: true })
      .join("\n");
    expect(step7).toContain("Chat fast");
    expect(step7).not.toContain("CUDA libraries");
    expect(step7).not.toContain("stt-large-v3");
    const afterStep7 = { table: items, printed: [...afterStep6.printed, ...printed(/^Chat/)] };
    const step8 = prefetch
      .planDelta(plan, afterStep7, { ...own, scope: "models", quiet: true })
      .join("\n");
    expect(step8).not.toContain("stt-large-v3");
    expect(step8).not.toContain("Chat fast");
  });

  it("a quiet delta of an unchanged plan prints nothing (step 7 never prints the table again)", () => {
    const record = { table: prefetch.planItems(plan, { root: temp() }) };
    expect(prefetch.planDelta(plan, record, { root: temp(), quiet: true })).toEqual([]);
  });

  it("has no Chat upgrade row: an offered upgrade is a plan decision, never a printed line", () => {
    const said = {
      ...plan,
      chat: {
        ...plan.chat,
        upgrade: { tag: "qwen3.5:9b", note: "quality mode and never the default" },
      },
    };
    for (const shown of [said, plan]) {
      const rows = prefetch.planItems(shown, { root: temp() }) as { item: string; why: string }[];
      expect(rows.some((item) => item.item === "Chat upgrade")).toBe(false);
      expect(JSON.stringify(rows)).not.toMatch(/never the default|offer/i);
    }
  });

  it("the CLI has --quiet-plan, --delta, --record, --phase and --force wired in the main block", () => {
    const main = source.slice(
      source.lastIndexOf('require.main === module && process.argv.includes("--plan")'),
    );
    expect(main).toContain('process.argv.includes("--quiet-plan")');
    expect(main).toContain("quietPlan: true");
    expect(main).toContain('process.argv.includes("--delta")');
    expect(main).toContain('process.argv.includes("--record")');
    expect(main).toContain("parsePhases(process.argv.slice(2))");
    expect(main).toContain('process.argv.includes("--force")');
    expect(source.match(/--phase/g)?.length).toBeGreaterThanOrEqual(3);
  });
});

describe("the open-items list is printed by the command that owns it", () => {
  const rows = [{ id: "stt-small", ok: false, error: "no route" }];
  const end = async (env: Record<string, string>) => {
    const dir = temp();
    const lines: string[] = [];
    await prefetch.finishRun(dir, rows, {
      env: { ...env, FRIDAY_ASSEMBLE_WEIGHTS: "0" },
      log: (line: string) => lines.push(line),
      deps: { packs: { packsNote: () => [], buildPacks: () => ({}) } },
    });
    return lines.join("\n");
  };

  it("lists them in full when run on its own, and as one line under a setup, Doctor or build run", async () => {
    const own = await end({});
    expect(own).toContain("could not be finished here");
    expect(own).toContain("stt-small");
    const child = await end({ FRIDAY_SUMMARY_OWNER: "setup" });
    // A model weight is installed later from Install Manager / Models: it is counted under its own heading, not as open.
    expect(child).toContain(
      "1 item for later in FRIDAY > Install Manager / Models, listed at the end",
    );
    expect(child).not.toContain("item(s) open");
    expect(child).not.toContain("could not be finished here");
  });
});

describe("free memory never decides a download here", () => {
  it("the Core pick and the chat plan are the same with 0.5 GB free or 60 GB free", async () => {
    const dir = temp();
    const set = (free: number) =>
      prefetch.coreJobs({ ramGb: 16, ramFreeGb: free, diskFreeGb: 500 }, { root: dir, env: {} });
    const low = set(0.5);
    const high = set(60);
    expect(low.pick.variant).toBe(high.pick.variant);
    expect(low.jobs.map((job: { id: string }) => job.id)).toEqual(
      high.jobs.map((job: { id: string }) => job.id),
    );
    expect(low.skipped).toEqual(high.skipped);
    const chat = async (free: number) => {
      const made = await prefetch.thisPcPlan(dir, {
        env: quiet,
        installedModels: [],
        probe: { totalRamGb: 16, freeRamGb: free, cpuThreads: 8, gpu: { name: "", vramGb: 0 } },
        facts: {
          vramGb: null,
          vramFreeGb: null,
          ramGb: 16,
          ramFreeGb: free,
          diskFreeGb: 200,
          gpus: [],
          cpu: { avx2: true, avx512: false, logicalCores: 8, physicalCores: 4 },
          vulkan: false,
          cuda: {},
          network: { online: true, metered: false },
          power: { batteryPresent: false, onAc: true },
          health: { level: "ok", reasons: [] },
        },
      });
      return [made.plan.chat.fastModel.tag, made.plan.chat.bestModel.tag];
    };
    expect(await chat(0.5)).toEqual(await chat(14));
  });

  it("the recall embedder follows the installed RAM through pickRecall (Q8_0 from 15 GB)", () => {
    const set = prefetch.coreJobs(
      { ramGb: 15.8, ramFreeGb: 0.5, diskFreeGb: 500 },
      { root: temp(), env: {} },
    );
    const recall = set.jobs.find((job: { id: string }) => job.id === "friday-core-recall");
    expect(recall).toMatchObject({ variant: "recall", quant: "Q8_0" });
    expect(source).toContain("friday.pickRecall(");
  });

  it("free memory is read in three places only and each feeds a warning field", () => {
    const reads = source.split("\n").filter((line) => /os\.freemem\(\)/.test(line));
    expect(reads).toHaveLength(3);
    // the third refreshes the record's volatile `ramFreeGb` on every read; it decides nothing either
    expect(reads.join("\n")).toMatch(/deps\.freemem \? deps\.freemem\(\) : os\.freemem\(\)/);
    expect(reads.join("\n")).toMatch(/ramFreeGb: os\.freemem\(\) \/ GIB/);
    expect(reads.join("\n")).toMatch(/freeRamGb: os\.freemem\(\) \/ 1024 \*\* 3/);
    // the Core pick reads installed memory first; free memory is its `warn`
    const core = readFileSync(path.join(root, "electron/friday-core.cjs"), "utf8");
    expect(core).toContain("never decides the pick");
  });
});

describe("config/friday-runtime-llm.json", () => {
  it("records that chat and voice run with thinking off, and stays null until an owner build fills it", () => {
    const record = JSON.parse(
      readFileSync(path.join(root, "config/friday-runtime-llm.json"), "utf8"),
    );
    expect(record.enable_thinking).toBe(false);
    for (const key of ["tag", "commit", "variant", "toolchain", "assetName", "sha256", "builtAt"])
      expect(record[key]).toBeNull();
    expect(record.files).toEqual([]);
  });
});

describe("setup does not fetch the FRIDAY weights", () => {
  it("the default phases are every canonical phase, and there is no weights phase to name", () => {
    expect(prefetch.DEFAULT_PHASES).toEqual([
      "engines",
      "ollama-models",
      "local-models",
      "voice-runtimes",
      "voice-packs",
      "voice-models",
    ]);
    expect(prefetch.PHASES).not.toContain("weights");
    const main = source.slice(source.lastIndexOf("} else if (require.main === module) {"));
    expect(main).toContain("new Set([...DEFAULT_PHASES, ...OPTIONAL_PHASES])");
    expect(main).not.toContain("new Set([...PHASES, ...OPTIONAL_PHASES])");
  });

  it("FRIDAY Core, recall and bge-m3 are not a job of the model step or of the plan: only prefetchCore fetches them", () => {
    expect(source).not.toMatch(/coreOptions/);
    expect(source).not.toMatch(/options\.core\b/);
    expect(source).not.toMatch(/coreLines/);
    expect(typeof prefetch.prefetchCore).toBe("function");
  });

  it("a naming of the removed phase is refused as unknown, and the end of a run assembles nothing", async () => {
    const dir = temp();
    const lines: string[] = [];
    const out = await prefetch.finishRun(dir, [], {
      env: { FRIDAY_SUMMARY_OWNER: "test" },
      log: (line: string) => lines.push(line),
    });
    expect(out).toBe(0);
    expect(lines.join("\n")).not.toMatch(/weights|packs/i);
  });
});

describe("a model the plan leaves out is a skipped-by-plan row", () => {
  const reason = "it needs 3 GB of video memory, this GPU has 2 GB";
  const blocked = [{ id: "large-v3-turbo", size: "large-v3-turbo", reason }];

  it("a blocked speech size with no job of its own becomes one row named by its job id", () => {
    const rows = prefetch.planSkippedRows({ items: [], blocked }, []);
    expect(rows).toEqual([
      expect.objectContaining({
        id: "stt-large-v3-turbo",
        ok: true,
        skipped: true,
        downloaded: false,
        state: "skipped-by-plan",
        reason,
      }),
    ]);
    // a size that already has a job is named by that job, never twice
    expect(
      prefetch.planSkippedRows({ items: [], blocked }, [{ id: "stt-large-v3-turbo" }]),
    ).toEqual([]);
  });

  it("the voice step returns the turbo row as data and prints no line about it (a 2 GB card is below the 11 GB turbo needs beside the brain)", async () => {
    const dir = temp();
    const lines: string[] = [];
    const downloads: string[] = [];
    const voicePlan = require_(path.join(root, "electron/voice-weights.cjs")).voiceInstallPlan(
      dir,
      {
        totalRamGb: 16,
        freeRamGb: 8,
        cpuThreads: 8,
        gpu: { name: "GT 1030", vramGb: 2, source: "test", cudaRuntimeReady: true },
      },
      { exists: () => false },
    );
    // the card's TOTAL video memory decides: 2 GB is below the 3 GB turbo needs, so the small ear listens on the GPU
    expect(voicePlan.budget).toMatchObject({ sttSize: "small", sttDevice: "cuda" });
    expect(voicePlan.blocked.map((row: { size: string }) => row.size)).toContain("large-v3-turbo");
    const rows = await prefetch.prefetch(dir, {
      env: { ...quiet, FRIDAY_PREFETCH_VOICE_BUDGET: "1" },
      platform: "linux",
      totalGb: 16,
      policyRoot: dir,
      log: (line: string) => lines.push(line),
      phases: new Set(["voice-models"]),
      quietPlan: false,
      core: false,
      download: async (job: { modelId: string }) => {
        downloads.push(job.modelId);
        return { ok: true, source: "test", bytes: 1000 };
      },
      thisPc: { plan: planFixture(), voicePlan, facts: {} },
    });
    const turbo = rows.find((row: { id: string }) => row.id === "stt-large-v3-turbo");
    expect(turbo).toMatchObject({ ok: true, skipped: true, state: "skipped-by-plan" });
    expect(String(turbo.reason)).toMatch(/needs 11 GB of video memory, this GPU has 2 GB/);
    expect(downloads).not.toContain("large-v3-turbo");
    expect(lines.filter((line) => /large-v3-turbo/.test(line) && /skipp/i.test(line))).toHaveLength(
      0,
    );
    expect(lines.join("\n")).not.toMatch(/\b(skipp?ed|optional|offered|on demand|left out)\b/i);
    // a planned skip is a decision: never a failure line, and the run tally explains it
    expect(prefetch.failureReport(rows)).toEqual([]);
    expect(prefetch.tallyOfRows(rows).skippedRows).toEqual(
      expect.arrayContaining([expect.objectContaining({ item: "stt-large-v3-turbo" })]),
    );
  });

  it("setup-plan.json keeps the plan's decisions (the turbo size among them) and prints no Skipped row", () => {
    const dir = temp();
    const skipped = [{ id: "large-v3-turbo", reason }];
    const record = prefetch.writePlanRecord(dir, { ...planFixture(), skipped }, { env: {} });
    const onDisk = JSON.parse(readFileSync(path.join(dir, "runtime", "setup-plan.json"), "utf8"));
    expect(onDisk.table).toEqual(record.table);
    expect(onDisk.decisions).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: "large-v3-turbo", reason })]),
    );
    expect(onDisk.table.some((row: { item: string }) => row.item === "Skipped")).toBe(false);
    expect(readFileSync(path.join(dir, "runtime", "setup-decisions.log"), "utf8")).toContain(
      "large-v3-turbo",
    );
  });
});

/** A small plan with a download total, for the plan record and the delta table. */
function planFixture(bytes = 25 * 1024 ** 3) {
  return {
    pc: { ramGb: 15.8, diskFreeGb: 120, online: true, gpu: null },
    llama: { action: "skip" },
    chat: { action: "none", reason: "test" },
    packages: {},
    skipped: [],
    downloadBytes: bytes,
    download: { totalBytes: bytes, byStage: [{ stage: "chat", bytes }] },
  };
}

describe("the download total is written once per setup run", () => {
  const RUN = { FRIDAY_RUN_STARTED: "2026-11-29T10:00:00.000Z" };
  const read = (dir: string) =>
    JSON.parse(readFileSync(path.join(dir, "runtime", "setup-plan.json"), "utf8"));

  it("a later plan of the same run updates the rows and keeps the first total", () => {
    const dir = temp();
    prefetch.writePlanRecord(dir, planFixture(25 * 1024 ** 3), { env: RUN });
    prefetch.writePlanRecord(dir, planFixture(23 * 1024 ** 3), { env: RUN });
    const record = read(dir);
    expect(record.runStarted).toBe(RUN.FRIDAY_RUN_STARTED);
    expect(record.download.totalBytes).toBe(25 * 1024 ** 3);
    expect(record.table.find((row: { item: string }) => row.item === "Download now").choice).toBe(
      "24.7 GB",
    );
  });

  it("with no run id a scoped record keeps the rows a standalone step printed before (no clock), and a run of its own does not inherit them", () => {
    const dir = temp();
    const at = "2026-12-06T10:00:00.000Z";
    prefetch.writePlanRecord(dir, planFixture(), { env: {}, scope: "runtimes", now: at });
    const first = read(dir).printed.length;
    prefetch.writePlanRecord(dir, planFixture(), {
      env: {},
      scope: "engines",
      now: "2026-12-06T10:02:00.000Z",
    });
    const merged = read(dir).printed;
    expect(first).toBeGreaterThan(0);
    const alone = temp();
    prefetch.writePlanRecord(alone, planFixture(), { env: {}, scope: "engines", now: at });
    const enginesOnly = read(alone).printed.length;
    expect(merged.length).toBe(first + enginesOnly);
    // Hours later, still no run id: nothing is dropped by age.
    prefetch.writePlanRecord(dir, planFixture(), {
      env: {},
      scope: "engines",
      now: "2026-12-06T12:00:00.000Z",
    });
    expect(read(dir).printed.length).toBe(first + enginesOnly);
    // A setup run has its own run id: it starts from its own printed rows.
    prefetch.writePlanRecord(dir, planFixture(), {
      env: { FRIDAY_RUN_STARTED: "2026-12-06T13:00:00.000Z" },
      scope: "engines",
      now: "2026-12-06T13:00:01.000Z",
    });
    expect(read(dir).printed.length).toBe(enginesOnly);
  });

  it("another run, or a command with no run id, writes its own total", () => {
    const dir = temp();
    prefetch.writePlanRecord(dir, planFixture(25 * 1024 ** 3), { env: RUN });
    prefetch.writePlanRecord(dir, planFixture(10 * 1024 ** 3), {
      env: { FRIDAY_RUN_STARTED: "2026-11-30T10:00:00.000Z" },
    });
    expect(read(dir).download.totalBytes).toBe(10 * 1024 ** 3);
    prefetch.writePlanRecord(dir, planFixture(7 * 1024 ** 3), { env: {} });
    expect(read(dir).download.totalBytes).toBe(7 * 1024 ** 3);
    expect(read(dir).runStarted).toBeUndefined();
  });

  it("the delta table prints the rest as `(remaining)`, never a second plain `Download now`", () => {
    const dir = temp();
    const record = { table: prefetch.planItems(planFixture(25 * 1024 ** 3), { root: dir }) };
    const lines: string[] = prefetch.planDelta(planFixture(23 * 1024 ** 3), record, { root: dir });
    const rows = lines.filter((line) => /^Download now/.test(line));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatch(/^Download now\s+24\.7 GB \(remaining\)/);
    // the recorded first table is the one that says the total
    expect(record.table.find((row: { item: string }) => row.item === "Download now").choice).toBe(
      "26.8 GB",
    );
  });
});

describe("a PC with no graphics part, the one probe, the drive speed and the optional llama.cpp builds", () => {
  it("the GPU llama.cpp build is one SKIP row with exactly `no GPU available`", async () => {
    const r = await runAll({ phases: ["engines"] });
    const row = r.rows.find((item: { id: string }) => item.id === "llamacpp-gpu");
    expect(row).toMatchObject({ ok: true, skipped: true, reason: "no GPU available" });
    expect(row.downloaded).toBe(false);
  });

  it("the hosts are probed once before the first download and a big download measures the drive first", async () => {
    const probes: string[][] = [];
    const speeds: unknown[] = [];
    const dir = temp();
    await prefetch.prefetch(dir, {
      env: { ...quiet },
      platform: "win32",
      totalGb: 16,
      policyRoot: dir,
      log: () => {},
      phases: ["voice-packs"],
      latest: async () => null,
      download: async () => ({ ok: true, source: "test", bytes: 1000 }),
      netProbe: async (hosts: string[]) => {
        probes.push(hosts);
        return { hosts: {} };
      },
      diskSpeed: async (input: unknown) => {
        speeds.push(input);
        return { mbPerSecond: 412.4 };
      },
      thisPc: {
        plan: {
          pc: { ramGb: 16, diskFreeGb: 200, online: true },
          chat: { action: "none", reason: "test" },
          downloadBytes: 9 * 1024 ** 3,
        },
        voicePlan: null,
        facts: {},
      },
    });
    expect(probes).toHaveLength(1);
    expect(probes[0]).toEqual(
      expect.arrayContaining(["huggingface.co", "modelscope.cn", "hf-mirror.com"]),
    );
    expect(speeds).toEqual([{ dir, plannedBytes: 9 * 1024 ** 3 }]);
  });

  it("a plan under 5 GB never measures the drive", async () => {
    const speeds: unknown[] = [];
    const dir = temp();
    await prefetch.prefetch(dir, {
      env: { ...quiet },
      platform: "win32",
      totalGb: 16,
      policyRoot: dir,
      log: () => {},
      phases: ["voice-packs"],
      latest: async () => null,
      download: async () => ({ ok: true, source: "test", bytes: 1000 }),
      diskSpeed: async (input: unknown) => {
        speeds.push(input);
        return { mbPerSecond: 100 };
      },
      thisPc: {
        plan: {
          pc: { ramGb: 16, diskFreeGb: 200, online: true },
          chat: { action: "none", reason: "test" },
          downloadBytes: 1024 ** 3,
        },
        voicePlan: null,
        facts: {},
      },
    });
    expect(speeds).toEqual([]);
  });

  it("llama.cpp tries its optional builds only with FRIDAY_SETUP_OPTIONAL_LLAMA=1", async () => {
    const engineInstall = require_(path.join(root, "electron/engine-install.cjs"));
    const seen: Array<Record<string, unknown>> = [];
    const spy = vi
      .spyOn(engineInstall, "installPinnedLlama")
      .mockImplementation(async (...args: unknown[]) => {
        seen.push(args[1] as Record<string, unknown>);
        return { ok: false, error: "stopped here", attempts: [] };
      });
    try {
      const ctx = {
        facts: {},
        backend: "cpu",
        fetchModel: async () => ({ ok: false }),
        log: () => {},
      };
      await prefetch.installLlamaEngine(temp(), { ...ctx, env: {} });
      await prefetch.installLlamaEngine(temp(), {
        ...ctx,
        env: { FRIDAY_SETUP_OPTIONAL_LLAMA: "1" },
      });
    } finally {
      spy.mockRestore();
    }
    expect(seen.map((input) => input["optional"])).toEqual([false, true]);
  });
});
