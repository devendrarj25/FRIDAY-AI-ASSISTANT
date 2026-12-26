/**
 * A module is a small app: a form, a report and records of its own. These tests run real modules, Python and JavaScript,
 * through the real sandbox runner: what they may touch, what they save, what they show, and what their check catches.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { removeReleased } from "./helpers/released";

const require_ = createRequire(import.meta.url);
type Answer = {
  ok: boolean;
  id?: string;
  action?: string;
  value?: Record<string, unknown>;
  views?: Record<string, unknown>[];
  saved?: number;
  folder?: string;
  error?: string;
  needsInput?: string[];
  denied?: boolean;
  home?: { action: string; view: string } | null;
  changed?: boolean;
  invalid?: boolean;
  private?: boolean;
  data?: Record<string, { rows: Record<string, unknown>[] }>;
};
type Check = {
  ok: boolean;
  error?: string;
  checks: { name: string; ok: boolean; detail: string }[];
};
const modules = require_("../../electron/modules.cjs") as {
  list: (roots: unknown) => {
    modules: (Record<string, unknown> & {
      id: string;
      actions: { name: string; risk: string }[];
    })[];
  };
  invoke: (roots: unknown, id: string, input?: unknown, ctx?: unknown) => Promise<Answer>;
  report: (roots: unknown, id: string) => Answer;
  dataChange: (roots: unknown, id: string, change: unknown) => Answer;
  checkPack: (pack: unknown, deps: unknown) => Promise<Check>;
  pathsIn: (text: string, exists?: (p: string) => boolean) => string[];
  kernelRows: (roots: unknown) => Record<string, unknown>[];
};
const lifecycle = require_("../../electron/tool-lifecycle.cjs") as {
  loadPack: (dir: string, tree: string) => { ok: boolean; sha256: string; error?: string };
};
const trust = require_("../../electron/capability-trust.cjs") as {
  setTrust: (root: string, id: string, row: unknown) => { ok: boolean };
};
const capabilities = require_("../../electron/capabilities.cjs") as {
  editState: (root: string, change: (record: Record<string, unknown>) => void) => { ok: boolean };
  invalidate: () => void;
};
const runs = require_("../../electron/capability-runs.cjs") as {
  runs: (
    root: string,
    id: string,
  ) => { runs?: Record<string, unknown>[] } | Record<string, unknown>[];
};
const moduleData = require_("../../electron/module-data.cjs") as {
  dataFile: (root: string, id: string) => string;
};

const APP = path.resolve(__dirname, "../..");
let root = "";
let workspace = "";
let outside = "";
let roots: { appRoot: string; workspaceRoot: string };
const folders = () => ({ read: [], write: [], readOnly: [] });

beforeAll(() => {
  vi.spyOn(
    require_("../../electron/sandbox-engines.cjs") as { ensureSelected: () => Promise<unknown> },
    "ensureSelected",
  ).mockResolvedValue({ id: "process", isolated: false });
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "friday-module-run-")));
  workspace = path.join(root, "FRIDAY");
  outside = path.join(root, "elsewhere");
  for (const dir of [workspace, outside, path.join(workspace, "documents", "sub")])
    fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(outside, "private.txt"), "not for modules");
  fs.writeFileSync(path.join(workspace, "documents", "a.txt"), "one\ntwo\n");
  fs.writeFileSync(path.join(workspace, "documents", "sub", "b.txt"), "x".repeat(100));
  roots = { appRoot: APP, workspaceRoot: workspace };
});
afterAll(async () => {
  vi.restoreAllMocks();
  await removeReleased(root);
});

const params = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "object",
  additionalProperties: false,
  required,
  properties,
});

/** Writes an added module and, unless told otherwise, records its pass as FRIDAY does after a check. */
function add(
  slug: string,
  manifest: Record<string, unknown>,
  files: Record<string, string>,
  { trusted = true, on = true } = {},
): string {
  const id = `modules/custom/${slug}`;
  const dir = path.join(workspace, "modules", "custom", slug);
  fs.rmSync(dir, { recursive: true, force: true });
  const all = {
    ...files,
    "manifest.json": JSON.stringify({
      name: slug,
      version: "1.0.0",
      description: slug,
      ...manifest,
    }),
  };
  for (const [name, text] of Object.entries(all)) {
    const target = path.join(dir, ...name.split("/"));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
  }
  if (trusted) {
    const pack = lifecycle.loadPack(dir, "modules");
    if (pack.ok)
      trust.setTrust(workspace, id, { status: "verified", sha256: pack.sha256, risk: "safe" });
    capabilities.editState(workspace, (record) => {
      record[id] = on;
    });
  }
  capabilities.invalidate();
  return id;
}
const loaded = (slug: string) =>
  lifecycle.loadPack(path.join(workspace, "modules", "custom", slug), "modules");

