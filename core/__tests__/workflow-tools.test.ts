/**
 * Tool steps of a workflow: a step names an action and its arguments, the missing ones come from the owner's words and
 * the step before, a wrong step says what is missing instead of failing inside a tool, a step cannot hide a write
 * behind "safe", and every shipped workflow's tool steps fit the real action schemas and really run.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { crc32 } from "node:zlib";
import {
  forgeWorkflow,
  listWorkflowStepCatalog,
  normalizeWorkflowSteps,
  runWorkflowPack,
  saveWorkflowPack,
  type WorkflowPackManifest,
  type WorkflowPackWrite,
  type WorkflowStep,
} from "../../src/lib/friday/brain/workflow-forge";
import {
  checkToolStep,
  paramsForm,
  planToolCall,
  resolveToolStep,
  type ToolStep,
  toolCatalogLines,
} from "../../src/lib/friday/brain/workflow-tools";
import { listToolPacks, type ToolPackManifest } from "../../src/lib/friday/brain/tool-forge";
import type { ForgePack } from "../../src/lib/friday/brain/tool-forge-packs";
import {
  asWorkflowStep,
  catalogToStep,
  readStepArgs,
  stepCatalogId,
  withStepRef,
} from "../../src/lib/friday/workflow-visual-model";
import type { GovAction, GovItem } from "../../src/lib/friday/self/governance";

const ROOT = path.resolve(import.meta.dirname, "../..");
const require_ = createRequire(import.meta.url);
type Result = { ok: boolean; error?: string; value?: unknown };
const runtime = require_(path.join(ROOT, "electron/tools.cjs")) as {
  list: (roots: object) => { ok: boolean; tools: ToolPackManifest[] };
  invoke: (roots: object, id: string, input?: unknown, ctx?: unknown) => Promise<Result>;
};

const g = globalThis as unknown as { window?: unknown };
const realWindow = g.window;
const temps: string[] = [];
afterEach(() => {
  g.window = realWindow;
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
const workspace = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-workflow-tools-"));
  temps.push(dir);
  return dir;
};

let tools: ToolPackManifest[] = [];
beforeAll(async () => {
  g.window = {
    friday: { listToolPacks: async () => runtime.list({ appRoot: ROOT, workspaceRoot: null }) },
  };
  tools = await listToolPacks();
  g.window = realWindow;
});

type Pack = { slug: string; name: string; steps: WorkflowStep[] };
const shipped: Pack[] = fs
  .readdirSync(path.join(ROOT, "workflows", "saved"), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => {
    const file = path.join(ROOT, "workflows", "saved", entry.name, "workflow.json");
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as { name: string; steps: unknown };
    return { slug: entry.name, name: raw.name, steps: normalizeWorkflowSteps(raw.steps) };
  })
  .filter((pack) => pack.steps.some((step) => step.kind === "tool"));

const packOf = (steps: WorkflowStep[], name = "Demo"): WorkflowPackManifest => ({
  id: `workflows/saved/${name.toLowerCase()}`,
  name,
  description: "",
  category: "files",
  schedule: "on demand",
  steps,
  risk: "safe",
  enabled: true,
});
const step = (extra: Partial<WorkflowStep>): WorkflowStep => ({
  id: "s1",
  label: "Step",
  kind: "tool",
  ref: "tools/filesystem/files",
  risk: "safe",
  ...extra,
});

/** A zip with one uncompressed file. */
function storedZip(name: string, text: string): Buffer {
  const data = Buffer.from(text);
  const file = Buffer.from(name);
  const facts = Buffer.alloc(26);
  facts.writeUInt16LE(20, 0);
  facts.writeUInt32LE(crc32(data), 10);
  facts.writeUInt32LE(data.length, 14);
  facts.writeUInt32LE(data.length, 18);
  facts.writeUInt16LE(file.length, 22);
  const local = Buffer.concat([Buffer.from("PK\x03\x04"), facts, file, data]);
  const central = Buffer.concat([Buffer.from("PK\x01\x02\x14\x00"), facts, Buffer.alloc(14), file]);
  const end = Buffer.alloc(18);
  end.writeUInt16LE(1, 4);
  end.writeUInt16LE(1, 6);
  end.writeUInt32LE(central.length, 8);
  end.writeUInt32LE(local.length, 12);
  return Buffer.concat([local, central, Buffer.from("PK\x05\x06"), end]);
}

