/**
 * AGENTS.md (Checks): after the build, `git status` is clean. Only the Linux static job checked it; the Windows
 * pack is where a build step writes a tracked or untracked file by accident. The last step of package-windows now
 * fails with the list. The step is run here against a throwaway git repository.
 */
import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { load as parseYaml } from "js-yaml";
import { hasCommand } from "./helpers/environment";
import { prWorkflowText } from "./helpers/pr-validation";

type Step = { name?: string; uses?: string; run?: string; if?: string };
const doc = parseYaml(prWorkflowText()) as { jobs: Record<string, { steps?: Step[] }> };
const steps = doc.jobs["package-windows"]?.steps ?? [];
const check = steps.find((step) => step.name === "The build left the checkout clean");

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

// The commit needs an identity; it is built here so no address is written into a file.
const AT = String.fromCharCode(64);
const IDENTITY = {
  GIT_AUTHOR_NAME: "t",
  GIT_COMMITTER_NAME: "t",
  GIT_AUTHOR_EMAIL: `t${AT}host.test`,
  GIT_COMMITTER_EMAIL: `t${AT}host.test`,
};

function repo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-tree-"));
  dirs.push(dir);
  const git = (...args: string[]) =>
    spawnSync("git", args, { cwd: dir, encoding: "utf8", env: { ...process.env, ...IDENTITY } });
  git("init", "-q");
  fs.writeFileSync(path.join(dir, ".gitignore"), "release/\ndist-desktop/\n");
  fs.mkdirSync(path.join(dir, "src"));
  fs.writeFileSync(path.join(dir, "src", "routeTree.gen.ts"), "export const a = 1;\n");
  fs.writeFileSync(path.join(dir, "README.md"), "# one\n");
  git("add", "-A");
  git("commit", "-q", "-m", "init");
  return dir;
}

function runCheck(dir: string) {
  const result = spawnSync("bash", ["-c", check?.run ?? "exit 99"], { cwd: dir, encoding: "utf8" });
  return { status: result.status, text: `${result.stdout}${result.stderr}` };
}

const canRun = process.platform !== "win32" && hasCommand("bash") && hasCommand("git");

describe("the Windows pack ends with a clean-checkout check", () => {
  it("ignores the training folder a hosted setup fills inside the checkout (training kit tools and environments)", () => {
    const ignore = fs
      .readFileSync(path.resolve(__dirname, "../../.gitignore"), "utf8")
      .split(/\r?\n/);
    expect(ignore).toContain("/training/");
  });

  it("is the last step of package-windows, runs only after everything else passed, and holds no token", () => {
    expect(check).toBeDefined();
    expect(steps[steps.length - 1]?.name).toBe("The build left the checkout clean");
    expect(check?.if).toBeUndefined();
    expect(check?.run).toContain("git status --porcelain --untracked-files=all");
    expect(check?.run).toContain("git diff --stat");
    expect(JSON.stringify(check)).not.toContain("GH_TOKEN");
    // The build action runs before it, on the same checkout.
    const build = steps.findIndex((step) => step.uses === "./.github/actions/friday-build");
    expect(build).toBeGreaterThan(-1);
    expect(steps.indexOf(check!)).toBeGreaterThan(build);
  });

  it.runIf(canRun)("passes on a clean tree and ignores what .gitignore covers", () => {
    const dir = repo();
    fs.mkdirSync(path.join(dir, "release"));
    fs.writeFileSync(path.join(dir, "release", "FRIDAY-Setup.exe"), "x");
    fs.mkdirSync(path.join(dir, "dist-desktop"));
    fs.writeFileSync(path.join(dir, "dist-desktop", "index.html"), "x");
    const out = runCheck(dir);
    expect(out.status).toBe(0);
    expect(out.text).toContain("clean after the build");
  });

  it.runIf(canRun)(
    "fails and lists a tracked file the build changed (the generated route tree)",
    () => {
      const dir = repo();
      fs.writeFileSync(path.join(dir, "src", "routeTree.gen.ts"), "export const a = 2;\n");
      const out = runCheck(dir);
      expect(out.status).toBe(1);
      expect(out.text).toContain("src/routeTree.gen.ts");
      expect(out.text).toContain("Dirty checkout");
    },
  );

  it.runIf(canRun)(
    "fails and lists a new file that .gitignore does not cover, even in a new folder",
    () => {
      const dir = repo();
      fs.mkdirSync(path.join(dir, "scratch", "deep"), { recursive: true });
      fs.writeFileSync(path.join(dir, "scratch", "deep", "left-behind.txt"), "x");
      const out = runCheck(dir);
      expect(out.status).toBe(1);
      expect(out.text).toContain("scratch/deep/left-behind.txt");
    },
  );

  it.runIf(canRun)(
    "only warns for the version and documentation files the static job heals",
    () => {
      const dir = repo();
      fs.writeFileSync(path.join(dir, "README.md"), "# two\n");
      const warned = runCheck(dir);
      expect(warned.status).toBe(0);
      expect(warned.text).toContain("::warning title=Dirty checkout");
      expect(warned.text).toContain("README.md");
      // A documentation file does not excuse a source file next to it.
      fs.writeFileSync(path.join(dir, "src", "routeTree.gen.ts"), "export const a = 3;\n");
      const failed = runCheck(dir);
      expect(failed.status).toBe(1);
      expect(failed.text).toContain("src/routeTree.gen.ts");
      expect(failed.text).not.toMatch(/::error[^\n]*\n[^\n]*README\.md/);
    },
  );
});
