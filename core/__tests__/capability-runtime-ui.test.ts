/**
 * The UI data surface for the capability manager (src/lib/friday/capability-runtime.ts, the plugin run controls, the
 * model residency controls, the governor status rows and the route line): pure helpers, the shared store with a fake
 * bridge, the idle-release scale in the residency table, and the wiring of every control to a real channel.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  IDLE_PRESETS,
  idlePresetFor,
  isNotableRoute,
  lastUsedText,
  liveById,
  loadedNowLine,
  routeLineOf,
  runActions,
  runStateOf,
  toggleKeepLoaded,
} from "../../src/lib/friday/capability-runtime";
import { governorRows } from "../../src/lib/friday/pc-status";
import type { GovernorStatus } from "../../src/lib/friday/desktop";
import { modelsSource } from "./helpers/models-sources";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const res = require_("../../electron/model-residency.cjs");
const ttlFile = JSON.parse(read("config/capability-ttl.json"));
const tiersFile = JSON.parse(read("config/chat-tiers.json"));

const base = {
  ok: true,
  level: "ok",
  notice: null,
  memory: null,
  vram: null,
  lag: { p99Ms: 1, maxMs: 2, paused: false },
  power: { stress: "none", preferSmall: false },
  holds: [],
  leases: [],
  queued: [],
  jobs: {},
  actions: [],
} as unknown as GovernorStatus;

describe("run state of a plugin or MCP server", () => {
  it("maps host states to cold, starting, ready, idle, stopping and failed", () => {
    expect(runStateOf(null)).toBe("cold");
    expect(runStateOf({ state: "warming" })).toBe("starting");
    expect(runStateOf({ state: "ready" })).toBe("ready");
    expect(runStateOf({ state: "idle" })).toBe("idle");
    expect(runStateOf({ state: "stopping" })).toBe("stopping");
    expect(runStateOf({ state: "failed" })).toBe("failed");
    expect(runStateOf({ state: "cold" })).toBe("cold");
  });

  it("offers Start when cold or failed, Stop when something is live, neither while stopping", () => {
    expect(runActions("cold")).toEqual({ start: true, stop: false });
    expect(runActions("failed")).toEqual({ start: true, stop: true });
    expect(runActions("ready")).toEqual({ start: false, stop: true });
    expect(runActions("idle").stop).toBe(true);
    expect(runActions("stopping")).toEqual({ start: false, stop: false });
  });

  it("says when an item was last used without inventing a time", () => {
    expect(lastUsedText(null, 1000)).toBe("never used");
    expect(lastUsedText(1000, 11_000)).toBe("just now");
    expect(lastUsedText(0, 5)).toBe("never used");
    expect(lastUsedText(1, 1 + 5 * 60_000)).toBe("5 min ago");
    expect(lastUsedText(1, 1 + 3 * 3_600_000)).toBe("3 h ago");
  });

  it("indexes the live rows by id", () => {
    const status = {
      ...base,
      capabilities: { live: [{ id: "p1", kind: "plugin", state: "idle" }] },
    } as GovernorStatus;
    expect(liveById(status).get("p1")?.state).toBe("idle");
    expect(liveById(null).size).toBe(0);
  });
});

describe("status line", () => {
  it("counts what is loaded and says nothing loaded when it is empty", () => {
    expect(loadedNowLine(null)).toBe("not reported");
    expect(
      loadedNowLine({ ...base, resident: [], capabilities: { live: [] } } as GovernorStatus),
    ).toBe("nothing loaded");
    const busy = {
      ...base,
      resident: [{ id: "a" }, { id: "b" }],
      capabilities: {
        live: [
          { id: "p", kind: "plugin", state: "ready" },
          { id: "mcp:x", kind: "mcp", state: "idle" },
          { id: "q", kind: "plugin", state: "failed" },
        ],
      },
    } as unknown as GovernorStatus;
    expect(loadedNowLine(busy)).toBe("2 local models · 1 plugin · 1 MCP server");
  });

  it("adds Loaded now and Last route rows only when the main process reported them", () => {
    expect(governorRows(base).map((r) => r.label)).not.toContain("Loaded now");
    const rows = governorRows({
      ...base,
      resident: [{ id: "a" }],
      route: { strategy: "race", legs: [], reason: "Race: A answered first; B stopped." },
    } as unknown as GovernorStatus);
    expect(rows.find((r) => r.label === "Loaded now")?.value).toBe("1 local model");
    expect(rows.find((r) => r.label === "Last route")?.value).toContain("Race:");
  });
});

describe("route line and keep loaded", () => {
  it("shows a route line beside the answer only when two models ran or one stood in", () => {
    expect(isNotableRoute({ strategy: "fallback", reason: "A answered." })).toBe(false);
    expect(isNotableRoute({ strategy: "hedge", reason: "A was slow, so B answered." })).toBe(true);
    expect(isNotableRoute({ strategy: "race", reason: "" })).toBe(false);
    expect(routeLineOf(null)).toBe("");
  });

  it("toggles a model in and out of the keep-loaded list, capped at sixteen", () => {
    expect(toggleKeepLoaded(["a"], "b")).toEqual(["a", "b"]);
    expect(toggleKeepLoaded(["a", "b"], "a")).toEqual(["b"]);
    const full = Array.from({ length: 16 }, (_, i) => `m${i}`);
    expect(toggleKeepLoaded(full, "x")).toHaveLength(16);
  });

  it("names Short, Normal and Long idle presets, Normal being the table as shipped", () => {
    expect(IDLE_PRESETS.map((p) => p.label)).toEqual(["Short", "Normal", "Long"]);
    expect(idlePresetFor(10)?.id).toBe("normal");
    expect(idlePresetFor(7)).toBeNull();
  });
});

describe("idle release scale in the residency table", () => {
  const make = () =>
    res.createResidency({
      readTiers: () => tiersFile,
      readTtl: () => ttlFile,
      getFacts: () => ({ ramGb: 16, vramGb: 0 }),
      getPower: () => null,
      now: () => 0,
    });

  it("scales a finite idle time by minutes over ten, never a pinned model and never pressure zero", () => {
    const r = make();
    const spec = { id: "chat-model", role: "best" };
    const normal = r.ttlMsFor(spec);
    expect(normal).toBeGreaterThan(0);
    expect(r.setIdleMinutes(3)).toBe(3);
    expect(r.ttlMsFor(spec)).toBe(Math.round(normal * 0.3));
    r.setIdleMinutes(30);
    expect(r.ttlMsFor(spec)).toBe(Math.round(normal * 3));
    expect(r.ttlMsFor(spec, { level: "critical" })).toBe(0);
    r.setOwnerPins(["chat-model"]);
    expect(r.ttlMsFor(spec)).toBe(Infinity);
    expect(r.setIdleMinutes(9999)).toBe(60);
    expect(r.setIdleMinutes("nope")).toBe(10);
    expect(r.status().idleMinutes).toBe(10);
  });
});

describe("every control is wired to a real channel", () => {
  const preload = read("electron/preload.cjs");
  const main = read("electron/main.cjs");
  const budget = read("electron/ipc-budget-table.cjs");
  it("exposes each channel through the preload, the main process and the budget table", () => {
    for (const channel of [
      "models:idle-minutes",
      "models:set-idle-minutes",
      "models:keep-loaded",
      "models:set-keep-loaded",
      "capabilities:start",
      "capabilities:stop",
      "capabilities:set-enabled-many",
      "toolpacks:runs",
    ]) {
      expect(preload).toContain(`"${channel}"`);
      expect(main).toContain(`ipcMain.handle("${channel}"`);
      expect(budget).toContain(`"${channel}"`);
    }
  });

  it("never discards a click handler promise and keeps controls named", () => {
    for (const file of [
      "src/components/friday/CapabilityRunControls.tsx",
      "src/components/friday/ModelResidencyControls.tsx",
    ]) {
      const source = read(file);
      expect(source).not.toMatch(/onClick=\{\(\) => void\s/);
      expect(source).toContain("aria-");
    }
    expect(read("src/routes/plugins.tsx")).toContain("RunButtons");
    expect(modelsSource()).toContain("KeepLoadedButton");
    // How several models work together is picked in one place, on the Models page, each choice with what it does;
    // Settings only reads it.
    const routing = read("src/components/friday/models/RoutingModes.tsx");
    expect(routing).toContain("setMultiStrategy(");
    expect(routing).toContain("STRATEGY_CAPABILITIES[registry.strategy]");
    expect(routing).toMatch(/\.description/);
    const settings = read("src/components/friday/settings/AISettings.tsx");
    expect(settings).toContain("ROUTE_STRATEGY_LABELS[registry.strategy]");
    expect(settings).not.toContain("setRouteStrategy(");
  });
});
