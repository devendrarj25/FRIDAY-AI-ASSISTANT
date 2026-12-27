/**
 * `capabilities:list` never holds the main thread: the IPC answers through the sliced `listAsync`, and a validation
 * without a watcher (the stat fingerprint) is sliced one tree at a time, like a scan. The renderer's callers asking at
 * the same moment share one round trip (desktop.ts safeCall, keyed by the channel).
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { TEMP_RM_OPTIONS } from "./helpers/temp-dir";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const caps = require_("../../electron/capabilities.cjs") as {
  list: (r: Record<string, unknown>) => { items: unknown[] };
  listAsync: (
    r: Record<string, unknown>,
    o?: { slicer?: { check: () => Promise<void> | null } },
  ) => Promise<{ items: unknown[] }>;
  resetIndex: () => void;
};

describe("capabilities:list off the main thread", () => {
  it("the IPC handler answers through listAsync, not the synchronous list", () => {
    const main = fs.readFileSync(path.join(root, "electron/main.cjs"), "utf8");
    const from = main.indexOf('ipcMain.handle("capabilities:list"');
    const body = main.slice(from, main.indexOf("\n);", from));
    expect(body).toContain("capabilityFeed.list(ask.since)");
    expect(body).toContain("listCapabilitiesWithRuns()");
    const at = main.indexOf("const listCapabilitiesWithRuns = async");
    const read = main.slice(at, main.indexOf("\n};", at));
    expect(read).toContain("await capabilityIndex.listAsync(roots)");
    expect(body + read).not.toContain("capabilityIndex.list(");
  });

  it("the renderer read goes through safeCall, which shares one call in flight per channel", () => {
    const feed = fs.readFileSync(path.join(root, "src/lib/friday/capability-feed.ts"), "utf8");
    expect(feed).toMatch(/safeCall<FeedAnswer \| CapabilityIndex \| null>\(\s*"capabilities:list"/);
    const trees = fs.readFileSync(path.join(root, "src/lib/friday/capability-trees.ts"), "utf8");
    expect(trees).not.toContain("api()?.listCapabilities");
    const desktop = fs.readFileSync(path.join(root, "src/lib/friday/desktop.ts"), "utf8");
    expect(desktop).toMatch(
      /const existing = inFlight\.get\(key\);\s*if \(existing\) return existing/,
    );
  });

  it("a validation without a watcher yields between the trees (the fingerprint is sliced)", async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "friday-caps-async-"));
    try {
      const appRoot = path.join(base, "app");
      const workspaceRoot = path.join(base, "ws");
      for (const tree of ["agents", "skills", "tools"]) {
        const dir = path.join(workspaceRoot, tree, "core", "one");
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ name: tree }));
      }
      fs.mkdirSync(appRoot, { recursive: true });
      caps.resetIndex();
      const first = await caps.listAsync({ appRoot, workspaceRoot });
      // A second read validates the scan by its fingerprint; count the slices it is offered.
      let checks = 0;
      const slicer = {
        check: () => {
          checks += 1;
          return null;
        },
      };
      const second = await caps.listAsync({ appRoot, workspaceRoot }, { slicer });
      expect(second.items).toEqual(first.items);
      expect(checks).toBeGreaterThanOrEqual(6);
    } finally {
      fs.rmSync(base, TEMP_RM_OPTIONS);
    }
  });
});
