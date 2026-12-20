/**
 * FRIDAY manages her runners and models from chat and voice (src/lib/friday/models-command.ts): "qwen unload karo",
 * "GPU free karo", "VRAM खाली करो", "llama.cpp band karo", "start llama server", "GPU use karo". The parse covers
 * English, Hinglish and Devanagari; the autonomy dial decides run, ask or refuse; every reply quotes the bridge's real
 * answer. An injected desktop bridge stands in for the main process: no hardware, no model.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  engineNamed,
  parseRuntimeRequest,
  runRuntimeRequest,
  runtimeDecision,
  runtimeFreesOnly,
  setRuntimeBridgeForTests,
} from "../../src/lib/friday/models-command";
import { canonicalCommand } from "../../src/lib/friday/installer-answers";
import { serviceDecision } from "../../src/lib/friday/installer-engine";
import { autonomy } from "../../src/lib/friday/self/autonomy";

const root = path.resolve(__dirname, "..", "..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

afterEach(() => {
  autonomy.reset();
  setRuntimeBridgeForTests(null);
});

describe("parse: English, Hinglish and Devanagari", () => {
  it.each([
    ["unload qwen", { kind: "unload", model: "qwen" }],
    ["qwen unload karo", { kind: "unload", model: "qwen" }],
    ["qwen3:8b ko GPU se hatao", { kind: "unload", model: "qwen3:8b" }],
    ["unload qwen from the gpu", { kind: "unload", model: "qwen" }],
    ["GPU free karo", { kind: "relieve", gpuOnly: true }],
    ["VRAM खाली करो", { kind: "relieve", gpuOnly: true }],
    ["free up memory", { kind: "relieve", gpuOnly: false }],
    ["sab models unload karo", { kind: "relieve", gpuOnly: false }],
    ["sab models ko GPU se hatao", { kind: "relieve", gpuOnly: true }],
    ["unload the coder model", { kind: "unload", model: "coder" }],
    ["load qwen3:8b", { kind: "load", model: "qwen3:8b" }],
    ["qwen3:8b load karo", { kind: "load", model: "qwen3:8b" }],
    ["start llama server", { kind: "engine", op: "start", engine: "llamacpp", name: "llama.cpp" }],
    ["llama.cpp band karo", { kind: "engine", op: "stop", engine: "llamacpp", name: "llama.cpp" }],
    ["restart ollama", { kind: "engine", op: "restart", engine: "ollama", name: "Ollama" }],
    [
      "lm studio chalu karo",
      { kind: "engine", op: "start", engine: "lmstudio", name: "LM Studio" },
    ],
    ["GPU use karo", { kind: "compute", compute: "gpu" }],
    ["use the gpu", { kind: "compute", compute: "gpu" }],
    ["जीपीयू इस्तेमाल करो", { kind: "compute", compute: "gpu" }],
  ])("%s", (text, want) => {
    expect(parseRuntimeRequest(text)).toEqual(want);
  });

  it.each([
    "kya tum GPU use kar rahi ho",
    "are you using the gpu?",
    "which model is on the GPU",
    "start docker",
    "what is loaded",
    "load the page",
    "offload this to the cloud",
    "unload karo",
    "unload it",
    "remove this from memory",
  ])("not a runtime command: %s", (text) => {
    expect(parseRuntimeRequest(text)).toBeNull();
  });

  it("docker is a tool service, not a model engine", () => {
    expect(engineNamed("docker")).toBeNull();
    expect(engineNamed("llama-server")?.id).toBe("llamacpp");
    expect(engineNamed("kobold")?.id).toBe("koboldcpp");
  });

  it.each([
    ["git update karo", "update git"],
    ["sab update karo", "update all"],
    ["doctor chalao", "quick doctor"],
    ["डॉक्टर चलाओ", "quick doctor"],
    ["sab theek karo", "fix all safe"],
    ["whisper model download karo", "download whisper model"],
    ["ollama band karo", "stop ollama"],
    ["update git", "update git"],
    ["what is installed", "what is installed"],
  ])("canonical command: %s → %s", (text, want) => {
    expect(canonicalCommand(text)).toBe(want);
  });
});

describe("the autonomy dial gates every runtime action", () => {
  it("Ask every time asks, Full runs, Stop everything refuses", () => {
    const req = parseRuntimeRequest("GPU free karo")!;
    autonomy.update({ approvalLevel: "strict" });
    expect(runtimeDecision(req)).toBe("approve");
    autonomy.update({ approvalLevel: "balanced" });
    expect(runtimeDecision(req)).toBe("approve");
    autonomy.update({ approvalLevel: "full" });
    expect(runtimeDecision(req)).toBe("run");
    autonomy.update({ halted: true });
    expect(runtimeDecision(req)).toBe("block");
  });

  it("a service start under Stop everything is refused; a stop may still run", () => {
    autonomy.update({ halted: true });
    expect(serviceDecision("start")).toBe("block");
    expect(serviceDecision("stop")).toBe("block");
    const brain = read("src/lib/friday/brain-engine.ts");
    // The brain passes allowWhileHalted only for a release (a service stop, an unload, an engine stop) ...
    expect(brain).toContain(
      'runtimeReq ? runtimeFreesOnly(runtimeReq) : serviceReq!.op === "stop"',
    );
    // ... and even then the dial decides: only Full runs it without the approval card.
    expect(brain).toMatch(
      /decision === "block"\s*\?\s*autonomy\.getSnapshot\(\)\.approvalLevel === "full"\s*\?\s*"run"\s*:\s*"approve"/,
    );
  });

  it("only releases run while halted: unload and engine stop, never a load, start or compute change", () => {
    expect(runtimeFreesOnly(parseRuntimeRequest("qwen unload karo")!)).toBe(true);
    expect(runtimeFreesOnly(parseRuntimeRequest("llama.cpp band karo")!)).toBe(true);
    expect(runtimeFreesOnly(parseRuntimeRequest("start llama server")!)).toBe(false);
    expect(runtimeFreesOnly(parseRuntimeRequest("restart ollama")!)).toBe(false);
    expect(runtimeFreesOnly(parseRuntimeRequest("load qwen3:8b")!)).toBe(false);
    expect(runtimeFreesOnly(parseRuntimeRequest("GPU use karo")!)).toBe(false);
    // Free memory goes through the governor, which refuses on its own while halted.
    expect(runtimeFreesOnly(parseRuntimeRequest("GPU free karo")!)).toBe(false);
  });
});

describe("acting through the bridge, and saying what really happened", () => {
  const status = {
    runners: {
      runners: [
        {
          id: "ollama",
          name: "Ollama",
          resident: [{ id: "qwen3:8b", state: "ready", sizeMb: 5200, lastUsedAt: 1 }],
        },
      ],
    },
  };

  it("unload finds the resident row and calls its runner's unload", async () => {
    const governorEvict = vi.fn(async (id: string) => ({ ok: true, id, freedMb: 5200 }));
    setRuntimeBridgeForTests({ governorStatus: async () => status, governorEvict });
    const text = await runRuntimeRequest({ kind: "unload", model: "qwen" });
    expect(governorEvict).toHaveBeenCalledWith("qwen3:8b", "ollama");
    expect(text).toMatch(/Unloaded qwen3:8b, about 5\.1 GB freed/);
  });

  it("an in-use model is never pulled out", async () => {
    setRuntimeBridgeForTests({
      governorStatus: async () => status,
      governorEvict: async (id: string) => ({ ok: false, id, freedMb: 0, reason: "in-use" }),
    });
    expect(await runRuntimeRequest({ kind: "unload", model: "qwen3:8b" })).toMatch(
      /answering right now/,
    );
  });

  it("free GPU reports what was freed, and that pinned models stay", async () => {
    const governorRelieve = vi.fn(async () => ({
      ok: true,
      freed: [{ id: "qwen3:8b", freedMb: 5200 }],
      freedMb: 5200,
      reason: null,
    }));
    setRuntimeBridgeForTests({ governorRelieve });
    const text = await runRuntimeRequest({ kind: "relieve", gpuOnly: true });
    expect(governorRelieve).toHaveBeenCalledWith({ gpuOnly: true });
    expect(text).toMatch(/Freed qwen3:8b/);
    expect(text).toMatch(/pinned ones stay/);
  });

  it("free GPU with only pinned or busy models frees nothing and says so; halted says so", async () => {
    setRuntimeBridgeForTests({
      governorRelieve: async () => ({
        ok: false,
        freed: [],
        freedMb: 0,
        reason: "nothing-to-free",
      }),
    });
    expect(await runRuntimeRequest({ kind: "relieve", gpuOnly: true })).toMatch(/pinned/);
    setRuntimeBridgeForTests({
      governorRelieve: async () => ({ ok: false, freed: [], freedMb: 0, reason: "halted" }),
    });
    expect(await runRuntimeRequest({ kind: "relieve", gpuOnly: false })).toMatch(/Stop everything/);
  });

  it("'llama.cpp band karo' reaches the model engine stop, not a tool service", async () => {
    const stopModelEngine = vi.fn(async (id: string) => ({ ok: true, id }));
    const startModelEngine = vi.fn(async (id: string) => ({ ok: true, id }));
    setRuntimeBridgeForTests({ stopModelEngine, startModelEngine });
    const text = await runRuntimeRequest(parseRuntimeRequest("llama.cpp band karo")!);
    expect(stopModelEngine).toHaveBeenCalledWith("llamacpp");
    expect(startModelEngine).not.toHaveBeenCalled();
    expect(text).toBe("llama.cpp stopped.");
  });

  it("'GPU use karo' sets Compute to GPU and reads the GPU manager back", async () => {
    const gpuSetMode = vi.fn(async () => ({ ok: true, mode: { compute: "gpu" } }));
    setRuntimeBridgeForTests({ gpuSetMode });
    const text = await runRuntimeRequest({ kind: "compute", compute: "gpu" });
    expect(gpuSetMode).toHaveBeenCalledWith({ compute: "gpu" });
    expect(text).toMatch(/Compute is set to GPU/);
  });

  it("without the desktop it says so instead of guessing", async () => {
    setRuntimeBridgeForTests({});
    expect(await runRuntimeRequest({ kind: "relieve", gpuOnly: false })).toMatch(/desktop app/);
  });
});

describe("main process: the new handlers keep Stop everything", () => {
  const main = read("electron/main.cjs");
  it("governor:relieve checks halted before freeing anything", () => {
    const body = main.slice(
      main.indexOf('ipcMain.handle("governor:relieve"'),
      main.indexOf('ipcMain.handle("governor:relieve"') + 600,
    );
    expect(body).toMatch(/governor\.status\(\)\.halted/);
  });
  it("tools:service and models:engine-start refuse a start while halted; stop stays allowed", () => {
    const service = main.slice(
      main.indexOf('ipcMain.handle("tools:service",'),
      main.indexOf('ipcMain.handle("tools:service-idle"'),
    );
    expect(service).toMatch(/op !== "stop" && governor\?\.status\?\.\(\)\.halted/);
    const engine = main.slice(
      main.indexOf('ipcMain.handle("models:engine-start"'),
      main.indexOf('ipcMain.handle("models:engine-start"') + 400,
    );
    expect(engine).toMatch(/governor\?\.status\?\.\(\)\.halted/);
  });
  it("the preload exposes both runtime calls", () => {
    const preload = read("electron/preload.cjs");
    expect(preload).toContain('ipcRenderer.invoke("governor:evict", id, runner)');
    expect(preload).toContain('ipcRenderer.invoke("governor:relieve", options)');
  });
});
