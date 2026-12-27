/**
 * One owner of the speech size and device (electron/stt.cjs): the plan main reads is kept in ONE file,
 * `<root>/runtime/voice-budget.json`, so the next start spawns the worker on the planned card and size at once; the CUDA
 * verdict asks the kernel for the card (`--cuda-probe`, FRIDAY_STT_CUDA=1) instead of a status that answers "no" to
 * anyone who did not ask; setup's fresh GPU proof decides when the kernel cannot answer in time; a size on disk is never
 * fetched again as a smaller download; a worker that dies says why, and a CUDA death moves speech to the CPU at once.
 * Fake child, fake disk records: no Python, no model, no GPU, no Windows, no date.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { healthyReplies, installFakeWorker, settle } from "./helpers/fake-stt-worker";

const req = createRequire(import.meta.url);
const stt = req("../../electron/stt.cjs");
const paths = req("../../electron/friday-paths.cjs");
const install = req("../../electron/voice-install.cjs");
const weights = req("../../electron/voice-weights.cjs");
const { createVoiceWorker, exitCause } = req("../../electron/voice-worker.cjs");

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "friday-stt-one-plan-"));
  paths.setRoot(root);
});
afterEach(() => {
  stt.useForTests();
  vi.useRealTimers();
  vi.restoreAllMocks();
  paths.setRoot(null);
  fs.rmSync(root, { recursive: true, force: true });
});

const spawnEnv = (r: ReturnType<typeof installFakeWorker>, index: number) =>
  ((r.spawn.mock.calls[index]?.[2] as { env?: Record<string, string> })?.env ?? {}) as Record<
    string,
    string
  >;
const planFile = () => join(root, "runtime", "voice-budget.json");
// The one identity of this PC (electron/pc-identity.cjs), the key the persisted plan carries.
const machineKey = () => {
  const os = req("node:os");
  const identity = req("../../electron/pc-identity.cjs");
  return identity.identityOf(
    identity.fromOs({ cpus: os.cpus(), totalmem: os.totalmem(), arch: process.arch }),
  ).hash as string;
};
const placeWeights = (size: string) => {
  const dir = join(root, "cache", "stt", size);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(join(dir, "config.json"), "{}");
  fs.writeFileSync(join(dir, "model.bin"), "x");
};

describe("bootModel never fetches a size while a fitting one is on disk", () => {
  it("a plan whose size is not on disk listens with the installed size above it, never a download of base", () => {
    const r = install.bootModel({
      requested: "auto",
      planned: "small",
      installed: ["large-v3-turbo"],
    });
    expect(r.model).toBe("large-v3-turbo");
    expect(r.upgrade).toBe("small");
    // the nearest one above the plan, not the largest
    expect(
      install.bootModel({ requested: "auto", planned: "base", installed: ["small", "large-v3"] })
        .model,
    ).toBe("small");
    // nothing on disk at all: the quick size, as before
    expect(install.bootModel({ requested: "auto", planned: "small", installed: [] }).model).toBe(
      "base",
    );
  });

  it("without a plan, a size on disk listens before any download", () => {
    expect(install.bootModel({ requested: "auto", installed: ["large-v3-turbo"] })).toMatchObject({
      model: "large-v3-turbo",
      upgrade: "base",
    });
    // below the pick first, then the nearest larger one
    expect(
      install.bootModel({
        requested: "auto",
        baseCached: true,
        smallCached: false,
        installed: ["tiny", "base", "medium"],
      }).model,
    ).toBe("base");
    // an owner's size is the owner's
    expect(install.bootModel({ requested: "medium", installed: ["large-v3-turbo"] }).model).toBe(
      "medium",
    );
  });
});

describe("the one persisted plan", () => {
  it("a live plan is written once, to runtime/voice-budget.json, and no second plan file exists", async () => {
    installFakeWorker(stt);
    await stt.setSpeechProfile(
      { sttDevice: "cuda", sttSize: "large-v3-turbo", idleUnloadMs: 900_000 },
      { cardVramGb: 6, computeCap: 7.5 },
    );
    const rec = JSON.parse(fs.readFileSync(planFile(), "utf8"));
    expect(rec).toMatchObject({
      key: machineKey(),
      sttDevice: "cuda",
      sttSize: "large-v3-turbo",
      cardVramGb: 6,
      computeCap: 7.5,
    });
    expect(fs.readdirSync(join(root, "runtime")).filter((f) => /plan|budget/.test(f))).toEqual([
      "voice-budget.json",
    ]);
  });

  it("the next start spawns on the planned card and size at once, while the live plan is still slow", async () => {
    fs.mkdirSync(join(root, "runtime"), { recursive: true });
    fs.writeFileSync(
      planFile(),
      JSON.stringify({
        key: machineKey(),
        sttDevice: "cuda",
        sttSize: "large-v3-turbo",
        cardVramGb: 6,
        computeCap: 7.5,
      }),
    );
    placeWeights("large-v3-turbo");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const r = installFakeWorker(stt);
    r.control.respond = (msg) => healthyReplies(msg);
    // A live plan that takes 5 s (the cold kernel verdict): the start does not wait for it.
    const source = vi.fn(() => new Promise((resolve) => setTimeout(resolve, 5_000)));
    stt.setPlanSource(source);
    const warm = stt.status(true, { localOnly: true, warm: true });
    await settle();
    expect(r.spawn).toHaveBeenCalledTimes(1);
    expect(spawnEnv(r, 0)).toMatchObject({
      FRIDAY_GPU: "1",
      FRIDAY_STT_PLAN_SIZE: "large-v3-turbo",
      FRIDAY_STT_VRAM_GB: "6",
      FRIDAY_STT_GPU_CC: "7.5",
    });
    // The worker loads the planned size (the hook answers for the size it is asked).
    expect(r.sent("load")[0]?.["model"]).toBe("large-v3-turbo");
    // The live read still runs once, in the background, to refresh the record.
    expect(source).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(6_000);
    await warm;
  });

  it("a record made on another machine is ignored", async () => {
    fs.mkdirSync(join(root, "runtime"), { recursive: true });
    fs.writeFileSync(
      planFile(),
      JSON.stringify({ key: "1gb|1cpu|other", sttDevice: "cuda", sttSize: "large-v3-turbo" }),
    );
    const r = installFakeWorker(stt);
    await stt.status(true, { localOnly: true, warm: true });
    expect(spawnEnv(r, 0)["FRIDAY_GPU"]).toBeUndefined();
    expect(spawnEnv(r, 0)["FRIDAY_STT_PLAN_SIZE"]).toBeUndefined();
  });
});

describe("the CUDA verdict asks for the card", () => {
  it("runs the light kernel probe with FRIDAY_STT_CUDA=1 and reads its answer", async () => {
    const calls: { args: string[]; env: Record<string, string> }[] = [];
    stt.useForTests({
      python: async () => ["python-test", []],
      run: async (_exe: string, args: string[], _t: number, env: Record<string, string>) => {
        calls.push({ args, env });
        return { ok: true, stdout: '{"ok":true,"cudaRuntimeReady":true}', stderr: "" };
      },
    });
    expect(await stt.cudaRuntimeVerdict()).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.args.at(-1)).toBe("--cuda-probe");
    expect(calls[0]!.env).toMatchObject({ FRIDAY_STT_CUDA: "1" });
    // answered once per run window: a second ask reads the same answer without a second process
    expect(await stt.cudaRuntimeVerdict()).toBe(true);
    expect(calls).toHaveLength(1);
  });

  it("is null (unknown) only for a caller that asks for it, when the kernel cannot answer in time", async () => {
    const never = () => new Promise(() => undefined);
    expect(await stt.cudaRuntimeVerdict({ statusFn: never, timeoutMs: 10 })).toBe(false);
    expect(await stt.cudaRuntimeVerdict({ statusFn: never, timeoutMs: 10, unknown: null })).toBe(
      null,
    );
    // a real answer is never replaced by "unknown"
    expect(
      await stt.cudaRuntimeVerdict({
        statusFn: async () => ({ cudaRuntimeReady: false }),
        unknown: null,
      }),
    ).toBe(false);
  });

  it("answers inside the 30 s quick IPC budget of voice:budget, so a cold kernel never times the renderer out", async () => {
    vi.useFakeTimers();
    const never = () => new Promise(() => undefined);
    let settled: unknown = "pending";
    void stt.cudaRuntimeVerdict({ statusFn: never, unknown: null }).then((value: unknown) => {
      settled = value;
    });
    await vi.advanceTimersByTimeAsync(14_000);
    expect(settled).toBe("pending");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(settled).toBe(null);
    const budget = req("../../electron/ipc-budget-table.cjs");
    expect(budget.CHANNEL_CLASS["voice:budget"]).toBe("quick");
    expect(budget.QUICK_MS).toBeGreaterThanOrEqual(30_000);
  });
});

describe("setup's GPU proof stands in when the kernel verdict is unknown", () => {
  const now = Date.parse("2026-12-20T10:00:00Z");
  const rtx = {
    os: {
      totalmem: () => 15.8 * 1024 ** 3,
      freemem: () => 8 * 1024 ** 3,
      cpus: () => new Array(16).fill({}),
      platform: () => "win32",
    },
    nvidiaSmi: () => {
      throw new Error("no nvidia-smi");
    },
    hardwareFacts: () => ({
      vramGb: 12,
      ramGb: 15.8,
      gpuVendor: "nvidia",
      gpuName: "NVIDIA GeForce RTX 3060",
      gpus: [{ vendor: "nvidia", name: "NVIDIA GeForce RTX 3060", vramGb: 12, computeCap: 7.5 }],
      cudaReady: false,
      cpuClass: "high",
      sources: ["facts"],
    }),
    pcMeasure: null,
    now,
  };
  const passed = (at: string) => ({
    ok: true,
    proof: { ran: true, ok: true, level: "model", model: "large-v3-turbo", at },
  });

  it("a fresh passing proof plans large-v3-turbo on the card", () => {
    const probe = weights.probeHardware({
      ...rtx,
      cudaRuntimeReady: null,
      gpuSmoke: passed("2026-12-19T10:00:00Z"),
    });
    expect(probe.gpu.cudaRuntimeReady).toBe(true);
    const budget = weights.budgetForProbe(probe);
    expect(budget).toMatchObject({ sttSize: "large-v3-turbo", sttDevice: "cuda" });
  });

  it("a stale proof, a live false, or a CUDA death of the app's own worker keeps speech on the CPU", () => {
    const stale = weights.probeHardware({
      ...rtx,
      cudaRuntimeReady: null,
      gpuSmoke: passed("2026-11-01T10:00:00Z"),
    });
    expect(stale.gpu.cudaRuntimeReady).toBe(false);
    const liveNo = weights.probeHardware({
      ...rtx,
      cudaRuntimeReady: false,
      gpuSmoke: passed("2026-12-19T10:00:00Z"),
    });
    expect(liveNo.gpu.cudaRuntimeReady).toBe(false);
    const died = weights.probeHardware({
      ...rtx,
      cudaRuntimeReady: true,
      cudaBlocked: "Could not locate cudnn_ops64_9.dll",
    });
    expect(died.gpu.cudaRuntimeReady).toBe(false);
    expect(died.gpu.proofFailed).toMatch(/cudnn_ops64_9/);
    expect(weights.budgetForProbe(died).sttDevice).toBe("cpu");
  });

  it("setup's own kernel verdict counts the same way, fresh only", () => {
    const fresh = weights.recordedCudaPass({
      gpuSmoke: null,
      pcMeasure: { cudaVerdict: { ready: true, at: "2026-12-18T00:00:00Z" } },
      now,
    });
    expect(fresh).toBe(true);
    const old = weights.recordedCudaPass({
      gpuSmoke: null,
      pcMeasure: { cudaVerdict: { ready: true, at: "2026-10-01T00:00:00Z" } },
      now,
    });
    expect(old).toBe(false);
  });
});

describe("a worker that dies says why, and the repair acts on it", () => {
  it("exitCause reads the cause line from the stderr tail, scrubbed and short", () => {
    const tail = [
      "Traceback (most recent call last):",
      '  File "C:\\Users\\owner\\FRIDAY\\kernel\\stt.py", line 10, in <module>',
      "RuntimeError: Could not locate cudnn_ops64_9.dll. Please make sure it is in your library path!",
    ].join("\n");
    const why = exitCause(tail);
    expect(why.cause).toBe("cuda-libs");
    expect(why.line).toMatch(/^RuntimeError: Could not locate cudnn_ops64_9\.dll/);
    expect(why.line.length).toBeLessThanOrEqual(160);
    expect(exitCause("ModuleNotFoundError: No module named 'numpy'").cause).toBe("missing-module");
    expect(exitCause("MemoryError").cause).toBe("memory");
    expect(exitCause("Fatal Python error: init_import_site").cause).toBe("python");
    expect(exitCause("FRIDAY stt worker failed: ValueError: bad").cause).toBe("unknown");
    expect(exitCause("FRIDAY stt worker failed: ValueError: bad").line).toBe(
      "FRIDAY stt worker failed: ValueError: bad",
    );
    expect(exitCause("")).toEqual({ cause: "unknown", line: "" });
    expect(exitCause(`ImportError: ${"x".repeat(400)}`).line.length).toBeLessThanOrEqual(160);
  });

  it("the exit error names the cause instead of only the code", async () => {
    const { EventEmitter } = await import("node:events");
    const { PassThrough } = await import("node:stream");
    let child: InstanceType<typeof EventEmitter> & {
      stdin: InstanceType<typeof PassThrough>;
      stdout: InstanceType<typeof PassThrough>;
      stderr: InstanceType<typeof PassThrough>;
      pid: number;
    };
    const voice = createVoiceWorker({
      role: "stt",
      script: async () => "python",
      args: async () => ["stt.py", "--serve"],
      env: () => ({}),
      init: async () => undefined,
      spawn: () => {
        child = Object.assign(new EventEmitter(), {
          stdin: new PassThrough(),
          stdout: new PassThrough(),
          stderr: new PassThrough(),
          pid: 4242,
        });
        return child;
      },
      killTree: () => undefined,
    });
    await voice.ensure();
    const pending = voice.request({ op: "load" }, { hardMs: 60_000 });
    child!.stderr.write("ModuleNotFoundError: No module named 'numpy'\n");
    await settle();
    child!.emit("exit", 1, null);
    const error = await pending.catch((e: Error) => e);
    expect((error as Error).message).toBe(
      "Voice worker exited (code 1, signal none): ModuleNotFoundError: No module named 'numpy'",
    );
    expect((error as { detail?: { cause?: string } }).detail?.cause).toBe("missing-module");
  });

  it("a start on the card that dies with a CUDA library error moves speech to the CPU and starts again there", async () => {
    placeWeights("large-v3-turbo");
    const r = installFakeWorker(stt);
    await stt.setSpeechProfile(
      { sttDevice: "cuda", sttSize: "large-v3-turbo", idleUnloadMs: 900_000 },
      { cardVramGb: 6, computeCap: 7.5 },
    );
    let first = true;
    r.control.respond = (msg, child) => {
      if (msg.op === "load" && first) {
        first = false;
        child.stderr.write(
          "RuntimeError: Could not locate cudnn_ops64_9.dll. Please make sure it is in your library path!\n",
        );
        setTimeout(() => child.die(3221226505), 5);
        return undefined;
      }
      return healthyReplies(msg);
    };
    const done = await stt.status(true, { localOnly: true, warm: true });
    expect(r.spawn).toHaveBeenCalledTimes(2);
    expect(spawnEnv(r, 0)["FRIDAY_GPU"]).toBe("1");
    expect(spawnEnv(r, 1)["FRIDAY_STT_CUDA"]).toBe("0");
    expect(spawnEnv(r, 1)["FRIDAY_GPU"]).toBeUndefined();
    expect(done.ready).toBe(true);
    expect(done.cudaBlocked).toMatch(/cudnn_ops64_9\.dll/);
    expect(stt.cudaBlocked()).toMatch(/cudnn_ops64_9\.dll/);
    // The plan's next read hears the block: the verdict is false while it stands, and the record keeps it.
    expect(
      await stt.cudaRuntimeVerdict({ statusFn: async () => ({ cudaRuntimeReady: true }) }),
    ).toBe(false);
    expect(JSON.parse(fs.readFileSync(planFile(), "utf8")).cudaBlock.cause).toMatch(/cudnn/);
    // A repaired engine clears it, and the card is asked again.
    stt.clearCudaBlock();
    expect(stt.cudaBlocked()).toBe("");
    expect(JSON.parse(fs.readFileSync(planFile(), "utf8")).cudaBlock).toBeUndefined();
  });
});

describe("the status says the truth about the size and the fallback ear", () => {
  it("a probe with no model open names the size Auto will load, never the small placeholder", async () => {
    placeWeights("large-v3-turbo");
    installFakeWorker(stt);
    await stt.setSpeechProfile(
      { sttDevice: "cuda", sttSize: "large-v3-turbo", idleUnloadMs: 900_000 },
      { cardVramGb: 6 },
    );
    const view = await stt.status(true, { localOnly: true });
    expect(view.model).toBe("large-v3-turbo");
    expect(view.ready).toBe(false);
  });

  it("Python without its speech engine hears through the bundled whisper.cpp fallback", async () => {
    const cli = join(root, "runtime", "whisper.cpp", "Release", "whisper-cli.exe");
    const model = join(root, "runtime", "ggml-base", "ggml-base.bin");
    for (const file of [cli, model]) {
      fs.mkdirSync(join(file, ".."), { recursive: true });
      fs.writeFileSync(file, "x");
    }
    stt.useForTests({
      python: async () => ["python-test", []],
      run: async () => ({
        ok: true,
        stdout: JSON.stringify({
          ok: true,
          dependency: "missing",
          available: false,
          error: "No module named 'faster_whisper'",
          moonshineReady: false,
          windowsSpeech: false,
        }),
        stderr: "",
      }),
    });
    const view = await stt.status(true, { localOnly: true });
    expect(view.engine).toBe("whisper.cpp");
    expect(view.available).toBe(true);
    expect(view.reason).toMatch(/faster_whisper/);
    expect(view.reason).toMatch(/whisper\.cpp/);
  });
});
