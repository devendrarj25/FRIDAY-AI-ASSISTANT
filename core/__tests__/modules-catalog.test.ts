/**
 * The shipped modules: 16 mini apps and the project import. Each has a page of its own, words in three scripts, tools that
 * exist and stay in its tier, and passes its own check in the sandbox. Every id of the 75 small modules of before still
 * answers through the app that does its work now.
 */
import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { hasManagedPython } from "./helpers/environment";

const ROOT = path.resolve(__dirname, "../..");
const require = createRequire(import.meta.url);
const capabilities = require("../../electron/capabilities.cjs") as {
  list: (roots: { appRoot?: string | null; workspaceRoot?: string | null }) => {
    items: { id: string; tree: string; enabled: boolean; name: string; entry: string | null }[];
  };
  setEnabled: (roots: { workspaceRoot: string }, id: string, enabled: boolean) => { ok: boolean };
};

type Manifest = {
  title: string;
  summary: string;
  icon: string;
  phrases: string[];
  views: unknown[];
  workflows?: string[];
  aliases?: Record<
    string,
    {
      action: string;
      apply?: string;
      args?: Record<string, unknown>;
      names?: Record<string, string>;
    }
  >;
  actions: Record<
    string,
    { risk: string; uses?: string[]; params: { properties: Record<string, { enum?: unknown[] }> } }
  >;
};
type Resolve = (
  roots: unknown,
  id: string,
  input: unknown,
) => { ok: boolean; action?: { risk: string } };
const moduleManifest = require("../../electron/module-manifest.cjs") as {
  normalizeManifest: (raw: unknown) => { problems: string[] };
};
const tools = require("../../electron/tools.cjs") as { resolveAction: Resolve };
const pluginTool = (id: string) => {
  const [folder, name] = id.split("#") as [string, string];
  const file = path.join(ROOT, ...folder.split("/"), "plugin.json");
  const { tools: listed } = JSON.parse(fs.readFileSync(file, "utf8")) as {
    tools: { name: string; risk: string }[];
  };
  return listed.find((one) => one.name === name);
};
const ICONS = fs.readFileSync(
  path.join(ROOT, "src/components/friday/modules/module-icon.ts"),
  "utf8",
);

const APPS = [
  "modules/automation/bills-and-renewals",
  "modules/automation/creator-studio",
  "modules/automation/document-desk",
  "modules/automation/hisab",
  "modules/automation/invoice-gst-register",
  "modules/automation/job-board",
  "modules/automation/site-register",
  "modules/automation/study-room",
  "modules/communication/meeting-room",
  "modules/communication/reading-desk",
  "modules/developer/data-workbench",
  "modules/developer/project-doctor",
  "modules/repo-import",
  "modules/system/backup-centre",
  "modules/system/folder-studio",
  "modules/system/pc-health",
  "modules/system/personal-papers",
];

function walkNamed(dir: string, filename: string, out: string[] = []): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === "__pycache__") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkNamed(full, filename, out);
    else if (entry.name === filename) out.push(full);
  }
  return out;
}

function shippedModuleIds(): string[] {
  return walkNamed(path.join(ROOT, "modules"), "manifest.json").map((file) => {
    const rel = path.relative(path.join(ROOT, "modules"), path.dirname(file)).replace(/\\/g, "/");
    return `modules/${rel}`;
  });
}

function pythonBin(): string | null {
  for (const bin of ["python3", "python"]) {
    try {
      execFileSync(bin, ["-c", "import json"], { stdio: "ignore" });
      return bin;
    } catch {
      /* try next */
    }
  }
  return null;
}

function runPython(code: string, timeout = 120000) {
  const bin = pythonBin();
  expect(bin, "python3 is required to run module self-tests").toBeTruthy();
  return execFileSync(bin!, ["-c", code], { encoding: "utf8", timeout });
}

