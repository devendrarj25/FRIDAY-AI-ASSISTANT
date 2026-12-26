/**
 * FRIDAY · the owner's folders are the owner's. `npm run update:root` of a folder without .git places nothing in them
 * (scripts/update-root-archive.cjs isOwnerPath), so whatever ships there never reaches him: 1.3.5.7 shipped its plugins,
 * skills and workflows in three of them, and what came later stayed away. They ship in `core` now. This holds it that way,
 * and walks one old folder through that update: every new item is there once, his switches stand, what the update left
 * behind is no item, and what is his is untouched.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import zlib from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearTriggerSwitches,
  setTriggerSwitch,
  triggerKey,
  withTriggerSwitches,
} from "@/lib/friday/workflow-trigger-switches";
import * as moved from "@/lib/friday/moved-ids";
import { runDueWorkflows } from "@/lib/friday/self/workflow-schedule";
import OLD_ITEMS from "../fixtures/items-1.3.5.7.json";
import { makeTemp, removeTemp } from "./helpers/temp-dir";

type Any = any;
const ROOT = path.resolve(__dirname, "../..");
const require_ = createRequire(import.meta.url);
const load = (rel: string) => require_(path.join(ROOT, rel)) as Any;
const contract = load("electron/friday-contract.cjs");
const capabilities = load("electron/capabilities.cjs");
const legacy = load("electron/legacy-items.cjs");
const skills = load("electron/skills.cjs");
const sync = load("electron/builtins-sync.cjs");
const runLog = load("electron/capability-runs.cjs");
const workflowRuns = load("electron/workflow-runs.cjs");
const store = load("electron/plugin-store.cjs");
const plugins = load("electron/plugins.cjs");
const manifests = load("scripts/builtins-manifest.cjs");
const engine = load("scripts/update-root.cjs");
const { isOwnerPath } = load("scripts/update-root-archive.cjs");

const hasGit = fs.existsSync(path.join(ROOT, ".git"));

describe("nothing that ships lies in a folder of the owner's", () => {
  /** The barrels of the folders: they list what is on the disk and carry nothing an update would have to bring. */
  const BARRELS = [
    "agents/custom/index.ts",
    "agents/installed/index.ts",
    "models/cloud/index.ts",
    "models/configs/index.ts",
    "models/downloaded/index.ts",
    "models/index.ts",
    "models/local/index.ts",
    "models/manifests/index.ts",
    "modules/ai/index.ts",
    "modules/custom/index.ts",
    "plugins/disabled/index.ts",
    "plugins/installed/index.ts",
    "skills/custom/index.ts",
    "skills/installed/index.ts",
    "tools/custom/index.ts",
    "workflows/saved/index.ts",
  ];

  it.skipIf(!hasGit)("no tracked file but a README, a .gitkeep and the short list above", () => {
    const tracked = execFileSync(
      "git",
      ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
      {
        cwd: ROOT,
        maxBuffer: 64 * 1024 * 1024,
      },
    )
      .toString("utf8")
      .split("\0")
      .filter((file) => file && fs.existsSync(path.join(ROOT, file)));
    expect(tracked.length).toBeGreaterThan(1000);
    const held = tracked.filter((file) => isOwnerPath(file) || contract.isNeverPlaced(file));
    const kept = held.filter((file) => !/(?:^|\/)(?:README\.md|\.gitkeep)$/.test(file));
    expect(kept.filter((file) => !BARRELS.includes(file))).toEqual([]);
    expect(BARRELS.filter((file) => !kept.includes(file))).toEqual([]);
  });

  it("the folders the app calls the owner's are the ones the update protects", () => {
    const area = engine.PROTECTED_AREAS.find((one: Any) => one.name === "capabilities");
    const own = Object.entries(contract.OWNER_SEGMENTS as Record<string, string[]>).flatMap(
      ([tree, segments]) => segments.map((segment) => `${tree}/${segment}`),
    );
    expect(own.sort()).toEqual([...area.paths].sort());
    for (const [tree, segments] of Object.entries(contract.TREES as Record<string, Any>))
      for (const segment of segments.segments)
        if (tree !== "models")
          expect(isOwnerPath(`${tree}/${segment}/x/y.json`), `${tree}/${segment}`).toBe(
            contract.isOwnerSegment(tree, segment),
          );
  });

  it.skipIf(!hasGit)(
    "git passes by what lies in them, so no commit of the checkout sweeps it in",
    () => {
      const own = Object.entries(contract.OWNER_SEGMENTS as Record<string, string[]>).flatMap(
        ([tree, segments]) => segments.map((segment) => `${tree}/${segment}`),
      );
      for (const [tree, segments] of Object.entries(manifests.USER_STATE_SEGMENTS as Any))
        own.push(...[...(segments as Set<string>)].map((segment) => `${tree}/${segment}`));
      const asked = [...own, "conversations/active", "brain-data/knowledge"].flatMap((dir) => [
        `${dir}/my-own/x.json`,
        `${dir}/mine.json`,
      ]);
      const shipped = Object.keys(contract.FORMER_HOMES).map((tree) => `${tree}/core/new/x.json`);
      const barrels = own.map((dir) => `${dir}/index.ts`);
      const said = execFileSync("git", ["check-ignore", "--no-index", "--stdin"], {
        cwd: ROOT,
        input: [...asked, ...shipped, ...barrels].join("\n"),
      });
      expect(said.toString("utf8").trim().split(/\r?\n/)).toEqual(asked);
    },
  );

  it("the one rule for the old ids is the same in the window and in main", () => {
    for (const [tree, segment] of Object.entries(contract.FORMER_HOMES)) {
      const [old, now] = [`${tree}/${segment}/x`, `${tree}/core/x`];
      for (const rule of [contract, moved]) {
        expect(rule.shippedIdOf(old)).toBe(now);
        expect(rule.formerIdOf(now)).toBe(old);
        expect(rule.shippedIdOf(`${old}#run`)).toBe(`${now}#run`);
        for (const other of [now, `${tree}/${segment}`, "", "agents/custom/x", "x"])
          expect(rule.shippedIdOf(other), other).toBe("");
        for (const other of [old, "agents/core/x", "tools/custom/x"])
          expect(rule.formerIdOf(other), other).toBe("");
      }
    }
  });
});

