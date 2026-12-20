/**
 * One owner for load and unload: what the engines really hold is booked with the governor (`reconcile`), the owner's
 * Unload and the "free GPU memory" command go through the same evictor (`evict`, `relieve`), every engine can be
 * evicted (Ollama, FRIDAY Core, LM Studio, the embedder), and the owner's idle switches decide a chat model's idle time
 * in the one residency policy. Fake clock, fake engines; no Electron, no network.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

const require_ = createRequire(import.meta.url);
const gov = require_("../../electron/resource-governor.cjs");
const residencyApi = require_("../../electron/model-residency.cjs");
const GB = 1024 ** 3;

const spec = (id: string, gb: number, over: Record<string, unknown> = {}) => ({
  id,
  role: "chat",
  weightBytes: gb * GB,
  kvFixedBytes: 0,
  kvBytesPerToken: 0,
  ctx: 0,
  placement: { kind: "gpu" },
  pinned: false,
  ...over,
});

/** A 16 GB laptop with a 6 GB card (the owner's RTX 2060 class). */
function rig(over: Record<string, unknown> = {}) {
  const clock = { t: 1_000_000 };
  const actions = { evictModel: vi.fn(async (_spec: unknown) => ({ ok: true })) };
  const g = gov.createResourceGovernor({
    now: () => clock.t,
    readMemory: () => ({ freeMb: 9_000, totalMb: 16_384 }),
    readVram: () => null,
    getFacts: () => ({ ramGb: 16, vramGb: 6 }),
    getPower: () => ({ onBattery: false, saver: false, speedLimit: 100 }),
    actions,
    notify: vi.fn(),
    ...over,
  });
  return { g, clock, actions };
}

describe("reconcile books what the engines hold", () => {
  it("a Core model loaded outside a lease is booked, so a voice load evicts it instead of landing on a full card", async () => {
    const { g, actions } = rig();
    const r = g.reconcile(
      [{ spec: spec("friday-core", 5, { engine: "llamacpp" }), priority: "chat" }],
      {
        engines: ["llamacpp"],
      },
    );
    expect(r.added).toEqual(["friday-core"]);
    const status = g.status();
    expect(status.resident.map((x: any) => x.id)).toEqual(["friday-core"]);
    expect(status.resident[0]).toMatchObject({
      engine: "llamacpp",
      placement: "gpu",
      vramMb: 5120,
    });
    const voice = await g.acquire({
      owner: "speech",
      kind: "speech",
      priority: "voice",
      fixed: true,
      spec: spec("speech-worker", 1.6, { role: "speech" }),
      options: [{ vramMb: 1640, hint: null }],
    });
    expect(voice.state).toBe("granted");
    expect(actions.evictModel).toHaveBeenCalledTimes(1);
    expect(actions.evictModel.mock.calls[0]?.[0]).toMatchObject({
      id: "friday-core",
      engine: "llamacpp",
    });
  });

  it("the conversation model on screen still yields to a voice load (it is kept from idling, never pinned)", async () => {
    const residency = residencyApi.createResidency({ getFacts: () => ({ ramGb: 16, vramGb: 6 }) });
    residency.setForeground(() => true);
    residency.setIdlePolicy({ activeChat: ["friday-core"] });
    const { g, actions } = rig(residency.governorOptions());
    g.reconcile([{ spec: spec("friday-core", 5, { engine: "llamacpp" }), priority: "chat" }], {
      engines: ["llamacpp"],
    });
    const voice = await g.acquire({
      owner: "speech",
      kind: "speech",
      priority: "voice",
      fixed: true,
      spec: spec("speech-worker", 1.6, { role: "speech" }),
      options: [{ vramMb: 1640, hint: null }],
    });
    expect(voice.state).toBe("granted");
    expect(actions.evictModel).toHaveBeenCalledWith(expect.objectContaining({ id: "friday-core" }));
  });

  it("a booked model the engine no longer reports is dropped; one of an engine that did not answer stays", () => {
    const { g } = rig();
    g.reconcile(
      [
        { spec: spec("qwen3:4b", 3, { engine: "ollama" }), priority: "chat" },
        { spec: spec("lm-model", 2, { engine: "lmstudio" }), priority: "chat" },
      ],
      { engines: ["ollama", "lmstudio"] },
    );
    const r = g.reconcile([], { engines: ["ollama"] });
    expect(r.dropped).toEqual(["qwen3:4b"]);
    expect(g.status().resident.map((x: any) => x.id)).toEqual(["lm-model"]);
  });

  it("a reading is not a use: a booked model keeps its idle clock", () => {
    const { g, clock } = rig();
    g.reconcile([{ spec: spec("qwen3:4b", 3, { engine: "ollama" }), priority: "chat" }], {
      engines: ["ollama"],
    });
    const first = g.status().resident[0].lastUsed;
    clock.t += 60_000;
    g.reconcile([{ spec: spec("qwen3:4b", 3, { engine: "ollama" }), priority: "chat" }], {
      engines: ["ollama"],
    });
    expect(g.status().resident[0].lastUsed).toBe(first);
  });
});

