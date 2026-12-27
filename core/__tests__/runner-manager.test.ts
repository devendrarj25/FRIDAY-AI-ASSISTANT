/**
 * Runner manager (electron/runner-manager.cjs), its table (config/runner-matrix.json) and its adapters
 * (electron/runner-adapters.cjs): which local runner serves which model format and task on which PC, the lifecycle through
 * the capability host, one load at a time per heavy resource, the breaker, the progressive answer, the kill switch and the
 * Doctor rows. Fake adapters, a fake clock and the real capability host; no processes, no hardware, no dates.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "../..");
const rm: any = require_("../../electron/runner-manager.cjs");
const { createRunnerAdapters } = require_("../../electron/runner-adapters.cjs");
const matrix = JSON.parse(readFileSync(path.join(root, "config/runner-matrix.json"), "utf8"));
const ttl = JSON.parse(readFileSync(path.join(root, "config/capability-ttl.json"), "utf8"));
const kernelEngines = JSON.parse(
  readFileSync(path.join(root, "kernel/local_engines.json"), "utf8"),
);

type Obj = any;
const CPU = { ramGb: 8, vramGb: 0, gpuVendor: "none", platform: "linux" };
const CUDA24 = { ramGb: 32, vramGb: 24, gpuVendor: "nvidia", cudaReady: true, platform: "linux" };
const CUDA8 = { ramGb: 32, vramGb: 8, gpuVendor: "nvidia", cudaReady: true, platform: "linux" };
const GB = 1024 ** 3;
const all = () => ({
  info: () => ({ adapter: true, installed: true, running: false, canStart: true }),
});

function fakeAdapter(extra: Obj = {}) {
  let up = false;
  return {
    probe: vi.fn(async () => up),
    canStart: vi.fn(async () => true),
    start: vi.fn(async () => {
      up = true;
      return { ok: true };
    }),
    stop: vi.fn(async () => {
      up = false;
      return { ok: true };
    }),
    setUp: (v: boolean) => {
      up = v;
    },
    ...extra,
  };
}

function build(over: Obj = {}) {
  let t = 1_000_000;
  const adapters: any = {};
  for (const id of Object.keys(matrix.runners)) adapters[id] = fakeAdapter();
  const events: Obj[] = [];
  const manager = rm.createRunnerManager({
    matrix,
    adapters,
    table: ttl,
    facts: () => CPU,
    clock: () => t,
    emit: (e: Obj) => events.push(e),
    ...over,
  });
  return {
    manager,
    adapters,
    events,
    advance: (ms: number) => {
      t += ms;
    },
  };
}
const gguf = (id = "qwen3:4b", sizeBytes = 2.5 * GB) => ({ id, format: "gguf", sizeBytes });

describe("config/runner-matrix.json", () => {
  it("validates against the TTL table and covers every engine of kernel/local_engines.json", () => {
    const ids = kernelEngines.engines.map((e: { id: string }) => e.id);
    expect(rm.validateMatrix(matrix, { engineIds: ids, ttlTable: ttl })).toEqual([]);
  });

  it("names the engines the owner listed: Ollama, LM Studio, llama.cpp, Core, HF, ONNX, CTranslate2", () => {
    for (const id of [
      "ollama",
      "lmstudio",
      "llamacpp",
      "friday-core",
      "transformers",
      "onnxruntime",
      "ctranslate2",
    ])
      expect(matrix.runners[id]).toBeTruthy();
  });

  it("refuses a bad table with plain lines", () => {
    const bad = JSON.parse(JSON.stringify(matrix));
    bad.runners.ollama.local = false;
    bad.matrix[0].prefer = ["nope"];
    const lines = rm.validateMatrix(bad, {});
    expect(lines.some((l: string) => /not local/.test(l))).toBe(true);
    expect(lines.some((l: string) => /not a runner/.test(l))).toBe(true);
  });

  it("is read through the config reader", () => {
    expect(rm.loadMatrix(() => ({ value: matrix }))).toBe(matrix);
    expect(
      rm.loadMatrix(() => {
        throw new Error("x");
      }),
    ).toBeNull();
  });
});

describe("classifyPc and inferFormat", () => {
  it("tells the PC classes apart", () => {
    expect(rm.classifyPc(CPU, gguf())).toBe("cpu-only");
    expect(rm.classifyPc({ ...CPU, vramGb: 1, gpuVendor: "intel" }, gguf())).toBe("cpu-only");
    expect(rm.classifyPc(CUDA24, gguf())).toBe("cuda");
    expect(rm.classifyPc(CUDA8, { sizeBytes: 20 * GB })).toBe("hybrid");
    expect(rm.classifyPc({ ramGb: 16, vramGb: 8, gpuVendor: "amd", vulkan: true }, gguf())).toBe(
      "vulkan",
    );
    expect(
      rm.classifyPc(
        { ramGb: 16, vramGb: 8, gpuVendor: "amd", platform: "win32" },
        { id: "m.onnx" },
        "onnx",
      ),
    ).toBe("directml");
    expect(rm.classifyPc({ ramGb: 16, gpuVendor: "apple", platform: "darwin" }, gguf())).toBe(
      "metal",
    );
    expect(rm.classifyPc({ pcClass: "vulkan" }, gguf())).toBe("vulkan");
  });

  it("reads the format from the name", () => {
    expect(rm.inferFormat({ path: "C:/m/qwen.gguf" })).toBe("gguf");
    expect(rm.inferFormat({ id: "bge-small.onnx" })).toBe("onnx");
    expect(rm.inferFormat({ id: "ggml-base.bin" })).toBe("ggml");
    expect(rm.inferFormat({ id: "faster-whisper-small-ct2" })).toBe("ct2");
    expect(rm.inferFormat({ id: "qwen3:4b" })).toBe("gguf");
    expect(rm.inferFormat({ id: "org/model", format: "safetensors" })).toBe("safetensors");
    expect(rm.inferFormat({ id: "???" })).toBeNull();
  });
});

describe("chooseRunner", () => {
  const pick = (request: Obj, facts: Obj, state: Obj = all()) =>
    rm.chooseRunner(matrix, request, facts, state);

  it("gives a CPU-only 8 GB PC the main runner and no offload", () => {
    const r = pick({ task: "chat", model: gguf() }, CPU);
    expect(r.ok).toBe(true);
    expect(r.order.slice(0, 2)).toEqual(["llamacpp", "ollama"]);
    expect(r.pcClass).toBe("cpu-only");
    expect(r.hints).toMatchObject({ offload: "none", device: "cpu", resource: "ram" });
    expect(r.reason).toMatch(/on the processor/);
  });

  it("gives every card llama.cpp first and Ollama next, a hybrid PC with a partial offload", () => {
    const big = pick({ task: "chat", model: gguf() }, CUDA24);
    expect(big.order.slice(0, 3)).toEqual(["llamacpp", "ollama", "friday-core"]);
    expect(big.hints).toMatchObject({ offload: "full", device: "cuda", resource: "gpu" });
    const hybrid = pick({ task: "chat", model: gguf("big", 20 * GB) }, CUDA8);
    expect(hybrid.pcClass).toBe("hybrid");
    expect(hybrid.runner).toBe("llamacpp");
    expect(hybrid.hints.offload).toBe("partial");
  });

  it("routes each format and task to the runner that serves it", () => {
    expect(pick({ task: "embedding", model: { id: "bge.onnx" } }, CPU).runner).toBe("onnxruntime");
    expect(pick({ task: "speech", model: { id: "fw-ct2" } }, CPU).runner).toBe("ctranslate2");
    expect(pick({ task: "speech", model: { id: "ggml-base.bin" } }, CPU).runner).toBe(
      "whisper-cpp",
    );
    expect(
      pick({ task: "chat", model: { id: "org/m", format: "safetensors" } }, CUDA24).runner,
    ).toBe("vllm");
    // vLLM is Linux only: on Windows the Hugging Face runner serves the same model.
    expect(
      pick(
        { task: "chat", model: { id: "org/m", format: "safetensors" } },
        { ...CUDA24, platform: "win32" },
      ).runner,
    ).toBe("transformers");
    expect(pick({ task: "vision", model: gguf("llava:7b") }, CPU).order.slice(0, 2)).toEqual([
      "llamacpp",
      "ollama",
    ]);
  });

  it("keeps the broad row as the fallback of the narrow one", () => {
    const r = pick({ task: "chat", model: gguf() }, CUDA24);
    expect(r.order).toContain("lmstudio");
    expect(r.order.indexOf("friday-core")).toBeLessThan(r.order.indexOf("lmstudio"));
  });

  it("never serves a cloud model, whatever the table says (privacy)", () => {
    const r = pick({ task: "chat", model: { id: "gpt", local: false }, sensitive: true }, CUDA24);
    expect(r).toMatchObject({ ok: false, code: "NOT_LOCAL" });
    expect(
      Object.values(matrix.runners).every((row: unknown) => (row as Obj).local !== false),
    ).toBe(true);
  });

  it("hides a paid runner until paid access is on (billing)", () => {
    const m = JSON.parse(JSON.stringify(matrix));
    m.runners.lmstudio.paid = true;
    const state = all();
    const without = rm.chooseRunner(m, { task: "chat", model: gguf() }, CUDA24, state);
    expect(without.order).not.toContain("lmstudio");
    expect(without.skipped.find((s: Obj) => s.id === "lmstudio")?.reason).toMatch(/paid/);
    const withPaid = rm.chooseRunner(
      m,
      { task: "chat", model: gguf(), paidAccess: true },
      CUDA24,
      state,
    );
    expect(withPaid.order).toContain("lmstudio");
  });

  it("skips a runner that is not installed, has no adapter, or whose breaker is open, and says why", () => {
    const state = {
      info: (id: string) =>
        id === "ollama"
          ? { adapter: true, installed: false, running: false }
          : id === "friday-core"
            ? { adapter: false }
            : { adapter: true, installed: true, running: false, canStart: true },
      breaker: (id: string) =>
        id === "llamacpp" ? { state: "open", failures: 3, retryInMs: 30_000 } : null,
    };
    const r = pick({ task: "chat", model: gguf() }, CUDA24, state);
    expect(r.order[0]).toBe("lmstudio");
    const why: any = Object.fromEntries(r.skipped.map((s: Obj) => [s.id, s.reason]));
    expect(why.ollama).toBe("not installed");
    expect(why["friday-core"]).toBe("no adapter on this build");
    expect(why.llamacpp).toMatch(/failed 3 times.*30 s/);
  });

  it("answers with a clear failure when nothing can serve", () => {
    const none = pick({ task: "chat", model: gguf() }, CPU, { info: () => ({ adapter: false }) });
    expect(none).toMatchObject({ ok: false, code: "NO_RUNNER" });
    expect(pick({ task: "chat", model: { id: "???" } }, CPU)).toMatchObject({
      ok: false,
      code: "NO_FORMAT",
    });
  });

  it("hides a slow cold start behind a resident runner (and always for a spoken turn)", () => {
    const state = (coldMs: number) => ({
      ...all(),
      resident: (id: string) => id === "ollama",
      coldMs: (id: string) => (id === "llamacpp" ? coldMs : null),
    });
    const slow = pick({ task: "chat", model: gguf() }, CUDA24, state(9000));
    expect(slow.order[0]).toBe("ollama");
    expect(slow.progressive).toMatchObject({ answerWith: "ollama", warm: "llamacpp" });
    const quick = pick({ task: "chat", model: gguf() }, CUDA24, state(500));
    expect(quick.progressive).toBeNull();
    expect(quick.order[0]).toBe("llamacpp");
    const voice = pick({ task: "chat", model: gguf(), voice: true }, CUDA24, state(500));
    expect(voice.progressive?.answerWith).toBe("ollama");
  });
});

describe("manager lifecycle and fallback", () => {
  it("starts a cold runner through the capability host and stops it after its idle time, never an engine the owner started", async () => {
    const { manager, adapters, advance } = build({ facts: () => CUDA24 });
    const seen: string[] = [];
    // Only the switched-on Core is there: the two servers before it stay up by design and are never stopped for idling.
    for (const id of ["llamacpp", "ollama"]) manager.setEnabled(id, false);
    const out = await manager.run(
      { task: "chat", model: gguf() },
      async ({ runner }: { runner: string }) => {
        seen.push(runner);
        return "hello";
      },
    );
    expect(out).toMatchObject({ ok: true, runner: "friday-core", result: "hello" });
    expect(adapters["friday-core"].start).toHaveBeenCalledTimes(1);
    expect(manager.status().runners.find((r: Obj) => r.id === "friday-core").state).toBe("idle");
    advance(3 * 60 * 60_000);
    expect(await manager.sweep()).toContain("engine:friday-core");
    expect(adapters["friday-core"].stop).toHaveBeenCalledTimes(1);

    // An engine that was already up is leased and left alone.
    const b = build({ facts: () => CPU });
    b.adapters.llamacpp.setUp(true);
    await b.manager.run({ task: "chat", model: gguf() }, async () => 1);
    b.advance(24 * 60 * 60_000);
    await b.manager.sweep();
    expect(b.adapters.llamacpp.stop).not.toHaveBeenCalled();
    expect(b.adapters.llamacpp.start).not.toHaveBeenCalled();
  });

  it("falls back to the next runner when one fails to start, and counts the failure", async () => {
    const { manager, adapters } = build({ facts: () => CPU });
    adapters.llamacpp.start = vi.fn(async () => ({ ok: false, error: "port busy" }));
    const out = await manager.run(
      { task: "chat", model: gguf() },
      async ({ runner }: { runner: string }) => runner,
    );
    expect(out.ok).toBe(true);
    expect(out.runner).toBe("ollama");
    expect(out.tried[0]).toMatchObject({ id: "llamacpp", code: "START_FAILED" });
    expect(manager.status().runners.find((r: Obj) => r.id === "llamacpp").lastError).toMatch(
      /port busy/,
    );
  });

  it("walks to the next runner when the call itself fails, and reports when all fail", async () => {
    const { manager } = build({ facts: () => CPU });
    const calls: string[] = [];
    const out = await manager.run(
      { task: "chat", model: gguf() },
      async ({ runner }: { runner: string }) => {
        calls.push(runner);
        throw new Error("boom");
      },
    );
    expect(out).toMatchObject({ ok: false, code: "ALL_FAILED" });
    expect(new Set(calls).size).toBe(calls.length);
    expect(calls.length).toBe(3);
  });

  it("opens a breaker after the threshold, allows one trial after the cooldown and closes on success", async () => {
    const { manager, advance } = build({ facts: () => CPU });
    for (let i = 0; i < 3; i += 1) manager.reportFailure("ollama", new Error("down"));
    expect(manager.status().runners.find((r: Obj) => r.id === "ollama").breaker).toBe("open");
    expect(manager.choose({ task: "chat", model: gguf() }).order).not.toContain("ollama");
    await expect(manager.ensureRunner("ollama")).rejects.toMatchObject({ code: "BREAKER_OPEN" });
    advance(16_000);
    expect(manager.choose({ task: "chat", model: gguf() }).order).toContain("ollama");
    manager.reportFailure("ollama", new Error("still down"));
    expect(manager.status().runners.find((r: Obj) => r.id === "ollama").breaker).toBe("open");
    advance(30_000);
    expect(manager.status().runners.find((r: Obj) => r.id === "ollama").breaker).toBe("open");
    advance(31_000);
    manager.reportSuccess("ollama");
    expect(manager.status().runners.find((r: Obj) => r.id === "ollama").breaker).toBe("closed");
  });

  it("runs the progressive answer on the resident runner and warms the slow one in the background", async () => {
    const slow = JSON.parse(JSON.stringify(matrix));
    slow.runners.llamacpp.coldMs = 9000;
    const { manager, adapters } = build({ facts: () => CUDA24, matrix: slow });
    adapters.ollama.setUp(true);
    await manager.refresh();
    const lease = await manager.ensureRunner("ollama");
    lease.release();
    const out = await manager.run(
      { task: "chat", model: gguf() },
      async ({ runner }: { runner: string }) => runner,
    );
    expect(out.runner).toBe("ollama");
    expect(out.progressive).toMatchObject({ warm: "llamacpp" });
    await new Promise((r) => setTimeout(r, 10));
    expect(adapters.llamacpp.start).toHaveBeenCalled();
  });
});

describe("loads: one at a time per heavy resource", () => {
  const slowLoad = (log: string[], name: string) =>
    vi.fn(async ({ model }: { model: { id: string } }) => {
      log.push(`start ${name}:${model.id}`);
      await new Promise((r) => setTimeout(r, 15));
      log.push(`end ${name}:${model.id}`);
      return { ok: true };
    });

  it("never overlaps two loads on the card, and shares one load between two callers", async () => {
    const log: string[] = [];
    const { manager, adapters, events } = build({ facts: () => CUDA24 });
    adapters.ollama.loadModel = slowLoad(log, "o");
    adapters.llamacpp.loadModel = slowLoad(log, "l");
    const hints = { resource: "gpu", pcClass: "cuda" };
    const a = manager.loadModel("ollama", { id: "a" }, { hints });
    const a2 = manager.loadModel("ollama", { id: "a" }, { hints });
    const b = manager.loadModel("llamacpp", { id: "b" }, { hints });
    await Promise.all([a, a2, b]);
    expect(adapters.ollama.loadModel).toHaveBeenCalledTimes(1);
    expect(log).toEqual(["start o:a", "end o:a", "start l:b", "end l:b"]);
    expect(
      events.filter((e) => e.type === "runner-load" && e.id === "ollama").map((e) => e.phase),
    ).toEqual(["queued", "loading", "ready"]);
    // A resident model is not loaded again.
    expect(await manager.loadModel("ollama", { id: "a" }, { hints })).toMatchObject({
      cached: true,
    });
    expect(adapters.ollama.loadModel).toHaveBeenCalledTimes(1);
  });

  it("lets a CPU load and a GPU load run side by side (different resources)", async () => {
    const log: string[] = [];
    const { manager, adapters } = build({ facts: () => CUDA24 });
    adapters.ollama.loadModel = slowLoad(log, "o");
    adapters.onnxruntime.loadModel = slowLoad(log, "x");
    await Promise.all([
      manager.loadModel("ollama", { id: "a" }, { hints: { resource: "gpu" } }),
      manager.loadModel("onnxruntime", { id: "e" }, { hints: { resource: "ram" } }),
    ]);
    expect(log.slice(0, 2).sort()).toEqual(["start o:a", "start x:e"]);
  });

  it("times a load out, calls its abort hook and lets the next load go", async () => {
    const { manager, adapters } = build({
      facts: () => CUDA24,
      matrix: { ...matrix, timeoutMs: { ...matrix.timeoutMs, load: 20 } },
    });
    adapters.ollama.loadModel = vi.fn(() => new Promise(() => undefined));
    adapters.ollama.abortLoad = vi.fn();
    adapters.llamacpp.loadModel = vi.fn(async () => ({ ok: true }));
    const stuck = manager.loadModel("ollama", { id: "a" }, { hints: { resource: "gpu" } });
    stuck.catch(() => undefined);
    const next = manager.loadModel("llamacpp", { id: "b" }, { hints: { resource: "gpu" } });
    await expect(stuck).rejects.toMatchObject({ code: "TIMEOUT" });
    await expect(next).resolves.toMatchObject({ ok: true });
    expect(adapters.ollama.abortLoad).toHaveBeenCalled();
    expect(manager.status().resident.find((m: Obj) => m.id === "a")).toBeUndefined();
  });

  it("unloads through the same queue and drops the resident row", async () => {
    const { manager, adapters } = build({ facts: () => CUDA24 });
    adapters.ollama.loadModel = vi.fn(async () => ({ ok: true }));
    adapters.ollama.unloadModel = vi.fn(async () => ({ ok: true }));
    await manager.loadModel("ollama", { id: "a" }, { hints: { resource: "gpu" } });
    expect(manager.status().resident).toHaveLength(1);
    expect(await manager.unloadModel("ollama", "a", { hints: { resource: "gpu" } })).toEqual({
      ok: true,
    });
    expect(manager.status().resident).toHaveLength(0);
  });
});

describe("kill switch", () => {
  it("cancels loads in flight, stops what FRIDAY started, refuses new work until resume", async () => {
    const { manager, adapters } = build({ facts: () => CPU });
    adapters.lmstudio.setUp(false);
    const lease = await manager.ensureRunner("lmstudio");
    lease.release();
    adapters.llamacpp.loadModel = vi.fn(() => new Promise(() => undefined));
    const pending = manager.run({ task: "chat", model: gguf() }, async () => "x");
    await new Promise((r) => setTimeout(r, 5));
    const done = await manager.halt("stop-everything");
    expect(done.ok).toBe(true);
    expect(adapters.lmstudio.stop).toHaveBeenCalled();
    expect(await pending).toMatchObject({ ok: false });
    expect(manager.isHalted()).toBe(true);
    expect(manager.choose({ task: "chat", model: gguf() })).toMatchObject({
      ok: false,
      code: "HALTED",
    });
    await expect(manager.ensureRunner("ollama")).rejects.toMatchObject({ code: "HALTED" });
    manager.resume();
    expect(manager.choose({ task: "chat", model: gguf() }).ok).toBe(true);
  });
});

describe("status, events and Doctor rows", () => {
  it("lists a state per runner with residents, last error and the route reason", async () => {
    const { manager, adapters, events } = build({ facts: () => CPU });
    adapters.llamacpp.loadModel = vi.fn(async () => ({ ok: true }));
    await manager.run({ task: "chat", model: gguf() }, async () => 1);
    const s = manager.status();
    expect(s.runners).toHaveLength(Object.keys(matrix.runners).length);
    expect(s.runners.find((r: Obj) => r.id === "llamacpp")).toMatchObject({
      state: "idle",
      running: true,
      breaker: "closed",
    });
    expect(s.resident[0]).toMatchObject({ runner: "llamacpp", id: "qwen3:4b", state: "ready" });
    expect(s.route).toMatchObject({ runner: "llamacpp", task: "chat", ok: true });
    expect(events.some((e) => e.type === "runner-state" && e.state === "warming")).toBe(true);
  });

  it("gives a Doctor row per installed or failing runner and one summary of the rest", async () => {
    const { manager, adapters } = build({ facts: () => CPU });
    adapters.ollama.setUp(true);
    adapters.vllm.canStart = vi.fn(async () => false);
    manager.reportFailure("lmstudio", new Error("no server"));
    manager.reportFailure("lmstudio", new Error("no server"));
    manager.reportFailure("lmstudio", new Error("no server"));
    const rows = await manager.doctorRows();
    const byId = Object.fromEntries(rows.map((r: Obj) => [r.id, r]));
    expect(byId["runner-ollama"]).toMatchObject({ status: "Running", group: "Models" });
    expect(byId["runner-lmstudio"].status).toBe("Warning");
    expect(byId["runner-lmstudio"].detail).toMatch(/no server/);
    expect(byId["runner-vllm"]).toBeUndefined();
    expect(byId["runner-summary"].detail).toMatch(/vLLM/);
    expect(rows.every((r: Obj) => r.status !== "Missing" && r.status !== "Error")).toBe(true);
  });

  it("can turn one runner off and on", async () => {
    const { manager } = build({ facts: () => CPU });
    manager.setEnabled("ollama", false);
    expect(manager.choose({ task: "chat", model: gguf() }).order).not.toContain("ollama");
    manager.setEnabled("ollama", true);
    expect(manager.choose({ task: "chat", model: gguf() }).order).toContain("ollama");
  });
});

describe("adapters", () => {
  const fakeModels = (): any => ({
    ENGINE_CONTROL: {
      ollama: { probe: vi.fn(async () => true) },
      lmstudio: { probe: vi.fn(async () => false) },
    },
    engineStatus: vi.fn(async () => [
      { id: "ollama", canStart: true },
      { id: "lmstudio", canStart: false },
    ]),
    ensureEngine: vi.fn(async () => ({ ok: true, started: true })),
    stopEngine: vi.fn(async () => ({ ok: true })),
    ollamaWarm: vi.fn(async () => ({ ok: true })),
    ollamaUnload: vi.fn(async () => ({ ok: true })),
    ollamaRunning: vi.fn(async () => ({ ok: true, models: [{ id: "qwen3:4b", sizeGb: 2 }] })),
    startCore: vi.fn(async () => ({ ok: true })),
    stopCore: vi.fn(async () => true),
    coreEndpoint: vi.fn(() => null),
  });

  it("maps the owners' calls, with the keep_alive of the model's class", async () => {
    const models = fakeModels();
    const keepAliveFor = vi.fn(() => "10m");
    const a = createRunnerAdapters({ models, keepAliveFor });
    expect(await a.ollama.probe()).toBe(true);
    expect(await a.lmstudio.canStart()).toBe(false);
    expect(await a.ollama.start({})).toEqual({ ok: true, external: false });
    await a.ollama.loadModel({ model: { id: "qwen3:4b" }, role: "chat" });
    expect(keepAliveFor).toHaveBeenCalledWith("best");
    expect(models.ollamaWarm).toHaveBeenCalledWith("qwen3:4b", "10m");
    expect(await a.ollama.loaded()).toEqual([{ id: "qwen3:4b", sizeMb: 2048 }]);
    expect(a.lmstudio.loadModel).toBeUndefined();
    models.ensureEngine.mockResolvedValueOnce({ ok: false, error: "no binary" });
    expect(await a.ollama.start({})).toMatchObject({ ok: false, error: "no binary" });
  });

  it("serves the kernel libraries through the kernel bridge and FRIDAY Core through its own start", async () => {
    const models = fakeModels();
    const releaseIdle = vi.fn(async () => true);
    const a = createRunnerAdapters({
      models,
      kernel: { ready: async () => true },
      speech: { releaseIdle },
    });
    expect(await a.onnxruntime.probe()).toBe(true);
    expect(await a.ctranslate2.start()).toMatchObject({ ok: true, external: true });
    await a.ctranslate2.unloadModel({ model: { id: "w" } });
    expect(releaseIdle).toHaveBeenCalledWith(0);
    expect(await a["friday-core"].start({})).toEqual({ ok: true });
    const down = createRunnerAdapters({ models, kernel: { ready: async () => false } });
    expect(await down.onnxruntime.start()).toMatchObject({ ok: false });
  });
});
