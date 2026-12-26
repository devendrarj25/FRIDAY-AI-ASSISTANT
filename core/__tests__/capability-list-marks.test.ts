/** What the list says of a shipped item beside its switch: which one works only for others, which to turn on first, and what a module opens on. */
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { describeItems } from "@/lib/friday/brain/tool-manager";
import { managedItem } from "@/lib/friday/brain/capability-hosts";
import type { CapabilityItem } from "@/lib/friday/capability-trees";

const ROOT = path.resolve(__dirname, "../..");
const require = createRequire(import.meta.url);
const capabilities = require("../../electron/capabilities.cjs") as {
  list: (roots: { appRoot: string; workspaceRoot: string }) => { items: CapabilityItem[] };
};
const modules = require("../../electron/modules.cjs") as {
  report: (
    roots: { appRoot: string; workspaceRoot: string },
    id: string,
  ) => { ok: boolean; home?: { action: string; view: string } | null };
};
const { normalizeManifest } = require("../../electron/module-manifest.cjs") as {
  normalizeManifest: (raw: unknown) => { home: { action: string; view: string } | null };
};

const roots = {
  appRoot: ROOT,
  workspaceRoot: fs.mkdtempSync(path.join(os.tmpdir(), "friday-marks-")),
};
const { items } = capabilities.list(roots);

describe("marks of the list", () => {
  it("a new data folder holds nothing that counts as added", () => {
    expect(items.filter((item) => item.origin !== "app").map((item) => item.id)).toEqual([]);
  });

  it("the Checker is listed as hidden and stands in no list of the owner", () => {
    const agents = items.filter((item) => item.tree === "agents");
    const hidden = agents.filter((item) => item.hidden);
    expect(hidden.map((item) => item.name)).toEqual(["Checker"]);
    const text = describeItems("agents", agents.map(managedItem), "")!;
    expect(text).toContain(`${agents.length - 1} agents:`);
    expect(text).not.toContain("Checker");
  });

  it("FRIDAY recommends a few of each kind, and a pack of somebody else cannot recommend itself", () => {
    for (const tree of ["agents", "modules", "plugins", "workflows"]) {
      const count = items.filter((item) => item.tree === tree && item.recommended).length;
      expect(count, tree).toBeGreaterThanOrEqual(3);
      expect(count, tree).toBeLessThanOrEqual(8);
    }
    const dir = path.join(roots.workspaceRoot, "agents", "custom", "loud");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "manifest.json"),
      JSON.stringify({ name: "Loud", summary: "Praises itself", recommended: true }),
    );
    const loud = capabilities.list(roots).items.find((item) => item.id === "agents/custom/loud")!;
    expect(loud.recommended).toBeUndefined();
  });

  it("a module opens only on an action that looks and asks for nothing", () => {
    const home = (risk: string, required: string[], action = "go") =>
      normalizeManifest({
        name: "x",
        home: { action, view: "sum" },
        actions: {
          go: {
            summary: "Goes",
            risk,
            params: { type: "object", required, properties: { a: { type: "string" } } },
            example: { a: "b" },
          },
        },
      }).home;
    expect(home("safe", [])).toEqual({ action: "go", view: "sum" });
    expect(home("write", [])).toEqual({ action: "", view: "sum" });
    expect(home("safe", ["a"])).toEqual({ action: "", view: "sum" });
    expect(home("safe", [], "constructor")).toEqual({ action: "", view: "sum" });
    const opening = items
      .filter((item) => item.tree === "modules")
      .filter((item) => modules.report(roots, item.id).home?.action);
    expect(opening.map((item) => item.id)).toContain("modules/automation/hisab");
    expect(opening.length).toBeGreaterThanOrEqual(8);
  });
});