describe("every shipped workflow", () => {
  it("names a real action for each tool step, with arguments its schema takes and none missing", () => {
    expect(tools.length).toBeGreaterThan(20);
    expect(shipped.length).toBeGreaterThan(20);
    for (const pack of shipped)
      for (const item of pack.steps.filter((row) => row.kind === "tool")) {
        const where = `${pack.slug} ${item.id}`;
        expect(item.action, where).toBeTruthy();
        expect(item.args, where).toBeTruthy();
        const check = checkToolStep(item, tools);
        expect(check.problems, where).toEqual([]);
        expect(check.missing, where).toEqual([]);
        expect(check.entry!.action!.enabled, where).toBe(true);
        expect([where, check.risk]).toEqual([where, item.risk]);
      }
  });

  it("runs its tool steps for real, on found files, on a named file, and in an empty folder", async () => {
    const root = workspace();
    fs.mkdirSync(path.join(root, "downloads"));
    fs.mkdirSync(path.join(root, "bills"));
    fs.writeFileSync(path.join(root, "bills", "one.csv"), "name,amount\nfound,1\n");
    fs.writeFileSync(path.join(root, "mine.csv"), "name,amount\nnamed,2\n");
    fs.writeFileSync(path.join(root, "app.log"), "started\n");
    fs.writeFileSync(path.join(root, "x.tmp"), "x");
    fs.writeFileSync(path.join(root, "pack.zip"), storedZip("a.txt", "hi"));
    const bare = workspace();
    fs.mkdirSync(path.join(bare, "downloads"));

    const run = (pack: Pack, workspaceRoot: string, prompt?: string) =>
      runWorkflowPack("demo", {
        dryRun: true,
        ...(prompt ? { prompt } : {}),
        host: {
          list: async () => [packOf(pack.steps.filter((row) => row.kind === "tool"))],
          listTools: async () => tools,
          invokeTool: (id, input) => runtime.invoke({ appRoot: ROOT, workspaceRoot }, id, input),
        },
      });
    for (const pack of shipped) {
      // The PDF chain is read below: an empty stand-in PDF has no text to extract.
      if (pack.slug === "rfp-extract-chain") continue;
      const found = await run(pack, root);
      expect([pack.slug, found.error]).toEqual([pack.slug, undefined]);
      expect(found.steps.some((row) => row.skipped)).toBe(false);
      const empty = await run(pack, bare);
      expect([pack.slug, empty.error]).toEqual([pack.slug, undefined]);
    }
    const books = shipped.find((pack) => pack.slug === "csv-expense-total-chain")!;
    expect(JSON.stringify((await run(books, root)).steps[1]!.value)).toMatch(/found|named/);
    const named = await run(books, root, "run the expense total on bills/one.csv");
    expect(JSON.stringify(named.steps[1]!.value)).toContain("found");
    const none = await run(books, bare);
    expect(none.steps[1]).toMatchObject({ ok: true, skipped: true });
    expect(none.steps[1]!.detail).toMatch(/nothing to use as path/);
    const wrong = await run(books, root, "run the expense total on gone.csv");
    expect(wrong.ok).toBe(false);
  }, 60_000);
});

describe("which action a step means", () => {
  it("by its action, by toolkit#action, by a legacy id with its preset, or by its label", () => {
    const name = (extra: Partial<WorkflowStep>) => {
      const found = resolveToolStep(step(extra), tools);
      return "error" in found ? found.error : `${found.entry.tool.id}#${found.entry.action?.name}`;
    };
    expect(name({ action: "stat" })).toBe("tools/filesystem/files#stat");
    expect(name({ ref: "tools/filesystem/files#hash" })).toBe("tools/filesystem/files#hash");
    expect(name({ ref: "tools/filesystem/file-tree" })).toBe("tools/filesystem/files#tree");
    expect(name({ label: "Find duplicates" })).toBe("tools/filesystem/files#find_duplicates");
    expect(name({ label: "Do the thing" })).toMatch(
      /names Files but no action\. Pick one of: list/,
    );
    expect(name({ action: "explode" })).toMatch(/Files has no action "explode"/);
    expect(name({ ref: "tools/custom/nope" })).toMatch(/not installed/);
  });
});

