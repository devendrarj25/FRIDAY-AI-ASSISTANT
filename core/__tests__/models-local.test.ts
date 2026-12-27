/**
 * What the Local tab decides, as pure rules: which installed models the list shows (the speech stack stays in the Voice
 * tab), what each row's primary button and More menu offer and the reason when one cannot run, the engine chips and
 * launcher buttons per state, the loaded-model rows and bars of Live Runtime, and the catalogue pools. Nothing here
 * touches a window, an engine or a firewall.
 */
import { describe, expect, it } from "vitest";
import { modelCatalog } from "../../src/lib/friday/model-catalog";
import {
  catalogPool,
  deviceOf,
  engineChips,
  inventoryPhase,
  installedCounts,
  installedKindOf,
  installedModels,
  installedStateChips,
  loadedRows,
  memoryBars,
  NEEDS_DESKTOP,
  NO_LOAD_COMMAND,
  planCatalogMenu,
  planCatalogPrimary,
  planInstalledMenu,
  planInstalledPrimary,
  runnerActionsFor,
  withInstallScan,
  systemFacts,
  testResultLine,
  unloadsInLine,
  type InstalledPlanInput,
  type RunnerLive,
} from "../../src/lib/friday/models-local";

const locals = modelCatalog.filter((m) => m.kind === "local");
const chat = locals.find(
  (m) =>
    m.category !== "Embedding" &&
    m.category !== "Image" &&
    m.category !== "Speech to Text" &&
    m.category !== "Text to Speech",
)!;
const embedding = locals.find((m) => m.category === "Embedding");
const none = new Set<string>();

const plan = (over: Partial<InstalledPlanInput> = {}): InstalledPlanInput => ({
  spec: chat,
  status: "Installed",
  downloading: false,
  loaded: false,
  keptLoaded: false,
  keepSupported: true,
  bridge: "desktop",
  hasTag: true,
  canProbe: true,
  chat: { usable: true, reason: "", inUse: false, known: true },
  runnerStopped: false,
  hidden: false,
  voiceStack: false,
  ...over,
});

describe("installed list", () => {
  it("lists only what is installed, in catalogue order, and never the speech stack", () => {
    const ids = locals.slice(0, 3).map((m) => m.id);
    const installed = Object.fromEntries(ids.map((id) => [id, "1"]));
    const all = installedModels(modelCatalog, {
      installed,
      voiceIds: none,
      kind: "all",
      query: "",
    });
    expect(all.map((m) => m.id)).toEqual(ids);
    const voiceOnly = installedModels(modelCatalog, {
      installed,
      voiceIds: new Set([ids[0]!]),
      kind: "all",
      query: "",
    });
    expect(voiceOnly.map((m) => m.id)).not.toContain(ids[0]);
  });

  it("narrows by kind and by search, and counts each kind", () => {
    const installed = Object.fromEntries(locals.map((m) => [m.id, "1"]));
    const counts = installedCounts(modelCatalog, installed, none);
    const speech = locals.filter((m) => installedKindOf(m.category) === "voice").length;
    expect(speech).toBeGreaterThan(0);
    // Speech models are the Voice tab's: none is counted or listed here, even one the speech stack list does not name.
    expect(counts.all).toBe(counts.chat + counts.embedding + counts.image);
    expect(counts.all).toBe(locals.length - speech);
    const listed = installedModels(modelCatalog, {
      installed,
      voiceIds: none,
      kind: "all",
      query: "",
    });
    expect(listed.some((m) => installedKindOf(m.category) === "voice")).toBe(false);
    const q = chat.name.slice(0, 6).toLowerCase();
    const found = installedModels(modelCatalog, {
      installed,
      voiceIds: none,
      kind: "chat",
      query: q,
    });
    expect(found.every((m) => installedKindOf(m.category) === "chat")).toBe(true);
    expect(found.length).toBeGreaterThan(0);
    if (embedding) {
      const emb = installedModels(modelCatalog, {
        installed,
        voiceIds: none,
        kind: "embedding",
        query: "",
      });
      expect(emb.map((m) => m.id)).toContain(embedding.id);
    }
  });

  it("sends speech categories to the Voice tab", () => {
    expect(installedKindOf("Speech to Text")).toBe("voice");
    expect(installedKindOf("Text to Speech")).toBe("voice");
    expect(installedKindOf("Reranking")).toBe("embedding");
    expect(installedKindOf("Image")).toBe("image");
  });
});

