/**
 * Shipped modules: real manifests, real self_test / run(), kernel + Electron
 * discovery, and two modules can run together without sharing temp paths.
 */
import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

const ROOT = path.resolve(__dirname, "../..");
const require = createRequire(import.meta.url);
const capabilities = require("../../electron/capabilities.cjs") as {
  list: (roots: { appRoot?: string | null; workspaceRoot?: string | null }) => {
    items: { id: string; tree: string; enabled: boolean; name: string; entry: string | null }[];
  };
  setEnabled: (roots: { workspaceRoot: string }, id: string, enabled: boolean) => { ok: boolean };
};

const LEGACY = [
  "modules/repo-import",
  "modules/developer/project-scaffold",
  "modules/developer/stack-audit",
  "modules/developer/table-inspect",
  "modules/developer/data-normalize",
  "modules/developer/sqlite-inspect",
  "modules/system/log-inspect",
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
    expect(expected.length).toBeGreaterThanOrEqual(70);
    const { items } = capabilities.list({ appRoot: ROOT, workspaceRoot: null });
    const modules = items.filter((item) => item.tree === "modules");
    const ids = modules.map((item) => item.id);
    for (const id of expected) expect(ids, id).toContain(id);
    for (const id of LEGACY) expect(ids, id).toContain(id);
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
    expect(names).toEqual(
      expect.arrayContaining(LEGACY.map((id) => id.split("/").pop() as string)),
    );
    expect(names).toEqual(
      expect.arrayContaining(["git-status-report", "checksum-manifest", "gguf-inventory"]),
    );
    expect(names).toHaveLength(expected.length);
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
      ) => Promise<{ ok: boolean; checks: { name: string; ok: boolean }[] }>;
    };
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-module-check-"));
    try {
      const dirs = walkNamed(path.join(ROOT, "modules"), "manifest.json").map((file) =>
        path.dirname(file),
      );
      expect(dirs.length).toBeGreaterThanOrEqual(70);
      const failed: unknown[] = [];
      for (const dir of dirs) {
        const result = await checkPack(loadPack(dir, "modules"), { root });
        const tested = result.checks.some((check) => check.name === "Self-test" && check.ok);
        if (!result.ok || !tested) failed.push([path.basename(dir), result.checks]);
      }
      expect(failed, JSON.stringify(failed)).toEqual([]);
    } finally {
      vi.restoreAllMocks();
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
  }, 180_000);

  it("runs two modules at once with isolated temp prefixes (no shared path)", () => {
    const a = path.join(ROOT, "modules", "developer", "project-scaffold", "main.py");
    const b = path.join(ROOT, "modules", "system", "log-inspect", "main.py");
    const script = `
import importlib.util, json, tempfile, os

def load(path, name):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    mod.register({"name": name, "version": "1"})
    return mod

a = load(${JSON.stringify(a)}, "project_scaffold")
b = load(${JSON.stringify(b)}, "log_inspect")
before = set(os.listdir(tempfile.gettempdir()))
ra = a.self_test({})
rb = b.self_test({})
after = set(os.listdir(tempfile.gettempdir()))
leftover = [name for name in (after - before) if name.startswith("friday-project-scaffold-") or name.startswith("friday-log-inspect-")]
print(json.dumps({"a": ra.get("ok"), "b": rb.get("ok"), "leftover": leftover}))
`;
    const out = JSON.parse(runPython(script));
    expect(out.a).toBe(true);
    expect(out.b).toBe(true);
    expect(out.leftover).toEqual([]);
  });

  it("capability enable override can turn two modules on without colliding ids", () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "friday-mod-enable-"));
    try {
      expect(
        capabilities.setEnabled(
          { workspaceRoot: workspace },
          "modules/developer/project-scaffold",
          true,
        ).ok,
      ).toBe(true);
      expect(
        capabilities.setEnabled({ workspaceRoot: workspace }, "modules/system/log-inspect", true)
          .ok,
      ).toBe(true);
      const { items } = capabilities.list({ appRoot: ROOT, workspaceRoot: workspace });
      const on = items.filter(
        (item) =>
          item.enabled &&
          (item.id === "modules/developer/project-scaffold" ||
            item.id === "modules/system/log-inspect"),
      );
      expect(on).toHaveLength(2);
    } finally {
      fs.rmSync(workspace, { recursive: true, force: true });
    }
  });
});