describe("evict and relieve", () => {
  it("evict unloads through the same evictor and frees the booking", async () => {
    const { g, actions } = rig();
    g.reconcile([{ spec: spec("friday-core", 4, { engine: "llamacpp" }), priority: "chat" }], {
      engines: [],
    });
    const r = await g.evict("friday-core");
    expect(r).toMatchObject({ ok: true, id: "friday-core", freedMb: 4096 });
    expect(actions.evictModel).toHaveBeenCalledWith(expect.objectContaining({ id: "friday-core" }));
    expect(g.status().resident).toEqual([]);
  });

  it("an engine that refuses keeps the booking and the reason reaches the caller", async () => {
    const { g } = rig({
      actions: { evictModel: async () => ({ ok: false, error: "owner-started" }) },
    });
    g.reconcile([{ spec: spec("lm-model", 2, { engine: "lmstudio" }), priority: "chat" }], {
      engines: [],
    });
    const r = await g.evict("lm-model");
    expect(r).toMatchObject({ ok: false, reason: "engine-refused", error: "owner-started" });
    expect(g.status().resident.map((x: any) => x.id)).toEqual(["lm-model"]);
  });

  it("a model nothing booked answers not-resident; one a turn holds is refused as in use", async () => {
    const { g } = rig();
    expect(await g.evict("nope")).toMatchObject({ ok: false, reason: "not-resident" });
    const held = await g.acquire({
      owner: "chat:busy",
      kind: "llm",
      priority: "chat",
      fixed: true,
      spec: spec("busy", 2),
      options: [{ vramMb: 2048, hint: null }],
      resident: true,
    });
    expect(held.state).toBe("granted");
    expect(await g.evict("busy")).toMatchObject({ ok: false, reason: "in-use" });
  });

  it("relieve frees the lowest-priority, oldest unpinned resident and refuses while everything is stopped", async () => {
    const { g, clock, actions } = rig();
    g.reconcile([{ spec: spec("chat-a", 2, { engine: "ollama" }), priority: "chat" }], {
      engines: [],
    });
    clock.t += 1000;
    g.reconcile(
      [{ spec: spec("embed", 0.5, { engine: "ollama", role: "embed" }), priority: "background" }],
      {
        engines: [],
      },
    );
    const r = await g.relieve();
    expect(r).toMatchObject({ ok: true, id: "embed" });
    expect(actions.evictModel).toHaveBeenCalledTimes(1);
    await g.haltAll?.("test");
    expect(await g.relieve()).toMatchObject({ ok: false, reason: "halted" });
  });
});