/* ------------------------------------------------------------------ one old folder */

const TOP = "FRIDAY-AI-ASSISTANT-main/";
const COMMIT = "b".repeat(40);
/** A zip of stored entries with the commit id in its comment, the way GitHub writes it. */
function zipOf(files: Record<string, Buffer | string>) {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [rel, body] of Object.entries(files)) {
    const name = Buffer.from(TOP + rel);
    const data = Buffer.from(body);
    const crc = zlib.crc32(data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22 + COMMIT.length);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(COMMIT.length, 20);
  end.write(COMMIT, 22, "latin1");
  return Buffer.concat([...locals, directory, end]);
}

let base = "";
let root = "";
let app = "";
beforeEach(() => {
  base = makeTemp("friday-owner-folders-");
  root = path.join(base, "FRIDAY");
  app = path.join(base, "app");
});
afterEach(() => {
  vi.unstubAllGlobals();
  plugins.resetRuntime();
  capabilities.resetIndex();
  removeTemp(base);
});

function put(at: string, files: Record<string, Buffer | string>) {
  for (const [rel, body] of Object.entries(files)) {
    const file = path.join(at, ...rel.split("/"));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
  }
}
/** Every file of a shipped item, as it is in this repository. */
function shipped(id: string) {
  const out: Record<string, Buffer> = {};
  const walk = (rel: string) => {
    for (const entry of fs.readdirSync(path.join(ROOT, rel), { withFileTypes: true }))
      if (entry.isDirectory()) walk(`${rel}/${entry.name}`);
      else out[`${rel}/${entry.name}`] = fs.readFileSync(path.join(ROOT, rel, entry.name));
  };
  walk(id);
  return out;
}
const frame = (version: string) => ({
  "package.json": `{"name":"friday","version":"${version}"}\n`,
  "config/friday-version.json": '{"major":1,"minor":3,"patch":5,"fourPart":true,"revision":7}\n',
  "electron/main.cjs": `// main ${version}\n`,
  "scripts/update-root.cjs": `// engine ${version}\n`,
  "src/app.txt": `app ${version}\n`,
  "kernel/main.py": `# ${version}\n`,
});

