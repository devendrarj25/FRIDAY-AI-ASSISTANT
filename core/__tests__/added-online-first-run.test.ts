/**
 * An added skill, agent or module that may go online asks once before its first run, as an added tool does; what a
 * module was given of the owner's private things stays private; and "remove with its data" removes a module's records.
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

type Any = any;
const require_ = createRequire(import.meta.url);
const capabilities = require_("../../electron/capabilities.cjs") as Any;
const tools = require_("../../electron/tools.cjs") as Any;
const runLog = require_("../../electron/capability-runs.cjs") as Any;
const moduleData = require_("../../electron/module-data.cjs") as Any;
const { withTools } = require_("../../electron/module-tools.cjs") as Any;

const REPO = path.resolve(__dirname, "../..");
const main = fs.readFileSync(path.join(REPO, "electron/main.cjs"), "utf8").replace(/\r\n/g, "\n");
let root = "";
let roots: Any;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-online-"));
  roots = { appRoot: REPO, workspaceRoot: root };
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

/** main's own function, with the real run log and the real list of items. */
function firstRunRisk(): (id: string, risk: string, online?: boolean) => string {
  const from = main.indexOf("function firstRunRisk(");
  const source = main.slice(from, main.indexOf("\n}", from) + 2);
  return new Function(
    "capabilityIndex",
    "capabilityRoots",
    "fridayTools",
    "getWorkspaceRoot",
    `${source}\nreturn firstRunRisk;`,
  )(
    capabilities,
    () => roots,
    tools,
    () => root,
  );
}
const add = (tree: string, code: string, extra: object = {}) => {
  const entry = tree === "skills" ? "skill.mjs" : "index.cjs";
  const pack = { tree, segment: "custom", slug: "looker", name: "Looker", summary: "Looks" };
  // A module is told from a tool by the actions it declares.
  const own = tree === "modules" ? { actions: { go: { title: "Go", risk: "safe" } } } : {};
  const done = capabilities.installPack(roots, { ...pack, ...own, entry, code, ...extra }, tree);
  expect(done.ok, done.error).toBe(true);
  return done.id as string;
};
const ASKS: Record<string, string> = {
  skills:
    "export async function run() { return { ok: true, a: await fetch('https://x.example') }; }",
  agents: "exports.plan = async () => { await fetch('https://x.example'); return { ok: true }; };",
  modules: "exports.go = async () => { await fetch('https://x.example'); return { ok: true }; };",
};

describe("the first run of something added that goes online", () => {
  it.each(Object.keys(ASKS))("of the kind %s is a question, once", (tree) => {
    const id = add(tree, ASKS[tree]!);
    const risk = firstRunRisk();
    expect(risk(id, "safe")).toBe("write");
    expect(risk(id, "exec")).toBe("exec");
    runLog.recordRun(root, { at: Date.now() + 1000, id, ok: true, decision: "allow" });
    expect(risk(id, "safe")).toBe("safe");
  });

  it("is no question for what stays on this PC or ships with FRIDAY, but one action that says it goes online is", () => {
    const id = add("modules", "exports.go = async () => ({ ok: true });");
    const risk = firstRunRisk();
    expect(risk(id, "safe")).toBe("safe");
    expect(risk(id, "safe", true)).toBe("write");
    expect(risk("modules/automation/hisab", "safe", true)).toBe("safe");
  });

  it("every door of these kinds weighs it", () => {
    const part = (from: string) => main.slice(main.indexOf(from), main.indexOf(from) + 3500);
    expect(part('ipcMain.handle("skills:invoke"')).toContain("firstRunRisk(skill?.capabilityId");
    expect(part("async function callAgent(")).toContain('firstRunRisk(item?.id, "safe")');
    expect(part('ipcMain.handle("modules:invoke"')).toContain(
      "firstRunRisk(item.id, action.risk, action.network)",
    );
  });
});

describe("a module and what is the owner's alone", () => {
  const TOOL = "tools/productivity/money-desk#summary";
  const run = async (hidden: boolean) => {
    let round = 0;
    const runner = withTools({
      added: true,
      describe: () => ({ risk: "safe", private: hidden }),
      call: async () => ({ ok: true, value: { total: 7 } }),
      runPack: async () => ({
        ok: true,
        result: {
          value: {
            value: [
              round++
                ? { ok: true, value: { total: 7 } }
                : { ok: true, value: { calls: [{ as: "month", tool: TOOL }] } },
            ],
          },
        },
      }),
    });
    const job = { op: "action", action: "go", args: {}, policy: { network: false } };
    return runner({
      pack: { derived: "safe" },
      calls: [{ input: { jobs: [{ ...job, manifest: { actions: { go: { uses: [TOOL] } } } }] } }],
    });
  };

  it("an answer made from a private tool is private, whatever the module says", async () => {
    expect((await run(true)).private).toBe(true);
    expect((await run(false)).private).toBeUndefined();
  });

  it("removing it with its data removes its records and the copy beside them; an undo brings them back", () => {
    const id = add("modules", "exports.go = async () => ({ ok: true });", {
      data: { bills: { title: "Bills", fields: { name: { type: "text" } } } },
    });
    const declared = {
      bills: {
        title: "Bills",
        key: "id",
        limit: 10,
        fields: { name: { type: "text", label: "Name" } },
      },
    };
    for (const name of ["Asha", "Ravi"])
      expect(
        moduleData.changeData(root, id, declared, [
          { op: "put", collection: "bills", record: { name } },
        ]).ok,
      ).toBe(true);
    const file = moduleData.dataFile(root, id) as string;
    const before = fs.readFileSync(file, "utf8");
    const gone = capabilities.uninstallPack(roots, id, { data: "remove" });
    expect(gone).toMatchObject({ ok: true, dataKept: false });
    expect(fs.readdirSync(path.dirname(file))).toEqual([]);
    expect(capabilities.undoUninstall(roots, gone.undo).ok).toBe(true);
    expect(fs.readFileSync(file, "utf8")).toBe(before);
  });
});
