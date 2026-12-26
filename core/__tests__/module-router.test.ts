import { createRequire } from "node:module";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  candidateModules,
  chooseModules,
  lastModuleScoredCount,
  pickModules,
} from "../../src/lib/friday/brain/module-choice";
import { routeModules, setModuleInvokeHost } from "../../src/lib/friday/brain/module-router";
import type { ModulePackManifest } from "../../src/lib/friday/brain/module-forge";

const require_ = createRequire(import.meta.url);
const runtime = require_("../../electron/modules.cjs") as {
  list: (roots: { appRoot: string; workspaceRoot: null }) => { modules: ModulePackManifest[] };
};
/** Every shipped module, switched on: the worst case for a line that means none of them. */
const shipped = runtime
  .list({ appRoot: path.resolve(__dirname, "../.."), workspaceRoot: null })
  .modules.map((item) => ({ ...item, enabled: true }));

const pack = (
  id: string,
  name: string,
  description: string,
  extra: Partial<ModulePackManifest> = {},
): ModulePackManifest => ({
  id,
  name,
  description,
  category: "developer",
  permissions: ["fs.read"],
  risk: "safe",
  inputs: ["folder"],
  enabled: true,
  ...extra,
});

afterEach(() => setModuleInvokeHost(null));

describe("module router", () => {
  it("weighs only the modules that share a word with the request", () => {
    const catalog = [
      pack("modules/system/folder-inventory", "Folder inventory", "Shallow inventory of a folder"),
      pack("modules/developer/package-scripts", "Package scripts", "List npm script names"),
      pack("modules/developer/git-status-report", "Git status report", "Summarise git status"),
    ];
    const hits = candidateModules("please folder-inventory this workspace", catalog);
    expect(hits.map((item) => item.id)).toContain("modules/system/folder-inventory");
    expect(candidateModules("good morning friday", catalog)).toEqual([]);
    expect(chooseModules("good morning friday", catalog)).toEqual([]);
    expect(lastModuleScoredCount()).toBe(0);
  });

  it("runs named modules in sequence and skips disabled or write modules", () => {
    const catalog = [
      pack("modules/system/folder-inventory", "Folder inventory", "Shallow inventory of a folder"),
      pack("modules/developer/package-scripts", "Package scripts", "List npm script names"),
      pack("modules/developer/project-scaffold", "Project scaffold", "Write a project tree", {
        risk: "write",
      }),
      pack("modules/developer/sqlite-inspect", "Sqlite inspect", "Read-only sqlite inspector", {
        enabled: false,
      }),
    ];
    const names = (line: string) => chooseModules(line, catalog).map((item) => item.name);
    expect(names("Folder inventory then Package scripts")).toEqual([
      "Folder inventory",
      "Package scripts",
    ]);
    expect(names("folder inventory and package scripts")).toHaveLength(2);
    expect(names("Project scaffold")).toEqual([]);
    expect(names("Sqlite inspect")).toEqual([]);
  });

  it("skips named modules that cannot run or failed health", () => {
    const catalog = [
      pack("modules/broken/no-entry", "Broken pack", "Has no main.py", { runnable: false }),
      pack("modules/broken/unhealthy", "Unhealthy pack", "Failed health", { healthy: false }),
      pack("modules/system/folder-inventory", "Folder inventory", "Shallow inventory of a folder"),
    ];
    expect(chooseModules("Broken pack", catalog)).toEqual([]);
    expect(chooseModules("Unhealthy pack", catalog)).toEqual([]);
    expect(chooseModules("Folder inventory", catalog).map((item) => item.id)).toEqual([
      "modules/system/folder-inventory",
    ]);
  });

  it.each([
    "What is the status of my order?",
    "Send a report to Ravi about the meeting",
    "play some media on the speaker",
    "show me the news headlines table",
    "write an email to Priya",
    "explain how a large language model works",
    "my recent holidays were great",
    "I lost my car license",
    "kya backup zaroori hai?",
    "tell me about docker images",
    "please check the package delivery",
    "what is the best way to normalize my sleep",
    "schedule a workflow review tomorrow",
    "make a list of documents I need for passport",
    "do not run disk usage",
    "disk usage mat chalao",
    "mera laptop slow hai",
    "create an image of a cat",
    "how do I read a hosts file",
    "summary of the coverage of cricket",
    "what is a secret santa",
    "open the browser and check url",
  ])("starts nothing for: %s", (line) => {
    expect(chooseModules(line, shipped).map((item) => item.id)).toEqual([]);
  });

  it.each([
    ["disk usage dikhao", "folder-studio"],
    ["csv profile of data.csv", "data-workbench"],
    ["run the module json keys", "data-workbench"],
    ["show large files", "folder-studio"],
    ["zip contents of a.zip", "data-workbench"],
    ["mera hisab kholo", "hisab"],
    ["show every bill and renewal in one table", "bills-and-renewals"],
    ["backup centre kholo", "backup-centre"],
    ["मेरे कौन से कागज़ खत्म होने वाले हैं", "personal-papers"],
  ])("finds the module for: %s", (line, slug) => {
    expect(chooseModules(line, shipped).map((item) => item.id.split("/").pop())).toEqual([slug]);
  });

  it("starts the action that looks, never the one that changes files", () => {
    for (const line of ["project import module", "backup centre kholo", "open the document desk"]) {
      const [pick] = pickModules(line, shipped);
      expect(pick?.pick.action?.risk, line).toBe("safe");
    }
  });

  it("hands over the file it was told, and asks for a folder nobody named", async () => {
    const calls: { id: string; input: unknown }[] = [];
    setModuleInvokeHost({
      list: async () => shipped,
      invoke: async (id, input) => {
        calls.push({ id, input });
        return { ok: true, value: { ok: true }, ms: 1 };
      },
    });
    const [profile] = await routeModules("open data.csv in the data workbench");
    expect(profile?.ok).toBe(true);
    expect(calls).toEqual([
      {
        id: "modules/developer/data-workbench",
        input: { action: "open", args: { path: "data.csv" } },
      },
    ]);
    const [usage] = await routeModules("disk usage dikhao");
    expect(usage).toMatchObject({ ok: false, skipped: true, needsInput: ["folder"] });
    expect(usage?.detail).toContain("which folder");
    expect(calls).toHaveLength(1);
    await routeModules("disk usage of the workspace");
    expect(calls[1]?.input).toMatchObject({ args: { folder: "." } });
  });
});
