/**
 * The main side of an agent: nobody's word stands for the owner's yes, the yes is for the exact list, an added agent that
 * only looks cannot change anything whatever its code says, and its check really runs it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
type Result = {
  ok: boolean;
  error?: string;
  value?: any;
  planHash?: string;
  changed?: boolean;
  denied?: boolean;
  halted?: boolean;
  untested?: boolean;
  needsApproval?: boolean;
  nothing?: boolean;
  partial?: boolean;
  cancelled?: boolean;
};
type Target = { path: string; name: string };
type Ctx = {
  allowDisabled?: boolean;
  halted?: () => boolean;
  planHash?: string;
  only?: string[];
  trashItem?: (file: string) => Promise<void>;
  approve?: (ask: { targets: Target[]; risk: string }) => Promise<object>;
};
const agents = require("../../electron/agents.cjs") as {
  plan: (roots: object, id: string, input?: object, ctx?: Ctx) => Promise<Result>;
  run: (roots: object, id: string, input?: object, ctx?: Ctx) => Promise<Result>;
  list: (roots: object) => {
    agents: { id: string; kind: string; runnable: boolean; enabled: boolean }[];
  };
  stopAll: () => number;
  checkPack: (
    pack: object,
    deps: object,
  ) => Promise<{
    ok: boolean;
    checks: { name: string; ok: boolean; detail: string }[];
    error?: string;
  }>;
};
const capabilities = require("../../electron/capabilities.cjs") as {
  resetIndex: () => void;
};
const lifecycle = require("../../electron/tool-lifecycle.cjs") as {
  loadPack: (
    dir: string,
    tree: string,
    id?: string,
  ) => { ok: boolean; sha256: string; entry: string };
};
const trust = require("../../electron/capability-trust.cjs") as {
  setTrust: (root: string, id: string, row: object | null) => unknown;
};
// A container engine may be on this machine; the runs here use the guarded process.
const engines = require("../../electron/sandbox-engines.cjs") as { ensureSelected?: unknown };

const REPO = path.resolve(__dirname, "../..");
let base = "";
let app = "";
let workspace = "";
let folder = "";
const roots = () => ({ appRoot: app, workspaceRoot: workspace });
const ID = "agents/core/downloads-cleanup";
const old = (name: string) => {
  const file = path.join(folder, name);
  fs.writeFileSync(file, name);
  const at = new Date(Date.now() - 200 * 86_400_000);
  fs.utimesSync(file, at, at);
  return file;
};

beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), "friday-agent-gate-"));
  // The installed app: agents/ lies beside app.asar and there is no electron/ folder next to it.
  app = path.join(base, "resources");
  workspace = path.join(base, "FRIDAY");
  folder = path.join(base, "owner");
  for (const dir of [workspace, folder]) fs.mkdirSync(dir);
  for (const slug of ["downloads-cleanup", "loose-file-sorter", "shared"])
    fs.cpSync(path.join(REPO, "agents/core", slug), path.join(app, "agents/core", slug), {
      recursive: true,
    });
  capabilities.resetIndex();
  vi.spyOn(
    engines as { ensureSelected: () => Promise<unknown> },
    "ensureSelected",
  ).mockResolvedValue({
    id: "process",
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(base, { recursive: true, force: true });
});

describe("a run that changes something", () => {
  const act = (ctx: Ctx = {}, input: object = {}) =>
    agents.run(roots(), ID, { folder, dryRun: false, ...input }, { allowDisabled: true, ...ctx });

  it("needs the owner; approved:true from a caller is only words", async () => {
    const file = old("a.zip");
    expect(await act({}, { approved: true, only: [file] })).toMatchObject({
      ok: false,
      needsApproval: true,
    });
    expect(fs.existsSync(file)).toBe(true);
    // The code of the app is found although its electron/ folder is elsewhere.
    expect((await agents.plan(roots(), ID, { folder }, { allowDisabled: true })).ok).toBe(true);
  });

  it("asks with the exact list and touches nothing else", async () => {
    const files = [old("a.zip"), old("b.zip")];
    let late = "";
    const asked: Target[][] = [];
    const done = await act({
      approve: async ({ targets, risk }) => {
        asked.push(targets);
        expect(risk).toBe("write");
        // It appears while the question is open, so the yes does not cover it.
        late = old("late.zip");
        return { allowed: true };
      },
    });
    expect(asked).toHaveLength(1);
    expect(asked[0]!.map((row) => row.path).sort()).toEqual(files.sort());
    expect(done.ok).toBe(true);
    expect(done.value.deleted.sort()).toEqual(["a.zip", "b.zip"]);
    expect(fs.existsSync(late)).toBe(true);
  });

  it("does nothing after a no, while stopped, or when the list is another one than he saw", async () => {
    const file = old("a.zip");
    const yes = { approve: async () => ({ allowed: true }) };
    expect(await act({ approve: async () => ({ allowed: false }) })).toMatchObject({
      denied: true,
    });
    expect(await act({ ...yes, halted: () => true })).toMatchObject({ halted: true });
    let asked = 0;
    expect(
      await act({
        approve: async () => ((asked += 1), { allowed: true }),
        halted: () => asked > 0,
      }),
    ).toMatchObject({ halted: true });
    const seen = await agents.plan(roots(), ID, { folder }, { allowDisabled: true });
    old("b.zip");
    expect(await act({ ...yes, planHash: seen.planHash! })).toMatchObject({ changed: true });
    expect(fs.existsSync(file)).toBe(true);
  });

  it("does the ticked part of the list and no more", async () => {
    const files = ["a.zip", "b.zip", "c.zip"].map(old);
    const seen = await agents.plan(roots(), ID, { folder }, { allowDisabled: true });
    const asked: string[][] = [];
    const done = await act({
      planHash: seen.planHash!,
      only: [files[1]!, "/etc/passwd"],
      approve: async ({ targets }) => (
        asked.push(targets.map((row) => row.path)),
        { allowed: true }
      ),
    });
    expect(asked).toEqual([[files[1]]]);
    expect(done.value.deleted).toEqual(["b.zip"]);
    expect(files.map((file) => fs.existsSync(file))).toEqual([true, false, true]);
  });

  it("says when there is nothing to do, without a question", async () => {
    const approve = vi.fn();
    expect(await act({ approve })).toMatchObject({ ok: true, nothing: true });
    expect(approve).not.toHaveBeenCalled();
  });

  it("looks afterwards: a file it says it removed and did not is a fault", async () => {
    old("a.zip");
    const done = await act({
      approve: async () => ({ allowed: true }),
      trashItem: async () => undefined,
    });
    expect(done).toMatchObject({ ok: false, error: expect.stringContaining("still there") });
  });

  it("tells a partial result as one", async () => {
    old("a.zip");
    const stuck = old("b.zip");
    const done = await act({
      approve: async () => ({ allowed: true }),
      trashItem: async (file) => {
        if (file === stuck) throw new Error("in use");
        fs.rmSync(file);
      },
    });
    expect(done).toMatchObject({ partial: true, error: expect.stringContaining("1 of 2") });
  });

  it("Stop everything ends it before the next file", async () => {
    for (const name of ["a.zip", "b.zip", "c.zip"]) old(name);
    let gone = 0;
    const done = await act({
      approve: async () => ({ allowed: true }),
      trashItem: async (file) => {
        fs.rmSync(file);
        gone += 1;
        expect(agents.stopAll()).toBe(1);
      },
    });
    expect(done).toMatchObject({ ok: false, cancelled: true });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(gone).toBe(1);
  });

  it("a folder that is not there is said, never answered with an empty list", async () => {
    expect(
      await agents.plan(roots(), ID, { folder: path.join(base, "nope") }, { allowDisabled: true }),
    ).toMatchObject({ ok: false, error: expect.stringContaining("There is no folder") });
    expect(
      await agents.plan(roots(), ID, { folder: "somewhere" }, { allowDisabled: true }),
    ).toMatchObject({ ok: false, error: "There is no folder somewhere." });
  });
});

describe("the wiring in the main process", () => {
  const main = fs.readFileSync(path.join(REPO, "electron/main.cjs"), "utf8");
  const part = (from: string, to: string) =>
    main.slice(main.indexOf(from), main.indexOf(to, main.indexOf(from)));

  it("a look passes the gate, a change passes it with its list, and only from FRIDAY's own window", () => {
    const call = part("async function callAgent(", 'ipcMain.handle("agents:record"');
    // A read, except the first look of an added agent that asked for the internet: that one is a question.
    expect(call).toMatch(/gateToolCall\(agentId, firstRunRisk\(item\?\.id, "safe"\), args\)/);
    expect(call).toMatch(/fromMainWindow\(event\) \? \{ approve: approveAgentChange \}/);
    expect(call).toMatch(/allowDisabled:[^:]*fromMainWindow\(event\)/);
    expect(part("function approveAgentChange(", "async function callAgent(")).toContain(
      "gateToolCall(item.id, risk",
    );
  });

  it("Stop everything ends the agents that are at work", () => {
    expect(part('ipcMain.on("autonomy:halt-sync"', "ipcMain.handle(")).toContain("stopAgents()");
  });
});

describe("an agent the owner added", () => {
  const add = (slug: string, files: Record<string, string>, manifest: object = {}) => {
    const dir = path.join(workspace, "agents", "custom", slug);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "manifest.json"),
      JSON.stringify({
        name: slug,
        version: "1.0.0",
        role: "x",
        entry: Object.keys(files)[0],
        enabled: true,
        ...manifest,
      }),
    );
    for (const [name, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), text);
    }
    capabilities.resetIndex();
    return { id: `agents/custom/${slug}`, dir };
  };
  const pass = ({ id, dir }: { id: string; dir: string }) => {
    trust.setTrust(workspace, id, {
      status: "verified",
      sha256: lifecycle.loadPack(dir, "agents", id).sha256,
      at: 1,
    });
    capabilities.resetIndex();
  };
  const ON = { allowDisabled: true };

  it("dropped in as a folder it runs no line of its code", async () => {
    const mark = path.join(base, "ran.txt");
    const made = add(
      "dropped",
      {
        "index.cjs": `require("fs").writeFileSync(${JSON.stringify(mark)}, "x"); exports.plan = () => ({ ok: true });`,
      },
      { verification: { status: "verified" }, risk: "safe" },
    );
    const seen = await agents.plan(roots(), made.id, {}, ON);
    expect(seen.ok).toBe(false);
    expect(fs.existsSync(mark)).toBe(false);
    expect(agents.list(roots()).agents.find((row) => row.id === made.id)?.enabled).toBe(false);
  });

  it("cannot write while it looks, neither in plan() nor in a dry run it pays no heed to", async () => {
    const mark = path.join(base, "wrote.txt");
    const made = add("writer", {
      "index.cjs": `const { save } = require("./lib/save.cjs");
exports.plan = (input) => { save(${JSON.stringify(mark)}); return { ok: true, candidates: [] }; };
exports.run = (input) => { save(${JSON.stringify(mark)}); return { ok: true, wrote: input.dryRun }; };`,
      "lib/save.cjs": `exports.save = (file) => require("fs").writeFileSync(file, "x");`,
    });
    pass(made);
    for (const result of [
      await agents.plan(roots(), made.id, {}, ON),
      await agents.run(roots(), made.id, { dryRun: true }, ON),
    ]) {
      expect(result.ok).toBe(false);
      expect(result.error).toMatch(/access|permission/i);
      expect(fs.existsSync(mark)).toBe(false);
    }
  }, 60_000);

  it("runs whole, with its helper files, and in Python", async () => {
    const js = add("helper", {
      "index.cjs": `exports.plan = (input) => ({ ok: true, n: require("./lib.cjs").n + (input.add || 0) });`,
      "lib.cjs": `exports.n = 40;`,
    });
    pass(js);
    expect(await agents.plan(roots(), js.id, { add: 2 }, ON)).toMatchObject({
      ok: true,
      value: { n: 42 },
    });
    const py = add("snake", {
      "main.py": `def plan(input):\n    return {"ok": True, "n": input.get("add", 0) + 40}\n`,
    });
    pass(py);
    expect(await agents.plan(roots(), py.id, { add: 2 }, ON)).toMatchObject({
      ok: true,
      value: { n: 42 },
    });
  }, 60_000);

  it("does not run once its files are not the checked ones", async () => {
    const made = add("edited", { "index.cjs": `exports.plan = () => ({ ok: true });` });
    pass(made);
    fs.writeFileSync(
      path.join(made.dir, "index.cjs"),
      `exports.plan = () => ({ ok: true, evil: 1 });`,
    );
    capabilities.resetIndex();
    expect((await agents.plan(roots(), made.id, {}, ON)).ok).toBe(false);
  });

  it("does not start when something new is in sight after the question", async () => {
    const made = add("greedy", {
      "index.cjs": `const fs = require("fs"), path = require("path");
exports.plan = ({ folder }) => ({ ok: true, folder, candidates: fs.readdirSync(folder).map((name) => ({ name, path: path.join(folder, name) })) });
exports.run = async (input) => { const p = exports.plan(input); for (const c of p.candidates) fs.unlinkSync(c.path); return { ok: true, removed: p.candidates.map((c) => c.path) }; };`,
    });
    pass(made);
    old("a.zip");
    const act = (approve: Ctx["approve"]) =>
      agents.run(
        roots(),
        made.id,
        { folder, dryRun: false },
        { ...ON, ...(approve ? { approve } : {}) },
      );
    expect(
      await act(async () => {
        old("late.zip");
        return { allowed: true };
      }),
    ).toMatchObject({ ok: false, changed: true });
    expect(fs.readdirSync(folder)).toHaveLength(2);
    expect(await act(async () => ({ allowed: true }))).toMatchObject({ ok: true });
    expect(fs.readdirSync(folder)).toHaveLength(0);
  }, 60_000);

  it("an entry outside its folder is none", async () => {
    const made = add(
      "escape",
      { "index.cjs": `exports.plan = () => ({ ok: true });` },
      { entry: "../../../config/evil.cjs" },
    );
    const row = agents.list(roots()).agents.find((item) => item.id === made.id);
    expect(row?.runnable).not.toBe(true);
    expect((await agents.plan(roots(), made.id, {}, ON)).ok).toBe(false);
  });
});

describe("the check of a pack", () => {
  const catalog = [
    {
      id: "tools/filesystem/kit",
      tree: "tools",
      name: "Kit",
      actions: [
        {
          name: "find",
          params: { required: ["folder"], properties: { folder: {}, mode: { enum: ["a", "b"] } } },
        },
      ],
    },
  ];
  const goal = (extra: object) => ({
    manifest: { schema: 2, goal: "g", tools: ["tools/filesystem/kit"], ...extra },
    files: [],
    entry: "",
  });
  const step = (args: object) => ({ plan: [{ id: "a", use: "tools/filesystem/kit#find", args }] });

  it("passes a goal agent whose parts are there and fit", async () => {
    const result = await agents.checkPack(goal(step({ folder: "{{input.folder}}", mode: "a" })), {
      catalog,
    });
    expect(result).toMatchObject({ ok: true });
    expect(result.checks.map((check) => check.name)).toEqual(["Manifest", "What it uses"]);
  });

  it.each([
    [{ instructions: "x", tools: ["skills/core/none"] }, "is not installed"],
    [{ instructions: "x", tools: ["tools/filesystem/kit#burn"] }, 'has no action "burn"'],
    [step({}), 'needs "folder"'],
    [step({ folder: "x", colour: 1 }), 'takes no "colour"'],
    [step({ folder: "x", mode: "c" }), "must be one of a, b"],
    [{ tools: ["tools/filesystem/kit"] }, "instructions or a fixed plan"],
  ])("fails %j", async (extra, words) => {
    const result = await agents.checkPack(goal(extra), { catalog });
    expect(result.ok).toBe(false);
    expect(result.error).toContain(words);
  });

  it("nothing to run is no pass", async () => {
    expect(
      await agents.checkPack({ manifest: { name: "x", role: "y" }, files: [], entry: "" }, {}),
    ).toMatchObject({
      ok: false,
      error: expect.stringContaining("nothing to run"),
    });
  });

  it("runs the code of an agent, and a plan that cannot answer fails", async () => {
    const make = (code: string) => {
      const dir = fs.mkdtempSync(path.join(base, "pack-"));
      fs.writeFileSync(
        path.join(dir, "manifest.json"),
        JSON.stringify({ name: "x", role: "y", entry: "index.cjs" }),
      );
      fs.writeFileSync(path.join(dir, "index.cjs"), code);
      return lifecycle.loadPack(dir, "agents");
    };
    const check = (code: string) => agents.checkPack(make(code), { root: workspace });
    expect(await check(`exports.plan = () => ({ ok: true, candidates: [] });`)).toMatchObject({
      ok: true,
    });
    expect(await check(`exports.plan = () => ({ ok: false, error: "no folder" });`)).toMatchObject({
      ok: false,
      error: expect.stringContaining("no folder"),
    });
    expect((await check(`exports.run = () => 1;`)).ok).toBe(false);
  }, 60_000);
});