describe("shipped modules catalog", () => {
  it("lists every shipped module from appRoot, including repo-import at modules/<name>/", () => {
    const expected = shippedModuleIds();
    expect(expected.sort()).toEqual(APPS);
    const { items } = capabilities.list({ appRoot: ROOT, workspaceRoot: null });
    const modules = items.filter((item) => item.tree === "modules");
    const ids = modules.map((item) => item.id);
    for (const id of expected) expect(ids, id).toContain(id);
    const repo = modules.find((item) => item.id === "modules/repo-import");
    // It starts git and goes online, so like every other shipped module it is off until the owner turns it on.
    expect(repo?.enabled).toBe(false);
    expect(repo?.entry).toBe("main.py");
    expect(modules.filter((item) => item.enabled)).toEqual([]);
  });

  it("kernel discover finds one-level and two-level module manifests", () => {
    const expected = shippedModuleIds().map(
      (id) =>
        id
          .replace(/^modules\//, "")
          .split("/")
          .pop() as string,
    );
    const script = `
import json, sys
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, "kernel"))})
from modules import ModuleRegistry
reg = ModuleRegistry(Path(${JSON.stringify(path.join(ROOT, "modules"))}))
names = sorted(m["name"] for m in reg.discover())
print(json.dumps(names))
`;
    const names = JSON.parse(runPython(script)) as string[];
    expect(names).toEqual(expected.sort());
    expect(new Set(names).size).toBe(names.length);
  });

  it("every shipped module passes its own check in the sandbox it runs in", async () => {
    vi.spyOn(
      require("../../electron/sandbox-engines.cjs") as { ensureSelected: () => Promise<unknown> },
      "ensureSelected",
    ).mockResolvedValue({ id: "process", isolated: false });
    const { loadPack } = require("../../electron/tool-lifecycle.cjs") as {
      loadPack: (dir: string, tree: string) => Record<string, unknown>;
    };
    const { checkPack } = require("../../electron/modules.cjs") as {
      checkPack: (
        pack: unknown,
        deps: { root: string },
      ) => Promise<{ ok: boolean; checks: { name: string; ok: boolean; detail: string }[] }>;
    };
    const pictures = hasManagedPython("PIL");
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-module-check-"));
    try {
      const dirs = walkNamed(path.join(ROOT, "modules"), "manifest.json").map((file) =>
        path.dirname(file),
      );
      expect(dirs).toHaveLength(APPS.length);
      const failed: unknown[] = [];
      for (const dir of dirs) {
        const result = await checkPack(loadPack(dir, "modules"), { root });
        const tested = result.checks.some((check) => check.name === "Self-test" && check.ok);
        // A machine without the picture package says so in plain words; where the package is, the example has to work.
        const wrong = result.checks.filter(
          (check) =>
            !check.ok && (pictures || !/part of FRIDAY's Python is missing/.test(check.detail)),
        );
        if (wrong.length || !tested) failed.push([path.basename(dir), result.checks]);
      }
      expect(failed, JSON.stringify(failed)).toEqual([]);
    } finally {
      vi.restoreAllMocks();
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
  }, 180_000);

  it("capability enable override can turn two modules on without colliding ids", () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "friday-mod-enable-"));
    try {
      expect(
        capabilities.setEnabled(
          { workspaceRoot: workspace },
          "modules/developer/project-doctor",
          true,
        ).ok,
      ).toBe(true);
      expect(
        capabilities.setEnabled(
          { workspaceRoot: workspace },
          "modules/developer/data-workbench",
          true,
        ).ok,
      ).toBe(true);
      const { items } = capabilities.list({ appRoot: ROOT, workspaceRoot: workspace });
      const on = items.filter(
        (item) =>
          item.enabled &&
          (item.id === "modules/developer/project-doctor" ||
            item.id === "modules/developer/data-workbench"),
      );
      expect(on).toHaveLength(2);
    } finally {
      fs.rmSync(workspace, { recursive: true, force: true });
    }
  });

  const manifests = APPS.map((id) => ({
    id,
    manifest: JSON.parse(
      fs.readFileSync(path.join(ROOT, ...id.split("/"), "manifest.json"), "utf8"),
    ) as Manifest,
  }));

  it("has a title, a page of views, and words in English, Hinglish and Hindi for each", () => {
    const titles = new Set<string>();
    for (const { id, manifest } of manifests) {
      titles.add(manifest.title.toLowerCase());
      expect(manifest.summary.length, id).toBeGreaterThan(30);
      expect(manifest.views.length, id).toBeGreaterThan(4);
      const hindi = manifest.phrases.filter((one) => /\p{Script=Devanagari}/u.test(one));
      if (id !== "modules/repo-import") {
        expect(hindi.length, id).toBeGreaterThanOrEqual(3);
        expect(manifest.phrases.length - hindi.length, id).toBeGreaterThanOrEqual(6);
      }
      expect(moduleManifest.normalizeManifest(manifest).problems, id).toEqual([]);
      const { icon } = manifest;
      expect(ICONS, `${id}: ${icon}`).toMatch(new RegExp(`["\\s]${icon}"?: `));
    }
    expect(titles.size).toBe(APPS.length);
  });

  it("names only tools that are there, never of a higher tier than the action, and workflows that exist", () => {
    const roots = { appRoot: ROOT, workspaceRoot: null };
    const rank = { safe: 0, write: 1, exec: 2 } as Record<string, number>;
    for (const { id, manifest } of manifests) {
      for (const [name, action] of Object.entries(manifest.actions))
        for (const tool of action.uses ?? []) {
          const risk = tool.startsWith("plugins/")
            ? pluginTool(tool)?.risk
            : tools.resolveAction(roots, tool, {}).action?.risk;
          expect(Object.keys(rank), `${id}#${name}: ${tool}`).toContain(risk);
          expect(rank[risk!], `${id}#${name}: ${tool}`).toBeLessThanOrEqual(rank[action.risk]!);
        }
      for (const flow of manifest.workflows ?? [])
        expect(fs.existsSync(path.join(ROOT, ...flow.split("/"))), `${id}: ${flow}`).toBe(true);
    }
  });

  it("answers to every id of before with an action that exists, and keeps the owner's switch", () => {
    const old = manifests.flatMap(({ id, manifest }) =>
      Object.entries(manifest.aliases ?? {}).map(([alias, to]) => ({ id, alias, to, manifest })),
    );
    expect(old).toHaveLength(75);
    expect(new Set(old.map((one) => one.alias)).size).toBe(75);
    for (const { alias, to, manifest } of old) {
      expect(Object.keys(manifest.actions), alias).toContain(to.action);
      const properties = manifest.actions[to.action]!.params.properties;
      expect(manifest.actions[to.action]!.risk === "safe" || Boolean(to.names), alias).toBe(true);
      for (const [name, value] of Object.entries(to.args ?? {}))
        expect(properties[name]?.enum ?? [value], alias).toContain(value);
      if (to.apply) expect(manifest.actions[to.apply]?.risk, alias).toBe("write");
    }
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "friday-mod-old-"));
    try {
      const file = path.join(workspace, "config", "capabilities.json");
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ "modules/developer/csv-profile": true }));
      const { items } = capabilities.list({ appRoot: ROOT, workspaceRoot: workspace });
      const on = items.filter((item) => item.tree === "modules" && item.enabled);
      expect(on.map((item) => item.id)).toEqual(["modules/developer/data-workbench"]);
    } finally {
      fs.rmSync(workspace, { recursive: true, force: true });
    }
  });
});