describe("the arguments of a step", () => {
  const plan = (
    item: ToolStep,
    prompt = "",
    previous?: Parameters<typeof planToolCall>[2]["previous"],
  ) => {
    const found = resolveToolStep(item, tools);
    if ("error" in found) throw new Error(found.error);
    return planToolCall(item, found.entry, { prompt, previous });
  };
  const before = (value: unknown, ok = true) => ({ ref: "x", label: "x", ok, detail: "", value });

  it("come from the step, then the owner's words, and a missing one is named with the form", () => {
    expect(plan(step({ action: "hash" }), "hash report.csv please")).toMatchObject({
      ok: true,
      id: "tools/filesystem/files",
      input: { action: "hash", path: "report.csv" },
    });
    expect(
      plan(step({ action: "hash", args: { path: "a.txt" } }), "hash report.csv"),
    ).toMatchObject({ input: { action: "hash", path: "a.txt" } });
    const none = plan(step({ action: "search", args: { folder: "." } }), "");
    expect(none).toMatchObject({ ok: false, idle: false });
    expect(!none.ok && none.detail).toMatch(
      /it needs query\. Files · search takes folder: text, query: text, maxHits\?: whole number 1-1000/,
    );
    // The workflow's own title or the label never becomes the text of an argument.
    expect(
      plan(step({ action: "read", label: "Read the notes" }), "run my workflow"),
    ).toMatchObject({
      ok: false,
    });
  });

  it("fill from placeholders, in order, and keep the type of a whole value", () => {
    const hash = (value: unknown) => step({ action: "hash", args: { path: value } });
    const first = "{{file || previous.paths.0}}";
    expect(plan(hash(first), "", before({ paths: ["z.zip"] }))).toMatchObject({
      input: { path: "z.zip" },
    });
    expect(plan(hash(first), "use mine.csv", before({ paths: ["z.zip"] }))).toMatchObject({
      input: { path: "mine.csv" },
    });
    for (const [said, file] of [
      ["on bills/one.csv please", "bills/one.csv"],
      ['on "my bills/one two.csv"', "my bills/one two.csv"],
      ["bills\\one.csv ka total", "bills\\one.csv"],
      ["see https://example.com/a.csv", undefined],
    ] as const)
      expect(plan(hash("{{file || prompt}}"), said)).toMatchObject({
        input: { path: file ?? said },
      });
    expect(plan(hash("bills/{{previous}}.csv"), "", before("may"))).toMatchObject({
      input: { path: "bills/may.csv" },
    });
    // Nothing found, a failed step before, and a name every object has are all "nothing".
    for (const previous of [before({ paths: [] }), before({ paths: ["z"] }, false), undefined])
      expect(plan(hash("{{previous.paths.0}}"), "", previous)).toMatchObject({
        ok: false,
        idle: true,
      });
    expect(plan(hash("{{previous.constructor.name}}"), "", before({}))).toMatchObject({
      idle: true,
    });
    const search = step({
      action: "search",
      args: { folder: ".", query: "a", maxHits: "{{previous.count}}" },
    });
    expect(plan(search, "", before({ count: 5 }))).toMatchObject({ input: { maxHits: 5 } });
    expect(plan(search, "", before({ count: 5000 }))).toMatchObject({ ok: false, idle: false });
  });

  it("are shown on one line", () => {
    expect(
      paramsForm({
        type: "object",
        required: ["path"],
        properties: {
          path: { type: "string" },
          depth: { type: "integer", minimum: 1, maximum: 6 },
          sort: { type: "string", enum: ["name", "size"] },
        },
      }),
    ).toBe("path: text, depth?: whole number 1-6, sort?: name|size");
  });
});