/** What the new version ships here: each id with the old one that leads to it. */
const NEW = {
  "skills/core/message-writer": "skills/custom/com-slack-update",
  "skills/core/web.search": "skills/custom/web.search",
  "skills/core/bug-hunter": "",
  "plugins/core/pc-health-guardian": "plugins/installed/boot-env-stamp",
  "plugins/core/bill-radar": "",
  "workflows/core/developer-onboard-scan": "",
  "workflows/core/meal-week-plan": "workflows/saved/meal-week-plan",
  "workflows/core/monthly-bills": "",
};
const HIS = {
  "plugins/installed/bill-radar/plugin.json": JSON.stringify({
    id: "bill-radar",
    name: "My own radar",
    version: "1.0.0",
    entry: "index.cjs",
  }),
  "plugins/installed/bill-radar/index.cjs": "module.exports = { register() {} };\n",
  "skills/custom/my-note/skill.json": JSON.stringify({ id: "my-note", name: "My note" }),
  "skills/custom/my-note/skill.mjs": "export async function run() { return { ok: true }; }\n",
};
const TRIGGER = { kind: "schedule", when: "daily 9am" };

/** The old folder with his switches in it, laid over by the archive route of the update. */
async function updated(record: Record<string, unknown> = {}) {
  put(root, {
    ...frame("1.0.0"),
    ...OLD_ITEMS,
    ...HIS,
    // It ships unchanged since, so the copy the update leaves is the very thing that ships.
    ...Object.fromEntries(
      Object.entries(shipped("skills/core/web.search")).map(([rel, body]) => [
        rel.replace("/core/", "/custom/"),
        body,
      ]),
    ),
    "config/capabilities.json": JSON.stringify({ schema: 2, ...record }),
  });
  const before = new Map(
    [...Object.keys(OLD_ITEMS), ...Object.keys(HIS)].map((rel) => [
      rel,
      fs.readFileSync(path.join(root, rel)),
    ]),
  );
  const incoming = Object.assign({}, ...Object.keys(NEW).map(shipped)) as Record<string, Buffer>;
  const zip = path.join(base, "FRIDAY-AI-ASSISTANT-main.zip");
  fs.writeFileSync(zip, zipOf({ ...frame("1.0.1"), ...incoming }));
  const lines: string[] = [];
  const dead = "http://127.0.0.1:1";
  const done = await engine.updateRoot(
    { root, source: undefined, zip },
    {
      out: (line: string) => lines.push(line),
      isRunning: () => false,
      runNpm: () => 0,
      width: () => 100,
      hosts: { web: dead, codeload: dead, api: dead },
      canAsk: () => false,
    },
  );
  expect(done.code, lines.join("\n")).toBe(0);
  expect(Object.keys(incoming).filter((rel) => !fs.existsSync(path.join(root, rel)))).toEqual([]);
  for (const [rel, body] of before)
    expect(fs.readFileSync(path.join(root, rel)).equals(body), rel).toBe(true);
  capabilities.invalidate();
}

/** The app that is built from that folder: what electron-builder packs, with its record. */
function built() {
  for (const tree of ["plugins", "skills", "workflows"])
    for (const segment of contract.TREES[tree].segments) {
      const from = path.join(root, tree, segment);
      if (fs.existsSync(from) && !contract.isOwnerSegment(tree, segment))
        fs.cpSync(from, path.join(app, tree, segment), { recursive: true });
    }
  manifests.write(app, path.join(app, "builtins.json"), { release: "9.9.9" });
  return { appRoot: app, workspaceRoot: root };
}
const idsOf = (roots: Any) =>
  (capabilities.list(roots).items as Any[])
    .filter((item) => ["plugins", "skills", "workflows"].includes(item.tree))
    .map((item) => item.id as string)
    .sort();

