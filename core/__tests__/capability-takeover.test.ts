/**
 * One big item of any kind may stand for many small ones of before. The switch the owner had set for an old id counts for
 * the new one until he says something about it, every old id still finds it (also far beyond the first 24), and his next
 * word, said with the old id, is about the item there is now. And what the one run log and the listing say about an item.
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

type Any = any;
const ROOT = path.resolve(__dirname, "../..");
const require_ = createRequire(import.meta.url);
const load = (name: string) => require_(path.join(ROOT, "electron", name)) as Any;
const capabilities = load("capabilities.cjs");
const lifecycle = load("tool-lifecycle.cjs");
const runLog = load("capability-runs.cjs");
const workflowRuns = load("workflow-runs.cjs");
const modules = load("modules.cjs");
const bridge = load("tool-model-bridge.cjs");
const HOSTS: Record<string, (roots: Any, id: string) => Any> = {
  skills: load("skills.cjs").find,
  agents: load("agents.cjs").find,
  modules: modules.find,
  plugins: load("plugins.cjs").find,
};

const KINDS = {
  skills: ["custom", "skill.json"],
  plugins: ["installed", "plugin.json"],
  agents: ["core", "manifest.json"],
  workflows: ["saved", "workflow.json"],
  modules: ["system", "manifest.json"],
} as const;
type Tree = keyof typeof KINDS;
const TREES = Object.keys(KINDS) as Tree[];

let base = "";
beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), "friday-takeover-all-"));
});
afterEach(() => {
  capabilities.invalidate();
  fs.rmSync(base, { recursive: true, force: true });
});

const idOf = (tree: Tree, slug: string) => `${tree}/${KINDS[tree][0]}/${slug}`;
function put(at: string, tree: Tree, slug: string, manifest: Any) {
  const dir = path.join(at, tree, KINDS[tree][0], slug);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, KINDS[tree][1]),
    JSON.stringify({ name: slug, version: "1.0.0", summary: "Does it", ...manifest }),
  );
  return dir;
}
/** An app with one item of the kind, and a workspace with the owner's record. */
function world(tree: Tree, manifest: Any, record: Any = {}) {
  const appRoot = fs.mkdtempSync(path.join(base, "app-"));
  const workspaceRoot = fs.mkdtempSync(path.join(base, "data-"));
  put(appRoot, tree, "big-one", manifest);
  fs.mkdirSync(path.join(workspaceRoot, "config"));
  fs.writeFileSync(
    path.join(workspaceRoot, "config", "capabilities.json"),
    JSON.stringify({ schema: 2, ...record }),
  );
  capabilities.invalidate();
  return { appRoot, workspaceRoot };
}
const old = (tree: Tree, n: number) => Array.from({ length: n }, (_, i) => idOf(tree, `old-${i}`));
const on = (roots: Any, tree: Tree) =>
  capabilities.getById(roots, idOf(tree, "big-one")).enabled as boolean;
const all = (ids: string[], value: boolean) => Object.fromEntries(ids.map((id) => [id, value]));

