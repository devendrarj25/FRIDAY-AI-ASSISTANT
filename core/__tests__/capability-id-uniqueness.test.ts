/**
 * Combined skills + tools + agents + modules + plugins discovery ids must be unique.
 * Fresh-install listing (appRoot only, no workspace) must already include
 * every shipped pack.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { LEGACY_IDS } from "./helpers/toolkit-catalog";

const RANK: Record<string, number> = { safe: 0, write: 1, exec: 2 };

const ROOT = path.resolve(__dirname, "../..");
const require_ = createRequire(import.meta.url);
type ListedAction = {
  name: string;
  key: string;
  risk: string;
  effectiveRisk: string;
  default: "on" | "ask" | "off";
  sensitive: boolean;
  enabled: boolean;
};
const capabilities = require_(path.join(ROOT, "electron/capabilities.cjs")) as {
  list: (roots: { appRoot?: string | null; workspaceRoot?: string | null }) => {
    items: {
      id: string;
      tree: string;
      enabled: boolean;
      risk: string;
      origin: string;
      actions?: ListedAction[];
    }[];
    aliasIndex: Record<string, { toolkitId: string }>;
  };
  resolveToolId: (
    roots: { appRoot?: string | null; workspaceRoot?: string | null },
    id: string,
  ) => { toolkitId: string } | null;
};

function walkNamed(dir: string, filename: string, out: string[] = []): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.name === "node_modules") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkNamed(full, filename, out);
    else if (entry.name === filename) out.push(full);
  }
  return out;
}

describe("combined capability ids and fresh-install listing", () => {
  it("has unique discovery ids across skills, tools, agents, modules, plugins, and workflows", () => {
    const skillFiles = walkNamed(path.join(ROOT, "skills"), "skill.json").filter(
      (file) => !file.includes(`${path.sep}node_modules${path.sep}`),
    );
    const toolFiles = walkNamed(path.join(ROOT, "tools"), "tool.json");
    const agentFiles = fs
      .readdirSync(path.join(ROOT, "agents", "core"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(ROOT, "agents", "core", entry.name, "manifest.json"))
      .filter((file) => fs.existsSync(file));
    const moduleFiles = walkNamed(path.join(ROOT, "modules"), "manifest.json");
    const pluginFiles = walkNamed(path.join(ROOT, "plugins"), "plugin.json");
    const workflowFiles = walkNamed(path.join(ROOT, "workflows"), "workflow.json");

    const ids: string[] = [];
    for (const file of skillFiles) {
      const rel = path.relative(path.join(ROOT, "skills"), path.dirname(file)).replace(/\\/g, "/");
      ids.push(`skills/${rel}`);
    }
    // A toolkit, each of its actions (`<toolkit>#<action>`) and each old single-purpose id it answers are all ids
    // a caller can name, so all of them must be unique.
    for (const file of toolFiles) {
      const rel = path.relative(path.join(ROOT, "tools"), path.dirname(file)).replace(/\\/g, "/");
      ids.push(`tools/${rel}`);
      const manifest = JSON.parse(fs.readFileSync(file, "utf8")) as {
        actions?: Record<string, unknown>;
        aliases?: Record<string, unknown>;
      };
      for (const action of Object.keys(manifest.actions ?? {})) ids.push(`tools/${rel}#${action}`);
      ids.push(...Object.keys(manifest.aliases ?? {}));
    }
    for (const file of agentFiles) {
      ids.push(`agents/core/${path.basename(path.dirname(file))}`);
    }
    for (const file of moduleFiles) {
      const rel = path.relative(path.join(ROOT, "modules"), path.dirname(file)).replace(/\\/g, "/");
      ids.push(`modules/${rel}`);
    }
    for (const file of pluginFiles) {
      const rel = path.relative(path.join(ROOT, "plugins"), path.dirname(file)).replace(/\\/g, "/");
      ids.push(`plugins/${rel}`);
    }
    for (const file of workflowFiles) {
      const rel = path
        .relative(path.join(ROOT, "workflows"), path.dirname(file))
        .replace(/\\/g, "/");
      ids.push(`workflows/${rel}`);
    }

    const seen = new Map<string, number>();
    for (const id of ids) seen.set(id, (seen.get(id) || 0) + 1);
    const dupes = [...seen.entries()].filter(([, n]) => n > 1).map(([id]) => id);
    expect(dupes, `duplicate discovery ids: ${dupes.join(", ")}`).toEqual([]);
    expect(ids.length).toBeGreaterThanOrEqual(200 + 165 + 90 + 70 + 70 + 110);
  });

  it("lists every shipped skill, tool, and agent on a fresh install (workspace unset)", () => {
    const listing = capabilities.list({ appRoot: ROOT, workspaceRoot: null });
    const { items } = listing;
    const skills = items.filter(
      (item) => item.tree === "skills" && item.id.startsWith("skills/custom/"),
    );
    const tools = items.filter((item) => item.tree === "tools");
    const agents = items.filter(
      (item) => item.tree === "agents" && item.id.startsWith("agents/core/"),
    );
    expect(skills.length).toBeGreaterThanOrEqual(200);
    // The tools are toolkits now: at least 165 actions between them, and every one of the 178 old single-purpose
    // ids still resolves to one of them.
    const toolActions = tools.flatMap((item) => item.actions ?? []);
    expect(toolActions.length).toBeGreaterThanOrEqual(165);
    const legacy = Object.keys(listing.aliasIndex).filter((id) => id.startsWith("tools/"));
    expect(legacy.length).toBeGreaterThanOrEqual(178);
    for (const id of LEGACY_IDS) {
      expect(
        capabilities.resolveToolId({ appRoot: ROOT, workspaceRoot: null }, id)?.toolkitId,
        id,
      ).toBe(listing.aliasIndex[id]?.toolkitId);
      expect(
        tools.some((item) => item.id === listing.aliasIndex[id]?.toolkitId),
        id,
      ).toBe(true);
    }
    expect(agents.length).toBeGreaterThanOrEqual(90);
    const ids = items.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
    // The safe skill catalog ships on (it is FRIDAY's built-in skill set); background agents stay off.
    // What FRIDAY does herself (web, files, system) is on too, and its row on the page is its real switch; only the one
    // that runs programs waits for the owner.
    for (const item of skills)
      expect(item.enabled, item.id).toBe(item.id !== "skills/system/sandbox.run");
    for (const item of agents) {
      expect(item.enabled, item.id).toBe(false);
    }
    // Tools ship by action: read-only actions on, actions that change something on but asking every time, anything
    // that runs code off, and every sensitive action off. A toolkit is on when one of its actions is.
    for (const item of tools) {
      const actions = item.actions ?? [];
      expect(actions.length, item.id).toBeGreaterThan(0);
      for (const action of actions) {
        const label = action.key;
        expect(action.enabled, label).toBe(action.default !== "off");
        if (action.sensitive) expect(action.enabled, label).toBe(false);
        if (action.risk === "exec") expect(action.enabled, label).toBe(false);
        if (action.enabled && action.risk !== "safe") expect(action.default, label).toBe("ask");
        // The tier the gate uses is never below the declared one (a kernel-backed action counts as exec until
        // the kernel reports its own tier, so it asks rather than runs).
        expect(RANK[action.effectiveRisk], label).toBeGreaterThanOrEqual(RANK[action.risk]!);
      }
      expect(item.enabled, item.id).toBe(actions.some((action) => action.enabled));
    }
    const modules = items.filter((item) => item.tree === "modules");
    expect(modules.length).toBeGreaterThanOrEqual(70);
    expect(modules.map((item) => item.id)).toEqual(
      expect.arrayContaining([
        "modules/repo-import",
        "modules/developer/project-scaffold",
        "modules/developer/stack-audit",
        "modules/developer/table-inspect",
        "modules/developer/data-normalize",
        "modules/developer/sqlite-inspect",
        "modules/system/log-inspect",
        "modules/developer/git-status-report",
        "modules/automation/checksum-manifest",
        "modules/communication/markdown-toc",
        "modules/ai/gguf-inventory",
        "modules/ui/html-headings",
      ]),
    );
    const enabledModules = modules.filter((item) => item.enabled);
    // Not even the project import: it writes a folder and starts git, so it waits for the owner.
    expect(enabledModules.map((item) => item.id)).toEqual([]);
    const pluginItems = items.filter((item) => item.tree === "plugins");
    expect(pluginItems.map((item) => item.id)).toEqual(
      expect.arrayContaining([
        "plugins/installed/friday-insight",
        "plugins/installed/day-brief",
        "plugins/installed/bill-radar",
        "plugins/installed/clipboard-brain",
        "plugins/installed/pc-health-guardian",
        "plugins/installed/project-resume",
        "plugins/installed/commit-secret-guard",
      ]),
    );
    // An id an older FRIDAY had belongs to exactly one plugin of today, and none of them is an id of today.
    const old = pluginItems.flatMap((item) => (item as { aliases?: string[] }).aliases ?? []);
    expect(old).toHaveLength(107);
    expect(new Set(old).size).toBe(107);
    expect(pluginItems.filter((item) => old.includes(item.id))).toEqual([]);
    const workflowItems = items.filter((item) => item.tree === "workflows");
    expect(workflowItems.length).toBeGreaterThanOrEqual(110);
    expect(workflowItems.map((item) => item.id)).toEqual(
      expect.arrayContaining([
        "workflows/saved/morning-briefing",
        "workflows/saved/workspace-cleanup",
        "workflows/saved/self-health",
        "workflows/saved/evening-wrapup",
        "workflows/saved/weekly-life-review",
      ]),
    );
    expect(workflowItems.filter((item) => item.enabled)).toEqual([]);
  });

  it("does not auto-enable write/exec packs; lists safe-but-disabled candidates", () => {
    const { items } = capabilities.list({ appRoot: ROOT, workspaceRoot: null });
    const section = items.filter((item) => ["skills", "agents"].includes(item.tree));
    const writeExecOn = section.filter((item) => item.enabled && item.risk !== "safe");
    // Two native skills change files: they are on like the tool actions of the same work, and ask before every run.
    expect(writeExecOn.map((item) => item.id).sort()).toEqual([
      "skills/system/file.organise",
      "skills/system/web.download",
    ]);
    expect(writeExecOn.every((item) => item.risk === "write")).toBe(true);
    const safeDisabled = section.filter((item) => item.risk === "safe" && !item.enabled);
    expect(safeDisabled.length).toBeGreaterThan(0);
    // Tool actions are judged one by one: nothing exec-tier or sensitive is on, a write action that is on still asks
    // (default "ask", never a silent run), and at least one read-only action ships on so FRIDAY can use her tools.
    const actions = items
      .filter((item) => item.tree === "tools")
      .flatMap((item) => item.actions ?? []);
    const execOn = actions.filter((action) => action.enabled && action.risk === "exec");
    expect(execOn.map((action) => action.key)).toEqual([]);
    const sensitiveOn = actions.filter((action) => action.enabled && action.sensitive);
    expect(sensitiveOn.map((action) => action.key)).toEqual([]);
    const silentWrite = actions.filter(
      (action) => action.enabled && action.risk !== "safe" && action.default !== "ask",
    );
    expect(silentWrite.map((action) => action.key)).toEqual([]);
    expect(
      actions.filter((action) => action.enabled && action.effectiveRisk === "safe").length,
    ).toBeGreaterThan(0);
  });
});