describe("the evictor reaches every engine", () => {
  it("a llama.cpp chat spec stops Core when no engine unload is given", async () => {
    const stopCore = vi.fn(async () => true);
    const evict = residencyApi.createEvictor({
      ollamaUnload: vi.fn(),
      releaseSpeech: vi.fn(),
      stopCore,
    });
    expect(await evict({ role: "chat", engine: "llamacpp", id: "some-gguf" })).toEqual({
      ok: true,
    });
    expect(stopCore).toHaveBeenCalledTimes(1);
  });

  it("Core's own id stops Core; another engine goes to unloadEngineModel", async () => {
    const stopCore = vi.fn(async () => true);
    const unloadEngineModel = vi.fn(async () => ({ ok: true }));
    const evict = residencyApi.createEvictor({ stopCore, unloadEngineModel });
    expect(await evict({ role: "chat", engine: "llamacpp", id: "friday-core" })).toEqual({
      ok: true,
    });
    expect(await evict({ role: "chat", engine: "lmstudio", id: "m" })).toEqual({ ok: true });
    expect(unloadEngineModel).toHaveBeenCalledWith("lmstudio", "m");
  });

  it("the engine unload stops only an engine FRIDAY started, after the runner manager could not unload the model", async () => {
    const stopEngine = vi.fn(async () => ({ ok: true }));
    const unloadModel = vi.fn(async () => ({ ok: false, unsupported: true }));
    const managed = residencyApi.createEngineUnload({
      unloadModel,
      isManaged: () => true,
      stopEngine,
    });
    expect(await managed("lmstudio", "m")).toMatchObject({ ok: true, stopped: true });
    const owners = residencyApi.createEngineUnload({
      unloadModel,
      isManaged: () => false,
      stopEngine,
    });
    stopEngine.mockClear();
    expect((await owners("lmstudio", "m")).ok).toBe(false);
    expect(stopEngine).not.toHaveBeenCalled();
    const ollama = residencyApi.createEngineUnload({
      unloadModel: async () => ({ ok: true }),
      isManaged: () => true,
      stopEngine,
    });
    expect(await ollama("ollama", "qwen3:4b")).toEqual({ ok: true });
    expect(stopEngine).not.toHaveBeenCalled();
  });
});

describe("measured residents", () => {
  it("builds rows from Ollama /api/ps and the runner manager, with the measured VRAM share as placement", () => {
    const residency = residencyApi.createResidency({ getFacts: () => ({ ramGb: 16, vramGb: 6 }) });
    const out = residencyApi.measuredResidents({
      ollama: { ok: true, models: [{ id: "qwen3:4b", sizeGb: 4, vramGb: 2 }] },
      runners: {
        runners: [
          { id: "ollama", resident: [{ id: "qwen3:4b", state: "ready" }] },
          {
            id: "lmstudio",
            running: true,
            lastProbeAt: 1_000,
            resident: [{ id: "lm-model", state: "ready", sizeMb: 2048 }],
          },
          {
            id: "friday-core",
            running: true,
            lastProbeAt: 1_000,
            resident: [{ id: "friday-core", sizeMb: null }],
          },
        ],
      },
      plannedRows: [],
      residency,
      now: 5_000,
    });
    expect(out.engines.sort()).toEqual(["llamacpp", "lmstudio", "ollama"]);
    const byId = Object.fromEntries(out.rows.map((r: any) => [r.spec.id, r.spec]));
    expect(Object.keys(byId).sort()).toEqual(["friday-core", "lm-model", "qwen3:4b"]);
    expect(byId["qwen3:4b"]).toMatchObject({
      engine: "ollama",
      placement: { kind: "hybrid", gpuShare: 0.5 },
    });
    expect(byId["qwen3:4b"].weightBytes).toBe(4 * GB);
    expect(byId["friday-core"].engine).toBe("llamacpp");
  });

  it("a runner the manager has not probed lately did not answer, so its bookings stay", () => {
    const out = residencyApi.measuredResidents({
      runners: {
        runners: [
          {
            id: "lmstudio",
            running: true,
            lastProbeAt: 1_000,
            resident: [{ id: "lm-model", state: "ready" }],
          },
          { id: "jan", running: true, lastProbeAt: null, resident: [] },
          {
            id: "koboldcpp",
            running: true,
            lastProbeAt: 1_000,
            reportsLoaded: false,
            resident: [],
          },
        ],
      },
      now: 1_000 + 61_000,
    });
    expect(out).toEqual({ rows: [], engines: [] });
  });

  it("a fresh runner that is not running holds nothing; Core and a stale llama-server share the engine", () => {
    const out = residencyApi.measuredResidents({
      runners: {
        runners: [
          {
            id: "lmstudio",
            running: false,
            lastProbeAt: 1_000,
            resident: [{ id: "lm-old", state: "ready" }],
          },
          {
            id: "friday-core",
            running: true,
            lastProbeAt: 1_000,
            resident: [{ id: "friday-core" }],
          },
          { id: "llamacpp", running: true, lastProbeAt: null, resident: [] },
        ],
      },
      now: 2_000,
    });
    expect(out.engines).toEqual(["lmstudio"]);
    expect(out.rows.map((r: any) => r.spec.id)).toEqual(["friday-core"]);
  });

  it("an Ollama that did not answer is not an engine that answered", () => {
    const out = residencyApi.measuredResidents({ ollama: { ok: false, models: [] } });
    expect(out).toEqual({ rows: [], engines: [] });
  });
});

