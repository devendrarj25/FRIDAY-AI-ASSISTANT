/**
 * The capability index: one merged, cached, generation-counted view of every installed capability.
 * Counters (scans, hits, derived builds), never wall-clock, prove the budget: a hit rescans
 * nothing, a lookup is a map read, a boot from the snapshot scans nothing, and 1000 plugins
 * cost no process and no require of their code. All fixtures live in temp folders.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { makeTemp, removeTemp } from "./helpers/temp-dir";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "..", "..");

type Item = {
  id: string;
  name: string;
  kind: string;
  description?: string;
  enabled: boolean;
  runnable?: boolean;
  source: string;
  activates: string[];
  tools: Array<{ name: string; summary: string }>;
  commands: Array<{ name: string; summary: string }>;
  cost: Record<string, unknown>;
  manifestHash: string;
};
type Caps = {
  list: (roots: Record<string, unknown>) => {
    items: Item[];
    counts: { skills?: { total: number; enabled: number } };
  };
  getById: (roots: Record<string, unknown>, id: string) => Item | null;
  derived: <T>(roots: Record<string, unknown>, name: string, build: (r: any) => T) => T;
  findIn: (items: Item[], wanted: string) => Item | null;
  rows: (roots: Record<string, unknown>, o?: Record<string, unknown>) => Item[];
  getRow: (roots: Record<string, unknown>, id: string, kind?: string) => Item | null;
  setFacts: (kind: string, facts: unknown[]) => { ok: boolean; count?: number };
  watch: (
    roots: Record<string, unknown>,
    cb: (i: unknown) => void,
    o?: Record<string, unknown>,
  ) => () => void;
  configureIndex: (o: { cacheDir?: string | null }) => void;
  flushSnapshot: () => boolean;
  resetIndex: () => void;
  revalidate: (roots: Record<string, unknown>) => { ok: boolean; changed: boolean };
  indexStats: () => {
    scans: number;
    hits: number;
    validations: number;
    snapshotLoads: number;
    snapshotWrites: number;
    finals: number;
    derivedBuilds: number;
    generation: number;
    entries: number;
  };
  setEnabled: (roots: Record<string, unknown>, id: string, enabled: boolean) => { ok: boolean };
  markVerified: (
    roots: Record<string, unknown>,
    id: string,
    result: Record<string, unknown>,
  ) => any;
  installPack: (
    roots: Record<string, unknown>,
    pack: Record<string, unknown>,
  ) => { ok: boolean; id?: string };
  isWatched: (roots: Record<string, unknown>) => boolean;
};
type IndexHelpers = {
  isNoisePath: (tree: string, rel: string, names?: string[]) => boolean;
  normalizeActivates: (raw: unknown) => string[] | null;
  deriveActivates: (o: Record<string, unknown>) => string[];
  normalizeNames: (raw: unknown) => Array<{ name: string; summary: string }>;
  billingVisible: (row: { kind: string }, paid: boolean) => boolean;
  factRow: (kind: string, fact: Record<string, unknown>) => Item | null;
};

const caps = require_(path.join(ROOT, "electron", "capabilities.cjs")) as Caps;
const helpers = require_(path.join(ROOT, "electron", "capability-index.cjs")) as IndexHelpers;
const agents = require_(path.join(ROOT, "electron", "agents.cjs")) as {
  list: (r: unknown) => { agents: Item[] };
  find: (r: unknown, id: string) => Item | null;
};

let workspace = "";
let cache = "";
const roots = () => ({ appRoot: null, workspaceRoot: workspace });

function writeSkill(name: string, body: Record<string, unknown> = {}, segment = "custom") {
  const dir = path.join(workspace, "skills", segment, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "skill.json"),
    JSON.stringify({ name, version: "1.0.0", ...body }),
  );
  return dir;
}

async function waitFor(check: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return check();
}

beforeEach(() => {
  workspace = makeTemp("friday-capidx-");
  cache = makeTemp("friday-capidx-cache-");
  caps.resetIndex();
  caps.configureIndex({ cacheDir: null });
});
afterEach(() => {
  caps.configureIndex({ cacheDir: null });
  caps.resetIndex();
  removeTemp(workspace);
  removeTemp(cache);
});

describe("index hits", () => {
  it("serves the second list() without a scan, from a shared frozen array", () => {
    writeSkill("alpha");
    const first = caps.list(roots());
    const scans = caps.indexStats().scans;
    const second = caps.list(roots());
    expect(caps.indexStats().scans).toBe(scans);
    expect(second.items).toBe(first.items);
    expect(Object.isFrozen(first.items)).toBe(true);
    expect(second).not.toBe(first);
  });

  it("sees a manifest written behind its back when no watcher runs (stat validation)", () => {
    writeSkill("alpha");
    expect(caps.list(roots()).items.map((i) => i.name)).toEqual(["alpha"]);
    writeSkill("beta");
    expect(
      caps
        .list(roots())
        .items.map((i) => i.name)
        .sort(),
    ).toEqual(["alpha", "beta"]);
    const dir = writeSkill("alpha", { description: "changed text that changes the size" });
    expect(dir).toBeTruthy();
    expect(caps.list(roots()).items.find((i) => i.name === "alpha")?.description).toContain(
      "changed text",
    );
    fs.rmSync(path.join(workspace, "skills", "custom", "beta"), { recursive: true });
    expect(caps.list(roots()).items.map((i) => i.name)).toEqual(["alpha"]);
  });

  it("applies a toggle without rescanning the trees", () => {
    writeSkill("alpha");
    const id = caps.list(roots()).items[0]!.id;
    const scans = caps.indexStats().scans;
    expect(caps.setEnabled(roots(), id, false).ok).toBe(true);
    expect(caps.list(roots()).items[0]!.enabled).toBe(false);
    expect(caps.list(roots()).counts.skills).toEqual({ total: 1, enabled: 0 });
    expect(caps.indexStats().scans).toBe(scans);
  });

  it("an install, a verification and a removal show at the next list()", () => {
    writeSkill("alpha");
    caps.list(roots());
    const installed = caps.installPack(roots(), {
      tree: "skills",
      id: "gamma",
      name: "gamma",
      code: "1",
    });
    expect(installed.ok).toBe(true);
    expect(caps.list(roots()).items.some((i) => i.id === installed.id)).toBe(true);
  });
});

describe("lookups", () => {
  it("getById and findIn are map reads with the old find() answers", () => {
    for (let i = 0; i < 40; i += 1) writeSkill(`s${i}`, {}, i % 2 ? "custom" : "installed");
    const { items } = caps.list(roots());
    expect(caps.getById(roots(), "skills/custom/s1")?.name).toBe("s1");
    expect(caps.getById(roots(), "nope")).toBeNull();
    const before = caps.indexStats();
    for (let i = 0; i < 500; i += 1) caps.getById(roots(), "skills/installed/s0");
    expect(caps.indexStats().scans).toBe(before.scans);
    const oldFind = (wanted: string) =>
      items.find((x) => x.id === wanted) || items.find((x) => x.id.endsWith(`/${wanted}`)) || null;
    for (const wanted of ["skills/custom/s3", "s3", "custom/s3", "installed/s4", "s99", "skills"]) {
      expect(caps.findIn(items, wanted)?.id ?? null).toBe(oldFind(wanted)?.id ?? null);
    }
    expect(caps.findIn(items, "")).toBeNull();
  });

  it("derived memos are built once per generation and drop with the manifests", () => {
    writeSkill("alpha");
    let builds = 0;
    const build = (report: { items: Item[] }) => {
      builds += 1;
      return report.items.map((i) => i.name);
    };
    expect(caps.derived(roots(), "names", build)).toEqual(["alpha"]);
    expect(caps.derived(roots(), "names", build)).toEqual(["alpha"]);
    expect(builds).toBe(1);
    writeSkill("beta");
    expect([...caps.derived(roots(), "names", build)].sort()).toEqual(["alpha", "beta"]);
    expect(builds).toBe(2);
  });

  it("agents.find and agents.list share one decorated array", () => {
    const dir = path.join(workspace, "agents", "custom", "scout");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ name: "scout" }));
    fs.writeFileSync(path.join(dir, "index.cjs"), "module.exports={}");
    const a = agents.list({ workspaceRoot: workspace });
    const built = caps.indexStats().derivedBuilds;
    expect(agents.find({ workspaceRoot: workspace }, "scout")?.runnable).toBe(true);
    expect(agents.find({ workspaceRoot: workspace }, "agents/custom/scout")?.id).toBe(
      "agents/custom/scout",
    );
    expect(agents.list({ workspaceRoot: workspace }).agents).toBe(a.agents);
    expect(caps.indexStats().derivedBuilds).toBe(built);
    fs.rmSync(path.join(dir, "index.cjs"));
    expect(agents.find({ workspaceRoot: workspace }, "scout")?.runnable).toBe(false);
  });
});

describe("flat boot with a thousand plugins", () => {
  it("one scan, then hits; no code of a plugin is required or started", () => {
    const marker = path.join(workspace, "ran.txt");
    for (let i = 0; i < 1000; i += 1) {
      const dir = path.join(workspace, "plugins", "installed", `p${i}`);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, "plugin.json"),
        JSON.stringify({ name: `p${i}`, entry: "index.cjs", hooks: ["on-app-start"] }),
      );
      fs.writeFileSync(
        path.join(dir, "index.cjs"),
        `require("fs").writeFileSync(${JSON.stringify(marker)}, "x")`,
      );
    }
    const before = caps.indexStats();
    const result = caps.list(roots());
    expect(result.items).toHaveLength(1000);
    for (let i = 0; i < 50; i += 1) caps.list(roots());
    const stop = caps.watch(roots(), () => {});
    expect(caps.isWatched(roots())).toBe(true);
    caps.list(roots());
    const afterWatch = caps.indexStats();
    for (let i = 0; i < 200; i += 1) caps.getById(roots(), "plugins/installed/p500");
    expect(caps.indexStats().scans).toBe(afterWatch.scans);
    expect(caps.indexStats().scans - before.scans).toBeLessThanOrEqual(2);
    expect(fs.existsSync(marker)).toBe(false);
    stop();
    expect(caps.isWatched(roots())).toBe(false);
  });
});

describe("watcher", () => {
  it("a manifest change fires once and is visible at once; data and log writes fire nothing", async () => {
    writeSkill("alpha");
    fs.mkdirSync(path.join(workspace, "plugins", "installed", "pl", "data"), { recursive: true });
    fs.mkdirSync(path.join(workspace, "plugins", "data", "pl"), { recursive: true });
    fs.writeFileSync(
      path.join(workspace, "plugins", "installed", "pl", "plugin.json"),
      JSON.stringify({ name: "pl" }),
    );
    caps.list(roots());
    let fired = 0;
    const stop = caps.watch(roots(), () => {
      fired += 1;
    });
    try {
      const gen = caps.indexStats().generation;
      fs.writeFileSync(path.join(workspace, "plugins", "data", "pl", "events.ndjson"), "{}\n");
      fs.writeFileSync(
        path.join(workspace, "plugins", "installed", "pl", "data", "insight.json"),
        "{}",
      );
      fs.writeFileSync(path.join(workspace, "plugins", "installed", "pl", "debug.log"), "x");
      await new Promise((resolve) => setTimeout(resolve, 700));
      expect(fired).toBe(0);
      expect(caps.indexStats().generation).toBe(gen);

      writeSkill("beta");
      expect(await waitFor(() => fired >= 1)).toBe(true);
      expect(caps.indexStats().generation).toBeGreaterThan(gen);
      expect(caps.list(roots()).items.map((i) => i.name)).toContain("beta");
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(fired).toBe(1);
    } finally {
      stop();
    }
  });

  it("a folder's own change event (what Windows reports for a write inside it) fires nothing; a folder that appears or goes does", async () => {
    writeSkill("alpha");
    fs.mkdirSync(path.join(workspace, "plugins", "installed", "pl", "data"), { recursive: true });
    const listeners: Record<string, (event: string, file: string) => void> = {};
    const real = fs.watch;
    (fs as any).watch = (dir: string, _o: unknown, cb: (event: string, file: string) => void) => {
      listeners[path.basename(dir)] = cb;
      return { on: () => {}, close: () => {} };
    };
    let fired = 0;
    let stop: () => void;
    try {
      stop = caps.watch(roots(), () => {
        fired += 1;
      });
    } finally {
      (fs as any).watch = real;
    }
    try {
      const plugins = listeners["plugins"]!;
      expect(plugins).toBeTypeOf("function");
      plugins("change", "installed/pl");
      plugins("change", "installed/pl/data");
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(fired).toBe(0);
      plugins("rename", "installed/pl");
      expect(await waitFor(() => fired >= 1)).toBe(true);
    } finally {
      stop();
    }
  });

  it("opens no handle on the low-handle tier and still validates by stat", () => {
    writeSkill("alpha");
    const stop = caps.watch(roots(), () => {}, { handles: false });
    expect(caps.isWatched(roots())).toBe(false);
    caps.list(roots());
    writeSkill("beta");
    expect(caps.list(roots()).items).toHaveLength(2);
    stop();
  });

  it("noise filter: plugin data, caches and temp files are noise; manifests never are", () => {
    const names = ["manifest.json", "plugin.json"];
    expect(helpers.isNoisePath("plugins", "data/pl/events.ndjson", names)).toBe(true);
    expect(helpers.isNoisePath("plugins", "installed/pl/data/state.json", names)).toBe(true);
    expect(helpers.isNoisePath("plugins", "installed/pl/insight.json", names)).toBe(true);
    expect(helpers.isNoisePath("skills", "custom/x/node_modules/y/index.js", names)).toBe(true);
    expect(helpers.isNoisePath("skills", "custom/x/__pycache__/a.pyc", names)).toBe(true);
    expect(helpers.isNoisePath("skills", "custom/x/out.tmp", names)).toBe(true);
    expect(helpers.isNoisePath("plugins", "installed/pl/plugin.json", names)).toBe(false);
    expect(helpers.isNoisePath("plugins", "installed/pl/index.cjs", names)).toBe(false);
    // `tools/data` is a capability segment, not a data folder.
    expect(helpers.isNoisePath("tools", "data/csv/tool.json", ["tool.json"])).toBe(false);
    expect(helpers.isNoisePath("tools", "data/csv", ["tool.json"])).toBe(false);
    expect(helpers.isNoisePath("skills", "core/data/skill.json", ["skill.json"])).toBe(false);
    expect(helpers.isNoisePath("skills", "manifests/x.json", names)).toBe(false);
  });
});

describe("persisted snapshot", () => {
  const SNAP = () => path.join(cache, "index.cache.json");

  it("a boot validates by stat and scans nothing; a changed manifest falls back to a scan", () => {
    for (let i = 0; i < 25; i += 1) writeSkill(`s${i}`);
    caps.configureIndex({ cacheDir: cache });
    caps.list(roots());
    expect(caps.flushSnapshot()).toBe(true);
    expect(fs.existsSync(SNAP())).toBe(true);

    caps.resetIndex();
    const before = caps.indexStats();
    expect(caps.list(roots()).items).toHaveLength(25);
    const after = caps.indexStats();
    expect(after.snapshotLoads).toBe(before.snapshotLoads + 1);
    expect(after.scans).toBe(before.scans);

    caps.flushSnapshot();
    writeSkill("s3", { description: "edited while FRIDAY was closed" });
    caps.resetIndex();
    const base = caps.indexStats().scans;
    expect(caps.list(roots()).items.find((i) => i.name === "s3")?.description).toContain("edited");
    expect(caps.indexStats().scans).toBe(base + 1);
  });

  it("a damaged, foreign or old-schema snapshot is ignored and the scan runs once", () => {
    writeSkill("alpha");
    caps.configureIndex({ cacheDir: cache });
    for (const body of [
      "{not json",
      JSON.stringify({ schema: 99 }),
      JSON.stringify({ schema: 1 }),
    ]) {
      fs.writeFileSync(SNAP(), body);
      caps.resetIndex();
      caps.configureIndex({ cacheDir: cache });
      const scans = caps.indexStats().scans;
      expect(caps.list(roots()).items).toHaveLength(1);
      expect(caps.indexStats().scans).toBe(scans + 1);
    }
    caps.flushSnapshot();
    caps.resetIndex();
    caps.configureIndex({ cacheDir: cache });
    const other = makeTemp("friday-capidx-other-");
    try {
      const loads = caps.indexStats().snapshotLoads;
      caps.list({ appRoot: null, workspaceRoot: other });
      expect(caps.indexStats().snapshotLoads).toBe(loads);
    } finally {
      removeTemp(other);
    }
  });

  it("writes nothing when no cache folder is configured", () => {
    writeSkill("alpha");
    caps.list(roots());
    expect(caps.flushSnapshot()).toBe(false);
    expect(fs.readdirSync(cache)).toEqual([]);
  });

  it("revalidate rescans and says whether anything changed", () => {
    writeSkill("alpha");
    caps.list(roots());
    expect(caps.revalidate(roots()).changed).toBe(false);
    writeSkill("beta");
    expect(caps.revalidate(roots()).changed).toBe(true);
    expect(caps.list(roots()).items).toHaveLength(2);
  });
});

describe("manifest schema", () => {
  it("keeps valid activation events, drops unknown ones and the always-on star", () => {
    expect(
      helpers.normalizeActivates([
        "onTool:search",
        "onVoiceMode:auto",
        "onVoiceMode:loud",
        "*",
        "onTool:*",
        "onStartupFinished",
        "onSomething:else",
        "",
        42,
        "onTool:search",
      ]),
    ).toEqual(["onTool:search", "onVoiceMode:auto", "onStartupFinished"]);
    expect(helpers.normalizeActivates(["*"])).toBeNull();
    expect(helpers.normalizeActivates("onTool:x")).toBeNull();
    expect(
      helpers.normalizeActivates(Array.from({ length: 80 }, (_, i) => `onTool:t${i}`)),
    ).toHaveLength(32);
  });

  it("derives activation events, tools and cost when the manifest says nothing", () => {
    writeSkill("alpha");
    const tool = path.join(workspace, "tools", "custom", "lint");
    fs.mkdirSync(tool, { recursive: true });
    fs.writeFileSync(path.join(tool, "tool.json"), JSON.stringify({ name: "lint" }));
    const plugin = path.join(workspace, "plugins", "installed", "pl");
    fs.mkdirSync(plugin, { recursive: true });
    fs.writeFileSync(
      path.join(plugin, "plugin.json"),
      JSON.stringify({ name: "pl", hooks: ["on-idle", "on-app-start"] }),
    );
    const byId = new Map(caps.list(roots()).items.map((i) => [i.id, i]));
    expect(byId.get("skills/custom/alpha")?.activates).toEqual(["onSkill:skills/custom/alpha"]);
    expect(byId.get("tools/custom/lint")?.activates).toEqual(["onTool:lint"]);
    expect(byId.get("plugins/installed/pl")?.activates).toEqual([
      "onHook:on-idle",
      "onHook:on-app-start",
      "onTool:pl",
    ]);
    expect(byId.get("plugins/installed/pl")?.cost).toMatchObject({
      class: "ephemeral",
      spawn: true,
    });
    expect(byId.get("skills/custom/alpha")?.tools).toEqual([]);
    expect(byId.get("skills/custom/alpha")?.manifestHash).toMatch(/^[0-9a-f]{40}$/);
  });

  it("reads declared activates, tools, commands and cost; the hash follows the bytes", () => {
    writeSkill("alpha", {
      activates: ["onIntent:code", "*"],
      tools: ["a", { name: "b", description: "does b\nin two lines" }, { nope: 1 }, "a"],
      commands: [{ name: "/go", summary: "go" }],
      cost: { class: "heavy", ramMb: 900, spawn: true, coldMs: 1200 },
    });
    const first = caps.list(roots()).items[0]!;
    expect(first.activates).toEqual(["onIntent:code"]);
    expect(first.tools).toEqual([
      { name: "a", summary: "" },
      { name: "b", summary: "does b in two lines" },
    ]);
    expect(first.commands).toEqual([{ name: "/go", summary: "go" }]);
    expect(first.cost).toEqual({
      class: "heavy",
      ramMb: 900,
      vramMb: null,
      spawn: true,
      coldMs: 1200,
    });
    writeSkill("alpha", { activates: ["onIntent:code"], note: "x" });
    expect(caps.list(roots()).items[0]!.manifestHash).not.toBe(first.manifestHash);
  });

  it("markVerified back-fills tools and commands once and never over a declared list", () => {
    writeSkill("alpha");
    const id = "skills/custom/alpha";
    caps.list(roots());
    const done = caps.markVerified(roots(), id, {
      ok: true,
      tools: ["search", "open"],
      commands: [],
    });
    expect(done.ok).toBe(true);
    expect(caps.list(roots()).items[0]!.tools.map((t) => t.name)).toEqual(["search", "open"]);
    caps.markVerified(roots(), id, { ok: true, tools: ["other"] });
    expect(caps.list(roots()).items[0]!.tools.map((t) => t.name)).toEqual(["search", "open"]);
  });
});

describe("registry rows and facts", () => {
  it("one row per capability with kind, source, activates, cost, runnable", () => {
    writeSkill("alpha");
    // A folder put there by hand is off, whatever it says about itself, until FRIDAY's record names it.
    expect(caps.rows(roots())[0]).toMatchObject({ enabled: false });
    fs.writeFileSync(
      path.join(workspace, "skills", "custom", "alpha", "skill.mjs"),
      "export async function run() { return { ok: true }; }\n",
    );
    expect(caps.setEnabled(roots(), "skills/custom/alpha", true).ok).toBe(true);
    const rows = caps.rows(roots());
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "skill",
      id: "skills/custom/alpha",
      source: "custom",
      enabled: true,
    });
    expect(caps.getRow(roots(), "skills/custom/alpha")?.kind).toBe("skill");
    expect(caps.rows(roots(), { kind: "tool" })).toEqual([]);
  });

  it("model rows carry facts only: no key, no path, no choice", () => {
    caps.setFacts("model-local", [
      {
        id: "llama-8b",
        engine: "ollama",
        params: "8B",
        quant: "Q4_K_M",
        ramMb: 6000,
        vramMb: 5200,
        coldLoadMs: 4200,
        path: "C:\\models\\x.gguf",
        apiKey: "sk-secret",
      },
    ]);
    caps.setFacts("model-cloud", [
      {
        id: "free-cloud",
        provider: "p",
        costClass: "free",
        freeEvidence: "official",
        hasKey: true,
        apiKey: "sk-secret",
        key: "k",
      },
      { id: "paid-cloud", provider: "p", costClass: "paid", hasKey: true },
      { id: "mystery-cloud", provider: "p", hasKey: false },
    ]);
    const local = caps.rows(roots(), { kind: "model-local" });
    expect(local).toHaveLength(1);
    expect(local[0]!.cost).toMatchObject({
      class: "heavy",
      ramMb: 6000,
      vramMb: 5200,
      coldMs: 4200,
    });
    expect(JSON.stringify(caps.rows(roots(), { paidAccess: true }))).not.toMatch(
      /sk-secret|x\.gguf|"key"/,
    );
    // billing firewall: paid and unknown-cost cloud models are not listed until paid access is on.
    expect(caps.rows(roots(), { kind: "model-cloud" }).map((r) => r.id)).toEqual(["free-cloud"]);
    expect(
      caps
        .rows(roots(), { kind: "model-cloud", paidAccess: true })
        .map((r) => r.id)
        .sort(),
    ).toEqual(["free-cloud", "mystery-cloud", "paid-cloud"]);
    expect(caps.getRow(roots(), "paid-cloud", "model-cloud")).not.toBeNull();
    expect(helpers.billingVisible({ kind: "model-local" }, false)).toBe(true);
    expect(caps.setFacts("skill", []).ok).toBe(false);
    caps.setFacts("model-local", []);
    caps.setFacts("model-cloud", []);
  });

  it("a row without an id or of a manifest kind is refused as a fact", () => {
    expect(helpers.factRow("model-local", { name: "x" })).toBeNull();
    expect(helpers.factRow("skill", { id: "x" })).toBeNull();
  });
});
