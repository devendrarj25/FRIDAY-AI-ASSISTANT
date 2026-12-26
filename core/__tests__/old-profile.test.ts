/**
 * The workspace an owner of 1.3.5.7 brings along: her silent copies of what shipped then, the skills she wrote for him, an
 * item of his whose id ships for the first time now, the empty agents of the starter kit. After the first start of this
 * version nothing of his is gone, off or replaced, an old id reaches what took it over, and nothing begins to run by itself.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeTemp, removeTemp } from "./helpers/temp-dir";

const require_ = createRequire(import.meta.url);
type Json = any;
const capabilities = require_("../../electron/capabilities.cjs") as Json;
const builtinsSync = require_("../../electron/builtins-sync.cjs") as Json;
const manifests = require_("../../scripts/builtins-manifest.cjs") as Json;
const legacy = require_("../../electron/legacy-items.json") as Json;
const { retireSeeds, SEEDED_AGENTS } = require_("../../electron/workflow-seeds.cjs") as Json;

const lifecycle = require_("../../electron/tool-lifecycle.cjs") as Json;
const trust = require_("../../electron/capability-trust.cjs") as Json;

const APP = path.resolve(__dirname, "../..");
const RUN =
  "export default async function run(input) {\n  return { said: String(input.text) };\n}\n";

/** One skill and one plugin exactly as 1.3.5.7 shipped them. */
const SKILL = {
  id: "com-slack-update",
  name: "Short async update",
  summary: "Compress bullets into a 4-line async update suitable for chat (not posted).",
  category: "communication",
  capabilities: [],
  risk: "safe",
  inputs: ["text"],
  version: 1,
  author: "friday-core",
  enabled: true,
  permissions: [],
  triggers: ["short async update"],
  description: "Draft only. Slack send still uses the connector and approval gate.",
};
const SKILL_CODE = `// FRIDAY · skill: com-slack-update
// Runs inside the sandbox harness, which calls run(input).
// Deterministic, offline, no network.

function num(input, key, fallback = 0) {
  const n = Number(input?.[key]);
  return Number.isFinite(n) ? n : fallback;
}
function text(input) {
  return String(input?.text ?? input?.prompt ?? input?.code ?? input?.notes ?? "");
}
function rows(input) {
  return text(input)
    .split(/\\r?\\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}
function numbers(input, key) {
  const raw = input?.[key] ?? input?.text ?? "";
  return String(raw)
    .split(/[,\\s]+/)
    .map(Number)
    .filter((v) => Number.isFinite(v));
}
export async function run(input = {}) {
  const bullets = rows(input);
  if (!bullets.length) return { ok: false, error: "Paste update bullets." };
  const textOut = bullets
    .slice(0, 4)
    .map((b, i) => i + 1 + ". " + b)
    .join("\\n");
  return { ok: true, text: textOut };
}

export default run;
`;
const PLUGIN = {
  version: "1.0.0",
  entry: "index.cjs",
  enabled: false,
  author: "Devendra Singh Meena",
  selfTest: {
    export: "selfTest",
    input: {},
  },
  id: "boot-env-stamp",
  name: "Boot environment stamp",
  description:
    "On app start, writes Node version, platform, and pid into this plugin's data/boot.json. No network.",
  category: "session",
  permissions: [],
  hooks: ["on-app-start"],
};
const PLUGIN_CODE = `module.exports = {
  register() {},
  "on-app-start": async function (payload, ctx) {
    ctx.fs.writeFile(
      "boot.json",
      JSON.stringify(
        {
          at: (payload && payload.at) || Date.now(),
          node: process.versions.node,
          platform: process.platform,
          arch: process.arch,
          pid: process.pid,
        },
        null,
        2,
      ),
    );
    return { ok: true };
  },
  selfTest() {
    return { ok: true, hook: "on-app-start" };
  },
};
`;

let base = "";
let app = "";
let root = "";
let roots: Json = {};
beforeEach(() => {
  base = makeTemp("friday-old-profile-");
  app = path.join(base, "app");
  root = path.join(base, "FRIDAY data");
  roots = { appRoot: app, workspaceRoot: root };
});
afterEach(() => removeTemp(base));