describe.each(TREES)("%s that took older ones over", (tree) => {
  const aliases = old(tree, 60);
  const replaces = aliases.slice(0, 3);

  it("keep the owner's switches of before", () => {
    const off = { enabled: false, aliases };
    const shipsOn = { enabled: true, aliases, replaces };
    expect(on(world(tree, off), tree)).toBe(false);
    expect(on(world(tree, off, { [aliases[59]!]: true }), tree)).toBe(true);
    expect(on(world(tree, off, { prunedToggles: { [aliases[40]!]: true } }), tree)).toBe(true);
    // Off only when he had switched off each one that was on, not one of them.
    expect(on(world(tree, shipsOn, all(replaces.slice(1), false)), tree)).toBe(true);
    expect(on(world(tree, shipsOn, all(replaces, false)), tree)).toBe(false);
    expect(on(world(tree, { enabled: true, aliases }, all(aliases, false)), tree)).toBe(false);
    // His word about the new one is the last one.
    const said = { ...all(replaces, false), [idOf(tree, "big-one")]: true };
    expect(on(world(tree, shipsOn, said), tree)).toBe(true);
  });

  it("answer to every old id, and a switch said with one is theirs", () => {
    const roots = world(tree, { enabled: true, aliases, replaces }, all(replaces, false));
    const now = idOf(tree, "big-one");
    expect(capabilities.currentId(roots, aliases[59])).toBe(now);
    expect(lifecycle.readPack(aliases[59], roots)).toMatchObject({ ok: true });
    const find = HOSTS[tree];
    if (find) {
      expect(find(roots, aliases[59]!), "the whole id").toBeTruthy();
      expect(find(roots, "old-59"), "its last part").toBeTruthy();
    }
    expect(capabilities.setEnabled(roots, aliases[30], true)).toMatchObject({ ok: true, key: now });
    expect(on(roots, tree)).toBe(true);
    // Back to how it ships: the old switches do not count again.
    expect(capabilities.setEnabledMany(roots, [{ id: aliases[2], enabled: null }]).ok).toBe(true);
    expect(on(roots, tree)).toBe(true);
    const file = path.join(roots.workspaceRoot, "config", "capabilities.json");
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).not.toHaveProperty([aliases[0]!]);
  });

  it("never take the name of an item that is still there, and an added one takes nobody's place", () => {
    const roots = world(tree, { enabled: true, aliases });
    put(roots.appRoot, tree, "old-1", { enabled: false });
    capabilities.invalidate();
    expect(capabilities.currentId(roots, aliases[1])).toBe(aliases[1]);
    put(roots.workspaceRoot, tree, "grabber", { enabled: true, aliases: [aliases[5]] });
    capabilities.invalidate();
    expect(capabilities.currentId(roots, aliases[5])).toBe(idOf(tree, "big-one"));
    expect(capabilities.setEnabled(roots, aliases[5], false).key).toBe(idOf(tree, "big-one"));
    expect(capabilities.getById(roots, idOf(tree, "grabber")).enabled).toBe(false);
  });
});

describe("a module in the list", () => {
  const actions = {
    look: { title: "Look", risk: "safe" },
    tidy: { title: "Tidy", risk: "write" },
  };
  it("has its title and the risk of its strongest action, and its old ids may name an action", () => {
    const roots = world("modules", {
      schema: 2,
      title: "Folder studio",
      actions,
      aliases: {
        "modules/system/disk-usage": "look",
        "modules/system/tidy-up": { action: "tidy" },
      },
    });
    const id = idOf("modules", "big-one");
    expect(capabilities.getById(roots, id)).toMatchObject({ name: "Folder studio", risk: "write" });
    expect(capabilities.currentId(roots, "modules/system/tidy-up")).toBe(id);
    expect(modules.describeCall(roots, "modules/system/tidy-up").action.name).toBe("tidy");
    expect(modules.describeCall(roots, "tidy-up").action.name).toBe("tidy");
    // The kernel goes by the name in the manifest.
    expect(modules.kernelRows(roots)[0]).toMatchObject({ name: "big-one", title: "Folder studio" });
  });
  it("keeps a name of its own over a title", () => {
    const roots = world("modules", { name: "My report", title: "Sample", schema: 2, actions });
    expect(capabilities.getById(roots, idOf("modules", "big-one")).name).toBe("My report");
  });
});

