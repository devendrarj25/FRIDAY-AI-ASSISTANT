/**
 * Setup, Doctor and the build are hardware-first: the measured facts of this PC become one plan
 * (electron/setup-plan.cjs), setup prints it before it downloads, the model step follows it (the chat model tier, the
 * speech sizes, llama.cpp, the CUDA libraries) and the Doctor reads the same required set. Injected facts, a fake
 * Ollama and a fake downloader only: no hardware, no network, nothing on a real Windows PC.
 */
import { afterEach, describe, expect, it, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { seedResolved } from "./helpers/resolved-fixture";

const resolvedFixture = seedResolved();
afterAll(() => resolvedFixture.restore());

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const prefetch = require_(path.join(root, "scripts/prefetch-models.cjs"));
const plans = require_(path.join(root, "electron/setup-plan.cjs"));
const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");

type Facts = Record<string, any>;
const facts = (ramGb: number, ramFreeGb: number, extra: Facts = {}): Facts => ({
  vramGb: null,
  vramFreeGb: null,
  ramGb,
  ramFreeGb,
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
  ...extra,
});
const probe = (ramGb: number, freeGb: number) => ({
  totalRamGb: ramGb,
  freeRamGb: freeGb,
  cpuThreads: 8,
  gpu: { name: "", vramGb: 0, source: "test", cudaRuntimeReady: false },
});

const dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-hw-first-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const quiet = {
  FRIDAY_PREFETCH: "1",
  FRIDAY_PREFETCH_MOONSHINE: "0",
  FRIDAY_PREFETCH_CHAT: "0",
  FRIDAY_PREFETCH_LLAMACPP: "0",
  FRIDAY_AUTO_INSTALL: "1",
  FRIDAY_MODEL_FRESHNESS: "0",
  FRIDAY_SETUP_UPDATE: "0",
  CI: "",
  GITHUB_ACTIONS: "",
};

/** One prefetch run on Windows with a fake Ollama that already holds `held`; returns what was pulled and said. */
async function run(
  f: Facts,
  held: string[] = [],
  env: Record<string, string> = {},
  pull: (tag: string) => { ok: boolean; error?: string } = () => ({ ok: true }),
  more: Record<string, unknown> = {},
) {
  const dir = temp();
  const pulled: string[] = [];
  const lines: string[] = [];
  const fetched: string[] = [];
  const rows = await prefetch.prefetch(dir, {
    env: { ...quiet, ...env },
    platform: "win32",
    log: (line: string) => lines.push(line),
    facts: f,
    probe: probe(Number(f["ramGb"]), Number(f["ramFreeGb"])),
    totalGb: Number(f["ramGb"]),
    board: null,
    latest: async () => null,
    // the release the resolver finds (config keeps no tag, address or digest of it)
    resolveRunner: async (id: string) =>
      id === "llamacpp"
        ? {
            ok: true,
            tag: "b12774",
            url: "https://github.com/ggml-org/llama.cpp/releases/download/b12774/llama-b12774-bin-win-cpu-x64.zip",
            sha256: "a".repeat(64),
            size: 25_288_075,
            assetName: "llama-b12774-bin-win-cpu-x64.zip",
          }
        : { ok: false },
    download: async (job: { modelId: string }) => {
      fetched.push(job.modelId);
      return { ok: true, bytes: 1, source: "test" };
    },
    ollama: {
      find: () => ({ exe: "C:/Ollama/ollama.exe", version: "0.40.4" }),
      fetch: async () => ({
        ok: true,
        json: async () => ({ models: held.map((name) => ({ name })) }),
      }),
      pull: async (tag: string) => {
        pulled.push(tag);
        return pull(tag);
      },
      answers: async () => ({ ok: true }),
    },
    ...more,
  });
  return { rows, pulled, lines, fetched, text: lines.join("\n") };
}

describe("setup prints this PC's plan before it downloads", () => {
  it("the table comes first, then the first download", async () => {
    const r = await run(facts(16, 12));
    const first = r.lines.findIndex((l) => l === "This PC");
    const download = r.lines.findIndex((l) => /fetching |ok +smart-turn|ok +silero/.test(l));
    expect(first).toBeGreaterThanOrEqual(0);
    expect(download).toBeGreaterThan(first);
    // "This PC", then one aligned table of what this PC gets (ROLE, PICK, WHERE, SIZE), not a list of INFO lines.
    const gets = r.lines.indexOf("What this PC gets");
    expect(gets).toBeGreaterThan(first);
    expect(r.lines[gets + 1]).toMatch(/^ROLE +PICK +WHERE +SIZE$/);
    expect(r.lines[gets + 2]).toMatch(/^-+$/);
    expect(r.text).toMatch(/\nChat fast +gemma4:\S+ +(GPU|CPU|GPU\+CPU) +/);
    expect(r.text).toMatch(/\nChat best +\S+ +(GPU|CPU|GPU\+CPU) +/);
    expect(r.text).toMatch(/\nPlan total +download /);
    // a CPU-only PC gets no GPU row and no word about it
    expect(r.text).not.toMatch(/CUDA libraries|\bskip(ped)?\b|optional|offered|on demand/i);
    const end = r.lines.findIndex((l, at) => at > gets && l.startsWith("[FRIDAY]"));
    for (const line of r.lines.slice(first, end)) expect(line.length).toBeLessThanOrEqual(79);
    expect(r.text).not.toContain("[FRIDAY] INFO     this PC:");
    expect(r.text).not.toMatch(/Step \d of 9/);
  });

  it("FRIDAY_VERBOSE=1 prints the long list of INFO lines as well", async () => {
    const r = await run(facts(16, 12), [], { FRIDAY_VERBOSE: "1" });
    expect(r.text).toContain("This PC");
    expect(r.text).toContain("[FRIDAY] INFO     this PC:");
    expect(r.text).toMatch(/chat model: pull gemma4:\S+/);
    // the long list names no GPU package this PC does not get either
    expect(r.text).not.toMatch(/CUDA libraries: skip|skipped|offered, not installed/);
  });

  it("is not printed again when setup already printed it (FRIDAY_PLAN_PRINTED) or on a retry round", async () => {
    const once = await run(facts(16, 12), [], { FRIDAY_PLAN_PRINTED: "1" });
    expect(once.text).not.toContain("What this PC gets");
    expect(once.text).toContain("voice profile"); // the voice detail lines still come
  });

  it("--plan prints the block and --plan --json prints the marker line the Doctor reads", () => {
    const text = spawnSync(
      process.execPath,
      [path.join(root, "scripts/prefetch-models.cjs"), "--plan"],
      {
        encoding: "utf8",
        timeout: 120000,
      },
    );
    expect(text.stdout).toContain("This PC");
    expect(text.stdout).toContain("What this PC gets");
    expect(text.stdout).toMatch(/ROLE +PICK +WHERE +SIZE/);
    expect(text.stdout).not.toMatch(
      /\b(skipp?ed|optional|offered|on demand|left out|turned off|unsupported|not in this PC)/i,
    );
    expect(text.stdout).not.toContain("FRIDAY_SETUP_PLAN_JSON");
    const json = spawnSync(
      process.execPath,
      [path.join(root, "scripts/prefetch-models.cjs"), "--plan", "--json"],
      { encoding: "utf8", timeout: 120000 },
    );
    const line = json.stdout.split("\n").find((l: string) => l.startsWith(prefetch.PLAN_JSON));
    const data = JSON.parse(String(line).slice(prefetch.PLAN_JSON.length));
    expect(Array.isArray(data.required)).toBe(true);
    expect(data.pc).toBeTruthy();
  }, 130_000);

  it("readPlanSync returns the data, and null for a failed, garbled or unmarked answer", () => {
    const good = `noise\n${prefetch.PLAN_JSON}${JSON.stringify({ required: [{ id: "x" }], skipped: [] })}\n`;
    // An empty folder as the FRIDAY folder: a plan recorded on this machine (runtime/setup-plan.json of the dev root, or of
    // the real install after setup) must never answer instead of the injected command.
    const empty = mkdtempSync(path.join(tmpdir(), "friday-plan-empty-"));
    try {
      const spawn =
        (out: string, status = 0) =>
        () => ({ status, stdout: out });
      const deps = (run: unknown) => ({ root: empty, spawnSync: run });
      expect(prefetch.readPlanSync({}, deps(spawn(good))).required[0].id).toBe("x");
      expect(prefetch.readPlanSync({}, deps(spawn(good, 1)))).toBeNull();
      expect(prefetch.readPlanSync({}, deps(spawn("no marker")))).toBeNull();
      expect(prefetch.readPlanSync({}, deps(spawn(`${prefetch.PLAN_JSON}{oops`)))).toBeNull();
      expect(
        prefetch.readPlanSync(
          {},
          deps(() => ({ error: new Error("x") })),
        ),
      ).toBeNull();
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});

describe("the chat model follows the plan, not a fixed model", () => {
  it("pulls the tier tag for this PC and never the fixed qwen3:4b", async () => {
    const r = await run(facts(16, 12));
    // The light and fast model first, then the best this PC carries (the plan's pair); never the fixed qwen3:4b.
    expect(r.pulled).toEqual(["gemma4:e2b-it-qat", "gemma4:e4b-it-qat"]);
    expect(r.pulled).not.toContain("qwen3:4b");
    expect(r.fetched).not.toContain("qwen3-4b");
    expect(prefetch.failureReport(r.rows)).toEqual([]);
    // The printed window is the one the plan table prints as "Chat context" (the plan's, not the config default).
    const window = plans.buildSetupPlan(facts(16, 12), {}).chat.numCtx;
    expect(window).toBeGreaterThan(0);
    expect(r.text).toContain(`Ollama settings for gemma4:e4b-it-qat: context ${window},`);
  });

  it("an 8 GB PC (7.7 reported) is at the floor: it pulls its small pair and nothing is refused", async () => {
    const r = await run(facts(7.7, 5));
    expect(r.pulled).toEqual(["qwen3.5:0.8b", "qwen3.5:2b-q4_K_M"]);
    expect(r.text).not.toMatch(/below what FRIDAY needs/);
    expect(prefetch.failureReport(r.rows)).toEqual([]);
  });

  it("a bigger PC pulls a bigger tier", async () => {
    const small = await run(facts(16, 12));
    const big = await run(facts(32, 24));
    expect(big.pulled).toHaveLength(2);
    // the best model grows with the PC
    expect(big.pulled[1]).not.toBe(small.pulled[1]);
  });

  it("keeps an installed model that is at least as good: nothing is pulled and nothing is deleted", async () => {
    const r = await run(facts(16, 12), ["gemma4:e4b-it-qat", "gemma4:e2b-it-qat"]);
    expect(r.pulled).toEqual([]);
    expect(r.text).toMatch(/gemma4:e4b-it-qat is already installed and stays the chat model/);
    // The installed tag is the picked one: the registry is asked whether it moved (no answer here, so it is kept),
    // and nothing is ever deleted.
    expect(r.text).toMatch(/the registry decides whether its tag moved, and nothing is deleted/);
    expect(r.text).toMatch(
      /gemma4:e4b-it-qat already in Ollama; the registry was not compared, not pulled again/,
    );
    // The fast model of the pair is checked too (registry and test prompt), not only the model in use.
    expect(r.text).toMatch(/gemma4:e2b-it-qat is already installed \(fast chat model\)/);
    expect(r.text).toMatch(
      /gemma4:e2b-it-qat already in Ollama; the registry was not compared, not pulled again/,
    );
    expect(prefetch.failureReport(r.rows)).toEqual([]);
  });

  it("a keep plan whose fast model is gone pulls the fast model again, never over the kept model", async () => {
    const r = await run(facts(16, 12), ["qwen3.5:9b"]);
    expect(r.pulled).toEqual(["gemma4:e2b-it-qat"]);
    expect(r.text).toMatch(/qwen3\.5:9b is already installed and stays the chat model/);
    expect(r.text).toMatch(
      /gemma4:e2b-it-qat \(fast chat model\) is not in Ollama; it is pulled beside qwen3\.5:9b, and nothing is deleted/,
    );
    expect(prefetch.failureReport(r.rows)).toEqual([]);
  });

  it("a keep plan checks and test-prompts the fast and the installed best model, and never pulls a best model it lacks", () => {
    const lines: string[] = [];
    const rows: unknown[] = [];
    const chat = {
      action: "keep",
      tag: "qwen3.5:9b",
      use: "qwen3.5:27b",
      installedTags: ["qwen3.5:27b", "qwen3.5:2b"],
      fastModel: { tag: "qwen3.5:2b", sizeGb: 2.7 },
      bestModel: { tag: "qwen3.5:9b", sizeGb: 6.6 },
    };
    const targets = prefetch.chatTargets(chat, (l: string) => lines.push(l), rows);
    // the model in use stays (a kept row), the fast model is a target, the missing best model is not pulled
    expect(targets.map((t: { tag: string }) => t.tag)).toEqual(["qwen3.5:2b"]);
    expect(rows).toEqual([{ id: "qwen3.5:27b", ok: true, downloaded: false, kept: true }]);
    expect(lines.join("\n")).toMatch(/qwen3\.5:2b is already installed \(fast chat model\)/);
    const both = prefetch.chatTargets(
      { ...chat, use: "qwen3.5:9b", installedTags: ["qwen3.5:9b", "qwen3.5:2b"] },
      () => {},
      [],
    );
    expect(both.map((t: { tag: string }) => t.tag)).toEqual(["qwen3.5:9b", "qwen3.5:2b"]);
  });

  it("pulls the better model that fits and keeps the installed one on disk (never deleted, never an offer)", async () => {
    const r = await run(facts(16, 12), ["qwen3:4b"]);
    expect(r.pulled).toEqual(["gemma4:e2b-it-qat", "gemma4:e4b-it-qat"]);
    expect(r.text).toMatch(/qwen3:4b stays on disk \(never deleted\)/);
    expect(r.text).not.toMatch(/to use it run: ollama pull|better fit for this PC/);
    expect(r.text).not.toMatch(/pull it from the Models page/);
    expect(prefetch.failureReport(r.rows)).toEqual([]);
  });

  it("defers the pull offline or on a metered line with a note, never a failure", async () => {
    for (const net of [
      { online: false, metered: false },
      { online: true, metered: true },
    ]) {
      const r = await run(facts(16, 12, { network: net }));
      expect(r.pulled).toEqual([]);
      expect(r.text).toMatch(/chat model gemma4:e4b-it-qat is not pulled now: /);
      expect(prefetch.failureReport(r.rows)).toEqual([]);
    }
  });

  it("a PC with no room for any model says so and fails nothing", async () => {
    const r = await run(facts(3, 2));
    expect(r.pulled).toEqual([]);
    // Below the floor the run refuses with the one floor text (the same text setup prints) and downloads nothing.
    expect(r.text).toMatch(/This PC is below what FRIDAY needs \(3 GB of RAM, the floor is 8 GB/);
    expect(r.fetched).toEqual([]);
    expect(prefetch.failureReport(r.rows).join("\n")).toMatch(
      /ACTION REQUIRED\s+This PC is below what FRIDAY needs/,
    );
  });

  it("a PC below the 8 GB floor (3.5, 4, 5, 7 GB) is planned no chat model whatever is free right now, and the run refuses with the floor text", async () => {
    for (const ram of [3.5, 4, 5, 7])
      for (const free of [1.5, 3]) {
        const r = await run(facts(ram, free));
        expect(r.pulled, `${ram} GB`).toEqual([]);
        expect(r.fetched, `${ram} GB`).toEqual([]);
        expect(prefetch.failureReport(r.rows).join("\n"), `${ram} GB`).toMatch(
          /below what FRIDAY needs/,
        );
      }
  });

  it("a pull that fails is a real failure for the plan's tag: no other model is taken in its place (never Qwen3-4B)", async () => {
    for (const [ram, free] of [
      [32, 24],
      [16, 12],
    ] as const) {
      const r = await run(facts(ram, free), [], { FRIDAY_PREFETCH_CHAT: "1" }, () => ({
        ok: false,
        error: "no route",
      }));
      expect(r.fetched).not.toContain("qwen3-4b");
      expect(r.rows.some((row: { id: string }) => row.id === "qwen3-4b")).toBe(false);
      expect(prefetch.failureReport(r.rows).join("\n")).toContain(": no route");
    }
    const floor = await run(facts(16, 12), [], { FRIDAY_PREFETCH_CHAT: "1" }, () => ({
      ok: false,
      error: "no route",
    }));
    expect(prefetch.failureReport(floor.rows).join("\n")).toContain("gemma4:e2b-it-qat: no route");
  });

  it("the fallback of a planned tier is its own pinned GGUF road inside the pull, whatever is free right now", async () => {
    const fail = () => ({ ok: false, error: "no route" });
    const env = { FRIDAY_PREFETCH_CHAT: "1" };
    const busy = await run(facts(16, 1), [], env, fail);
    const idle = await run(facts(16, 12), [], env, fail);
    expect(busy.fetched.includes("qwen3-4b")).toBe(false);
    expect(idle.fetched.includes("qwen3-4b")).toBe(false);
    const src = read("scripts/prefetch-models.cjs");
    expect(src).toContain("if (!plan?.chat && small)");
    expect(src).toContain("the tier's own pinned GGUF");
  });

  it("re-reads what Ollama holds once it answers, so a model it already has is never pulled over", async () => {
    // The plan was made while Ollama was not running (no models known); Ollama then reports one at least as good.
    const dir = temp();
    const pulled: string[] = [];
    const lines: string[] = [];
    const f = facts(16, 12);
    const first = plans.buildSetupPlan(f, { root: dir, installedModels: [] });
    expect(first.chat.action).toBe("pull");
    const again = (list: unknown) =>
      plans.buildSetupPlan(f, { root: dir, installedModels: list }).chat;
    await prefetch.ensureOllama(dir, null, {
      log: (l: string) => lines.push(l),
      deps: {
        chat: first.chat,
        rechat: again,
        fetch: async () => ({ ok: true, json: async () => ({ models: [{ name: "qwen3.5:9b" }] }) }),
        pull: async (tag: string) => {
          pulled.push(tag);
          return { ok: true };
        },
        skipAnswerCheck: true,
      },
    });
    // The kept 9b is never pulled over; the fast model of the pair, which Ollama lacks, is pulled beside it.
    expect(pulled).toEqual(["gemma4:e2b-it-qat"]);
    expect(pulled).not.toContain("qwen3.5:9b");
    expect(lines.join("\n")).toMatch(/chat model: keep qwen3\.5:9b/);
  });
});

describe("speech sizes and packages come from the same plan the Doctor reads", () => {
  it("no memory threshold is hard-coded in the prefetch step any more", () => {
    const src = read("scripts/prefetch-models.cjs");
    expect(src).not.toMatch(/minRamGb:\s*(8|15)\b/);
    expect(src).not.toMatch(/STT_(LARGE|BIG|MAX)\.minRamGb/);
    expect(src).not.toMatch(/needs \$\{row\.minRamGb\} GB RAM/);
  });

  it("a size the plan carries is one job, not two, and a size it blocks is named with the plan's reason", () => {
    const dir = "C:/friday";
    const voice = require_(path.join(root, "electron/voice-weights.cjs"));
    const gpu = voice.voiceInstallPlan(
      dir,
      {
        totalRamGb: 32,
        freeRamGb: 24,
        cpuThreads: 8,
        gpu: { name: "card", vramGb: 12, vramFreeGb: 11, cudaRuntimeReady: true, source: "test" },
      },
      { exists: () => false, statfs: () => ({ bavail: 500 * 1024 ** 2, bsize: 1024 }) },
    );
    const jobs = prefetch.prefetchPlan(dir, { ...quiet }, "win32", { plan: gpu });
    const ids = jobs.map((j: { id: string }) => j.id);
    expect(new Set(ids).size).toBe(ids.length); // no size is planned twice
    expect(ids).toContain("stt-large-v3-turbo");
    expect(
      jobs.find((j: { id: string }) => j.id === "stt-large-v3-turbo").optional,
    ).toBeUndefined();
    // medium is below the planned size and is not one of the plan's extras: named with the plan's reason, not fetched
    const mediumGpu = jobs.find((j: { id: string }) => j.id === "stt-medium");
    expect(mediumGpu.optional).toBe(true);
    expect(mediumGpu.skipReason).toMatch(/^not in this PC's voice plan/);
    // small stays beside the GPU-sized ear as the CPU companion in the plan, but setup fetches only the size Auto picks:
    // the spare is named with that reason, and FRIDAY_PREFETCH_STT_FALLBACKS=1 fetches it
    const smallGpu = jobs.find((j: { id: string }) => j.id === "stt-small");
    expect(smallGpu.optional).toBe(true);
    expect(smallGpu.skipReason).toMatch(
      /Auto picks on this PC is large-v3-turbo; small is a spare/,
    );
    expect(smallGpu.skipReason).toMatch(/FRIDAY_PREFETCH_STT_FALLBACKS=1/);
    const cpu = voice.voiceInstallPlan(dir, probe(16, 10), {
      exists: () => false,
      statfs: () => ({ bavail: 500 * 1024 ** 2, bsize: 1024 }),
    });
    const cpuJobs = prefetch.prefetchPlan(dir, { ...quiet }, "win32", { plan: cpu });
    const medium = cpuJobs.find((j: { id: string }) => j.id === "stt-medium");
    expect(medium.skipReason).toBe(
      cpu.blocked.find((b: { size: string }) => b.size === "medium").reason,
    );
    // a speech size the plan does not list is a cheap extra: fetched, but its failure is a note
    const small = cpuJobs.find((j: { id: string }) => j.id === "stt-small");
    expect(small.optional).toBeUndefined();
    expect(cpuJobs.find((j: { id: string }) => j.id === "stt-tiny").optional).toBe(true);
  });

  it("llama.cpp follows the plan: the pinned CPU zip by default, never with FRIDAY_PREFETCH_LLAMACPP=0, and a GPU build only from the Install Manager", async () => {
    const job = (env: Record<string, string>, llama?: Record<string, unknown>) =>
      prefetch
        .prefetchPlan("C:/f", { ...quiet, ...env }, "win32", {
          // the release is the resolver's stored answer (config keeps no tag, address or digest of it)
          pins: {
            llamacpp: {
              ok: true,
              tag: "b12774",
              url: "https://github.com/ggml-org/llama.cpp/releases/download/b12774/llama-b12774-bin-win-cpu-x64.zip",
              sha256: "a".repeat(64),
              size: 25_288_075,
              assetName: "llama-b12774-bin-win-cpu-x64.zip",
            },
          },
          ...(llama ? { llama } : {}),
        })
        .some((j: { id: string }) => j.id === "llamacpp-runtime");
    expect(job({ FRIDAY_PREFETCH_LLAMACPP: "" }, { action: "install" })).toBe(true);
    expect(job({ FRIDAY_PREFETCH_LLAMACPP: "" }, { action: "present" })).toBe(false);
    expect(job({ FRIDAY_PREFETCH_LLAMACPP: "" }, { action: "defer" })).toBe(false);
    expect(job({ FRIDAY_PREFETCH_LLAMACPP: "0" }, { action: "install" })).toBe(false);
    expect(job({ FRIDAY_PREFETCH_LLAMACPP: "" })).toBe(false); // no plan: still opt-in as before
    expect(job({ FRIDAY_PREFETCH_LLAMACPP: "1" })).toBe(true);
    const gpuPc = facts(32, 24, {
      vramGb: 12,
      vramFreeGb: 11,
      gpuVendor: "nvidia",
      gpus: [
        {
          vendor: "nvidia",
          name: "card",
          vramGb: 12,
          driver: "560.94",
          integrated: false,
          computeCap: 8.6,
        },
      ],
      cudaReady: true,
      vulkan: true,
      cuda: { driverCuda: "12.6", runtimeFilesFound: false },
    });
    const r = await run(gpuPc, ["qwen3.5:9b"], { FRIDAY_PREFETCH_LLAMACPP: "" });
    expect(r.text).toMatch(
      /llama\.cpp: the cuda build this PC qualifies for is planned as cuda-12\.4-x64; setup downloads it, checks its SHA-256 and starts it once, and keeps the CPU build of the newest release as the fallback/,
    );
    expect(r.text).not.toMatch(/is installed by this setup/);
    expect(r.fetched).toContain("llamacpp");
    // Said once a run, by the call that installs llama.cpp: setup's model and voice steps and a retry round stay quiet.
    const qualifies = /llama\.cpp: the cuda build this PC qualifies for/;
    for (const phases of [["voice-models"], ["voice-packs"], ["ollama-models", "local-models"]]) {
      const other = await run(gpuPc, ["qwen3.5:9b"], { FRIDAY_PREFETCH_LLAMACPP: "" }, undefined, {
        phases: new Set(phases),
      });
      expect(other.text, phases.join(",")).not.toMatch(qualifies);
    }
    const retry = await run(gpuPc, ["qwen3.5:9b"], { FRIDAY_PREFETCH_LLAMACPP: "" }, undefined, {
      onlyIds: new Set(["llamacpp-runtime"]),
    });
    expect(retry.text).not.toMatch(qualifies);
    const engines = await run(gpuPc, ["qwen3.5:9b"], { FRIDAY_PREFETCH_LLAMACPP: "" }, undefined, {
      phases: new Set(["engines"]),
    });
    expect(engines.text.match(new RegExp(qualifies.source, "g")) || []).toHaveLength(1);
  });

  it("the plan installs the CUDA libraries only for an NVIDIA card with CUDA 12; no card means none", () => {
    const withCard = plans.buildSetupPlan(
      facts(32, 24, {
        vramGb: 12,
        vramFreeGb: 11,
        gpus: [
          {
            vendor: "nvidia",
            name: "card",
            vramGb: 12,
            driver: "560.94",
            integrated: false,
            computeCap: 8.6,
          },
        ],
        cudaReady: true,
        cuda: { driverCuda: "12.6", runtimeFilesFound: false },
      }),
      { root: "C:/f", installedModels: [] },
    );
    expect(plans.toJSON(withCard).required.some((r: { id: string }) => r.id === "cuda-libs")).toBe(
      true,
    );
    const none = plans.buildSetupPlan(facts(32, 24), { root: "C:/f", installedModels: [] });
    expect(plans.toJSON(none).required.some((r: { id: string }) => r.id === "cuda-libs")).toBe(
      false,
    );
  });

  it("setup-python installs the CUDA libraries only when the plan says install (and keeps the old rule without a plan)", () => {
    const src = read("scripts/setup-python.cjs");
    const at = src.indexOf("function installGpuSpeechLibraries()");
    const body = src.slice(at, src.indexOf("installGpuSpeechLibraries();", at));
    // The plan is read once (thisPcPlan memoises readPlanSync) and shared with the GPU ONNX Runtime step.
    expect(src).toMatch(
      /function thisPcPlan\(\)[\s\S]{0,200}readPlanSync\(process\.env, \{ write: true \}\)/,
    );
    expect(body).toMatch(/thisPcPlan\(\)/);
    expect(body).toMatch(/libs\?\.action !== "install" && libs\?\.action !== "defer"/);
    expect(body.indexOf("thisPcPlan()")).toBeGreaterThan(body.indexOf("nvidia-smi"));
    expect(body.indexOf("thisPcPlan()")).toBeLessThan(body.indexOf("installWithMethods"));
  });
});

describe("the Doctor reads the same required set", () => {
  it("prints no row for a speech size this PC's plan does not get (it is a decision), never missing", () => {
    const out = spawnSync(process.execPath, [path.join(root, "scripts/check-environment.cjs")], {
      encoding: "utf8",
      timeout: 170000,
      // A temp home: a Doctor run must never record this checkout as the FRIDAY home in the real registry.
      env: {
        ...process.env,
        FRIDAY_WORKSPACE_ROOT: mkdtempSync(path.join(tmpdir(), "friday-home-")),
        FRIDAY_PREFETCH: "1",
        CI: "",
        GITHUB_ACTIONS: "",
      },
    });
    const text = `${out.stdout}`;
    // not an INFO or SKIPPED row, not a count and not a note: the plan's decision is data
    expect(text).not.toMatch(/Speech model: medium \(accurate\)|Speech model: large-v3 \(most/);
    expect(text).not.toMatch(/\b(skipp?ed|optional|offered|on demand|left out)\b/i);
    expect(text).not.toMatch(/MISSING\s+Speech model: medium/);
    expect(text).not.toMatch(/MISSING\s+Speech model: large-v3/);
  }, 180_000);

  it("is wired to the plan, the facts row and the required chat row in the source", () => {
    const src = read("scripts/check-environment.cjs");
    expect(src).toMatch(
      /readPlanSync\(\s*\{ \.\.\.process\.env, FRIDAY_PLAN_READONLY: "1" \},\s*\{ root: pickedRoot, write: true \},?\s*\)/,
    );
    expect(src).toMatch(/probes\.planSkippedFound\(/);
    expect(read("scripts/doctor-probes.cjs")).toMatch(/skipped by the plan: /);
    expect(src).toMatch(/compute \$\{known\(card\.computeCap\)\}, driver/);
    expect(src).toMatch(/Chat model: \$\{model\.id\}/);
    expect(src).toMatch(/row\.id === "cuda-libs"/);
    expect(src).not.toMatch(
      /prefetchModels\.OLLAMA_MODELS\)\s*\{\s*if \(model\.minRamGb && ramGb < model\.minRamGb\) continue;[\s\S]{0,40}planData/,
    );
  });

  it("chat-tiers.json is watched like the other config the Doctor opens", () => {
    const paths = require_(path.join(root, "electron/resource-paths.cjs"));
    expect(paths.WATCHED).toContain("chat-tiers.json");
    const row = paths.configHealth().find((r: { name: string }) => r.name === "chat-tiers.json");
    expect(row.degraded).toBe(false);
  });
});

describe("setup-windows.ps1 keeps its shape and prints the plan first", () => {
  const ps1 = readFileSync(path.join(root, "scripts/setup-windows.ps1"));
  const text = ps1.toString("latin1");
  it("stays 7-bit ASCII with CRLF line ends", () => {
    expect([...ps1].every((b) => b < 128)).toBe(true);
    const lf = (text.match(/\n/g) || []).length;
    const crlf = (text.match(/\r\n/g) || []).length;
    expect(crlf).toBe(lf);
  });
  it("has eleven numbered steps and the plan is printed ahead of the Python step, not as a new step", () => {
    expect(text).toContain("$script:StageTotal = 11");
    expect([...text.matchAll(/Write-Stage (\d+) '/g)].map((m) => m[1])).toEqual([
      "1",
      "2",
      "3",
      "4",
      "5",
      "6",
      "7",
      "8",
      "9",
      "10",
      "11",
    ]);
    // The plan is measured and printed once, ahead of Step 1 (Show-PcPlan records it); Step 6 prints only what changed.
    expect(text.indexOf("\r\n  Show-PcPlan\r\n")).toBeLessThan(text.indexOf("Write-Stage 1 "));
    const delta = text.indexOf("scripts\\prefetch-models.cjs --plan --delta");
    expect(delta).toBeGreaterThan(text.indexOf("Write-Stage 5 "));
    expect(delta).toBeGreaterThan(text.indexOf("scripts\\setup-python.cjs --phase runtimes"));
    expect(delta).toBeLessThan(text.indexOf("scripts\\setup-python.cjs --phase engines"));
    expect(text).toMatch(/--plan --record @scopeArgs 2>&1/);
    expect(text).not.toContain("Remove-Item Env:FRIDAY_PLAN_PRINTED");
  });
});

describe("the build reuses the same steps", () => {
  it("runs setup-python and the environment check, so it downloads nothing the setup plan did not choose", () => {
    const src = read("scripts/build-pipeline.cjs");
    expect(src).toContain('runNode("scripts/setup-python.cjs", [], root)');
    expect(src).toContain('runNode("scripts/check-environment.cjs", ["--fix", "--summary"], root)');
    expect(src).not.toMatch(/nvidia-cublas|cudnn|FRIDAY_PREFETCH_LLAMACPP/);
  });
});