function put(at: string, id: string, files: Record<string, unknown>) {
  for (const [name, body] of Object.entries(files)) {
    const file = path.join(at, ...id.split("/"), ...name.split("/"));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof body === "string" ? body : JSON.stringify(body, null, 2));
  }
}
const record = (value: Json) => put(root, "config", { "capabilities.json": value });
const read = () => capabilities.readStateFile(root).value;
const item = (id: string) => capabilities.getById(roots, id);
/** What the main process does with the workspace at its start. `late` arrives after the new version was put on the PC. */
function start(shippedBefore: string[], late = () => {}) {
  manifests.write(app, path.join(app, "builtins.json"), { release: "9.9.9" });
  put(root, "config", {
    "builtins-last.json": { schema: 1, release: "1.3.5.7", sha256: "old", ids: shippedBefore },
  });
  // The clock of a disk moves in steps: what comes now has a later time than the program.
  const at = fs.statSync(path.join(app, "builtins.json")).ctimeMs;
  const probe = path.join(base, "probe");
  do fs.writeFileSync(probe, String(Math.random()));
  while (fs.statSync(probe).ctimeMs <= at);
  late();
  capabilities.invalidate();
  const tidied = capabilities.migrateWorkspace(roots);
  expect(tidied.problems).toEqual([]);
  retireSeeds(root);
  expect(builtinsSync.run(roots)).toMatchObject({ ok: true, skipped: null });
  return tidied;
}