describe("row actions", () => {
  it("offers Update first, Load when not in memory, Use when loaded and the router lists it", () => {
    expect(planInstalledPrimary(plan({ status: "Update available" }))?.kind).toBe("update");
    expect(planInstalledPrimary(plan())?.kind).toBe("load");
    expect(planInstalledPrimary(plan({ loaded: true }))).toMatchObject({
      kind: "use",
      action: "use",
    });
  });

  it("says why a button cannot run instead of faking it", () => {
    expect(planInstalledPrimary(plan({ hasTag: false }))).toMatchObject({
      disabled: true,
      reason: NO_LOAD_COMMAND,
    });
    expect(planInstalledPrimary(plan({ canProbe: false }))).toMatchObject({
      disabled: true,
      reason: NEEDS_DESKTOP,
    });
    expect(planInstalledPrimary(plan({ runnerStopped: true }))?.disabled).toBe(true);
    expect(planInstalledPrimary(plan({ loaded: true, chat: null }))?.disabled).toBe(true);
    expect(
      planInstalledPrimary(
        plan({ loaded: true, chat: { usable: false, reason: "no", inUse: false, known: true } }),
      ),
    ).toMatchObject({ disabled: true, reason: "no" });
    expect(
      planInstalledPrimary(plan({ downloading: true, status: "Update available" }))?.disabled,
    ).toBe(true);
  });

  it("works in the preview, where the numbers are simulated", () => {
    expect(
      planInstalledPrimary(plan({ bridge: "simulated", hasTag: false, canProbe: false }))?.disabled,
    ).toBeUndefined();
  });

  it("has Test, Details, Load or Unload, Keep loaded, Benchmark, Official source, Hide and Delete in More", () => {
    const ids = planInstalledMenu(plan()).map((i) => i.id);
    expect(ids).toEqual([
      "test",
      "details",
      "load",
      "keep-loaded",
      "benchmark",
      "official-source",
      "hide",
      "delete",
    ]);
    expect(planInstalledMenu(plan({ loaded: true })).map((i) => i.id)).toContain("unload");
    expect(planInstalledMenu(plan({ keepSupported: false })).map((i) => i.id)).not.toContain(
      "keep-loaded",
    );
    const stopped = planInstalledMenu(plan({ runnerStopped: true })).map((i) => i.id);
    expect(stopped).not.toContain("load");
    const del = planInstalledMenu(plan({ voiceStack: true })).find((i) => i.id === "delete");
    expect(del?.disabled).toBe(true);
    expect(planInstalledMenu(plan({ hidden: true })).find((i) => i.id === "hide")?.label).toBe(
      "Show in pickers",
    );
  });

  it("gives catalogue rows Download, Update or Connect and a facts-only menu", () => {
    const local = locals[0]!;
    expect(
      planCatalogPrimary({
        spec: local,
        status: "Not installed",
        downloading: false,
        providerConnected: false,
        fit: "fits",
      })?.action,
    ).toBe("download");
    expect(
      planCatalogPrimary({
        spec: local,
        status: "Installed",
        downloading: false,
        providerConnected: false,
        fit: "fits",
      }),
    ).toBeNull();
    expect(
      planCatalogPrimary({
        spec: local,
        status: "Update available",
        downloading: false,
        providerConnected: false,
        fit: null,
      })?.action,
    ).toBe("update");
    const cloud = modelCatalog.find((m) => m.kind === "cloud")!;
    expect(
      planCatalogPrimary({
        spec: cloud,
        status: "Available",
        downloading: false,
        providerConnected: false,
        fit: null,
      })?.action,
    ).toBe("connect");
    expect(
      planCatalogPrimary({
        spec: cloud,
        status: "Connected",
        downloading: false,
        providerConnected: true,
        fit: null,
      }),
    ).toBeNull();
    expect(planCatalogMenu().map((i) => i.id)).toEqual(["details", "official-source"]);
  });
});