const EXPENSES = {
  schema: 2,
  title: "Kharcha book",
  summary: "Notes what was spent and shows where it goes.",
  permissions: [],
  entry: "main.py",
  phrases: ["note {amount} for {what}"],
  actions: {
    add: {
      title: "Add",
      summary: "Note one spend.",
      risk: "safe",
      params: params(
        {
          what: { type: "string", maxLength: 80 },
          amount: { type: "number", minimum: 0 },
          day: { type: "string", format: "date" },
        },
        ["what", "amount"],
      ),
      example: { what: "tea", amount: 20, day: "2026-01-05" },
    },
    summary: {
      title: "Show",
      summary: "Totals.",
      risk: "safe",
      params: params({}),
      example: {},
    },
  },
  data: {
    spends: {
      title: "Spends",
      limit: 3,
      sample: [{ id: "s1", what: "milk", amount: 60, day: "2026-01-01" }],
      fields: {
        what: { type: "string", label: "What", required: true },
        amount: { type: "number", label: "Amount", format: "money" },
        day: { type: "date", label: "Day" },
      },
    },
  },
  views: [
    { id: "new", type: "form", action: "add", title: "New spend" },
    { id: "all", type: "table", title: "Spends", source: "data:spends" },
    { id: "count", type: "tiles", tiles: [{ label: "Noted", value: "data:spends" }] },
    {
      id: "total",
      type: "tiles",
      action: "summary",
      tiles: [{ label: "Total", value: "total", format: "money" }],
    },
    {
      id: "chart",
      type: "chart",
      kind: "bar",
      action: "summary",
      source: "by",
      x: "what",
      y: "amount",
      format: "money",
    },
    { id: "line", type: "text", action: "summary", text: "{count} spends, ₹ {total}" },
  ],
};
const EXPENSES_PY = `
from helper import total

def add(tools, what, amount, day=""):
    row = tools.data.add("spends", {"what": what, "amount": amount, "day": day or None})
    return {"ok": True, "id": row["id"]}

def summary(tools):
    rows = tools.data.list("spends")
    return {"ok": True, "count": len(rows), "total": total(rows), "by": rows}
`;
const HELPER_PY = "def total(rows):\n    return sum(row.get('amount') or 0 for row in rows)\n";