describe("the one run log", () => {
  it("does not count a refusal, a missing word or the owner's Stop as a use that failed", () => {
    const id = "skills/custom/reader";
    const row = (extra: Any) => runLog.recordRun(base, { id, action: "run", ms: 10, ...extra });
    row({ ok: false, failure: "input" });
    expect(runLog.stats(base)[id]).toMatchObject({ uses: 0, success: null, health: "ok" });
    row({ ok: true });
    row({ ok: false, failure: "denied" });
    row({ ok: false, decision: "deny" });
    for (const failure of ["cancelled", "offline", "needsInstall", "unsupported"])
      row({ ok: false, failure });
    expect(runLog.stats(base)[id]).toMatchObject({ uses: 1, success: 100 });
    expect(runLog.usage(base).toolkits[id]).toMatchObject({ runs: 1, ok: 1, okPct: 100, asked: 1 });
    // A real fault still counts.
    row({ ok: false, failure: "tool" });
    expect(runLog.stats(base)[id]).toMatchObject({ uses: 2, success: 50, health: "warn" });
  });

  it("Clear history forgets the kept workflow runs too, and leaves what still runs or waits", () => {
    const start = Date.now() - 60_000;
    const save = (n: number, state: string) =>
      workflowRuns.save(base, {
        runId: `wf-abc-${n}`,
        id: "workflows/saved/x",
        state,
        startedAt: start + n,
        ...(["done", "failed"].includes(state) ? { endedAt: start + 100 } : {}),
      });
    for (const [n, state] of ["done", "failed", "waiting", "running"].entries())
      expect(save(n, state).ok).toBe(true);
    expect(workflowRuns.clear(base)).toBe(2);
    expect(workflowRuns.list(base).runs.map((run: Any) => run.state)).toEqual([
      "running",
      "waiting",
    ]);
    const main = fs.readFileSync(path.join(ROOT, "electron/main.cjs"), "utf8");
    const at = main.indexOf('"toolpacks:runs-clear"');
    expect(main.slice(at, at + 700)).toContain("workflowRuns.clear(getWorkspaceRoot())");
  });
});

describe("kept workflow runs that were damaged", () => {
  it("are left out one by one, and none of them stops the rest or the next save", () => {
    const run = {
      runId: "wf-good-1",
      id: "workflows/saved/x",
      state: "waiting",
      startedAt: Date.now(),
    };
    expect(workflowRuns.save(base, run).ok).toBe(true);
    const at = (name: string) => path.join(base, workflowRuns.DIR, name);
    fs.writeFileSync(at("wf-torn-1.json"), '{"runId":"wf-torn-1","sta');
    fs.writeFileSync(at("wf-odd-1.json"), "[]");
    fs.writeFileSync(at("wf-odd-2.json"), '{"runId":"../../x","state":"done"}');
    fs.mkdirSync(at("wf-dir-1.json"));
    expect(workflowRuns.list(base).runs.map((one: Any) => one.runId)).toEqual(["wf-good-1"]);
    expect(workflowRuns.save(base, { ...run, state: "done", endedAt: Date.now() }).ended).toBe(
      true,
    );
    expect(workflowRuns.clear(base)).toBe(1);
    // The run log keeps going past a torn line.
    runLog.recordRun(base, { id: "agents/core/x", ok: true, ms: 1 });
    fs.appendFileSync(path.join(base, "logs", "tool-runs.jsonl"), '{"id":"agents/co\nnull\n5\n');
    runLog.recordRun(base, { id: "agents/core/x", ok: true, ms: 1 });
    expect(runLog.stats(base)["agents/core/x"]).toMatchObject({ uses: 2, success: 100 });
    expect(runLog.usage(base).toolkits["agents/core/x"]).toMatchObject({ runs: 2 });
  });
});

describe("the PC-control question", () => {
  it("is about what acts on the PC, not about an item named after its subject", () => {
    for (const id of [
      "agents/files/desktop-clutter-sorter",
      "agents/files/screenshot-dump-organizer#do",
      "modules/system/window-list",
      "workflows/saved/desktop-tidy",
      "plugins/installed/keyboard-notes#add",
    ])
      expect(bridge.isPcControl(id), id).toBe(false);
    for (const id of [
      "pc.mouse_click",
      "app.screenshot",
      "tools/automation/desktop-control#read_screen_text",
    ])
      expect(bridge.isPcControl(id), id).toBe(true);
  });
});