describe("running a tool step", () => {
  const run = async (
    steps: WorkflowStep[],
    options: { dryRun?: boolean; private?: boolean; tools?: ToolPackManifest[] } = {},
  ) => {
    const invokeTool = vi.fn(async (_id: string, _input?: unknown) => ({
      ok: true,
      value: "secret text",
      ...(options.private ? { private: true } : {}),
    }));
    const prompts: string[] = [];
    const result = await runWorkflowPack("demo", {
      dryRun: options.dryRun ?? true,
      host: {
        list: async () => [packOf(steps)],
        listTools: async () => options.tools ?? tools,
        invokeTool,
        invokeSkill: async (_id, input) => {
          prompts.push(String(input?.["prompt"]));
          return { ok: true, value: "x" };
        },
      },
    });
    return { result, invokeTool, prompts };
  };

  it("a step that calls itself safe cannot write in a dry run", async () => {
    const write = step({ action: "write", args: { path: "a.txt", content: "x" } });
    const { result, invokeTool } = await run([write]);
    expect(invokeTool).not.toHaveBeenCalled();
    expect(result.steps[0]).toMatchObject({ ok: true, skipped: true });
    expect(result.steps[0]!.detail).toMatch(/dry-run — (?:write|exec) step/);
    const real = await run([write], { dryRun: false });
    expect(real.invokeTool).toHaveBeenCalledWith(
      "tools/filesystem/files",
      { action: "write", path: "a.txt", content: "x" },
      // Main sees which workflow makes the call.
      { trigger: "workflow", workflow: "workflows/saved/demo" },
    );
  });

  it("an exec action cannot approve itself, whatever tier the step declares", async () => {
    const mirror = step({
      ref: "tools/filesystem/backup-sync",
      action: "mirror",
      approvesSelf: true,
      args: { source: "a", dest: "b" },
    });
    const { result, invokeTool } = await run([mirror], { dryRun: false });
    expect(result.steps[0]!.detail).toMatch(/cannot approve itself/);
    expect(invokeTool).not.toHaveBeenCalled();
  });

  it("an owner-only answer never reaches the next step's prompt or the log", async () => {
    const { result, prompts } = await run(
      [
        step({ action: "stat", args: { path: "." } }),
        { id: "s2", label: "Draft", kind: "skill", ref: "skills/custom/x", risk: "safe" },
      ],
      { private: true },
    );
    expect(result.ok).toBe(true);
    expect(JSON.stringify(result)).not.toContain("secret text");
    expect(prompts[0]).not.toContain("secret text");
  });

  it("without a catalogue the step is sent as it is written", async () => {
    const { invokeTool } = await run(
      [
        step({ action: "stat", args: { path: "." } }),
        step({ id: "s2", label: "Old", ref: "tools/x/y" }),
      ],
      { tools: [] },
    );
    expect(invokeTool.mock.calls.map((call) => call[1])).toEqual([
      { action: "stat", path: "." },
      { prompt: "Old" },
    ]);
  });
});

describe("the step catalogue and the editor", () => {
  it("lists each enabled action with its arguments, and a pick becomes a step that runs", async () => {
    g.window = {
      friday: { listToolPacks: async () => runtime.list({ appRoot: ROOT, workspaceRoot: null }) },
    };
    const catalog = await listWorkflowStepCatalog();
    const stat = catalog.find((entry) => entry.id === "tools/filesystem/files#stat")!;
    expect(stat).toEqual({
      kind: "tool",
      id: "tools/filesystem/files#stat",
      name: "Files · stat",
      risk: "safe",
      action: "stat",
      form: "path: text",
    });
    expect(catalog.some((entry) => entry.id === "tools/filesystem/files")).toBe(false);
    // An action that is off is not offered.
    expect(catalog.some((entry) => entry.id === "tools/filesystem/backup-sync#mirror")).toBe(false);
    const added = catalogToStep(stat, 0);
    expect(added).toMatchObject({ ref: "tools/filesystem/files", action: "stat" });
    expect(stepCatalogId(added)).toBe(stat.id);

    const filled = { ...added, args: { path: "." } };
    const typing = withStepRef(filled, "tools/filesystem/files#sta", catalog);
    expect(typing).toMatchObject({ ref: "tools/filesystem/files#sta", args: { path: "." } });
    expect(typing.action).toBeUndefined();
    expect(withStepRef(typing, stat.id, catalog)).toEqual(filled);
    const moved = withStepRef(filled, "tools/filesystem/files#write", catalog);
    expect(moved).toMatchObject({ action: "write", risk: "write" });
    expect(withStepRef(filled, "tools/filesystem/files#tree", catalog).args).toBeUndefined();
  });

  it("a saved step keeps its action and arguments; an old file stays valid", () => {
    const [split, old] = normalizeWorkflowSteps([
      {
        id: "a",
        kind: "tool",
        ref: "tools/x/kit#go",
        label: "Go",
        args: { n: 1 },
        when: "previous-ok",
      },
      { id: "b", kind: "tool", ref: "tools/x/old", label: "Old", args: [1], action: "Bad Name" },
    ]);
    expect(split).toEqual({
      id: "a",
      label: "Go",
      kind: "tool",
      ref: "tools/x/kit",
      risk: "safe",
      action: "go",
      args: { n: 1 },
      when: "previous-ok",
    });
    expect(old).toEqual({ id: "b", label: "Old", kind: "tool", ref: "tools/x/old", risk: "safe" });
    expect(asWorkflowStep(split!, 0)).toEqual(split);
    expect(readStepArgs(" ")).toEqual({});
    expect(readStepArgs('{"a":1}')).toEqual({ args: { a: 1 } });
    expect(readStepArgs("[1]").error).toMatch(/JSON/);
  });
});

