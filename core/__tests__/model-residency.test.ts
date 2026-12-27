/**
 * Model residency (electron/model-residency.cjs): one class and tier table decides how long a local model stays
 * loaded, what pins it, which spec every load site carries, how an unload reaches the right engine, and which engines
 * start at boot. Also the one keep_alive table (config/chat-tiers.json keepAliveByClass) the desktop and the kernel read.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const res = require_("../../electron/model-residency.cjs");
const models = require_("../../electron/models.cjs");
const tiersFile = JSON.parse(readFileSync(path.join(root, "config", "chat-tiers.json"), "utf8"));
const ttlFile = JSON.parse(readFileSync(path.join(root, "config", "capability-ttl.json"), "utf8"));
const GIB = 1024 ** 3;

function make(facts: Record<string, unknown> | null = { ramGb: 16, vramGb: 0 }, over = {}) {
  const clock = { t: 0 };
  const power = { onBattery: false };
  const r = res.createResidency({
    readTiers: () => tiersFile,
    readTtl: () => ttlFile,
    getFacts: () => facts,
    getPower: () => power,
    now: () => clock.t,
    ...over,
  });
  return { r, clock, power };
}

describe("tier and idle time by class", () => {
  it("reads the tier from the PC's total memory and card, and holds less for less time on a small PC", () => {
    const rows: Array<[Record<string, unknown>, string, number]> = [
      [{ ramGb: 8, vramGb: 0 }, "T0", 300_000],
      [{ ramGb: 16, vramGb: 4 }, "T1", 600_000],
      [{ ramGb: 16, vramGb: 8 }, "T2", 900_000],
      [{ ramGb: 64, vramGb: 24 }, "T3", 1_200_000],
    ];
    for (const [facts, tier, chatMs] of rows) {
      const { r } = make(facts);
      expect(r.tier()).toBe(tier);
      expect(r.ttlMsFor({ role: "best", id: "m" })).toBe(chatMs);
    }
  });

  it("gives each role its class: fast, chat, embedder, vision, speech, and the default for anything else", () => {
    const { r } = make();
    const ms = (role: string) => r.ttlMsFor({ role, id: "x" });
    expect(ms("fast")).toBe(600_000);
    expect(ms("chat")).toBe(600_000);
    expect(ms("embed")).toBe(120_000);
    expect(ms("vision")).toBe(180_000);
    expect(ms("speech")).toBe(600_000);
    expect(ms("mystery")).toBe(90_000);
  });

  it("halves on battery, is zero under memory pressure, and never ends for a pinned model", () => {
    const { r, power } = make();
    expect(r.ttlMsFor({ role: "best", id: "m" })).toBe(600_000);
    power.onBattery = true;
    expect(r.ttlMsFor({ role: "best", id: "m" })).toBe(300_000);
    expect(r.ttlMsFor({ role: "best", id: "m" }, { level: "high" })).toBe(0);
    r.setOwnerPins(["m"]);
    expect(r.ttlMsFor({ role: "best", id: "m" }, { level: "critical" })).toBe(Infinity);
  });

  it("falls back to T1 with no facts, and a tier can be set by the caller", () => {
    expect(make(null).r.tier()).toBe("T1");
    const { r } = make();
    r.setTier("T3");
    expect(r.tier()).toBe("T3");
    r.setTier("nope");
    expect(r.tier()).toBe("T1");
  });
});

describe("pins", () => {
  it("nothing is pinned by default", () => {
    const { r } = make();
    for (const role of ["fast", "best", "speech", "embed"]) {
      expect(r.isPinned({ role, id: "m" })).toBe(false);
    }
  });

  it("a live voice session pins the fast model and the speech worker, and only those", () => {
    const { r } = make();
    r.setVoiceSession(true);
    expect(r.isPinned({ role: "fast", id: "a" })).toBe(true);
    expect(r.isPinned({ role: "speech", id: "b" })).toBe(true);
    expect(r.isPinned({ role: "best", id: "c" })).toBe(false);
    expect(r.isPinned({ role: "embed", id: "d" })).toBe(false);
    r.setVoiceSession(false);
    expect(r.isPinned({ role: "fast", id: "a" })).toBe(false);
  });

  it("the chat model that speaks now is the one that is held, whatever its place in the plan", () => {
    const { r } = make({ ramGb: 32, vramGb: 24 });
    // A 24 GB card speaks with its best model; an older install speaks with what it has.
    r.setVoiceBrain("Big:27b");
    const big = { id: "big:27b", role: "best" };
    const light = { id: "light:2b", role: "fast" };
    expect(r.keepAliveFor(big)).not.toBe(-1);
    r.setVoiceSession(true);
    expect(r.isPinned(big)).toBe(true);
    expect(r.keepAliveFor(big)).toBe(-1);
    // The light model beside it holds no memory for a job it does not have.
    expect(r.isPinned(light)).toBe(false);
    expect(r.isPinned({ id: "ear", role: "speech", kind: "voice-engine" })).toBe(true);
    r.setVoiceSession(false);
    expect(r.keepAliveFor(big)).not.toBe(-1);
    // Nothing known: the light model of the plan is held, as before.
    r.setVoiceBrain(null);
    r.setVoiceSession(true);
    expect(r.isPinned(light)).toBe(true);
  });

  it("the owner's keep-loaded pins a model by tag, whatever its case or :latest", () => {
    const { r } = make();
    r.setOwnerPins(["Qwen3:8B:latest", "", null]);
    expect(r.isPinned({ role: "best", id: "qwen3:8b" })).toBe(true);
    expect(r.isPinned({ role: "best", id: "qwen3:4b" })).toBe(false);
    expect(r.keepAliveFor({ role: "best", id: "qwen3:8b" })).toBe(-1);
    r.setOwnerPins([]);
    expect(r.isPinned({ role: "best", id: "qwen3:8b" })).toBe(false);
  });
});

describe("voice engines follow the mode", () => {
  it("Chat and Manual never keep an ear loaded; Auto does, until the microphone is muted", () => {
    const { r } = make();
    for (const mode of ["chat", "manual", undefined, "nonsense"]) {
      r.setVoiceMode(mode as never);
      expect(r.voiceEnginesWanted()).toBe(false);
      expect(r.voiceEngineIdleMs("stt")).toBe(0);
      expect(r.voiceEngineIdleMs("wake")).toBe(0);
      expect(r.voiceSessionLive()).toBe(false);
    }
    r.setVoiceMode("auto");
    expect(r.voiceSessionLive()).toBe(true);
    // The live session holds the speech ear: it never idles out while the microphone is on (a wake after a quiet
    // spell paid a 7 s model load on the owner's PC), high pressure does not close it either (on a 6 GB card the
    // free video memory sits near the high line, and each close moved a 7 s load onto the next spoken turn), and
    // critical pressure still frees it. The wake engine is freed by high pressure, as before.
    expect(r.voiceEngineIdleMs("stt")).toBe(Infinity);
    expect(r.isPinned({ role: "stt", id: "voice-stt", kind: "voice-engine" })).toBe(true);
    expect(r.voiceEngineIdleMs("wake")).toBe(60_000);
    expect(r.voiceEngineIdleMs("stt", { level: "high" })).toBe(Infinity);
    expect(r.voiceEngineIdleMs("wake", { level: "high" })).toBe(0);
    expect(r.voiceEngineIdleMs("stt", { level: "critical" })).toBe(0);
    r.setMuted(true);
    expect(r.voiceEngineIdleMs("wake")).toBe(0);
    // Muted keeps the ear for its class time, so unmuting does not pay the load either.
    expect(r.voiceEngineIdleMs("stt")).toBe(600_000);
    expect(r.voiceEngineIdleMs("stt", { level: "high" })).toBe(0);
    r.setMuted(false);
    r.setVoiceMode("chat");
    expect(r.isPinned({ role: "fast", id: "a" })).toBe(false);
    expect(r.status()).toMatchObject({ voiceMode: "chat", muted: false });
  });

  it("the idle sweep closes the workers by those times and reports what it closed", async () => {
    const { r } = make();
    const releaseWake = vi.fn(async (ms: number) => ms === 0);
    const releaseSpeech = vi.fn(async (ms: number) => ms === 0);
    const engineSweep = vi.fn(async () => ["lmstudio"]);
    const sweep = res.createIdleSweep({ residency: r, releaseWake, releaseSpeech, engineSweep });
    expect(await sweep({ level: "ok" })).toEqual(["wake", "speech", "lmstudio"]);
    expect(engineSweep).toHaveBeenCalledWith({ engineTtlMs: 600_000 });
    r.setVoiceMode("auto");
    releaseWake.mockClear();
    releaseSpeech.mockClear();
    expect(await sweep({ level: "ok" })).toEqual(["lmstudio"]);
    expect(releaseWake).toHaveBeenCalledWith(60_000);
    // The live session holds the ear: the sweep never asks the speech worker to close for idle time, nor under high
    // pressure; critical pressure closes it.
    expect(releaseSpeech).not.toHaveBeenCalled();
    expect(await sweep({ level: "high" })).toEqual(["wake", "lmstudio"]);
    expect(releaseSpeech).not.toHaveBeenCalled();
    expect(await sweep({ level: "critical" })).toEqual(["wake", "speech", "lmstudio"]);
    expect(releaseSpeech).toHaveBeenLastCalledWith(0);
    releaseSpeech.mockClear();
    r.setMuted(true);
    expect(await sweep({ level: "ok" })).toEqual(["wake", "lmstudio"]);
    expect(releaseSpeech).toHaveBeenCalledWith(600_000);
    expect(await sweep({ level: "high" })).toEqual(["wake", "speech", "lmstudio"]);
    r.setMuted(false);
    expect(await res.createIdleSweep({ residency: r })()).toEqual([]);
  });

  it("the class unload binds the tier's idle times, the pin rule and the plan's rows", async () => {
    const { r } = make();
    r.setOwnerPins(["keep:8b"]);
    const clock = { t: 0 };
    const tracker = require_("../../electron/resource-governor.cjs").createIdleTracker({
      now: () => clock.t,
    });
    // Ollama stops listing a model once it is unloaded, so the fake does the same.
    const gone = new Set<string>();
    const unload = vi.fn(async (id: string) => {
      gone.add(id);
      return { ok: true };
    });
    const run = res.createClassUnload({
      residency: r,
      ollamaRunning: async () => ({
        ok: true,
        models: [
          { id: "old:8b", expiresAt: "1" },
          { id: "keep:8b", expiresAt: "2" },
          { id: "bge-small", expiresAt: "3" },
        ].filter((m) => !gone.has(m.id)),
      }),
      ollamaUnload: unload,
      tracker,
      getRows: () => [
        { role: "embed", id: "bge-small" },
        { role: "best", id: "old:8b" },
      ],
    });
    expect(await run({ busyOwners: [] })).toBe("pending");
    clock.t = 130_000; // past the embedder's 2 minutes, before a chat model's 10
    expect(await run({ busyOwners: [] })).toBe(true);
    expect(unload.mock.calls).toEqual([["bge-small"]]);
    clock.t = 700_000;
    unload.mockClear();
    expect(await run({ busyOwners: [] })).toBe(true);
    expect(unload.mock.calls).toEqual([["old:8b"]]);
  });
});

describe("one keep_alive table", () => {
  it("names its classes and every row is a valid keep_alive", () => {
    const table = tiersFile.ollamaSettings.keepAliveByClass;
    expect(Object.keys(table).sort()).toEqual([
      "background",
      "best",
      "embed",
      "fast",
      "other",
      "vision",
    ]);
    for (const v of Object.values(table))
      expect(String(v)).toMatch(/^(-?[0-9]+|[0-9]+(ms|s|m|h))$/);
  });

  it("a class ceiling is never shorter than FRIDAY's own idle time on the biggest PC, so the sweep decides", () => {
    const seconds = (v: string | number) => {
      if (typeof v === "number") return v;
      const m = /^([0-9]+)(ms|s|m|h)$/.exec(v)!;
      return Number(m[1]) * { ms: 0.001, s: 1, m: 60, h: 3600 }[m[2] as "s"];
    };
    const table = tiersFile.ollamaSettings.keepAliveByClass;
    const t3 = ttlFile.tierMultiplier.T3;
    expect(seconds(table.fast)).toBeGreaterThanOrEqual(ttlFile.ttlSeconds["model-fast"] * t3);
    expect(seconds(table.best)).toBeGreaterThanOrEqual(ttlFile.ttlSeconds["model-chat"] * t3);
  });

  it("the desktop sends the class row, a pinned model -1, and the environment still wins", () => {
    const tiers = tiersFile;
    expect(models.ollamaKeepAliveFor("m", { env: {}, tiers, cls: "fast" })).toBe("20m");
    expect(models.ollamaKeepAliveFor("m", { env: {}, tiers, cls: "embed" })).toBe("2m");
    expect(models.ollamaKeepAliveFor("m", { env: {}, tiers, cls: "background" })).toBe(0);
    expect(models.ollamaKeepAliveFor("m", { env: {}, tiers })).toBe("20m");
    expect(models.ollamaKeepAliveFor("m", { env: {}, tiers, pinned: ["m"], cls: "embed" })).toBe(
      -1,
    );
    expect(
      models.ollamaKeepAliveFor("m", {
        env: { FRIDAY_OLLAMA_KEEP_ALIVE: "7m" },
        tiers,
        cls: "fast",
      }),
    ).toBe("7m");
    // a plan record without the table keeps the older rule: evictable, at most five minutes
    expect(
      models.ollamaKeepAliveFor("m", {
        env: {},
        tiers: { ollamaSettings: { keep_alive: "30m" } },
        cls: "fast",
      }),
    ).toBe("5m");
  });

  it("the residency answers the same keep_alive the desktop sends", () => {
    const { r } = make();
    for (const [role, cls] of [
      ["fast", "fast"],
      ["best", "best"],
      ["chat", "best"],
      ["embed", "embed"],
      ["vision", "vision"],
      ["mystery", "other"],
    ] as const) {
      expect(res.keepAliveClassOf(role)).toBe(cls);
      expect(r.keepAliveFor({ role, id: "m" })).toBe(
        models.ollamaKeepAliveFor("m", { env: {}, tiers: tiersFile, cls }),
      );
    }
  });

  const python = spawnSync("python3", ["-c", "import sys; print(sys.version_info[:2] >= (3, 11))"]);
  it.skipIf(String(python.stdout).trim() !== "True")(
    "the kernel reads the same table: a model of each class gets the desktop's value",
    () => {
      const script = [
        "import json, os, sys",
        "os.environ.pop('FRIDAY_OLLAMA_KEEP_ALIVE', None)",
        `sys.path.insert(0, ${JSON.stringify(path.join(root, "kernel"))})`,
        "import router",
        "def m(options=None, mid='ollama:qwen3:8b'):",
        "    return router.Model(id=mid, label='x', provider='ollama', endpoint='http://127.0.0.1:11434', options=options or {})",
        "print(json.dumps({'best': router.ollama_keep_alive(m()), 'pinned': router.ollama_keep_alive(m({'pinned': True})), 'embed': router.embed_keep_alive()}))",
      ].join("\n");
      const out = spawnSync("python3", ["-I", "-c", script], { encoding: "utf8", cwd: root });
      // The kernel's own dependencies may be missing on a machine that only runs the desktop tests.
      if (out.status !== 0 && /ModuleNotFoundError|ImportError/.test(String(out.stderr))) return;
      expect(out.status, String(out.stderr)).toBe(0);
      const got = JSON.parse(out.stdout.trim().split("\n").pop()!);
      const t = tiersFile.ollamaSettings.keepAliveByClass;
      expect(got.pinned).toBe(-1);
      expect(got.embed).toBe(t.embed);
      expect(got.best).toBe(t.best);
    },
  );
});

describe("caps and margin by tier", () => {
  it("the chat cap and OLLAMA_MAX_LOADED_MODELS come from one table: the chat models plus the embedder", () => {
    for (const [facts, tier, chat] of [
      [{ ramGb: 8, vramGb: 0 }, "T0", 1],
      [{ ramGb: 16, vramGb: 4 }, "T1", 2],
      [{ ramGb: 16, vramGb: 8 }, "T2", 2],
      [{ ramGb: 64, vramGb: 24 }, "T3", 3],
    ] as const) {
      const { r } = make(facts as never);
      expect(r.tier()).toBe(tier);
      expect(r.maxChatModels()).toBe(chat);
      expect(r.ollamaMaxLoaded()).toBe(chat + 1);
      expect(r.capacityExtras().maxChatModels).toBe(chat);
    }
  });

  it("the margin is the tier's, in bytes, and grows with the PC", () => {
    const gb = (facts: Record<string, unknown>) => make(facts).r.marginBytes();
    expect(gb({ ramGb: 8, vramGb: 0 })).toEqual({ cpu: 1.5 * GIB, gpu: 0.5 * GIB });
    expect(gb({ ramGb: 64, vramGb: 24 })).toEqual({ cpu: 4 * GIB, gpu: 1 * GIB });
  });

  it("a plan record without the residency block gives no goals, and the governor options carry the three rules", () => {
    const { r } = make({ ramGb: 16, vramGb: 0 }, { readTiers: () => ({}) });
    expect(r.capacityExtras()).toEqual({});
    const options = r.governorOptions();
    expect(Object.keys(options).sort()).toEqual(["getResidency", "isPinned", "ttlMsFor"]);
  });
});

describe("the spec every load site carries", () => {
  const rows = [
    {
      role: "best",
      id: "Qwen3:8b",
      weightBytes: 5.2 * GIB,
      kvFixedBytes: 100,
      kvBytesPerToken: 90_000,
      ctx: 8192,
      placement: { kind: "gpu", totalLayers: 36 },
      estimated: false,
    },
    {
      role: "fast",
      id: "qwen3:4b",
      weightBytes: 2.5 * GIB,
      kvFixedBytes: 0,
      kvBytesPerToken: 50_000,
      ctx: 4096,
      placement: { kind: "cpu" },
      estimated: true,
    },
    {
      role: "embed",
      id: "bge-small",
      weightBytes: 0.4 * GIB,
      kvFixedBytes: 0,
      kvBytesPerToken: 0,
      ctx: 8192,
      placement: { kind: "cpu" },
    },
  ];

  it("a chat load takes its planned row (found by tag, KV and window included), not the bare fit", () => {
    const { r } = make();
    const spec = r.specForChat({
      tag: "qwen3:8b:latest",
      fit: { needGb: 6 },
      placement: { kind: "cpu" },
      rows,
    });
    expect(spec).toMatchObject({
      role: "best",
      id: "qwen3:8b:latest",
      weightBytes: 5.2 * GIB,
      kvBytesPerToken: 90_000,
      ctx: 8192,
      placement: { kind: "gpu", totalLayers: 36 },
      pinned: false,
    });
  });

  it("an estimated row yields to the router's fit for the weights, and a model with no row is a plain chat spec", () => {
    const { r } = make();
    expect(r.specForChat({ tag: "qwen3:4b", fit: { needGb: 2.9 }, rows }).weightBytes).toBe(
      2.9 * GIB,
    );
    expect(r.specForChat({ tag: "other:1b", fit: { needGb: 1 }, rows })).toMatchObject({
      role: "chat",
      weightBytes: 1 * GIB,
      kvBytesPerToken: 0,
    });
  });

  it("the voice session pins the fast row and the spec follows it", () => {
    const { r } = make();
    expect(r.specForChat({ tag: "qwen3:4b", rows }).pinned).toBe(false);
    r.setVoiceSession(true);
    expect(r.specForChat({ tag: "qwen3:4b", rows }).pinned).toBe(true);
    expect(r.specForSpeech({ needGb: 0.8 })).toMatchObject({
      role: "speech",
      pinned: true,
      weightBytes: Math.round(0.8 * GIB),
    });
    expect(r.specForChat({ tag: "qwen3:8b", rows }).pinned).toBe(false);
  });

  it("the recall embedder is an evictable resident, never pinned", () => {
    const { r } = make();
    r.setVoiceSession(true);
    r.setOwnerPins([]);
    expect(r.specForEmbed({ rows })).toMatchObject({
      role: "embed",
      id: "bge-small",
      pinned: false,
    });
    expect(r.specForEmbed({ rows: [] })).toBeNull();
  });

  it("normalises tags the way Ollama does", () => {
    expect(res.normalizeTag(" Qwen3:8B:LATEST ")).toBe("qwen3:8b");
    expect(res.findPlannedRow(rows, "QWEN3:4B:latest")?.id).toBe("qwen3:4b");
    expect(res.findPlannedRow(rows, "nope")).toBeNull();
    expect(res.findPlannedRow(null, "x")).toBeNull();
  });
});

describe("the evictor reaches the right engine", () => {
  it("routes by role and engine, and never throws", async () => {
    const calls: string[] = [];
    const evict = res.createEvictor({
      ollamaUnload: async (id: string) => (calls.push(`ollama:${id}`), { ok: true }),
      unloadEngineModel: async (e: string, id: string) => (calls.push(`${e}:${id}`), true),
      releaseSpeech: async () => (calls.push("speech"), true),
      unloadEmbed: async () => (calls.push("embed"), true),
      stopCore: async () => (calls.push("core"), true),
    });
    expect(await evict({ role: "best", id: "m" })).toEqual({ ok: true });
    await evict({ role: "chat", id: "m2", engine: "lmstudio" });
    await evict({ role: "speech", id: "s" });
    await evict({ role: "embed", id: "e" });
    await evict({ role: "core", id: "c" });
    expect(calls).toEqual(["ollama:m", "lmstudio:m2", "speech", "embed", "core"]);
    const bad = res.createEvictor({
      ollamaUnload: async () => {
        throw new Error("down");
      },
    });
    expect(await bad({ role: "best", id: "m" })).toMatchObject({ ok: false });
    expect(await res.createEvictor()({ role: "best", id: "m" })).toEqual({ ok: false });
  });
});

describe("engines start lazily and stop after their idle time", () => {
  it("boots only the main runner, Ollama where that one cannot start, and nothing on a T0 PC", () => {
    const engines = [
      { id: "ollama", canStart: true },
      { id: "llamacpp", canStart: true },
      { id: "lmstudio", canStart: true },
      { id: "jan", canStart: false },
    ];
    expect(res.bootEngines(engines, { autoStartEngines: true })).toEqual({
      boot: ["llamacpp"],
      lazy: ["ollama", "lmstudio"],
    });
    expect(res.bootEngines(engines.filter((e) => e.id !== "llamacpp"))).toEqual({
      boot: ["ollama"],
      lazy: ["lmstudio"],
    });
    expect(res.bootEngines(engines, { autoStartEngines: false })).toEqual({
      boot: [],
      lazy: ["ollama", "llamacpp", "lmstudio"],
    });
    expect(res.bootEngines(null)).toEqual({ boot: [], lazy: [] });
    expect(res.BOOT_ENGINE).toBe("llamacpp");
  });

  it("stops an engine FRIDAY started after its idle time, keeps one that is used or busy, never one it did not start", async () => {
    const clock = { t: 0 };
    const stop = vi.fn(async () => ({ ok: true }));
    const busy = new Set<string>();
    const life = res.createEngineLifecycle({
      now: () => clock.t,
      ttlMsOf: () => 60_000,
      stop,
      isBusy: (id: string) => busy.has(id),
    });
    life.noteStarted("lmstudio");
    life.noteStarted("llamacpp");
    life.touch("jan"); // the owner's own engine: never recorded
    expect(life.ids()).toEqual(["lmstudio", "llamacpp"]);
    clock.t = 59_000;
    life.touch("lmstudio");
    clock.t = 61_000;
    busy.add("lmstudio");
    expect(await life.sweep()).toEqual(["llamacpp"]);
    clock.t = 125_000;
    busy.clear();
    expect(await life.sweep()).toEqual(["lmstudio"]);
    expect(stop.mock.calls).toEqual([["llamacpp"], ["lmstudio"]]);
    expect(await life.sweep()).toEqual([]);
  });

  it("models.cjs routes a turn through ensureEngine: an unknown engine is an answer, not a throw", async () => {
    expect(await models.ensureEngine("not-an-engine")).toMatchObject({ ok: false });
    expect(typeof models.engineLifecycle.sweep).toBe("function");
  });
});

describe("the tier table agrees with the capability table", () => {
  it("every class a role maps to has an idle time, and the resident cap does not exceed the model group's", () => {
    for (const cls of Object.values(ttlFile.roleClasses["model-local"])) {
      expect(ttlFile.ttlSeconds).toHaveProperty(cls as string);
    }
    for (const tier of res.TIERS) {
      expect(tiersFile.ollamaSettings.residency.maxChatModels[tier]).toBeLessThanOrEqual(
        ttlFile.residentCaps[tier].model,
      );
    }
  });
});
