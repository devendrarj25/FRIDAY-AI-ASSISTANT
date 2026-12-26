/**
 * The checkout must stay arranged after every upgrade: no re-introduced
 * duplicates, no missing canonical folders, no compiled junk committed.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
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

// Each question starts the real check once, and a busy machine is slow at that.
describe("a file of tomorrow", { timeout: 60_000 }, () => {
  const ROOT = path.resolve(__dirname, "..", "..");
  let root = "";
  const put = (rel: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), body);
  };
  const git = (...args: string[]) => {
    const run = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      cwd: root,
      encoding: "utf8",
    });
    expect(run.status, run.stderr).toBe(0);
  };
  /** The lines of the check about one path; the copy is a part of the repository, so other lines are not asked. */
  const said = (at: string, env: Record<string, string> = {}, ...args: string[]) =>
    spawnSync(process.execPath, ["scripts/arrange-project.cjs", ...args], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, CI: "", GITHUB_ACTIONS: "", ...env },
    })
      .stdout.split("\n")
      .filter((line) => line.includes(at))
      .join("\n");

  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-arrange-"));
    for (const dir of ["electron", "scripts", "config"])
      fs.cpSync(path.join(ROOT, dir), path.join(root, dir), { recursive: true });
    for (const file of [".gitignore", "electron-builder.yml", "AGENTS.md"])
      fs.copyFileSync(path.join(ROOT, file), path.join(root, file));
    git("init", "-q");
    git("add", "-A");
    git("commit", "-q", "-m", "one");
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  it("is caught without a class, and the line says what to do", () => {
    put("vision/eye.cjs", "module.exports = 1;\n");
    git("add", "vision");
    expect(said("vision/eye.cjs")).toMatch(
      /no row of PATHS[^\n]*row in PATHS[^\n]*npm run arrange/,
    );
    git("rm", "-rqf", "vision");
  });

  it("is caught in config/ too, where Git passes it by without a word", () => {
    put("config/new-thing.json", "{}");
    put("config/my-own-notes.json", "{}");
    put("scripts/reads-it.cjs", 'require("../config/new-thing.json");\n');
    git("add", "-A");
    expect(said("config/new-thing.json")).toMatch(/Git ignores it[^\n]*npm run arrange/);
    expect(said("my-own-notes")).toBe("");
    git("rm", "-qf", "scripts/reads-it.cjs");
    fs.rmSync(path.join(root, "config/new-thing.json"));
  });

  it("the record of an unexpected push to main is no fault: the workflow writes it", () => {
    put("recovery/20261227T010203Z.md", "# record\n");
    git("add", "recovery");
    expect(said("recovery/")).toBe("");
    git("rm", "-rqf", "recovery");
  });

  it("a new default setting and a file that went are asked for in the lists an update reads", () => {
    expect(said("seed-prints")).toBe("");
    expect(said("retired-files.json")).toBe("");
    fs.appendFileSync(path.join(root, "config/kernel.yaml"), "# new\n");
    git("rm", "-q", "scripts/voice-smoke.cjs");
    git("commit", "-q", "-a", "-m", "two");
    expect(said("seed-prints", { CI: "true" })).toContain("npm run arrange");
    // This copy's one version of the file is known already; another content is not.
    put("scripts/voice-smoke.cjs", "// another version\n");
    git("add", "-A");
    git("commit", "-q", "-m", "three");
    git("rm", "-q", "scripts/voice-smoke.cjs");
    git("commit", "-q", "-m", "four");
    expect(said("retired-files.json")).toMatch(/lacks \d+ version/);
    // A hosted run never fails on it, and its repair of the documents leaves the list alone.
    expect(said("retired-files.json", { CI: "true" })).toBe("");
    const list = () => fs.readFileSync(path.join(root, "scripts/retired-files.json"), "utf8");
    const before = list();
    said("x", { GITHUB_ACTIONS: "true" }, "--fix");
    expect(list()).toBe(before);
    said("x", {}, "--fix");
    expect(list()).not.toBe(before);
    expect(said("seed-prints")).toBe("");
  });
});
