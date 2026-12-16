/**
 * FRIDAY Test Build runs the code of the ref it builds (npm ci, the scripts, the pack), so which refs it accepts and
 * which it signs matter. The shell of the two steps is taken from test-build.yml and run here against stand-in `git`
 * and `gh` (and a throwaway repository for the reachability check), so no network or GitHub account is needed.
 *
 * - A branch or tag of this repository builds signed (when the secret exists).
 * - A pull request of this repository and a commit SHA build unsigned; a pull request from a fork is refused.
 * - A SHA that no branch or tag of this repository contains is refused before any of its code runs.
 * - A ref is matched exactly: a short name, a pull request's own ref without its "refs/", an option-looking name and
 *   a character the build action refuses are all refused, against a real bare repository.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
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

  /**
   * refs: the remote's refs the stand-in git answers; cross: what gh says about the pull request (its exit status is
   * 1 when ghFails is set, with that text on stderr); bare: a REAL bare repository the real git reads instead.
   */
  function resolve(
    raw: string,
    refs: string[],
    cross = "false",
    opts: { bare?: string; ghFails?: boolean } = {},
  ) {
    const dir = tmp("ref");
    const bin = path.join(dir, "bin");
    fs.mkdirSync(bin);
    const env: Record<string, string | undefined> = { ...process.env };
    if (opts.bare) {
      // The workflow reads https://github.com/owner/repo.git; a git config file points that address at the bare repository.
      // A quoted value in a git config reads a backslash as an escape, so a Windows path (D:\a\...) is written with
      // forward slashes, which git for Windows reads the same.
      const config = path.join(dir, "gitconfig");
      const address = opts.bare.replace(/\\/g, "/");
      fs.writeFileSync(
        config,
        `[url "${address}"]\n\tinsteadOf = https://x-access-token:t@github.com/owner/repo.git\n`,
      );
      env["GIT_CONFIG_GLOBAL"] = config;
      env["GIT_CONFIG_NOSYSTEM"] = "1";
    } else {
      fs.writeFileSync(path.join(dir, "refs"), refs.map((r) => `${r}\n`).join(""));
      fs.writeFileSync(
        path.join(bin, "git"),
        `#!/usr/bin/env bash
[ "$1" = ls-remote ] || exit 2
grep -qx -- "\${@: -1}" "${dir}/refs"
`,
        { mode: 0o755 },
      );
    }
    fs.writeFileSync(
      path.join(bin, "gh"),
      opts.ghFails
        ? `#!/usr/bin/env bash\necho "$*" >> "${dir}/gh-calls"\necho "${cross}" >&2\nexit 1\n`
        : `#!/usr/bin/env bash\necho "$*" >> "${dir}/gh-calls"\necho ${cross}\n`,
      { mode: 0o755 },
    );
    const out = path.join(dir, "output");
    fs.writeFileSync(out, "");
    const r = spawnSync("bash", ["-e", "-c", script], {
      cwd: dir,
      encoding: "utf8",
      env: {
        ...env,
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
    // REST, not GraphQL: the pull request's head repository is compared with its base repository.
    expect(r.gh).toContain("api repos/owner/repo/pulls/42 --jq");
    expect(r.gh).toContain(".head.repo.full_name == .base.repo.full_name");
    expect(r.out).toContain("this test EXE is built unsigned");
  });

  it("a pull request from another repository is refused", () => {
    const r = resolve("42", ["refs/pull/42/merge"], "true");
    expect(r.status).toBe(1);
    expect(r.out).toContain("pull request #42 comes from another repository");
    expect(r.out).not.toContain("could not be read");
    expect(r.outputs).toEqual({});
  });

  it("a pull request gh cannot read is refused too, with gh's own words (not taken for a fork)", () => {
    for (const [cross, opts] of [
      ["unknown", {}],
      ["HTTP 403: Resource not accessible by integration", { ghFails: true }],
    ] as const) {
      const r = resolve("42", ["refs/pull/42/merge"], cross, opts);
      expect(r.status, cross).toBe(1);
      expect(r.out, cross).toContain("pull request #42 could not be read");
      expect(r.out, cross).toContain(cross === "unknown" ? "unknown" : "Resource not accessible");
      expect(r.out, cross).not.toContain("comes from another repository");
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

  describe("against a real bare repository (the ref is matched exactly)", () => {
    let bare = "";
    beforeAll(() => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-barerepo-"));
      temp.push(root);
      const work = path.join(root, "work");
      bare = path.join(root, "remote.git");
      const git = (cwd: string, ...args: string[]) => {
        const r = spawnSync("git", args, { cwd, encoding: "utf8" });
        if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
        return r.stdout.trim();
      };
      fs.mkdirSync(work);
      git(work, "init", "-q", "-b", "main");
      git(work, "config", "user.email", "friday-test@local");
      git(work, "config", "user.name", "FRIDAY test");
      git(work, "config", "commit.gpgsign", "false");
      fs.writeFileSync(path.join(work, "a.txt"), "a");
      git(work, "add", "a.txt");
      git(work, "commit", "-q", "-m", "a");
      const sha = git(work, "rev-parse", "HEAD");
      git(root, "clone", "-q", "--bare", work, bare);
      for (const ref of [
        "refs/heads/feature/x",
        "refs/heads/foo/bar",
        "refs/tags/v1.2.5.7",
        "refs/pull/98/head",
        "refs/pull/98/merge",
      ])
        git(bare, "update-ref", ref, sha);
    });

    it("builds an existing branch, a nested branch, a tag and a pull request of this repository", () => {
      for (const [raw, kind, signable] of [
        ["main", "branch", "true"],
        ["feature/x", "branch", "true"],
        ["refs/heads/foo/bar", "branch", "true"],
        ["v1.2.5.7", "tag", "true"],
        ["98", "pull", "false"],
        ["pr/98", "pull", "false"],
        ["refs/pull/98/merge", "pull", "false"],
        ["refs/pull/98/head", "pull", "false"],
      ] as const) {
        const r = resolve(raw, [], "false", { bare });
        expect(r.status, `${raw}: ${r.out}`).toBe(0);
        expect(r.outputs["kind"], raw).toBe(kind);
        expect(r.outputs["signable"], raw).toBe(signable);
      }
    });

    it("never reads a short name or a bare pull ref as a ref: pull/98/head, 98/head, merge, head, bar, x, HEAD", () => {
      for (const raw of [
        "pull/98/head",
        "pull/98/merge",
        "98/head",
        "merge",
        "head",
        "bar",
        "x",
        "HEAD",
      ]) {
        const r = resolve(raw, [], "false", { bare });
        expect(r.status, `${raw}: ${r.out}`).toBe(1);
        expect(r.outputs, raw).toEqual({});
        // A fork's pull request must never reach a build through the shape that skips the fork check.
        expect(r.gh, raw).toBe("");
      }
      const short = resolve("bar", [], "false", { bare });
      expect(short.out).toContain('ref "bar" does not exist in owner/repo');
      expect(resolve("pull/98/head", [], "false", { bare }).out).toContain(
        "is not a ref this build accepts",
      );
    });

    it("refuses a name that starts with a dash before git can read it as an option", () => {
      for (const raw of ["-x", "--all", "-"]) {
        const r = resolve(raw, [], "false", { bare });
        expect(r.status, raw).toBe(1);
        expect(r.out, raw).toContain("is not a ref this build accepts");
        expect(r.outputs, raw).toEqual({});
      }
    });

    it("refuses a character the build action does not accept, with the way out", () => {
      for (const raw of [
        "fix/a,b",
        "fix/a=b",
        "fix/a&b",
        "fix/a;b",
        "fix/a$b",
        "fix/a(b)",
        'fix/a"b',
      ]) {
        const r = resolve(raw, [], "false", { bare });
        expect(r.status, raw).toBe(1);
        expect(r.out, raw).toContain("holds a character the build does not accept");
        expect(r.out, raw).toContain("Rename the branch or build its commit SHA");
        expect(r.outputs, raw).toEqual({});
      }
      // Everything the action accepts still passes this check (it is then looked up and found or not).
      for (const raw of ["fix/a.b_c-d", "fix/a@b", "fix/a+b"]) {
        const r = resolve(raw, [], "false", { bare });
        expect(r.out, raw).not.toContain("holds a character");
        expect(r.out, raw).toContain("does not exist");
      }
    });

    it("builds a full SHA unsigned (its place on a branch or tag is checked after the checkout)", () => {
      const sha = "0123456789abcdef0123456789abcdef01234567";
      const r = resolve(sha, [], "false", { bare });
      expect(r.status, r.out).toBe(0);
      expect(r.outputs["kind"]).toBe("sha");
    });
  });

  it("the character check matches the build action's own pattern", () => {
    const action = fs.readFileSync(
      path.join(ROOT, ".github/actions/friday-build/action.yml"),
      "utf8",
    );
    expect(action).toContain("^[A-Za-z0-9._/@+-]*$");
    expect(script).toContain("*[!A-Za-z0-9._/@+-]*)");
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

describe.runIf(tools && hasCommand("node"))(
  "a merge commit reuses the PR Validation of the pull request head it has the same tree as",
  () => {
    const step = named("Reuse a fresh green PR Validation on this commit");
    const script = step.run ?? "";

    /** A scratch repository whose HEAD is a merge of a pull request head; moved: main gained a commit meanwhile. */
    function repo(moved: boolean) {
      const dir = tmp("evidence");
      const git = (...args: string[]) => {
        const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
        if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
        return r.stdout.trim();
      };
      git("init", "-q", "-b", "main");
      git("config", "user.email", "friday-test@local");
      git("config", "user.name", "FRIDAY test");
      git("config", "commit.gpgsign", "false");
      fs.writeFileSync(path.join(dir, "a.txt"), "a");
      git("add", "a.txt");
      git("commit", "-q", "-m", "a");
      git("checkout", "-q", "-b", "pr");
      fs.writeFileSync(path.join(dir, "b.txt"), "b");
      git("add", "b.txt");
      git("commit", "-q", "-m", "b");
      const prHead = git("rev-parse", "HEAD");
      git("checkout", "-q", "main");
      if (moved) {
        fs.writeFileSync(path.join(dir, "c.txt"), "c");
        git("add", "c.txt");
        git("commit", "-q", "-m", "c");
      }
      git("merge", "-q", "--no-ff", "-m", "merge", "pr");
      // The freshness script is the real one for the candidates; its network read is replaced by a list of green commits.
      fs.mkdirSync(path.join(dir, "scripts"));
      fs.writeFileSync(
        path.join(dir, "scripts", "validation-freshness.cjs"),
        `const real = require(${JSON.stringify(path.join(ROOT, "scripts/validation-freshness.cjs"))});
module.exports = real;
if (require.main === module) {
  const sha = process.argv[process.argv.indexOf("--sha") + 1];
  const reuse = (process.env.GREEN || "").split(",").includes(sha);
  console.log(JSON.stringify({ action: reuse ? "reuse" : "run", reuse, reason: (reuse ? "green on " : "no evidence on ") + sha }));
}
`,
      );
      return { dir, head: git("rev-parse", "HEAD"), prHead };
    }
    const run = (dir: string, green: string[]) => {
      const out = path.join(dir, "output");
      fs.writeFileSync(out, "");
      const r = spawnSync("bash", ["-e", "-c", script], {
        cwd: dir,
        encoding: "utf8",
        env: { ...process.env, GREEN: green.join(","), GITHUB_OUTPUT: out },
      });
      return {
        status: r.status,
        out: `${r.stdout}${r.stderr}`,
        outputs: fs.readFileSync(out, "utf8"),
      };
    };

    it("reuses the validation of this commit itself", () => {
      const r = repo(false);
      const done = run(r.dir, [r.head]);
      expect(done.status, done.out).toBe(0);
      expect(done.outputs).toBe("reuse=true\n");
      expect(done.out).toContain(`fresh green PR Validation on ${r.head}`);
    });

    it("falls back to the pull request head when the merge commit has the same tree", () => {
      const r = repo(false);
      const done = run(r.dir, [r.prHead]);
      expect(done.status, done.out).toBe(0);
      expect(done.outputs).toBe("reuse=true\n");
      expect(done.out).toContain(`fresh green PR Validation on ${r.prHead}`);
    });

    it("never borrows the pull request head's result when the merge changed the tree", () => {
      const r = repo(true);
      const done = run(r.dir, [r.prHead]);
      expect(done.status, done.out).toBe(0);
      expect(done.outputs).toBe("reuse=false\n");
      expect(done.out).toContain("no evidence on");
    });

    it("runs everything when no candidate is green, and on a commit that is no merge", () => {
      const r = repo(false);
      expect(run(r.dir, []).outputs).toBe("reuse=false\n");
      const plain = repo(false);
      spawnSync("git", ["reset", "-q", "--hard", "HEAD^2"], { cwd: plain.dir });
      const done = run(plain.dir, []);
      expect(done.status, done.out).toBe(0);
      expect(done.outputs).toBe("reuse=false\n");
    });

    it("uses the release engine's own candidate rule, and the later steps still read the one output", () => {
      expect(script).toContain("releaseEvidenceCandidates");
      for (const name of ["Type check", "Run tests"])
        expect(named(name).if).toBe("steps.evidence.outputs.reuse != 'true'");
    });
  },
);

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