describe("row state chips", () => {
  const base = {
    state: {
      label: "Ready",
      detail: "",
      text: "Ready",
      tone: "accent",
      icon: "check",
      kind: "state",
      reason: "",
    },
    reasonLine: "",
    usable: true,
  } as never;
  it("says Not loaded or Runner stopped for an installed model, and leaves updates and failures alone", () => {
    expect(
      installedStateChips(base, { loaded: false, runnerStopped: false, engine: "Ollama" }).state
        .label,
    ).toBe("Not loaded");
    expect(
      installedStateChips(base, { loaded: false, runnerStopped: true, engine: "Ollama" }).state
        .label,
    ).toBe("Runner stopped");
    expect(
      installedStateChips(base, { loaded: true, runnerStopped: false, engine: "Ollama" }).state
        .label,
    ).toBe("Ready");
    const update = {
      ...(base as object),
      state: { ...(base as { state: object }).state, label: "Update available" },
    } as never;
    expect(
      installedStateChips(update, { loaded: false, runnerStopped: true, engine: "x" }).state.label,
    ).toBe("Update available");
  });
});

describe("engines", () => {
  const live = (state: RunnerLive["state"], canStart = true): RunnerLive => ({
    id: "ollama",
    name: "Ollama",
    running: state === "serving",
    canStart,
    servable: 0,
    models: 0,
    state,
    line: "",
  });
  it("draws one chip per launcher and says unknown before the first read", () => {
    const runners = [
      { id: "ollama", name: "Ollama" },
      { id: "lmstudio", name: "LM Studio" },
    ];
    expect(engineChips(runners, null).map((c) => c.label)).toEqual(["unknown", "unknown"]);
    const chips = engineChips(runners, { runners: [live("runner-stopped")] });
    expect(chips[0]).toMatchObject({ label: "stopped", canStart: true });
    expect(chips[1]!.label).toBe("unknown");
    expect(engineChips(runners, { runners: [live("serving")] })[0]!.canStart).toBe(false);
    expect(engineChips(runners, { runners: [live("runner-not-installed")] })[0]!.label).toBe(
      "not found",
    );
  });

  it("shows an engine the Install Manager did not find as not found with Install, never as stopped with Start", () => {
    const runners = [{ id: "ollama", name: "Ollama" }];
    const jan = { ...live("runner-stopped", false), installed: null };
    expect(engineChips(runners, { runners: [jan] })[0]).toMatchObject({
      label: "not running",
      tone: "muted",
      canStart: false,
    });
    const gone = withInstallScan(jan, "Not installed");
    expect(engineChips(runners, { runners: [gone] })[0]!.label).toBe("not found");
    expect(runnerActionsFor(gone, true)).toEqual(["install", "open", "check"]);
    // What the desktop saw itself stands, whatever the scan says.
    for (const seen of [live("serving"), { ...jan, installed: true }, live("runner-stopped")])
      expect(
        withInstallScan({ ...seen, running: seen.state === "serving" }, "Not installed").state,
      ).toBe(seen.state);
    expect(withInstallScan(jan, "Unknown")).toBe(jan);
  });

  it("shows the launcher buttons that make sense for the state", () => {
    // Nothing is known yet: only what is always true is offered, never Start and Stop side by side.
    expect(runnerActionsFor(null, true)).toEqual(["open", "check", "install"]);
    expect(runnerActionsFor(live("serving"), true)).toEqual(["open", "check", "stop", "uninstall"]);
    expect(runnerActionsFor(live("runner-stopped"), true)).toContain("start");
    expect(runnerActionsFor(live("runner-not-installed"), true)).toContain("install");
    // Start stands only where the desktop can really start it.
    for (const state of ["runner-stopped", "failed"] as const)
      expect(runnerActionsFor(live(state, false), true)).not.toContain("start");
    expect(runnerActionsFor(live("runner-not-installed"), false)).not.toContain("install");
  });
});