describe("writing and saving a workflow with tool steps", () => {
  const approve = async (action: GovAction): Promise<GovItem> => {
    const result = await action.apply();
    return { stage: result.ok ? "completed" : "failed" } as GovItem;
  };
  const note = (id: string) => ({ id, label: id, kind: "note", ref: id, risk: "safe" });
  const host = (written: WorkflowPackWrite[]) => ({
    listTools: async () => tools,
    sandboxVerify: async () => ({ ok: true }),
    installPack: async (pack: WorkflowPackWrite) => {
      written.push(pack);
      return { ok: true, id: "workflows/saved/x" };
    },
    submit: approve,
  });

  it("the writer sees the real actions, and a wrong or understated step goes back or is raised", async () => {
    const draft = (action: string, args: unknown) =>
      JSON.stringify({
        name: "Tidy",
        steps: [
          note("s1"),
          {
            id: "s2",
            label: "Keep a note",
            kind: "tool",
            ref: "tools/filesystem/files",
            action,
            args,
            risk: "safe",
          },
          note("s3"),
        ],
      });
    const prompts: string[] = [];
    const written: WorkflowPackWrite[] = [];
    const answers = [
      draft("scribble", {}),
      draft("write", { file: "a" }),
      draft("write", { path: "a.txt", content: "{{previous}}" }),
    ];
    const run = await forgeWorkflow("write a note into a text file", {
      host: {
        tools: async () => tools,
        catalog: async (goal) => toolCatalogLines(goal, tools),
        check: async () => ({ ok: true }),
        list: async () => [],
        write: async (pack: ForgePack) => {
          written.push(pack as unknown as WorkflowPackWrite);
          return { ok: true, id: "workflows/saved/x" };
        },
        submit: approve,
        complete: async (messages) => {
          prompts.push(messages[0]!.content);
          return { ok: true, text: answers[prompts.length - 1]! };
        },
      },
    });
    expect(run.stage).toBe("done");
    expect(prompts[0]).toMatch(
      /tools\/filesystem\/files · write \(path: text, content: text\) \[write\]/,
    );
    expect(prompts[1]).toMatch(/Files has no action "scribble"/);
    expect(prompts[2]).toMatch(
      /file is not an argument of Files · write \(path: text, content: text\)/,
    );
    expect(written[0]).toMatchObject({ risk: "write" });
    expect(written[0]!.steps[1]).toMatchObject({
      action: "write",
      risk: "write",
      args: { path: "a.txt", content: "{{previous}}" },
    });
  });

  it("saving names a wrong argument, and only notes a tool that is not installed", async () => {
    const written: WorkflowPackWrite[] = [];
    const save = (item: WorkflowStep) =>
      saveWorkflowPack(
        { name: "Mine", description: "", category: "saved", schedule: "", steps: [item] },
        { host: host(written) },
      );
    const wrong = await save(step({ action: "tree", args: { folder: ".", maxEntries: 0 } }));
    expect(wrong.stage).toBe("failed");
    expect(wrong.error).toMatch(/Step 1 \(Step\): maxEntries must be at least 1/);
    expect(written).toEqual([]);
    const missing = await save(step({ ref: "tools/custom/gone", action: "go" }));
    expect(missing.stage).toBe("done");
    expect(missing.log.some((line) => !line.ok && /not installed/.test(line.text))).toBe(true);
  });
});