describe("the first start of this version on an old workspace", () => {
  const WRITER = {
    id: "message-writer",
    name: "Message writer",
    version: 1,
    aliases: ["skills/custom/com-slack-update"],
  };

  it("puts her own copy of a retired skill away, so its id reaches what took it over", () => {
    put(app, "skills/core/message-writer", { "skill.json": WRITER, "skill.mjs": RUN });
    // What one run left: the manifest rewritten with its counters, line ends of Windows.
    const { permissions: _p, triggers: _t, description: _d, ...short } = SKILL as Json;
    put(root, "skills/custom/com-slack-update", {
      "skill.json": { ...short, runs: 7, failures: 1, createdAt: 1, updatedAt: 2, enabled: true },
      "skill.mjs": SKILL_CODE.replace(/\n/g, "\r\n"),
    });
    record({ schema: 2 });
    expect(start(["skills/custom/com-slack-update"]).moved).toEqual([
      "skills/custom/com-slack-update",
    ]);
    expect(item("skills/custom/com-slack-update")).toBeNull();
    expect(capabilities.currentId(roots, "skills/custom/com-slack-update")).toBe(
      "skills/core/message-writer",
    );
    // "On" was how it shipped, not a word of his.
    expect(read()["skills/custom/com-slack-update"]).toBeUndefined();
    expect(fs.readdirSync(path.join(root, "backup", "capabilities"))).toHaveLength(1);
  });

  it("keeps the switch he gave such a copy, a skill off and a plugin on", () => {
    put(app, "skills/core/message-writer", { "skill.json": WRITER, "skill.mjs": RUN });
    put(app, "plugins/core/guardian", {
      "plugin.json": {
        id: "guardian",
        name: "Guardian",
        version: "2.0.0",
        entry: "index.cjs",
        enabled: false,
        aliases: ["plugins/installed/boot-env-stamp"],
      },
      "index.cjs": PLUGIN_CODE,
    });
    put(root, "skills/custom/com-slack-update", {
      "skill.json": { ...SKILL, enabled: false, runs: 0, failures: 0, createdAt: 1, updatedAt: 2 },
      "skill.mjs": SKILL_CODE,
    });
    put(root, "plugins/installed/boot-env-stamp", {
      "plugin.json": { ...PLUGIN, enabled: true },
      "index.cjs": PLUGIN_CODE,
    });
    record({ schema: 2, "plugins/installed/boot-env-stamp": true });
    expect(start([]).moved).toHaveLength(2);
    expect(item("skills/core/message-writer")).toMatchObject({ enabled: false });
    expect(item("plugins/core/guardian")).toMatchObject({ enabled: true });
  });

  it("a skill she wrote or changed for him stays on, one put there by hand waits for a test", () => {
    const written = {
      author: "friday",
      version: 1,
      runs: 3,
      failures: 0,
      createdAt: 1,
      updatedAt: 1,
    };
    put(root, "skills/custom/my-gst-note", {
      "skill.json": { id: "my-gst-note", name: "GST note", enabled: true, ...written },
      "skill.mjs": RUN,
    });
    // A shipped one he had changed: the version before the change lies in it.
    put(root, "skills/custom/com-slack-update", {
      "skill.json": { ...SKILL, ...written, author: SKILL.author, version: 2 },
      "skill.mjs": RUN,
      "versions/v1/skill.json": SKILL,
      "versions/v1/skill.mjs": SKILL_CODE,
    });
    put(root, "skills/custom/my-off", {
      "skill.json": { id: "my-off", name: "Off", enabled: false, ...written },
      "skill.mjs": RUN,
    });
    record({ schema: 2 });
    const dropped = () =>
      put(root, "skills/custom/dropped", {
        "skill.json": { id: "dropped", name: "Dropped", enabled: true },
        "skill.mjs": RUN,
      });
    expect(start([], dropped).moved).toEqual([]);
    expect(item("skills/custom/my-gst-note")).toMatchObject({ enabled: true, origin: "workspace" });
    expect(item("skills/custom/com-slack-update")).toMatchObject({ enabled: true });
    expect(item("skills/custom/my-off")).toMatchObject({ enabled: false });
    expect(item("skills/custom/dropped")).toMatchObject({ enabled: false, untested: true });
    // Only once: a folder that comes later is not taken over, whatever it says.
    put(root, "skills/custom/later", {
      "skill.json": { id: "later", name: "Later", enabled: true, ...written },
      "skill.mjs": RUN,
    });
    capabilities.invalidate();
    capabilities.migrateWorkspace(roots);
    expect(item("skills/custom/later")).toMatchObject({ enabled: false, untested: true });
  });

  /** One item of every kind that he put in his folder by hand, never switched and never tested. */
  const byHand = (enabled = true) => {
    const step = { id: "s1", label: "Disk", kind: "tool", ref: "system.disk-usage", risk: "safe" };
    const code = "module.exports = { run: async () => ({ ok: true }), register() {} };\n";
    const base_ = { name: "By hand", version: "1.0.0", description: "Mine", enabled };
    put(root, "skills/custom/hand", {
      "skill.json": { id: "hand", ...base_ },
      "skill.mjs": RUN,
    });
    put(root, "tools/custom/hand", {
      // 1.3.5.7 wrote a check without the bytes it saw.
      "tool.json": { ...base_, entry: "index.cjs", verification: { status: "verified", at: 5 } },
      "index.cjs": code,
    });
    put(root, "plugins/installed/hand", {
      "plugin.json": { ...base_, entry: "index.cjs", hooks: ["on-app-start"] },
      "index.cjs": code,
    });
    put(root, "agents/custom/hand", {
      "manifest.json": { ...base_, entry: "index.cjs", role: "helper" },
      "index.cjs": code,
    });
    put(root, "workflows/saved/hand", { "workflow.json": { ...base_, id: "hand", steps: [step] } });
    put(root, "modules/ai/hand", {
      "manifest.json": { ...base_, entry: "index.cjs" },
      "index.cjs": code,
    });
  };
  const HAND = [
    "skills/custom/hand",
    "tools/custom/hand",
    "plugins/installed/hand",
    "agents/custom/hand",
    "workflows/saved/hand",
    "modules/ai/hand",
  ];

  it("what lay in his folder and was on before the update is on after it, of every kind, without a claim that it was tested", () => {
    byHand();
    record({ schema: 2, lastBuiltins: { release: "1.3.5.7", sha256: "old" } });
    start([]);
    for (const id of HAND) {
      const row = item(id);
      expect([id, row.enabled, Boolean(row.untested)]).toEqual([id, true, false]);
      expect(lifecycle.mayRun(roots, id)).toMatchObject({ ok: true });
      expect(trust.trustOf(root, id)).toMatchObject({ status: "owner", here: true });
    }
    // Its bytes are held from now on, and his switch is his.
    put(root, "skills/custom/hand", { "skill.mjs": `${RUN}// changed\n` });
    capabilities.invalidate();
    expect(item("skills/custom/hand")).toMatchObject({ enabled: false, changedOnDisk: true });
    capabilities.setEnabled(roots, "workflows/saved/hand", false);
    expect(item("workflows/saved/hand")).toMatchObject({ enabled: false });
  });

  it("what he had switched off stays off", () => {
    byHand();
    record({ schema: 2, ...Object.fromEntries(HAND.map((id) => [id, false])) });
    start([]);
    expect(HAND.filter((id) => item(id).enabled)).toEqual([]);
    byHand(false);
    capabilities.invalidate();
    expect(HAND.filter((id) => item(id).enabled)).toEqual([]);
  });

  it("no item switches itself on: not one that came after the update, whatever time it says, and none in a new folder", () => {
    const old = new Date(2020, 1, 1);
    const claim = () => {
      byHand();
      for (const id of HAND)
        for (const name of fs.readdirSync(path.join(root, ...id.split("/"))))
          fs.utimesSync(path.join(root, ...id.split("/"), name), old, old);
      const file = path.join(root, "tools/custom/hand/tool.json");
      const manifest = { ...JSON.parse(fs.readFileSync(file, "utf8")), here: true };
      fs.writeFileSync(file, JSON.stringify(manifest));
      const { sha256 } = lifecycle.loadPack(path.dirname(file), "tools", "tools/custom/hand");
      manifest.verification.sha256 = sha256;
      fs.writeFileSync(file, JSON.stringify(manifest));
      expect(lifecycle.loadPack(path.dirname(file), "tools", "").sha256).toBe(sha256);
    };
    record({ schema: 2 });
    start([], claim);
    expect(HAND.filter((id) => item(id).enabled || !item(id).untested)).toEqual([]);
    // A folder FRIDAY never worked in: the items were there first, and nobody has looked at them.
    root = path.join(base, "New folder");
    roots = { appRoot: app, workspaceRoot: root };
    claim();
    manifests.write(app, path.join(app, "builtins.json"), { release: "9.9.9" });
    capabilities.migrateWorkspace(roots);
    expect(builtinsSync.run(roots)).toMatchObject({ ok: true, skipped: null });
    expect(HAND.filter((id) => item(id).enabled || !item(id).untested)).toEqual([]);
  });

  it("his edited copy of a built-in without a switch stays on or off as it was, also when the built-in retired", () => {
    const flow = (name: string, enabled: boolean, description = "Changed by him") => ({
      "workflow.json": {
        id: name,
        name,
        description,
        version: "1.0.0",
        enabled,
        steps: [{ id: "s1", label: "Disk", kind: "tool", ref: "system.disk-usage", risk: "safe" }],
      },
    });
    put(app, "workflows/core/tidy", flow("tidy", true, "As it ships"));
    put(root, "workflows/saved/tidy", flow("tidy", true));
    put(root, "workflows/saved/retired", flow("retired", false));
    put(root, "plugins/installed/break-reminder", {
      "plugin.json": { ...PLUGIN, id: "break-reminder", name: "Mine", enabled: true },
      "index.cjs": PLUGIN_CODE,
    });
    const fork = { baseVersion: "1.0.0", baseSha256: "0", at: 1 };
    record({
      schema: 2,
      forks: {
        "workflows/saved/tidy": fork,
        "workflows/saved/retired": fork,
        "plugins/installed/break-reminder": fork,
        "workflows/saved/gone": fork,
      },
    });
    start(["workflows/saved/tidy"]);
    expect(item("workflows/saved/tidy")).toMatchObject({ enabled: true, origin: "workspace" });
    expect(item("workflows/saved/retired")).toMatchObject({ enabled: false });
    // On by his word, never tested: that is no failed check.
    expect(item("workflows/saved/tidy").verification).toMatchObject({ ok: null, error: null });
    expect(item("plugins/installed/break-reminder")).toMatchObject({ enabled: true });
    expect(read()["workflows/saved/gone"]).toBeUndefined();
    // It stands before the one that ships in `core` now, is listed once, and gives its place back.
    expect(item("workflows/core/tidy")).toBeNull();
    expect(capabilities.currentId(roots, "workflows/core/tidy")).toBe("workflows/saved/tidy");
    expect(capabilities.resetBuiltin(roots, "workflows/saved/tidy")).toMatchObject({ ok: true });
    expect(item("workflows/saved/tidy")).toBeNull();
    expect(item("workflows/core/tidy")).toMatchObject({
      origin: "app",
      enabled: true,
      description: "As it ships",
    });
    expect(capabilities.currentId(roots, "workflows/saved/tidy")).toBe("workflows/core/tidy");
  });

  it("his own item whose id ships for the first time now stays his, and the shipped one beside it is not switched on", () => {
    const steps = [
      { id: "s1", label: "Disk", kind: "tool", ref: "system.disk-usage", risk: "safe" },
    ];
    put(app, "workflows/core/monthly-bills", {
      "workflow.json": {
        id: "monthly-bills",
        name: "Shipped bills",
        version: "2.0.0",
        steps,
        enabled: false,
      },
    });
    put(app, "skills/core/goal-planner", {
      "skill.json": { id: "goal-planner", name: "Shipped planner", version: 3 },
      "skill.mjs": RUN,
    });
    put(root, "workflows/saved/monthly-bills", {
      "workflow.json": {
        id: "monthly-bills",
        name: "My bills",
        version: "1.0.0",
        steps,
        enabled: true,
      },
    });
    put(root, "skills/custom/goal-planner", {
      "skill.json": {
        id: "goal-planner",
        name: "My planner",
        author: "friday",
        version: 1,
        runs: 1,
        failures: 0,
        createdAt: 1,
        updatedAt: 1,
        enabled: true,
      },
      "skill.mjs": RUN,
    });
    record({ schema: 2, "workflows/saved/monthly-bills": true });
    start(["workflows/saved/other"]);
    for (const [id, name, ships] of [
      ["workflows/saved/monthly-bills", "My bills", "workflows/core/monthly-bills"],
      ["skills/custom/goal-planner", "My planner", "skills/core/goal-planner"],
    ]) {
      expect(item(id!)).toMatchObject({
        name,
        enabled: true,
        origin: "workspace",
        status: "custom",
      });
      // The shipped one has a place of its own beside it: neither takes the other's name, switch or place.
      expect(item(ships!)).toMatchObject({ origin: "app", status: "builtin" });
      expect(capabilities.currentId(roots, id)).toBe(id);
      expect(capabilities.resetBuiltin(roots, id)).toMatchObject({ ok: false });
      expect(item(id!)).toMatchObject({ name, enabled: true });
    }
    // His "on" was about his own.
    expect(item("workflows/core/monthly-bills")).toMatchObject({ enabled: false });
  });

  it("a workflow he only started himself does not begin to start by itself in what took it over", () => {
    const shipped = (name: string, aliases: string[]) => ({
      name,
      version: "2.0.0",
      enabled: false,
      aliases,
      steps: [{ id: "s1", label: "Look", kind: "tool", ref: "x", risk: "safe" }],
      triggers: [{ kind: "schedule", when: "daily 7:30am" }],
    });
    const quiet = legacy.onDemand[0] as string;
    put(app, "workflows/core/a", { "workflow.json": shipped("A", [quiet]) });
    put(app, "workflows/core/b", {
      "workflow.json": shipped("B", [quiet, "workflows/saved/clocked"]),
    });
    record({ schema: 2, [quiet]: true });
    start([]);
    expect(item("workflows/core/a")).toMatchObject({
      enabled: true,
      triggers: [{ enabled: false }],
    });
    capabilities.editState(root, (value: Json) => {
      value["workflows/saved/clocked"] = true;
    });
    expect(item("workflows/core/b").triggers[0].enabled).not.toBe(false);
    // His own switch says it is wanted as it ships.
    capabilities.setEnabled(roots, "workflows/core/a", true);
    expect(item("workflows/core/a").triggers[0].enabled).not.toBe(false);
  });

  it("his edited copy of a retired item speaks for itself, not for the item that took it over", () => {
    put(app, "skills/core/message-writer", {
      "skill.json": { ...WRITER, enabled: false },
      "skill.mjs": RUN,
    });
    put(root, "skills/custom/com-slack-update", {
      "skill.json": {
        ...SKILL,
        author: "friday",
        runs: 1,
        failures: 0,
        createdAt: 1,
        updatedAt: 1,
      },
      "skill.mjs": RUN,
    });
    record({ schema: 2, "skills/custom/com-slack-update": true });
    start(["skills/custom/com-slack-update"]);
    expect(item("skills/custom/com-slack-update")).toMatchObject({
      enabled: true,
      origin: "workspace",
    });
    expect(item("skills/core/message-writer")).toMatchObject({ enabled: false });
  });

  it("the starter agents without any work go to the backup, a changed one stays", () => {
    const agent = (place: string) => ({
      id: `agents/${place}`,
      name: place,
      version: "1.0.0",
      entry: null,
      author: "FRIDAY Marketplace",
      enabled: true,
      skills: SEEDED_AGENTS[place],
    });
    put(root, "agents/installed/data-agent", { "manifest.json": agent("installed/data-agent") });
    put(root, "agents/installed/writer-agent", {
      "manifest.json": { ...agent("installed/writer-agent"), goal: "Write my letters" },
    });
    const done = retireSeeds(root);
    expect(done).toEqual({ moved: ["agents/installed/data-agent"], problems: [] });
    expect(fs.existsSync(path.join(root, "agents", "installed", "writer-agent"))).toBe(true);
  });

  it("so do the starter modules whose program was never there; one that has a program now stays", () => {
    const module = {
      name: "RAG index",
      version: "1.0.0",
      description: "Local embedding index over your documents for grounded answers.",
      entry: "main.py",
      author: "FRIDAY Marketplace",
      enabled: false,
    };
    const notes = { ...module, description: "Transcribe recordings into searchable notes." };
    put(root, "modules/ai/rag-index", { "manifest.json": module, "README.md": "RAG" });
    put(root, "modules/ai/speech-notes", { "manifest.json": notes, "main.py": "print(1)" });
    put(root, "modules/ai/prompt-library", { "manifest.json": { ...module, description: "Mine" } });
    expect(retireSeeds(root)).toEqual({ moved: ["modules/ai/rag-index"], problems: [] });
    expect(fs.readdirSync(path.join(root, "modules", "ai")).sort()).toEqual([
      "prompt-library",
      "speech-notes",
    ]);
    expect(fs.readdirSync(path.join(root, "backup", "capabilities"))).toHaveLength(1);
  });
});

it("every id 1.3.5.7 shipped or seeded still means something", () => {
  const ids = [
    ...["skills", "plugins"].flatMap((tree) =>
      Object.keys(legacy[tree]).map(
        (name) => `${tree}/${tree === "plugins" ? "installed" : "custom"}/${name}`,
      ),
    ),
    ...legacy.onDemand,
    ...Object.keys(SEEDED_AGENTS).map((place) => `agents/${place}`),
  ];
  const { items } = capabilities.list({ appRoot: APP, workspaceRoot: null });
  const known = new Set(
    items.flatMap((row: Json) => [row.id, ...(Array.isArray(row.aliases) ? row.aliases : [])]),
  );
  const names = new Set([...known].map((id) => String(id).split("/").pop()));
  expect(ids.length).toBeGreaterThan(350);
  expect(ids.filter((id) => !known.has(id) && !names.has(id.split("/").pop()))).toEqual([]);
});
