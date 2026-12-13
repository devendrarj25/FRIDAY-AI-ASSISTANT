/**
 * The local twin of PR Validation's "Branch contains the current main" step. It is tested on
 * throwaway repositories in a temp folder (no dependence on this checkout's history or network).
 */
import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "../..");
const contained = require("../../scripts/check-main-contained.cjs") as {
  SKIP_EXIT: number;
  decide: (facts: Record<string, unknown>) => { status: string; detail: string };
  check: (opts: Record<string, unknown>) => { status: string; detail: string };
};

const temps: string[] = [];
function sh(cwd: string, ...args: string[]) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}
function commit(cwd: string, name: string) {
  fs.writeFileSync(path.join(cwd, name), name);
  sh(cwd, "add", name);
  sh(cwd, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", name);
}
/** An origin with main, and a clone of it. */
function pair() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-main-contained-"));
  temps.push(dir);
  const origin = path.join(dir, "origin");
  const clone = path.join(dir, "clone");
  fs.mkdirSync(origin);
  sh(origin, "init", "-q", "-b", "main");
  commit(origin, "a.txt");
  sh(dir, "clone", "-q", origin, clone);
  return { origin, clone };
}
afterAll(() => {
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
});

describe("main-contained decision", () => {
  it("passes when contained or already part of main, fails when behind, skips when unproven", () => {
    expect(contained.decide({ headInBase: true }).status).toBe("pass");
    expect(contained.decide({ headInBase: false, baseInHead: true }).status).toBe("pass");
    expect(contained.decide({ headInBase: false, baseInHead: true, refreshed: false }).status).toBe(
      "skip",
    );
    const behind = contained.decide({ headInBase: false, baseInHead: false, behind: 3 });
    expect(behind.status).toBe("fail");
    expect(behind.detail).toContain("3 commit(s) of main are not in this branch");
  });
});

describe("main-contained on real repositories", () => {
  it("passes on a fresh clone and on a branch ahead of main", () => {
    const { clone } = pair();
    expect(contained.check({ cwd: clone }).status).toBe("pass");
    sh(clone, "checkout", "-qb", "fix/x");
    commit(clone, "b.txt");
    expect(contained.check({ cwd: clone }).status).toBe("pass");
  });

  it("fails when main moved on, and passes again after merging main", () => {
    const { origin, clone } = pair();
    sh(clone, "checkout", "-qb", "fix/x");
    commit(clone, "b.txt");
    commit(origin, "c.txt");
    const stale = contained.check({ cwd: clone });
    expect(stale.status).toBe("fail");
    expect(stale.detail).toContain("1 commit(s) of main");
    sh(
      clone,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.invalid",
      "merge",
      "-q",
      "origin/main",
      "-m",
      "merge",
    );
    expect(contained.check({ cwd: clone }).status).toBe("pass");
  });

  it("still fails when behind and the remote cannot be reached; contained but unrefreshed is a skip", () => {
    const { origin, clone } = pair();
    sh(clone, "checkout", "-qb", "fix/x");
    commit(clone, "b.txt");
    commit(origin, "c.txt");
    sh(clone, "fetch", "-q", "origin", "main");
    fs.renameSync(origin, `${origin}-gone`);
    expect(contained.check({ cwd: clone }).status).toBe("fail");
    sh(clone, "reset", "-q", "--hard", "origin/main");
    commit(clone, "d.txt");
    expect(contained.check({ cwd: clone }).status).toBe("skip");
  });

  it("skips with no origin remote and outside a work tree", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-main-contained-"));
    temps.push(dir);
    expect(contained.check({ cwd: dir }).status).toBe("skip");
    sh(dir, "init", "-q");
    expect(contained.check({ cwd: dir }).status).toBe("skip");
  });

  it("the CLI exits 78 for a skip so preflight shows a visible not-run row", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-main-contained-"));
    temps.push(dir);
    sh(dir, "init", "-q");
    const r = spawnSync(process.execPath, [path.join(ROOT, "scripts/check-main-contained.cjs")], {
      cwd: dir,
      encoding: "utf8",
    });
    expect(r.status).toBe(contained.SKIP_EXIT);
    expect(r.stdout).toContain("NOTICE");
  });
});

describe("main-contained mirrors the workflow", () => {
  it("asks the same two git questions PR Validation asks", () => {
    const pr = fs.readFileSync(path.join(ROOT, ".github/workflows/pr-validation.yml"), "utf8");
    expect(pr).toContain('git merge-base --is-ancestor HEAD "origin/$BASE_REF"');
    expect(pr).toContain('git merge-base --is-ancestor "origin/$BASE_REF" HEAD');
    const script = fs.readFileSync(path.join(ROOT, "scripts/check-main-contained.cjs"), "utf8");
    expect(script).toContain('"--is-ancestor", "HEAD", ref');
    expect(script).toContain('"--is-ancestor", ref, "HEAD"');
  });
});
