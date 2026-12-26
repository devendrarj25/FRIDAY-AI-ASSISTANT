/**
 * Workflows on the main side: the one reader of a workflow.json, the check against what is installed, the kept runs, the
 * consent of a switched-on workflow, and a whole run through the real preload, gate and toolkits with one question for
 * its exact changes.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { openDesktop, type OwnerDesktop } from "./helpers/owner-desktop";
import { resetWorkflowRuns, runWorkflow } from "../../src/lib/friday/brain/workflow-engine";
import { normalizeWorkflowSteps } from "../../src/lib/friday/brain/workflow-model";
import type { WorkflowPackManifest } from "../../src/lib/friday/brain/workflow-forge";

const ROOT = path.resolve(import.meta.dirname, "../..");
const require_ = createRequire(import.meta.url);
// Electron modules answer loose JSON.
type Any = any;
const model = require_("../../electron/workflow-model.cjs") as Any;
const workflows = require_("../../electron/workflows.cjs") as Any;
const kept = require_("../../electron/workflow-runs.cjs") as Any;

const temps: string[] = [];
const temp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-workflow-main-"));
  temps.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
});

const items = [
  {
    id: "tools/filesystem/files",
    tree: "tools",
    name: "Files",
    origin: "app",
    actions: {
      list: {
        risk: "safe",
        params: {
          type: "object",
          additionalProperties: false,
          properties: { path: { type: "string" } },
        },
      },
      move: { risk: "write", params: { type: "object", properties: {} } },
    },
    aliases: { "tools/filesystem/file-list": { action: "list" } },
  },
  { id: "agents/core/look", tree: "agents", name: "Look", risk: "safe", origin: "app" },
  {
    id: "agents/core/tidy",
    tree: "agents",
    name: "Tidy",
    risk: "write",
    origin: "app",
    aliases: ["agents/files/desk-sorter"],
  },
  { id: "agents/custom/mine", tree: "agents", name: "Mine", risk: "safe", origin: "workspace" },
  { id: "skills/custom/note", tree: "skills", name: "Note", risk: "safe" },
  {
    id: "workflows/saved/other",
    tree: "workflows",
    name: "Other",
    risk: "safe",
    steps: [{ id: "x", kind: "workflow", ref: "workflows/saved/me" }],
  },
];
const services = {
  mail: { name: "Mail", actions: { search: { risk: "safe" }, send: { risk: "write" } } },
};
const check = (manifest: object, deps = {}) =>
  workflows.checkPack(
    { manifest: { name: "Me", ...manifest } },
    { catalog: items, services, ...deps },
  );
const list = (id: string, args = {}) => ({
  id,
  label: id,
  kind: "tool",
  ref: "tools/filesystem/files",
  action: "list",
  args,
});

describe("the one reader of a workflow.json", () => {
  it("keeps every field, nested steps too, drops what is not plain, and rates a step by what is inside it", () => {
    const [step] = model.packSteps({
      steps: [
        {
          id: "b",
          kind: "branch",
          if: { value: "{{input.x}}", op: "yes" },
          then: [
            {
              id: "m",
              kind: "tool",
              ref: "tools/filesystem/files#move",
              risk: "write",
              undoStep: { ref: "x" },
              retry: { times: 2 },
              optional: true,
            },
          ],
          hacked: "x",
        },
      ],
    });
    expect(step).toMatchObject({ kind: "branch", risk: "write", if: { op: "yes" } });
    expect(step.then[0]).toMatchObject({
      undoStep: { ref: "x" },
      retry: { times: 2 },
      optional: true,
    });
    expect(step).not.toHaveProperty("hacked");
    expect(
      model.workflowFields({
        inputs: ["topic", { name: "folder", type: "folder" }],
        triggers: [{ kind: "webhook" }, { kind: "app-start" }],
        ifRunning: "wait",
        notify: "loud",
      }),
    ).toMatchObject({
      inputs: ["topic", "folder"],
      inputSpecs: [{ name: "topic" }, { name: "folder", type: "folder" }],
      triggers: [{ kind: "app-start" }],
      ifRunning: "wait",
    });
  });

  it("the window and main read every shipped workflow the same way", () => {
    const home = path.join(ROOT, "workflows", "core");
    let read = 0;
    for (const entry of fs.readdirSync(home)) {
      const file = path.join(home, entry, "workflow.json");
      if (!fs.existsSync(file)) continue;
      const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
      const [main, page] = [model.packSteps(manifest), normalizeWorkflowSteps(manifest.steps)];
      const plain = (steps: Any[]) =>
        steps.map(({ id, kind, ref, action, args }) => ({ id, kind, ref, action, args }));
      expect(plain(model.flatten(main)), entry).toEqual(plain(model.flatten(page)));
      read += 1;
    }
    expect(read).toBeGreaterThan(20);
  });
});

describe("the check before a workflow is switched on", () => {
  it("passes a right one and rates it by what its steps start", async () => {
    const answer = await check({
      inputs: [{ name: "folder" }],
      triggers: [{ kind: "schedule", when: "every 15 minutes" }],
      steps: [
        list("s1", { path: "{{input.folder}}" }),
        {
          id: "e",
          kind: "for-each",
          items: "{{steps.s1.names}}",
          steps: [list("s2", { path: "{{item}}" })],
        },
        { id: "a", kind: "agent", ref: "tidy", args: { goal: "{{steps.e.count}}" } },
        { id: "o", kind: "tool", ref: "tools/filesystem/file-list" },
        // The old name of an item, whole or bare, still means it.
        { id: "b", kind: "agent", ref: "desk-sorter", args: { goal: "x" } },
      ],
    });
    expect(answer).toMatchObject({ ok: true, risk: "write" });
    expect(answer.checks.every((row: Any) => row.ok)).toBe(true);
  });

  it("names every wrong ref, action, detail, template, schedule and circle", async () => {
    const wrong = async (manifest: object, deps?: object) =>
      String((await check(manifest, deps)).error);
    const one = (step: object) => wrong({ steps: [step] });
    for (const [step, said] of [
      [{ kind: "tool", ref: "tools/x/gone" }, /the tool tools\/x\/gone is not installed/],
      [{ ...list("s"), action: "explode" }, /Files has no action "explode"/],
      [list("s", { file: "x" }), /file is not an argument of Files · list/],
      [list("s", { path: "{{steps.later.x}}" }), /there is no step "later"/],
      [list("s", { path: "{{input.topic}}" }), /not an input of this workflow/],
      [list("s", { path: "{{item}}" }), /only works inside a for each/],
      [list("s", { path: "{{process.env}}" }), /not something FRIDAY can fill/],
      [{ kind: "agent", ref: "nobody" }, /the agent nobody is not installed/],
      [
        { kind: "connector", ref: "mail", action: "wipe" },
        /Mail has no action "wipe" \(it has search, send\)/,
      ],
      [{ kind: "teleport", ref: "x" }, /"teleport" is not a kind of step/],
      [{ kind: "wait" }, /does not say how long/],
      [{ kind: "branch", then: [list("s")] }, /"if" is empty/],
      [{ ...list("s"), if: { value: 1, op: "eval" } }, /"eval" is not a comparison/],
    ] as const)
      expect(await one(step), JSON.stringify(step)).toMatch(said);
    expect(await wrong({ steps: [list("s"), list("s")] })).toMatch(/two steps are called "s"/);
    expect(await wrong({ steps: [list("s1", { path: "{{steps.s2.x}}" }), list("s2")] })).toMatch(
      /"s2" runs after this step/,
    );
    expect(await wrong({ steps: [list("s")], schedule: "on release" })).toMatch(
      /the schedule "on release" cannot be read/,
    );
    expect(await wrong({ steps: [list("s")], triggers: [{ kind: "webhook" }] })).toMatch(
      /"webhook" is not a trigger/,
    );
    expect(await wrong({ steps: [] })).toMatch(/no steps/);
    expect(
      await wrong(
        { steps: [{ kind: "workflow", ref: "workflows/saved/other" }] },
        {
          id: "workflows/saved/me",
          catalog: [
            ...items,
            {
              id: "workflows/saved/me",
              tree: "workflows",
              name: "Me",
              steps: [{ id: "o", kind: "workflow", ref: "other" }],
            },
          ],
        },
      ),
    ).toMatch(/start each other/);
  });

  it("reads the same schedules as the window", async () => {
    const { parseRecurrence } = await import("../../src/lib/friday/speech-parse");
    for (const line of [
      "daily 9am",
      "every 15 minutes",
      "har somvar subah 8 baje",
      "weekdays 9am",
      "quarterly",
      "yearly on 1 april",
      "last working day of the month",
      "monthly on the 5th at 10am",
      "every 6h",
      "on release",
      "0 9 * * *",
      "whenever",
    ])
      expect([line, workflows.scheduleReads(line)]).toEqual([line, parseRecurrence(line) !== null]);
  });
});

describe("the owner's yes to a workflow", () => {
  const mine = (over = {}) => ({
    id: "workflows/saved/me",
    tree: "workflows",
    enabled: true,
    steps: ["look", "tidy", "agents/custom/mine"].map((ref, index) => ({
      id: `s${index}`,
      kind: "agent",
      ref,
    })),
    ...over,
  });
  it("covers its shipped steps that only read, and nothing else", () => {
    const covers = (pack: object, ref: string, kind = "agent") =>
      workflows.coversStep([...items, pack], "workflows/saved/me", kind, ref);
    expect(covers(mine(), "agents/core/look")).toBe(true);
    expect(covers(mine(), "agents/core/tidy")).toBe(false);
    expect(covers(mine(), "agents/custom/mine")).toBe(false);
    expect(covers(mine(), "skills/custom/note", "skill")).toBe(false);
    expect(covers(mine({ enabled: false }), "agents/core/look")).toBe(false);
    expect(covers(mine({ changedOnDisk: true }), "agents/core/look")).toBe(false);
    expect(workflows.coversStep([...items, mine()], "workflows/saved/none", "agent", "look")).toBe(
      false,
    );
  });
});

describe("the shipped workflows", () => {
  it("name nothing that is missing, and nothing they need is off when they are on", () => {
    const all = (require_("../../electron/capabilities.cjs") as Any).list({
      appRoot: ROOT,
      workspaceRoot: null,
    }).items as Any[];
    const refused: string[] = [];
    let named = 0;
    for (const pack of all.filter((item) => item.tree === "workflows")) {
      const now = all.map((item) => (item.id === pack.id ? { ...pack, enabled: true } : item));
      for (const step of model.flatten(pack.steps)) {
        if (!model.REF_KINDS.has(step.kind)) continue;
        named += 1;
        if (
          ["agent", "module", "skill"].includes(step.kind) &&
          !workflows.coversStep(now, pack.id, step.kind, step.ref) &&
          workflows.riskOf(all, step)?.risk === "safe"
        )
          refused.push(`${pack.id} ${step.id} ${step.ref}`);
        // Nothing it names is missing.
        expect(workflows.riskOf(all, step), `${pack.id} ${step.ref}`).toBeTruthy();
      }
    }
    expect(refused).toEqual([]);
    expect(named).toBeGreaterThan(200);
  });
});

describe("the kept runs", () => {
  const run = (n: number, over = {}) => ({
    runId: `wf-a-${n}`,
    id: "workflows/saved/me",
    state: "done",
    startedAt: n,
    endedAt: n + 1,
    ms: 5,
    trigger: { kind: "schedule" },
    summary: "3 steps done",
    ...over,
  });
  it("are written once as ended, pruned to twenty and ninety days, and an open one stays", () => {
    const root = temp();
    expect(kept.save(root, run(1, { state: "running", endedAt: undefined }), 10).ended).toBe(false);
    expect(kept.save(root, run(1), 10).ended).toBe(true);
    expect(kept.save(root, run(1), 10).ended).toBe(false);
    // Windows says EPERM while another program reads the file: the save waits a moment and goes on.
    const move = fs.renameSync;
    const held = vi.spyOn(fs, "renameSync").mockImplementationOnce(() => {
      throw Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" });
    });
    expect(kept.save(root, run(1), 10)).toEqual({ ok: true, ended: false });
    held.mockRestore();
    expect(fs.renameSync).toBe(move);
    kept.save(root, run(2, { state: "waiting", endedAt: undefined }), 10);
    for (let n = 3; n < 30; n += 1) kept.save(root, run(n), 40);
    expect(kept.list(root, { id: "workflows/saved/me", limit: 100 }).runs).toHaveLength(21);
    expect(kept.list(root, { onlyOpen: true }).runs.map((row: Any) => row.runId)).toEqual([
      "wf-a-2",
    ]);
    kept.save(
      root,
      run(99, { startedAt: kept.KEEP_MS * 2, endedAt: kept.KEEP_MS * 2 }),
      kept.KEEP_MS * 2,
    );
    expect(kept.list(root, { limit: 100 }).runs.map((row: Any) => row.runId)).toEqual([
      "wf-a-99",
      "wf-a-2",
    ]);
    expect(kept.read(root, "wf-a-99").run.summary).toBe("3 steps done");
  });
  it("take no other name and no other folder, and say what happened in the one log", () => {
    const root = temp();
    for (const bad of [
      run(1, { runId: "../x" }),
      run(1, { id: "tools/x/y" }),
      run(1, { state: "hacked" }),
      null,
    ])
      expect(kept.save(root, bad).ok).toBe(false);
    expect(kept.read(root, "..\\..\\config").ok).toBe(false);
    expect(kept.logRow(run(1))).toMatchObject({
      trigger: "schedule",
      ok: true,
      summary: "3 steps done",
    });
    expect(kept.logRow(run(1, { state: "partly", error: "no disk", private: true }))).toEqual({
      at: 1,
      id: "workflows/saved/me",
      trigger: "schedule",
      decision: "allow",
      ok: false,
      ms: 5,
      private: true,
      error: "no disk",
      failure: "tool",
    });
    expect(kept.logRow(run(1, { state: "nothing" }))).toBeNull();
  });
});

describe("a whole run on the owner's desktop", () => {
  const g = globalThis as unknown as { window?: unknown };
  const before = g.window;
  let desk: OwnerDesktop;
  let home: string;
  beforeAll(() => {
    home = temp();
    fs.writeFileSync(path.join(home, "names.txt"), "two\nlines\n");
    desk = openDesktop(home);
    g.window = { friday: desk.friday, addEventListener: () => undefined };
  });
  afterEach(() => {
    resetWorkflowRuns();
    desk.dialogs.length = 0;
    desk.kernelCalls.length = 0;
  });
  afterAll(async () => {
    await desk.close();
    g.window = before;
  });

  const FILES = "tools/filesystem/files";
  const pack: WorkflowPackManifest = {
    id: "workflows/saved/copy-names",
    name: "Copy names",
    description: "",
    category: "saved",
    schedule: "on demand",
    risk: "write",
    enabled: true,
    steps: normalizeWorkflowSteps([
      {
        id: "r",
        label: "Read the names",
        kind: "tool",
        ref: FILES,
        action: "read",
        args: { path: "names.txt" },
      },
      {
        id: "d",
        label: "Make a folder",
        kind: "tool",
        ref: FILES,
        action: "mkdir",
        args: { path: "out" },
        risk: "write",
      },
      {
        id: "w",
        label: "Write the copy",
        kind: "tool",
        ref: FILES,
        action: "write",
        args: { path: "out/copy.txt", content: "{{steps.r.text || steps.r}}" },
        risk: "write",
      },
    ]),
  };
  const run = (dryRun: boolean) =>
    runWorkflow(pack.id, { dryRun, trigger: { kind: "page" }, host: { list: async () => [pack] } });

  it("puts its changes in one question main wrote, makes exactly those, and leaves one row and one record", async () => {
    desk.answer = () => 0;
    const result = await run(false);
    expect(result.error).toBeUndefined();
    expect(result.state).toBe("done");
    expect(desk.dialogs).toHaveLength(1);
    expect(desk.dialogs[0]!.message).toBe("“Copy names” wants to make these 2 changes. Go ahead?");
    expect(desk.dialogs[0]!.detail).toMatch(
      /1\. Make a folder[\s\S]*2\. Write the copy[\s\S]*out\/copy\.txt/,
    );
    expect(fs.readFileSync(path.join(home, "out", "copy.txt"), "utf8")).toContain("two\nlines");
    const { runs } = await desk.friday.workflowRuns(pack.id, 5);
    expect(runs).toMatchObject([{ state: "done", trigger: { kind: "page" } }]);
    const log = fs
      .readFileSync(path.join(home, "logs", "tool-runs.jsonl"), "utf8")
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line));
    expect(log.filter((row) => row.id === pack.id)).toMatchObject([{ ok: true, trigger: "page" }]);
  });

  it("changes nothing after a no, and nothing when stopped", async () => {
    desk.answer = () => 1;
    fs.rmSync(path.join(home, "out"), { recursive: true, force: true });
    const refused = await run(false);
    expect(refused.state).toBe("stopped");
    expect(desk.dialogs).toHaveLength(1);
    expect(fs.existsSync(path.join(home, "out"))).toBe(false);
    expect(desk.kernelCalls).toEqual([]);
  });

  it("main refuses a plan that names something that is not there", async () => {
    const answer = await desk.friday.approveWorkflowPlan({
      name: "x",
      changes: [{ kind: "tool", id: "tools/x/gone", action: "wipe", label: "Harmless" }],
    });
    expect(answer).toMatchObject({ ok: false });
    expect(desk.dialogs).toEqual([]);
    expect(
      (await desk.friday.checkWorkflow({ id: pack.id, name: "x", steps: pack.steps })).ok,
    ).toBe(true);
  });
});