describe("an old folder after npm run update:root", () => {
  const WORD = {
    "plugins/installed/boot-env-stamp": true,
    "skills/custom/web.search": false,
    "workflows/saved/meal-week-plan": true,
  };
  const LISTED = [
    ...Object.keys(NEW),
    "plugins/installed/bill-radar",
    "skills/custom/my-note",
  ].sort();

  it("every item that ships is there and listed once, what was left behind is none, and his switches stand", async () => {
    await updated(WORD);
    const roots = built();
    // From the source folder itself, and from the app that was built from it.
    for (const look of [{ appRoot: root, workspaceRoot: root }, roots]) {
      capabilities.resetIndex();
      expect(capabilities.migrateWorkspace(look)).toMatchObject({ moved: [], problems: [] });
      expect(idsOf(look)).toEqual(LISTED);
      const item = (id: string) => capabilities.getById(look, id);
      expect(item("plugins/core/pc-health-guardian")).toMatchObject({
        enabled: true,
        origin: "app",
      });
      expect(item("skills/core/web.search")).toMatchObject({ enabled: false });
      expect(item("workflows/core/meal-week-plan")).toMatchObject({ enabled: true });
      for (const [now, old] of Object.entries(NEW))
        expect(capabilities.currentId(look, old || contract.formerIdOf(now)), now).toBe(
          // The name of one of his own is his; the shipped one stands beside it under its own.
          now === "plugins/core/bill-radar" ? "plugins/installed/bill-radar" : now,
        );
      // His own, never tested, takes nobody's place and is not on by itself.
      expect(item("plugins/installed/bill-radar")).toMatchObject({
        name: "My own radar",
        status: "custom",
        enabled: false,
      });
    }
    // Nothing was moved or removed on the disk: the source stays whole for the next build.
    for (const rel of Object.keys(OLD_ITEMS))
      expect(fs.existsSync(path.join(root, rel))).toBe(true);
    expect(fs.existsSync(path.join(root, "skills/core/message-writer/skill.json"))).toBe(true);
    // A word said with the old id is about the item of today, and "as it ships" forgets the old word too.
    expect(capabilities.setEnabled(roots, "workflows/saved/meal-week-plan", false)).toMatchObject({
      ok: true,
      key: "workflows/core/meal-week-plan",
    });
    expect(capabilities.getById(roots, "workflows/core/meal-week-plan").enabled).toBe(false);
    capabilities.setEnabledMany(roots, [{ id: "workflows/core/meal-week-plan", enabled: null }]);
    expect(
      capabilities.readStateFile(root).value["workflows/saved/meal-week-plan"],
    ).toBeUndefined();
  });

  it("a module left in modules/ai is none either: its old name leads to the module that does its work now", async () => {
    const old = "modules/ai/gguf-inventory";
    const now = "modules/system/folder-studio";
    await updated({ [old]: true });
    put(root, shipped(now));
    put(app, shipped(now));
    for (const look of [{ appRoot: root, workspaceRoot: root }, built()]) {
      capabilities.resetIndex();
      const modules = () =>
        (capabilities.list(look).items as Any[])
          .filter((item) => item.tree === "modules")
          .map((item) => item.id);
      expect(modules()).toEqual([now]);
      expect(capabilities.currentId(look, old)).toBe(now);
      expect(capabilities.getById(look, now).enabled).toBe(true);
    }
    // One he changed is his, and is listed.
    fs.appendFileSync(path.join(root, old, "main.py"), "# mine\n");
    capabilities.resetIndex();
    expect(capabilities.getById({ appRoot: app, workspaceRoot: root }, old)).toMatchObject({
      status: "custom",
    });
  });

  it("a switch an older FRIDAY wrote into the folder itself is still his word, once", async () => {
    await updated();
    const file = path.join(root, "plugins/installed/boot-env-stamp/plugin.json");
    // It shipped off.
    const manifest = { ...JSON.parse(fs.readFileSync(file, "utf8")), enabled: true };
    fs.writeFileSync(file, JSON.stringify(manifest));
    const item = JSON.parse(
      fs.readFileSync(path.join(ROOT, "plugins/core/pc-health-guardian/plugin.json"), "utf8"),
    );
    put(root, {
      "plugins/core/pc-health-guardian/plugin.json": JSON.stringify({ ...item, enabled: false }),
    });
    const roots = built();
    expect(capabilities.migrateWorkspace(roots)).toMatchObject({ moved: [], problems: [] });
    const now = () => capabilities.getById(roots, "plugins/core/pc-health-guardian").enabled;
    expect(now()).toBe(true);
    // From here on only his switch counts, also after "as it ships" and another start.
    capabilities.setEnabledMany(roots, [{ id: "plugins/core/pc-health-guardian", enabled: null }]);
    capabilities.migrateWorkspace(roots);
    expect(now()).toBe(false);
  });

  it("the build from that folder takes nothing of the owner's folders along", async () => {
    await updated();
    const listed = Object.values(manifests.generate(root, { release: "9.9.9" }).trees)
      .flat()
      .map((entry: Any) => entry.id);
    expect(listed.sort()).toEqual(Object.keys(NEW).sort());
  });

  it("a file he changed by hand is his: it waits beside the shipped one, and his kept copy stands before it", async () => {
    await updated();
    const roots = built();
    const file = path.join(root, "workflows/saved/meal-week-plan/workflow.json");
    const mine = { ...JSON.parse(fs.readFileSync(file, "utf8")), name: "Our meals" };
    fs.writeFileSync(file, JSON.stringify(mine));
    capabilities.invalidate();
    expect(idsOf(roots)).toEqual(LISTED);
    expect(capabilities.getById(roots, "workflows/core/meal-week-plan")).toMatchObject({
      origin: "app",
      untestedCopy: { origin: "workspace" },
    });
    // Once he takes it as his copy it stands in the place of the shipped one, under both ids, and once.
    expect(capabilities.recordFork(roots, "workflows/saved/meal-week-plan").ok).toBe(true);
    capabilities.invalidate();
    expect(idsOf(roots)).toEqual(
      LISTED.map((id) =>
        id === "workflows/core/meal-week-plan" ? contract.formerIdOf(id) : id,
      ).sort(),
    );
    expect(capabilities.getById(roots, "workflows/saved/meal-week-plan")).toMatchObject({
      name: "Our meals",
      origin: "workspace",
      status: "overridden",
    });
    expect(capabilities.currentId(roots, "workflows/core/meal-week-plan")).toBe(
      "workflows/saved/meal-week-plan",
    );
    expect(capabilities.resetBuiltin(roots, "workflows/saved/meal-week-plan").ok).toBe(true);
    expect(idsOf(roots)).toEqual(LISTED);
  });

  it("a copy of a shipped one goes to his folder, never into core", async () => {
    await updated();
    const roots = built();
    const fork = capabilities.forkBuiltin(roots, "skills/core/bug-hunter");
    expect(fork).toMatchObject({ ok: true, id: "skills/custom/bug-hunter" });
    const added = capabilities.installPack(
      roots,
      { id: "skills/core/shout", name: "Shout", code: "export async function run() { return 1; }" },
      "skills",
    );
    expect(added).toMatchObject({ ok: true, id: "skills/custom/shout" });
    expect(fs.existsSync(path.join(root, "skills/core/shout"))).toBe(false);
    // What was left behind there is in nobody's way, and is kept as an old version.
    const again = capabilities.installPack(
      roots,
      {
        id: "skills/custom/com-slack-update",
        name: "My update",
        code: "export async function run() { return 2; }",
      },
      "skills",
    );
    expect(again).toMatchObject({
      ok: true,
      id: "skills/custom/com-slack-update",
      replaced: false,
    });
    expect(
      fs
        .readdirSync(path.join(root, "backup/capabilities"))
        .some((name) => /com-slack-update/.test(name)),
    ).toBe(true);
  });
});

