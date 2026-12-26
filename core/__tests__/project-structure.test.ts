/**
 * The checkout must stay arranged after every upgrade: no re-introduced
 * duplicates, no missing canonical folders, no compiled junk committed.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const arranger = require("../../scripts/arrange-project.cjs") as {
  loadManifest: () => { trees: Record<string, { folders: string[] }> };
  declaredFolders: (m: unknown) => string[];
  inspect: () => {
    missing: string[];
    duplicates: { path: string }[];
    junk: string[];
    faults: { rule: string; path: string }[];
  };
  faults: (files?: string[] | null) => { rule: string; path: string; say: string }[];
};
const contract = require("../../electron/friday-contract.cjs") as {
  foldersToMake: () => { path: string; by?: string }[];
};

describe("project structure", () => {
  const report = arranger.inspect();

  it("declares every canonical folder exactly once", () => {
    const folders = arranger.declaredFolders(arranger.loadManifest());
    expect(folders.length).toBeGreaterThan(80);
    expect(new Set(folders).size).toBe(folders.length);
  });

  it("has no missing folders", () => {
    expect(report.missing).toEqual([]);
  });

  it("keeps no empty folder in Git: each folder setup makes names the file that uses it", () => {
    const root = path.resolve(__dirname, "..", "..");
    const made = contract.foldersToMake();
    expect(made.length).toBeGreaterThan(60);
    for (const row of made) {
      expect(row.by, row.path).toBeTruthy();
      expect(fs.existsSync(path.join(root, row.by!)), `${row.path} by ${row.by}`).toBe(true);
    }
    for (const folder of ["memory/", "projects/", "library/", "downloads/", "config/security/"])
      expect(made.map((row) => row.path)).toContain(folder);
  });

  it("the tracked files are clean: a class for each, no double, no left-over, nothing unused, generated parts true", () => {
    expect(report.faults).toEqual([]);
  });

  it("names the repository-root packages the kernel imports so ruff sorts them the same everywhere", () => {
    // ruff treats memory/, modules/ and tools/ as first party only while the
    // folder exists; the setting makes kernel/main.py sort the same on a clone.
    const ruff = fs.readFileSync(path.resolve(__dirname, "..", "..", "ruff.toml"), "utf8");
    expect(ruff).toMatch(/known-first-party\s*=\s*\["memory",\s*"modules",\s*"tools"\]/);
  });

  it("has no duplicated implementations", () => {
    expect(report.duplicates.map((d) => d.path)).toEqual([]);
  });

  it("has no build junk in the checkout", () => {
    expect(report.junk).toEqual([]);
  });
});
