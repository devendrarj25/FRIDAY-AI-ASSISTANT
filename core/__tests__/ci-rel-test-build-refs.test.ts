/**
 * FRIDAY Test Build runs the code of the ref it builds (npm ci, the scripts, the pack), so which refs it accepts and
 * which it signs matter. The shell of the two steps is taken from test-build.yml and run here against stand-in `git`
 * and `gh` (and a throwaway repository for the reachability check), so no network or GitHub account is needed.
 *
 * - A branch or tag of this repository builds signed (when the secret exists).
 * - A pull request of this repository and a commit SHA build unsigned; a pull request from a fork is refused.
 * - A SHA that no branch or tag of this repository contains is refused before any of its code runs.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { hasCommand } from "./helpers/environment";

const require_ = createRequire(import.meta.url);
const yaml = require_("js-yaml") as { load: (text: string) => unknown };
const ROOT = path.resolve(__dirname, "../..");
const SRC = fs.readFileSync(path.join(ROOT, ".github/workflows/test-build.yml"), "utf8");
type Step = {
  name?: string;
  id?: string;
  if?: string;
  run?: string;
  uses?: string;
  env?: Record<string, string>;
  with?: Record<string, string>;
};
const steps = (yaml.load(SRC) as { jobs: { "test-build": { steps: Step[] } } }).jobs["test-build"]
  .steps;
const named = (name: string) => {
  const step = steps.find((s) => s.name === name);
  if (!step) throw new Error(`step ${name} not found`);
  return step;
};
const tools = ["bash", "git", "grep", "sed"].every((c) => hasCommand(c));

const temp: string[] = [];
afterEach(() => {
  for (const dir of temp.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
const tmp = (label: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `friday-${label}-`));
  temp.push(dir);
  return dir;
};

describe.runIf(tools)("the ref under test: what is built, what is signed, what is refused", () => {
  const script = named("Resolve and validate the ref under test").run ?? "";

  /** refs: the remote's refs the stand-in git answers; cross: what gh says about the pull request. */
  function resolve(raw: string, refs: string[], cross = "false") {
    const dir = tmp("ref");
    const bin = path.join(dir, "bin");
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(dir, "refs"), refs.map((r) => `${r}\n`).join(""));
    fs.writeFileSync(
      path.join(bin, "git"),
      `#!/usr/bin/env bash
[ "$1" = ls-remote ] || exit 2
grep -qx -- "\${@: -1}" "${dir}/refs"
`,
      { mode: 0o755 },
    );
    fs.writeFileSync(
      path.join(bin, "gh"),
      `#!/usr/bin/env bash\necho "$*" >> "${dir}/gh-calls"\necho ${cross}\n`,
      { mode: 0o755 },
    );
    const out = path.join(dir, "output");
    fs.writeFileSync(out, "");
    const r = spawnSync("bash", ["-e", "-c", script], {
      cwd: dir,
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${bin}:${process.env["PATH"]}`,
        RAW: raw,
        GH_TOKEN: "t",
        GITHUB_REPOSITORY: "owner/repo",
        GITHUB_OUTPUT: out,
      },
    });
    const outputs = Object.fromEntries(
      fs
        .readFileSync(out, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => line.split("=", 2) as [string, string]),
    );
    const gh = fs.existsSync(path.join(dir, "gh-calls"))
      ? fs.readFileSync(path.join(dir, "gh-calls"), "utf8")
      : "";
    return { status: r.status, out: `${r.stdout}${r.stderr}`, outputs, gh };
  }

  it("a branch of this repository is signable", () => {
    const r = resolve("feature/x", ["refs/heads/feature/x"]);
    expect(r.status, r.out).toBe(0);
    expect(r.outputs).toEqual({ ref: "feature/x", kind: "branch", signable: "true" });
  });

  it("a tag of this repository is signable", () => {
    const r = resolve("v1.2.5.7", ["refs/tags/v1.2.5.7"]);
    expect(r.status, r.out).toBe(0);
    expect(r.outputs["kind"]).toBe("tag");
    expect(r.outputs["signable"]).toBe("true");
  });

  it("a pull request of this repository builds, unsigned, after gh confirms it is not from a fork", () => {
    const r = resolve("pr/42", ["refs/pull/42/merge"], "false");
    expect(r.status, r.out).toBe(0);
    expect(r.outputs).toEqual({ ref: "refs/pull/42/merge", kind: "pull", signable: "false" });
    expect(r.gh).toContain("pr view 42 --repo owner/repo --json isCrossRepository");
    expect(r.out).toContain("this test EXE is built unsigned");
  });

  it("a pull request from another repository is refused, and so is one gh cannot read", () => {
    for (const cross of ["true", "unknown"]) {
      const r = resolve("42", ["refs/pull/42/merge"], cross);
      expect(r.status, cross).toBe(1);
      expect(r.out, cross).toContain("comes from another repository (or could not be read)");
      expect(r.outputs, cross).toEqual({});
    }
  });

  it("a full SHA builds unsigned (its reachability is checked after the checkout)", () => {
    const sha = "0123456789abcdef0123456789abcdef01234567";
    const r = resolve(sha, []);
    expect(r.status, r.out).toBe(0);
    expect(r.outputs).toEqual({ ref: sha, kind: "sha", signable: "false" });
  });

  it("a ref that does not exist is refused", () => {
    const r = resolve("nope", ["refs/heads/main"]);
    expect(r.status).toBe(1);
    expect(r.out).toContain('ref "nope" does not exist in owner/repo');
  });

  it("only a signable ref gets the certificate and its password", () => {
    const build = named("Build with the shared pipeline");
    expect(build.uses).toBe("./.github/actions/friday-build");
    // The certificate is an input of the friday-build action, gated on signable: any other ref hands it ''.
    expect(build.with?.["certificate"]).toBe(
      "${{ steps.target.outputs.signable == 'true' && secrets.WINDOWS_SIGNING_CERTIFICATE_BASE64 || '' }}",
    );
    expect(build.with?.["certificate-password"]).toBe(
      "${{ steps.target.outputs.signable == 'true' && secrets.WINDOWS_SIGNING_CERTIFICATE_PASSWORD || '' }}",
    );
    // No other step of the job names a signing secret, so no step outside the action can see one.
    for (const step of steps.filter((s) => s !== build)) {
      expect(JSON.stringify(step), step.name).not.toMatch(
        /WINDOWS_SIGNING_CERTIFICATE|CSC_|FRIDAY_PFX/,
      );
    }
    expect(SRC).toContain("only a branch or tag of this repository is signed");
  });
});

describe.runIf(tools)("a bare SHA must be on a branch or tag of this repository", () => {
  const step = named("Record the exact commit under test");
  const script = (step.run ?? "").replace(/\$\{\{[^}]*\}\}/g, "x");

  function repo() {
    const dir = tmp("sha");
    const git = (...args: string[]) => spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    git("init", "-q");
    git("config", "user.email", "friday-test@local");
    git("config", "user.name", "FRIDAY test");
    git("config", "commit.gpgsign", "false");
    fs.writeFileSync(path.join(dir, "a.txt"), "a");
    git("add", "a.txt");
    git("commit", "-q", "-m", "a");
    const first = git("rev-parse", "HEAD").stdout.trim();
    git("update-ref", "refs/remotes/origin/main", first);
    return { dir, git, first };
  }
  const run = (dir: string, kind: string) => {
    const env = path.join(dir, "env");
    fs.writeFileSync(env, "");
    const r = spawnSync("bash", ["-e", "-c", script], {
      cwd: dir,
      encoding: "utf8",
      env: {
        ...process.env,
        KIND: kind,
        GITHUB_ENV: env,
        GITHUB_STEP_SUMMARY: path.join(dir, "summary"),
        GITHUB_REPOSITORY: "owner/repo",
      },
    });
    return { status: r.status, out: `${r.stdout}${r.stderr}`, env: fs.readFileSync(env, "utf8") };
  };

  it("reads the kind from the environment", () => {
    expect(step.env?.["KIND"]).toBe("${{ steps.target.outputs.kind }}");
  });

  it("builds a SHA that a branch of this repository contains", () => {
    const r = repo();
    const out = run(r.dir, "sha");
    expect(out.status, out.out).toBe(0);
    expect(out.env).toContain(`commit=${r.first}`);
  });

  it("refuses a SHA that no branch or tag contains, before anything is recorded", () => {
    const r = repo();
    r.git("checkout", "-q", "--detach");
    r.git("commit", "-q", "--allow-empty", "-m", "elsewhere");
    const out = run(r.dir, "sha");
    expect(out.status).toBe(1);
    expect(out.out).toContain("is on no branch or tag of owner/repo");
    expect(out.env).toBe("");
    // a branch build of that same commit is not this check's business
    expect(run(r.dir, "branch").status).toBe(0);
  });
});

describe("Test Build publishes what it built and carries no dead switches", () => {
  it("publishes the build's own manifest instead of writing a second one", () => {
    const publish = named("Publish the TEST prerelease (Test update channel)").run ?? "";
    expect(publish).not.toContain("release-manifest.cjs");
    expect(publish).toContain('require("./release/friday-update.json")');
  });

  it("has no TEST_* environment switches that nothing sets", () => {
    for (const name of ["TEST_PUBLISH", "TEST_PACKAGE", "TEST_REF"])
      expect(SRC).not.toContain(name);
    expect(named("Publish the TEST prerelease (Test update channel)").if).toBe("inputs.publish");
    expect(named("Keep only the last 3 TEST prereleases").if).toBe("inputs.publish");
  });

  it("the header is one paragraph again", () => {
    expect(SRC).toContain(
      "FRIDAY's Test update channel\n# can detect and the owner installs explicitly.",
    );
  });
});