describe("the owner's idle switches in the one residency policy", () => {
  const chat = { id: "qwen3:4b", role: "chat", engine: "ollama" };
  const make = () => residencyApi.createResidency({ getFacts: () => ({ ramGb: 16, vramGb: 6 }) });

  it("unload idle off never idle-unloads a chat model; memory pressure still may", () => {
    const r = make();
    r.setIdlePolicy({ unloadIdle: false });
    expect(r.ttlMsFor(chat)).toBe(Infinity);
    expect(Number.isFinite(r.ttlMsFor(chat, { level: "high" }))).toBe(true);
  });

  it("keep loaded off unloads after the owner's own idle minutes, exactly", () => {
    const r = make();
    r.setIdlePolicy({ keepWarm: false, idleMs: 10 * 60_000 });
    expect(r.ttlMsFor(chat)).toBe(600_000);
  });

  it("both on (the default) keeps the tier's chat class time", () => {
    const r = make();
    const before = r.ttlMsFor(chat);
    r.setIdlePolicy({ unloadIdle: true, keepWarm: true });
    expect(r.ttlMsFor(chat)).toBe(before);
    expect(Number.isFinite(before) && before > 0).toBe(true);
  });

  it("the conversation model never idles out while the window is on screen, and is never pinned", () => {
    const r = make();
    let visible = true;
    r.setForeground(() => visible);
    r.setIdlePolicy({ keepWarm: false, idleMs: 600_000, activeChat: ["qwen2.5-32b", "qwen3:4b"] });
    expect(r.ttlMsFor(chat)).toBe(Infinity);
    expect(r.ttlMsFor({ ...chat, id: "other:1b" })).toBe(600_000);
    // Not pinned: a voice load (higher priority) may still evict it, and memory pressure still frees it.
    expect(r.isPinned(chat)).toBe(false);
    expect(Number.isFinite(r.ttlMsFor(chat, { level: "critical" }))).toBe(true);
    visible = false;
    expect(r.ttlMsFor(chat)).toBe(600_000);
  });
});

describe("main wiring", () => {
  const main = readFileSync(new URL("../../electron/main.cjs", import.meta.url), "utf8");

  it("the evictor gets the engine unload and the embedder unload", () => {
    const at = main.indexOf("evictModel: modelResidency.createEvictor({");
    const block = main.slice(at, at + 1500);
    expect(block).toContain("unloadEngineModel: modelResidency.createEngineUnload({");
    expect(block).toContain("unloadEmbed:");
  });

  it("every local engine's lease books a resident, and the tick reconciles what the engines hold", () => {
    expect(main).not.toContain("resident: Boolean(ollamaTag)");
    expect(main).toMatch(/\.then\(\(\) => reconcileResidents\(\)\)/);
    expect(main).toContain("governor.reconcile(measured.rows, { engines: measured.engines })");
  });

  it("the Models page Load and Unload go through the governor", () => {
    expect(main).toContain(
      'ipcMain.handle("models:unload", (_e, model) => unloadModelGoverned(model));',
    );
    expect(main).toContain(
      'ipcMain.handle("models:run-probe", (_e, model, prompt) => probeModelGoverned(model, prompt));',
    );
    const unload = main.slice(main.indexOf("async function unloadModelGoverned"));
    expect(unload.slice(0, 1200)).toContain("governor.evict(id");
    const probe = main.slice(main.indexOf("async function probeModelGoverned"));
    expect(probe.slice(0, 1800)).toContain("loadLeases.acquire(");
    expect(probe.slice(0, 1800)).toContain('loadLeases.runLoad("chat"');
  });

  it("the owner's idle switches reach the residency policy and Core's sleep follows it", () => {
    expect(main).toContain('ipcMain.handle("models:set-idle-policy"');
    expect(main).toContain("residency.setForeground(() => visibility.isActive())");
    expect(main).toContain('require("./llama-runtime.cjs").setSleepIdleSource(');
  });
});