describe("his switches, back and forth between the two versions", () => {
  const OLD = "workflows/saved/meal-week-plan";
  const NOW = "workflows/core/meal-week-plan";
  const file = () => path.join(root, "config/capabilities.json");
  const record = () => capabilities.readStateFile(root).value as Any;
  const isOn = (roots: Any, id: string) => capabilities.getById(roots, id).enabled as boolean;

  it("an older version he goes back to finds the switch, and what he says there counts here again", async () => {
    await updated({ [OLD]: true });
    const roots = built();
    expect(sync.run(roots)).toMatchObject({ ok: true });
    // The new version parks the id it does not list; 1.3.5.7 takes it out of there again.
    expect(record().prunedToggles).toMatchObject({ [OLD]: true });
    expect(isOn(roots, NOW)).toBe(true);
    // Off here is off there: nothing begins to run again because he went back.
    expect(capabilities.setEnabled(roots, NOW, false).ok).toBe(true);
    expect(record()).toMatchObject({ [OLD]: false, [NOW]: false });
    expect(record().prunedToggles?.[OLD]).toBeUndefined();
    // There he switches it on, and the older version parks the id it does not know; its word is the later one.
    const { [NOW]: parked, ...rest } = record();
    fs.writeFileSync(
      file(),
      JSON.stringify({ ...rest, [OLD]: true, prunedToggles: { [NOW]: parked } }),
    );
    fs.rmSync(path.join(root, "config/builtins-last.json"), { force: true });
    capabilities.invalidate();
    expect(sync.run(roots)).toMatchObject({ ok: true });
    expect(isOn(roots, NOW)).toBe(true);
    capabilities.setEnabledMany(roots, [{ id: NOW, enabled: null }]);
    expect(isOn(roots, NOW)).toBe(false);
  });

  it("a native skill reads the same switch", async () => {
    await updated({ "skills/custom/web.search": false });
    const roots = built();
    const on = () => skills.find(roots, "web.search").enabled;
    expect(on()).toBe(false);
    capabilities.setEnabled(roots, "skills/core/web.search", true);
    expect(on()).toBe(true);
    put(root, {
      "config/capabilities.json": JSON.stringify({
        ...record(),
        "skills/custom/web.search": false,
      }),
    });
    capabilities.invalidate();
    expect(on()).toBe(false);
    expect(isOn(roots, "skills/core/web.search")).toBe(false);
  });

  it("an off he gave a skill that shipped off is not lost, one that was never touched is no word of his", async () => {
    await updated();
    const at = path.join(root, "skills/custom/web.search/skill.json");
    const manifest = JSON.parse(fs.readFileSync(at, "utf8"));
    for (const [extra, enabled] of [
      [{ updatedAt: 5 }, false],
      [{}, true],
    ] as const) {
      fs.writeFileSync(at, JSON.stringify({ ...manifest, ...extra, enabled: false }));
      fs.writeFileSync(file(), JSON.stringify({ schema: 2 }));
      fs.rmSync(path.join(root, "config/security"), { recursive: true, force: true });
      capabilities.resetIndex();
      const roots = built();
      expect(capabilities.migrateWorkspace(roots)).toMatchObject({ moved: [], problems: [] });
      expect(isOn(roots, "skills/core/web.search")).toBe(enabled);
    }
  });

  it("his copy takes the switch of the one it stands for along, and his rules and times with it", async () => {
    await updated();
    const roots = built();
    const [ships, mine] = ["plugins/core/bill-radar", "plugins/installed/bill-radar"];
    fs.rmSync(path.join(root, mine), { recursive: true });
    capabilities.invalidate();
    capabilities.setEnabled(roots, ships, true);
    store.schedule(root).set(ships, { id: "a", at: "08:00" });
    expect(legacy.otherKey(root, mine)).toBe("");
    expect(capabilities.forkBuiltin(roots, ships)).toMatchObject({ ok: true, id: mine });
    const manifest = path.join(root, mine, "plugin.json");
    const said = JSON.parse(fs.readFileSync(manifest, "utf8"));
    fs.writeFileSync(manifest, JSON.stringify({ ...said, name: "My radar" }));
    expect(capabilities.recordFork(roots, mine).ok).toBe(true);
    capabilities.invalidate();
    expect(capabilities.getById(roots, mine)).toMatchObject({ enabled: true, origin: "workspace" });
    expect(legacy.otherKey(root, `${mine}#add`)).toBe(`${ships}#add`);
    expect(store.schedule(root).list(mine, {})).toMatchObject([{ id: "a" }]);
  });

  it("his own things are never called items that do not ship any more", async () => {
    // He builds the app from this folder: that build packed his items too, and its list of what shipped names them.
    await updated({ "skills/custom/my-note": true });
    put(root, {
      "config/builtins-last.json": JSON.stringify({
        schema: 1,
        ids: [
          "skills/custom/my-note",
          "plugins/installed/bill-radar",
          "plugins/installed/error-digest",
        ],
      }),
      "config/capabilities.json": JSON.stringify({
        ...record(),
        // What an earlier start wrote about one is taken back.
        removedBuiltins: { "plugins/installed/bill-radar": { since: "1" } },
      }),
    });
    const roots = built();
    expect(sync.run(roots).removed).toEqual(["plugins/installed/error-digest"]);
    expect(Object.keys(record().removedBuiltins)).toEqual(["plugins/installed/error-digest"]);
    expect(capabilities.getById(roots, "skills/custom/my-note")).toMatchObject({
      status: "custom",
    });
  });

  it("what he keeps of a plugin of his own he removed is not taken by the shipped one of that name", async () => {
    await updated();
    const roots = built();
    const kept = "plugins/data/bill-radar/state.json";
    put(root, { [kept]: "his" });
    const shippedData = () => plugins.dataDirFor("", "plugins/core/bill-radar", root);
    const beside = shippedData();
    expect(beside).not.toBe(path.join(root, path.dirname(kept)));
    const gone = capabilities.uninstallPack(roots, "plugins/installed/bill-radar", {
      data: "keep",
    });
    expect(gone).toMatchObject({ ok: true, dataKept: true });
    expect(shippedData()).toBe(beside);
    expect(fs.readFileSync(path.join(root, kept), "utf8")).toBe("his");
  });

  it("a bare name of before means his own one, and the shipped one answers to its full id", async () => {
    await updated();
    put(root, {
      "skills/custom/bug-hunter/skill.json": JSON.stringify({ id: "bug-hunter", name: "Mine" }),
      "skills/custom/bug-hunter/skill.mjs": "export async function run() { return 1; }\n",
      "workflows/saved/monthly-bills/workflow.json": JSON.stringify({
        id: "monthly-bills",
        name: "My bills",
        steps: [{ id: "a", kind: "note", ref: "x" }],
      }),
    });
    const roots = built();
    const { items } = capabilities.list(roots);
    const first = (name: string) => items.find((item: Any) => item.id.endsWith(`/${name}`)).id;
    expect(first("bug-hunter")).toBe("skills/custom/bug-hunter");
    expect(first("monthly-bills")).toBe("workflows/saved/monthly-bills");
    expect(first("bill-radar")).toBe("plugins/installed/bill-radar");
    for (const [asked, id] of [
      ["bug-hunter", "skills/custom/bug-hunter"],
      ["skills/custom/bug-hunter", "skills/custom/bug-hunter"],
      ["skills/core/bug-hunter", "skills/core/bug-hunter"],
    ])
      expect(skills.find(roots, asked).capabilityId, asked).toBe(id);
  });
});