describe("live runtime", () => {
  it("reports where a model sits and when it unloads", () => {
    expect(deviceOf(4, 0)).toBe("GPU");
    expect(deviceOf(0, 3)).toBe("CPU");
    expect(deviceOf(4, 1)).toBe("GPU + CPU");
    expect(deviceOf(0, 0)).toBe("");
    expect(unloadsInLine(60_000, 300_000)).toBe("unloads in 4 min");
    expect(unloadsInLine(undefined, 300_000)).toBe("");
    expect(unloadsInLine(10, null)).toBe("");
  });

  it("lists loaded models and ones only the governor holds, with the kept flag", () => {
    const rows = loadedRows({
      runtimes: [
        { modelId: "a", state: "Running", vramGb: 4.7, ramGb: 0, tokensPerSec: 30 },
        { modelId: "b", state: "Stopped", vramGb: 1, ramGb: 0, tokensPerSec: 0 },
      ],
      resident: [
        { id: "a:tag", idleMs: 60_000, ttlMs: 300_000 },
        { id: "z:other", pinned: true },
      ],
      keptIds: ["a"],
      nameOf: (id) => `Name ${id}`,
      ctxOf: () => 8,
      matchResident: (id, resident) => (id === "a" ? (resident[0] ?? null) : null),
      isKnownResident: (r) => r.id === "a:tag",
    });
    expect(rows.map((r) => r.id)).toEqual(["a", "z:other"]);
    expect(rows[0]).toMatchObject({
      name: "Name a",
      size: "4.7 GB",
      device: "GPU",
      ctx: "ctx 8192",
      idle: "kept loaded",
      kept: true,
    });
    expect(rows[1]).toMatchObject({ kept: true, size: "" });
  });

  it("draws a bar only when the total is known", () => {
    const bars = memoryBars({
      vramUsedGb: 3,
      vramTotalGb: 12,
      gpu: "RTX",
      storageGb: 20,
      diskFreeGb: 200,
    });
    expect(bars.vram).toMatchObject({ percent: 25 });
    expect(bars.storage).toMatchObject({ percent: 10 });
    const unknown = memoryBars({
      vramUsedGb: 3,
      vramTotalGb: 0,
      gpu: "",
      storageGb: 0,
      diskFreeGb: 0,
    });
    expect(unknown).toEqual({ vram: null, storage: null });
  });
});

describe("system facts and catalogue pools", () => {
  it("reads unknown for what was not probed and lists nine facts", () => {
    const facts = systemFacts(
      {
        os: "Windows",
        cpu: "x",
        cores: 8,
        ramGb: 16,
        gpu: "GPU",
        vramGb: 8,
        cuda: null,
        diskFreeGb: 100,
        probedAt: null,
      },
      "auto",
    );
    expect(facts).toHaveLength(9);
    expect(Object.fromEntries(facts)).toMatchObject({
      CPU: "unknown",
      "System RAM": "unknown",
      Probed: "not yet",
      "Execution device": "auto",
    });
  });

  it("keeps cloud models out of the local pool and the speech stack out of both lists", () => {
    const voice = new Set([locals[0]!.id]);
    const local = catalogPool(modelCatalog, "local", voice);
    expect(local.every((m) => m.kind === "local")).toBe(true);
    expect(local.map((m) => m.id)).not.toContain(locals[0]!.id);
    expect(local.some((m) => installedKindOf(m.category) === "voice")).toBe(false);
    expect(catalogPool(modelCatalog, "cloud", voice).every((m) => m.kind === "cloud")).toBe(true);
  });

  it("tells loading, error and ready apart on the desktop and never spins in the preview", () => {
    expect(inventoryPhase({ bridge: "simulated", lastScanAt: null, log: [] }).phase).toBe(
      "preview",
    );
    expect(inventoryPhase({ bridge: "desktop", lastScanAt: null, log: [] }).phase).toBe("loading");
    expect(inventoryPhase({ bridge: "desktop", lastScanAt: 1, log: [] }).phase).toBe("ready");
    const failed = inventoryPhase({
      bridge: "desktop",
      lastScanAt: 1,
      log: [{ line: "provider scan failed - boom" }, { line: "scan complete" }],
    });
    expect(failed).toEqual({ phase: "error", error: "boom" });
  });

  it("words a test result", () => {
    expect(testResultLine({ ok: false, error: "timeout" })).toContain("timeout");
    expect(testResultLine({ ok: true, latencyMs: 1500, tokensPerSec: 22.34 })).toBe(
      "It answered the test prompt (1.5 s, 22.3 tok/s).",
    );
    expect(testResultLine({ ok: true })).toBe("It answered the test prompt.");
  });
});