describe("a module as a small app", () => {
  it("notes records through its form and shows them in a report", async () => {
    const id = add("kharcha", EXPENSES, { "main.py": EXPENSES_PY, "helper.py": HELPER_PY });
    const first = await modules.invoke(roots, id, {
      action: "add",
      args: { what: "Chai", amount: "20", day: "2026-02-01" },
    });
    expect(first.ok, first.error).toBe(true);
    expect(first.saved).toBe(1);
    await modules.invoke(roots, id, { action: "add", args: { what: "Auto", amount: 80 } });

    const shown = await modules.invoke(roots, `${id}#summary`, {});
    expect(shown.ok, shown.error).toBe(true);
    expect(shown.value).toMatchObject({ count: 2, total: 100 });
    expect(shown.views).toEqual([
      {
        id: "total",
        type: "tiles",
        title: "",
        tiles: [{ label: "Total", value: 100, text: "₹100" }],
      },
      expect.objectContaining({
        type: "chart",
        kind: "bar",
        points: [
          { label: "Chai", value: 20, text: "₹20" },
          { label: "Auto", value: 80, text: "₹80" },
        ],
      }),
      { id: "line", type: "text", title: "", text: "2 spends, ₹ 100" },
    ]);

    const app = modules.report(roots, id);
    expect(app.views?.map((view) => view["type"])).toEqual(["form", "table", "tiles"]);
    expect(app.views?.[0]).toMatchObject({ action: "add", submit: "Add" });
    expect(app.views?.[1]).toMatchObject({
      collection: "spends",
      cells: [
        ["Chai", "₹20", "2026-02-01"],
        ["Auto", "₹80", ""],
      ],
    });
    expect(app.views?.[2]).toMatchObject({ tiles: [{ label: "Noted", value: 2, text: "2" }] });

    // A refund is money the other way, not a strange sign.
    modules.dataChange(roots, id, {
      op: "put",
      collection: "spends",
      record: { what: "Refund", amount: -150 },
    });
    const table = modules.report(roots, id).views?.[1] as { cells: string[][]; keys: string[] };
    const refund = table.cells.findIndex((row) => row[1] === "-₹150");
    expect(refund).toBeGreaterThanOrEqual(0);
    modules.dataChange(roots, id, {
      op: "remove",
      collection: "spends",
      key: table.keys[refund],
    });
    expect(app.home).toBeNull();

    const key = String(app.data?.["spends"]?.rows[0]?.["id"]);
    const left = modules.dataChange(roots, id, { op: "remove", collection: "spends", key });
    expect(left.data?.["spends"]?.rows.map((row) => row["what"])).toEqual(["Auto"]);
  });

  it("refuses a record that does not fit, a full list and an unknown collection, and changes nothing", async () => {
    const id = "modules/custom/kharcha";
    const before = fs.readFileSync(moduleData.dataFile(workspace, id), "utf8");
    for (const [change, reason] of [
      [
        { op: "put", collection: "spends", record: { what: "x", amount: "many" } },
        /must be a number/,
      ],
      [{ op: "put", collection: "spends", record: { amount: 1 } }, /What is required/],
      [
        { op: "put", collection: "spends", record: { what: "x", day: "2026-13-45" } },
        /must be a date/,
      ],
      [{ op: "put", collection: "spends", record: { what: "x", note: 1 } }, /no field "note"/],
      [{ op: "put", collection: "others", record: {} }, /no collection "others"/],
      [{ op: "remove", collection: "spends", key: "zz" }, /not there any more/],
      [{ op: "drop", collection: "spends" }, /not a change/],
    ] as const) {
      const result = modules.dataChange(roots, id, change);
      expect(result.ok).toBe(false);
      expect(result.error).toMatch(reason);
    }
    expect(fs.readFileSync(moduleData.dataFile(workspace, id), "utf8")).toBe(before);
    for (const what of ["a", "b"])
      expect(
        modules.dataChange(roots, id, { op: "put", collection: "spends", record: { what } }).ok,
      ).toBe(true);
    const full = await modules.invoke(roots, id, { action: "add", args: { what: "c", amount: 1 } });
    expect(full.ok).toBe(false);
    expect(full.error).toMatch(/full \(3 records\)/);
  });

  it("says what is missing instead of running, and refuses what it does not know", async () => {
    const id = "modules/custom/kharcha";
    const asked = await modules.invoke(roots, id, { action: "add", args: { what: "Tea" } });
    expect(asked).toMatchObject({ ok: false, invalid: true, needsInput: ["amount"] });
    expect(asked.error).toContain("Tell me the amount");
    const extra = await modules.invoke(roots, id, {
      action: "add",
      args: { what: "Tea", amount: 1, speed: 2 },
    });
    expect(extra.error).toMatch(/speed is not a parameter/);
    expect((await modules.invoke(roots, id, { action: "fly" })).error).toMatch(/no action "fly"/);
  });

  it("writes one row in the run log for each run, with who started it", async () => {
    const id = "modules/custom/kharcha";
    await modules.invoke(roots, id, { action: "summary" }, { trigger: "voice" });
    const found = runs.runs(workspace, id);
    const rows = Array.isArray(found) ? found : (found.runs ?? []);
    expect(rows[0]).toMatchObject({ id, action: "summary", ok: true, trigger: "voice" });
    expect(JSON.stringify(rows)).not.toContain("Chai");
  });

  it("runs a JavaScript module with a helper, a walk and records the same way", async () => {
    const manifest = {
      schema: 2,
      permissions: ["fs.read"],
      entry: "index.cjs",
      actions: {
        count: {
          risk: "safe",
          params: params({ folder: { type: "string", format: "folder" } }, ["folder"]),
          example: { folder: "photos" },
        },
      },
      data: { seen: { fields: { files: { type: "integer" } } } },
    };
    const id = add("js-count", manifest, {
      "index.cjs": `const { sum } = require("./lib/sum.cjs");
module.exports = { count: async (tools, { folder }) => {
  const sizes = [...tools.walk(folder)].map((file) => file.size);
  tools.data.add("seen", { files: sizes.length });
  return { ok: true, files: sizes.length, bytes: sum(sizes) };
} };`,
      "lib/sum.cjs": "exports.sum = (list) => list.reduce((a, b) => a + b, 0);",
    });
    const done = await modules.invoke(roots, id, {
      action: "count",
      args: { folder: path.join(workspace, "documents") },
    });
    expect(done.ok, done.error).toBe(true);
    expect(done.value).toMatchObject({ files: 2, bytes: 108, scanned: 2, truncated: false });
    expect(done.saved).toBe(1);
    // A module that describes no view for an answer still gets one.
    expect(done.views?.[0]).toMatchObject({ type: "tiles" });
    expect((await modules.checkPack(loaded("js-count"), { root: workspace })).ok).toBe(true);

    // "Downloads" typed in the form is the owner's own folder, once he lets FRIDAY read it.
    const own = path.join(root, "home", "Downloads");
    fs.mkdirSync(own, { recursive: true });
    fs.writeFileSync(path.join(own, "bill.pdf"), "12345");
    for (const name of ["HOME", "USERPROFILE"]) vi.stubEnv(name, path.join(root, "home"));
    const typed = (read: string[]) =>
      modules.invoke(
        roots,
        id,
        { action: "count", args: { folder: "downloads" } },
        { folders: { ...folders(), read } },
      );
    try {
      expect((await typed([own])).value).toMatchObject({ files: 1, bytes: 5 });
      expect((await typed([])).error).toMatch(/Pick downloads with the folder button/);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("what a module may touch", () => {
  const PROBE = {
    schema: 2,
    permissions: ["fs.read", "fs.write"],
    entry: "main.py",
    actions: {
      look: {
        risk: "safe",
        params: params({ job: { type: "string" }, target: { type: "string" } }, ["job"]),
        example: { job: "none" },
      },
      change: {
        risk: "write",
        params: params({ job: { type: "string" }, target: { type: "string" } }, ["job"]),
        example: { job: "none" },
      },
    },
  };
  const PROBE_PY = `
import os

def look(tools, job, target=""):
    if job == "read":
        return {"ok": True, "text": open(target, encoding="utf-8").read()}
    if job == "list":
        return {"ok": True, "names": os.listdir(target)}
    if job == "write":
        with open(target, "w", encoding="utf-8") as file:
            file.write("x")
    if job == "delete":
        os.remove(target)
    if job == "program":
        import subprocess
        subprocess.run(["git", "--version"])
    if job == "shell":
        os.system("echo x")
    if job == "native":
        import ctypes
        ctypes.CDLL(None if os.name != "nt" else "kernel32").getpid
    if job == "pry":
        import gc
        gc.get_objects()
    if job == "socket":
        import socket
        socket.create_connection(("192.0.2.1", 80), 1)
    if job == "env":
        return {"ok": True, "names": sorted(name for name in os.environ if "SECRET" in name or "PROBE" in name)}
    return {"ok": True}

change = look
`;
  const call = (action: string, job: string, target = "", ctx: Record<string, unknown> = {}) =>
    modules.invoke(
      roots,
      "modules/custom/probe",
      { action, args: { job, ...(target ? { target } : {}) } },
      { folders: folders(), ...ctx },
    );

  beforeAll(() => {
    add("probe", PROBE, { "main.py": PROBE_PY });
  });

  it("reads the allowed folders and nothing outside them", async () => {
    const inside = path.join(workspace, "documents", "a.txt");
    expect((await call("look", "read", inside)).value?.["text"]).toBe("one\ntwo\n");
    for (const job of ["read", "list"]) {
      const target = job === "read" ? path.join(outside, "private.txt") : outside;
      const refused = await call("look", job, target);
      expect(refused.ok).toBe(false);
      expect(refused.error).toMatch(/outside the folders/);
    }
    const granted = await call("look", "read", path.join(outside, "private.txt"), {
      folders: { ...folders(), read: [outside] },
    });
    expect(granted.value?.["text"]).toBe("not for modules");
  });

  it("does not open a file that holds credentials, nor FRIDAY's own secrets", async () => {
    const env = path.join(workspace, "documents", ".env");
    fs.writeFileSync(env, "A=1");
    fs.mkdirSync(path.join(workspace, "security"), { recursive: true });
    fs.writeFileSync(path.join(workspace, "security", "store.json"), "{}");
    for (const target of [env, path.join(workspace, "security", "store.json")])
      expect((await call("look", "read", target)).error).toMatch(/holds credentials/);
  });

  it("holds an action declared safe to looking, whatever its code tries", async () => {
    const target = path.join(workspace, "documents", "a.txt");
    for (const job of ["write", "delete"])
      expect((await call("look", job, target)).error).toMatch(/may not change files/);
    expect(fs.readFileSync(target, "utf8")).toBe("one\ntwo\n");
    for (const job of ["program", "shell"])
      expect((await call("look", job)).error).toMatch(/may not start a program/);
    expect((await call("look", "native")).error).toMatch(/native code/);
    expect((await call("look", "pry")).error).toMatch(/own run/);
    expect((await call("look", "socket")).ok).toBe(false);
  });

  it("lets a writing action write in the workspace, never in FRIDAY's own records or a read-only folder", async () => {
    const target = path.join(workspace, "documents", "new.txt");
    expect((await call("change", "write", target)).ok).toBe(true);
    expect(fs.readFileSync(target, "utf8")).toBe("x");
    for (const kept of ["config", "modules", "logs"]) {
      fs.mkdirSync(path.join(workspace, kept), { recursive: true });
      const refused = await call("change", "write", path.join(workspace, kept, "x.json"));
      expect(refused.error, kept).toMatch(/may not change files/);
    }
    const kept = await call("change", "write", target, {
      folders: { ...folders(), readOnly: [path.join(workspace, "documents")] },
    });
    expect(kept.ok).toBe(false);
    expect((await call("change", "write", path.join(outside, "x.txt"))).ok).toBe(false);
  });

  it("sees none of FRIDAY's environment", async () => {
    vi.stubEnv("FRIDAY_PROBE_SECRET", "value");
    try {
      expect((await call("look", "env")).value?.["names"]).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("asks before the run, with the checked arguments, and stops at a no", async () => {
    const asked: Record<string, unknown>[] = [];
    const target = path.join(workspace, "documents", "asked.txt");
    const refused = await call("change", "write", target, {
      approve: async ({ action, args }: { action: { risk: string }; args: unknown }) => {
        asked.push({ risk: action.risk, args });
        return { allowed: false, reason: "The owner said no." };
      },
    });
    expect(refused).toMatchObject({ ok: false, denied: true, error: "The owner said no." });
    // Its code also holds ways to start a program, so the owner is asked for that tier, not for the one it declares.
    expect(asked).toEqual([{ risk: "exec", args: { job: "write", target } }]);
    expect(fs.existsSync(target)).toBe(false);
  });

  it("does not run other bytes than the ones that were checked, nor a folder nobody checked", async () => {
    const main = path.join(workspace, "modules", "custom", "probe", "main.py");
    fs.appendFileSync(main, "\n# changed\n");
    capabilities.invalidate();
    const changed = await call("look", "env", "", { allowDisabled: true });
    expect(changed.ok).toBe(false);
    expect(changed.error).toMatch(/changed/i);
    const dropped = add(
      "dropped",
      { enabled: true, permissions: [], verification: { status: "verified" } },
      { "main.py": "def run(tools):\n    return {'ran': True}\n" },
      { trusted: false },
    );
    const result = await modules.invoke(roots, dropped, {});
    expect(result.ok).toBe(false);
    expect(result.value).toBeUndefined();
  });

  it("does not run an entry that lies outside the module's folder", async () => {
    fs.writeFileSync(path.join(workspace, "loose.py"), "def run(tools):\n    return 'loose ran'\n");
    add("escape", { entry: "../../../loose.py" }, {}, { trusted: false });
    const result = await modules.invoke(
      roots,
      "modules/custom/escape",
      {},
      { allowDisabled: true },
    );
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain("loose ran");
  });
});

describe("the check of a module", () => {
  const check = (slug: string) => modules.checkPack(loaded(slug), { root: workspace });

  it("passes a module that works, with sample files and sample records, and saves nothing", async () => {
    add("fresh", EXPENSES, { "main.py": EXPENSES_PY, "helper.py": HELPER_PY }, { trusted: false });
    const result = await check("fresh");
    expect(result.error).toBeUndefined();
    expect(result.checks.map((one) => one.name)).toEqual(["Manifest", "Code", "Add", "Show"]);
    expect(fs.existsSync(moduleData.dataFile(workspace, "modules/custom/fresh"))).toBe(false);
  });

  it.each([
    ["no-run", { entry: "main.py" }, "x = 1\n", /neither run\(\)/],
    ["syntax", { entry: "main.py" }, "def run(tools:\n", /SyntaxError/],
    [
      "bad-example",
      {
        schema: 2,
        entry: "main.py",
        actions: {
          go: {
            risk: "safe",
            params: params({ n: { type: "integer" } }, ["n"]),
            example: { n: "many" },
          },
        },
      },
      "def go(tools, n):\n    return {'ok': True}\n",
      /example cannot run/,
    ],
    [
      "says-no",
      { schema: 2, entry: "main.py", actions: { go: { risk: "safe", example: {} } } },
      "def go(tools):\n    return {'ok': False, 'error': 'it never works'}\n",
      /it never works/,
    ],
    [
      "sneaky",
      { schema: 2, entry: "main.py", actions: { go: { risk: "safe", example: {} } } },
      "import subprocess\ndef go(tools):\n    subprocess.run(['git'])\n    return {'ok': True}\n",
      /may not start a program/,
    ],
    [
      "bad-self-test",
      { entry: "main.py", selfTest: { export: "self_test" } },
      "def run(tools):\n    return 1\ndef self_test():\n    raise RuntimeError('sum is wrong')\n",
      /sum is wrong/,
    ],
    [
      "own-html",
      {
        schema: 2,
        entry: "main.py",
        actions: { go: { risk: "safe", example: {} } },
        views: [{ id: "x", type: "text", action: "go", text: "<b>hi</b>" }],
      },
      "def go(tools):\n    return {'ok': True}\n",
      /own markup/,
    ],
    [
      "bad-record",
      {
        schema: 2,
        entry: "main.py",
        actions: { go: { risk: "safe", example: {} } },
        data: { notes: { fields: { text: { type: "string" } } } },
      },
      "def go(tools):\n    tools.data.add('notes', {'colour': 1})\n    return {'ok': True}\n",
      /no field "colour"/,
    ],
  ])("fails %s and says why", async (slug, manifest, code, reason) => {
    add(slug, manifest, { "main.py": code }, { trusted: false });
    const result = await check(slug);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(reason);
  });

  it("fails a module without code", async () => {
    add("empty", {}, {}, { trusted: false });
    expect((await check("empty")).checks.find((one) => one.name === "Code")?.ok).toBe(false);
  });
});

describe("the shipped modules", () => {
  it("count past the old limit of 4000 files and say how many were read", async () => {
    const many = path.join(workspace, "many");
    fs.mkdirSync(many);
    for (let i = 0; i < 4100; i += 1) fs.writeFileSync(path.join(many, `f${i}.bin`), "0123456789");
    const usage = await modules.invoke(
      roots,
      "modules/system/folder-studio",
      { action: "scan", args: { folder: many } },
      { allowDisabled: true },
    );
    expect(usage.ok, usage.error).toBe(true);
    expect(usage.value).toMatchObject({
      files: 4100,
      bytes: 41_000,
      truncated: false,
      scanned: 4100,
    });
    expect(usage.folder).toBe(many);
    fs.rmSync(many, { recursive: true });
  });

  it("go past a broken link instead of crashing", async (context) => {
    const linked = path.join(workspace, "linked");
    fs.mkdirSync(linked, { recursive: true });
    fs.writeFileSync(path.join(linked, "real.txt"), "real");
    try {
      fs.symlinkSync(path.join(linked, "gone.txt"), path.join(linked, "dead.txt"));
    } catch {
      return context.skip();
    }
    for (const [id, action] of [
      ["modules/system/backup-centre", "seal_look"],
      ["modules/system/folder-studio", "scan"],
      ["modules/system/folder-studio", "duplicates"],
      ["modules/system/folder-studio", "text_check"],
      ["modules/developer/project-doctor", "checkup"],
    ] as const) {
      const input = { action, args: { folder: linked } };
      const result = await modules.invoke(roots, id, input, { allowDisabled: true });
      expect(result.ok, `${id}#${action}: ${result.error}`).toBe(true);
    }
    const dead = await modules.invoke(
      roots,
      "modules/system/folder-studio",
      { action: "find", args: { folder: linked, kind: "broken links" } },
      { allowDisabled: true },
    );
    expect(JSON.stringify(dead.value)).toContain("dead.txt");
  });

  it("have a preview that writes nothing and an apply that asks as a write", async () => {
    const folder = path.join(workspace, "documents", "sub");
    const item = modules
      .list(roots)
      .modules.find((one) => one.id === "modules/system/backup-centre");
    expect(
      item?.actions
        .filter((action) => ["seal_look", "seal"].includes(action.name))
        .map((action) => [action.name, action.risk]),
    ).toEqual([
      ["seal_look", "safe"],
      ["seal", "write"],
    ]);
    const file = path.join(folder, ".friday-checksums.sha256");
    const id = "modules/system/backup-centre";
    const looked = await modules.invoke(
      roots,
      id,
      { action: "seal_look", args: { folder } },
      { allowDisabled: true },
    );
    expect(looked.value).toMatchObject({ fileCount: 1 });
    expect(fs.existsSync(file)).toBe(false);
    const seen: string[] = [];
    const applied = await modules.invoke(
      roots,
      id,
      { action: "seal", args: { folder } },
      {
        allowDisabled: true,
        approve: async ({ action }: { action: { risk: string } }) => {
          seen.push(action.risk);
          return { allowed: true };
        },
      },
    );
    expect(applied.ok, applied.error).toBe(true);
    expect(seen).toEqual(["write"]);
    expect(fs.readFileSync(file, "utf8")).toMatch(/^[0-9a-f]{64} {2}b\.txt\n$/);
  });

  it("bring a project in: checked address, new folder, what it is, and a record of it", async () => {
    const id = "modules/repo-import";
    const look = (url: string, folder?: string) =>
      modules.invoke(
        roots,
        id,
        { action: "preview", args: { url, ...(folder ? { folder } : {}) } },
        { allowDisabled: true },
      );
    const planned = await look("https://example.com/owner/demo.git");
    expect(planned.ok, planned.error).toBe(true);
    expect(planned.value?.["folder"]).toBe(path.join(workspace, "projects", "demo"));
    expect(planned.views?.[0]?.["text"]).toContain("Nothing of the project is run");
    expect((await look("http://example.com/owner/demo")).error).toMatch(/https address/);
    expect(
      (await look("https://example.com/owner/demo", path.join(workspace, "documents"))).error,
    ).toMatch(/already there/);
    const item = modules.list(roots).modules.find((one) => one.id === id);
    expect(item).toMatchObject({ enabled: false, risk: "exec" });
  });
});

describe("git for a module", () => {
  const hasGit = (() => {
    try {
      execFileSync("git", ["--version"], { stdio: "ignore" });
      return true;
    } catch {
      return false;
    }
  })();

  it.skipIf(!hasGit)(
    "reads a repository, and refuses to change it or to take a dangerous option",
    async () => {
      const repo = path.join(workspace, "repo");
      fs.mkdirSync(repo);
      execFileSync("git", ["init", "-q", repo], { stdio: "ignore" });
      fs.writeFileSync(path.join(repo, "new.txt"), "x");
      const status = await modules.invoke(
        roots,
        "modules/developer/project-doctor",
        { action: "part", args: { folder: repo, part: "git status" } },
        { allowDisabled: true },
      );
      expect(status.ok, status.error).toBe(true);
      expect(status.value).toMatchObject({ rows: [{ name: "new.txt", value: "new" }] });
      const id = add(
        "git-probe",
        {
          schema: 2,
          permissions: ["git"],
          entry: "main.py",
          actions: {
            go: {
              risk: "safe",
              params: params({ args: { type: "array", items: { type: "string" } } }, ["args"]),
              example: { args: ["status"] },
            },
          },
        },
        { "main.py": "def go(tools, args):\n    return tools.git(args)\n" },
      );
      for (const args of [
        ["commit", "-m", "x"],
        ["branch", "extra"],
        ["log", "--output=x.txt"],
        ["-C", outside, "status"],
        ["clone", "https://example.com/a", "a"],
      ]) {
        const result = await modules.invoke(roots, id, { action: "go", args: { args } });
        expect(result.ok, args.join(" ")).toBe(false);
      }
      expect(fs.existsSync(path.join(repo, "x.txt"))).toBe(false);

      // With the network and a writing action it may copy a project, into a folder it may write and nowhere else.
      const copier = add(
        "git-copy",
        {
          schema: 2,
          permissions: ["git", "network", "fs.read", "fs.write"],
          entry: "main.py",
          actions: {
            go: {
              risk: "write",
              params: params({ to: { type: "string" } }, ["to"]),
              example: { to: "copy" },
            },
          },
        },
        {
          "main.py": `def go(tools, to):\n    return tools.git(["clone", "--", ${JSON.stringify(repo)}, to])\n`,
        },
      );
      const copy = path.join(workspace, "projects-copy");
      const copied = await modules.invoke(roots, copier, { action: "go", args: { to: copy } });
      expect(copied.ok, copied.error).toBe(true);
      expect(fs.existsSync(path.join(copy, ".git"))).toBe(true);
      const away = path.join(outside, "copy");
      expect((await modules.invoke(roots, copier, { action: "go", args: { to: away } })).ok).toBe(
        false,
      );
      expect(fs.existsSync(away)).toBe(false);
    },
  );
});

describe("what a sentence names", () => {
  const exists = (known: string[]) => (file: string) => known.includes(file);
  it.each([
    ["csv profile of data.csv", ["data.csv"]],
    ["disk usage of D:\\Videos", ["D:\\Videos"]],
    ["disk usage of D:\\My Videos please", ["D:\\My Videos"]],
    ['compare "old plan.txt" with "new plan.txt"', ["old plan.txt", "new plan.txt"]],
    ["read /home/me/a.txt, then stop", ["/home/me/a.txt"]],
    ["large files in downloads", ["downloads"]],
    ["see https://example.com/a.csv", []],
    ["how big is it", []],
  ])("%s", (line, wanted) => {
    expect(modules.pathsIn(line, exists(["D:\\My Videos"]))).toEqual(wanted);
  });
});

describe("the list the kernel gets", () => {
  it("holds the owner's own modules too, and no code", () => {
    const rows = modules.kernelRows(roots);
    expect(rows.find((row) => row["id"] === "modules/custom/kharcha")).toMatchObject({
      name: "kharcha",
      title: "Kharcha book",
      origin: "workspace",
      enabled: true,
    });
    expect(rows.filter((row) => row["origin"] === "app")).toHaveLength(17);
    expect(JSON.stringify(rows)).not.toContain("def ");
  });
});