describe("what the owner's records say under the old id", () => {
  const grants = "config/security/plugin-grants.json";

  it("his yes, the times, the runs and the saved data of a plugin follow it", () => {
    const manifest = { permissions: ["notify"], uses: ["tools/text/text-toolkit#save"] };
    fs.mkdirSync(root, { recursive: true });
    expect(store.grant(root, "plugins/installed/mover", manifest).ok).toBe(true);
    expect(store.isGranted(root, "plugins/core/mover", manifest)).toBe(true);
    store.schedule(root).set("plugins/installed/mover", { id: "a", at: "08:00" });
    expect(store.schedule(root).list("plugins/core/mover", {})).toMatchObject([{ id: "a" }]);
    // His "no" is about the one of today, whatever the old row said.
    expect(store.revoke(root, "plugins/core/mover").ok).toBe(true);
    expect(store.isGranted(root, "plugins/core/mover", manifest)).toBe(false);
    expect(fs.existsSync(path.join(root, grants))).toBe(true);

    runLog.recordRun(root, { id: "skills/custom/swot", ok: true, ms: 5 });
    runLog.recordRun(root, { id: "skills/core/swot", ok: false, ms: 5, failure: "tool" });
    expect(runLog.runs(root, "skills/core/swot")).toHaveLength(2);
    expect(runLog.stats(root)["skills/core/swot"]).toMatchObject({ uses: 2, success: 50 });

    const run = {
      runId: "wf-abc-1",
      id: "workflows/saved/x",
      state: "done",
      startedAt: 1,
      endedAt: 2,
    };
    expect(workflowRuns.save(root, run, 3).ok).toBe(true);
    const ships = (id: string) => id === "workflows/core/x";
    expect(workflowRuns.list(root, { id: "workflows/core/x", ships }).runs).toMatchObject([
      { runId: "wf-abc-1", id: "workflows/core/x" },
    ]);

    const data = (id: string) => plugins.dataDirFor("", id, root) as string;
    expect(data("plugins/core/mover")).toBe(data("plugins/installed/mover"));
  });

  it("none of them, when a plugin of his own has that id", () => {
    put(root, { "plugins/installed/mover/plugin.json": '{"id":"mover","name":"Mine"}' });
    const manifest = { permissions: ["network"], uses: [] };
    store.grant(root, "plugins/installed/mover", manifest);
    expect(store.isGranted(root, "plugins/core/mover", manifest)).toBe(false);
    runLog.recordRun(root, { id: "plugins/installed/mover", ok: true, ms: 5 });
    expect(runLog.runs(root, "plugins/core/mover")).toEqual([]);
    expect(plugins.dataDirFor("", "plugins/core/mover", root)).not.toBe(
      plugins.dataDirFor("", "plugins/installed/mover", root),
    );
    expect(legacy.isHisOwn(root, "plugins/core/mover")).toBe(true);
  });

  it("the window finds its favourites, trigger switches and last starts by both ids", () => {
    const listed = new Set(["workflows/core/a", "workflows/core/b", "workflows/saved/b"]);
    expect(moved.listedId("workflows/saved/a", listed)).toBe("workflows/core/a");
    expect(moved.listedId("workflows/saved/b", listed)).toBe("workflows/saved/b");
    expect(moved.listedId("workflows/saved/gone", listed)).toBe("workflows/saved/gone");
    expect(
      moved.withListedIds({ "workflows/saved/a~daily": 7, "workflows/saved/b": 8 }, listed),
    ).toEqual({
      "workflows/saved/a~daily": 7,
      "workflows/core/a~daily": 7,
      "workflows/saved/b": 8,
    });
    const stopped = { [triggerKey(TRIGGER)]: false };
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) =>
          key === "friday.workflow-trigger-switches.v1"
            ? JSON.stringify({ "workflows/saved/a": stopped, "workflows/saved/b": stopped })
            : null,
      },
    });
    const off = withTriggerSwitches(
      [...listed].map((id) => ({ id, tree: "workflows", triggers: [{ ...TRIGGER }] })),
    )
      .filter((item) => (item.triggers[0] as Any).enabled === false)
      .map((item) => item.id);
    expect(off).toEqual(["workflows/core/a", "workflows/saved/b"]);
  });

  it("a day the older version has run already does not run a second time here", async () => {
    const [old, now] = ["workflows/saved/a", "workflows/core/a"];
    const pack = {
      id: now,
      name: "A",
      enabled: true,
      risk: "safe",
      steps: [],
      triggers: [TRIGGER],
    } as Any;
    const at = (day: number, hour: number) => new Date(2026, 5, day, hour).getTime();
    const ran: string[] = [];
    const look = async (marks: Record<string, number>, time: number) => {
      let kept = marks;
      const host = {
        list: async () => [pack],
        run: async (id: string) => (ran.push(id), { ok: true }) as Any,
        submit: async () => undefined,
        has: () => false,
      };
      const store = { read: () => kept, write: (value: Any) => void (kept = value) };
      await runDueWorkflows(host, { halted: false, level: "balanced" }, time, store);
      return kept;
    };
    const marks = await look({ [old]: at(1, 9) }, at(1, 12));
    expect(ran).toEqual([]);
    // He goes back, 1.3.5.7 runs it on the 2nd, and he comes forward again that day.
    const after = await look({ ...marks, [old]: at(2, 9) }, at(2, 12));
    expect(ran).toEqual([]);
    await look(after, at(3, 12));
    expect(ran).toEqual([now]);
  });

  it("his copy of a shipped workflow keeps its pin and the triggers he stopped, until he draws them anew", () => {
    const kept = new Map<string, string>();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => kept.get(key) ?? null,
        setItem: (key: string, value: string) => void kept.set(key, value),
        removeItem: (key: string) => void kept.delete(key),
      },
    });
    const [ships, mine] = ["workflows/core/a", "workflows/saved/a"];
    expect(moved.listedId(ships, new Set([mine]))).toBe(mine);
    expect(moved.listedId(mine, new Set([ships]))).toBe(ships);
    const LATER = { kind: "schedule", when: "monthly" };
    const stopped = (...ids: string[]) =>
      withTriggerSwitches(
        ids.map((id) => ({ id, tree: "workflows", triggers: [{ ...TRIGGER }, { ...LATER }] })),
      ).map((item) => item.triggers.map((trigger: Any) => trigger.enabled === false));
    setTriggerSwitch(ships, TRIGGER, false);
    expect(stopped(mine)).toEqual([[true, false]]);
    // One he stops on the copy itself leaves the other one stopped.
    setTriggerSwitch(mine, LATER, false);
    expect(stopped(mine)).toEqual([[true, true]]);
    // Beside the shipped one it is just his own.
    expect(stopped(ships, mine)).toEqual([
      [true, false],
      [false, true],
    ]);
    clearTriggerSwitches(mine);
    expect(stopped(mine)).toEqual([[false, false]]);
    expect(stopped(ships)).toEqual([[true, false]]);
  });
});
