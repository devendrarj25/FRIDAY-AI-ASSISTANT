/**
 * The merged-branch delete is guarded. scripts/ci-delete-branch.sh takes an OPTIONAL merged SHA and refuses to
 * delete when the branch tip moved (a commit pushed after the merge would be lost) or when an open pull request
 * still uses the branch as its head or its base (a stacked pull request would lose its base). With a SHA the
 * delete is one atomic compare-and-delete (a branch-delete lease, not a force-push of history).
 *
 * The script runs for real here, against a local bare repository standing in for origin and a stub `gh` that
 * answers from that repository, so the guard is proven by behaviour and not by reading the source.
 */
import { writeCommandStub } from "./helpers/platform-command";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hasCommand } from "./helpers/environment";

const require = createRequire(import.meta.url);
const engine = require("../../scripts/merge-engine.cjs");

const ROOT = path.resolve(__dirname, "../..");
const SCRIPT = path.join(ROOT, "scripts/ci-delete-branch.sh");
const realGit = execFileSync("bash", ["-c", "command -v git"], { encoding: "utf8" }).trim();
const ready = hasCommand("git") && hasCommand("jq") && hasCommand("bash");

const STUB_GH = `#!/usr/bin/env bash
# Stand-in for gh: answers the calls ci-delete-branch.sh makes from a local bare repository.
echo "gh $*" >> "$FAKE_LOG"
decode() { printf '%b' "\${1//%/\\\\x}"; }
if [ "$1" = "pr" ] && [ "$2" = "list" ]; then
  [ -n "\${FAKE_PR_LIST_FAILS:-}" ] && { echo "boom" >&2; exit 1; }
  cat "$FAKE_OPEN_PRS"; exit 0
fi
if [ "$1" = "api" ]; then
  method=GET; path=""
  shift
  while [ $# -gt 0 ]; do
    case "$1" in -X) method="$2"; shift ;; repos/*) path="$1" ;; esac
    shift
  done
  name=$(decode "\${path#*/git/refs/heads/}")
  if [ "$method" = "DELETE" ]; then
    git --git-dir="$FAKE_ORIGIN" update-ref -d "refs/heads/$name"; exit $?
  fi
  sha=$(git --git-dir="$FAKE_ORIGIN" rev-parse --verify -q "refs/heads/$name") || { echo '{"message":"Not Found"}' >&2; exit 1; }
  printf '{"ref":"refs/heads/%s","object":{"sha":"%s"}}\\n' "$name" "$sha"
  if [ -n "\${FAKE_ADVANCE_AFTER_READ:-}" ] && [ ! -e "$FAKE_ORIGIN/advanced" ]; then
    : > "$FAKE_ORIGIN/advanced"
    tree=$(git --git-dir="$FAKE_ORIGIN" rev-parse "$sha^{tree}")
    new=$(git --git-dir="$FAKE_ORIGIN" commit-tree "$tree" -p "$sha" -m "late commit")
    git --git-dir="$FAKE_ORIGIN" update-ref "refs/heads/$name" "$new"
  fi
  exit 0
fi
exit 1
`;

// Stand-in for git on PATH: records each call, then runs the real git, so a test can see HOW the lease push was made.
const STUB_GIT = `#!/usr/bin/env bash
echo "git $*" >> "$FAKE_GIT_LOG"
exec "$REAL_GIT" "$@"
`;

const GIT_ENV = {
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.com",
};

describe.runIf(ready)("ci-delete-branch.sh keeps what a merged-branch delete must not lose", () => {
  let dir = "";
  let origin = "";
  let work = "";
  let log = "";
  let prs = "";
  let gitLog = "";
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      env: { ...process.env, ...GIT_ENV },
    }).trim();

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-del-"));
    origin = path.join(dir, "origin.git");
    work = path.join(dir, "work");
    log = path.join(dir, "calls.log");
    prs = path.join(dir, "prs.json");
    gitLog = path.join(dir, "git-calls.log");
    fs.mkdirSync(path.join(dir, "bin"));
    fs.writeFileSync(path.join(dir, "bin", "gh"), STUB_GH, { mode: 0o755 });
    fs.writeFileSync(path.join(dir, "bin", "git"), STUB_GIT, { mode: 0o755 });
    fs.writeFileSync(gitLog, "");
    fs.writeFileSync(prs, "[]");
    fs.writeFileSync(log, "");
    git(dir, "init", "-q", "--bare", "-b", "main", origin);
    git(dir, "clone", "-q", origin, work);
    git(work, "commit", "-q", "--allow-empty", "-m", "base");
    git(work, "push", "-q", "origin", "HEAD:refs/heads/main");
    git(work, "switch", "-q", "-c", "fix/topic");
    git(work, "commit", "-q", "--allow-empty", "-m", "topic work");
    git(work, "push", "-q", "origin", "fix/topic");
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const tip = (name: string) => {
    try {
      return git(origin, "rev-parse", "--verify", "-q", `refs/heads/${name}`);
    } catch {
      return "";
    }
  };
  const run = (args: string[], extra: Record<string, string> = {}) =>
    spawnSync("bash", [SCRIPT, ...args], {
      cwd: work,
      encoding: "utf8",
      env: {
        ...process.env,
        ...GIT_ENV,
        PATH: `${path.join(dir, "bin")}${path.delimiter}${process.env["PATH"]}`,
        GH_TOKEN: "test-token",
        GITHUB_REPOSITORY: "owner/repo",
        FAKE_ORIGIN: origin,
        FAKE_LOG: log,
        FAKE_GIT_LOG: gitLog,
        REAL_GIT: realGit,
        FAKE_OPEN_PRS: prs,
        FRIDAY_DELETE_READ_PAUSE: "0",
        ...extra,
      },
    });
  const calls = () => fs.readFileSync(log, "utf8");
  const pushes = () =>
    fs
      .readFileSync(gitLog, "utf8")
      .split("\n")
      .filter((line) => / push /.test(line));

  it("still deletes with no SHA (the callers that do not know one keep working)", () => {
    const res = run(["fix/topic"]);
    expect(res.status, res.stdout + res.stderr).toBe(0);
    expect(tip("fix/topic")).toBe("");
  });

  it("deletes with the merged SHA in one compare-and-delete, never through the unconditional API delete", () => {
    const sha = tip("fix/topic");
    const res = run(["fix/topic", sha]);
    expect(res.status, res.stdout + res.stderr).toBe(0);
    expect(tip("fix/topic")).toBe("");
    expect(calls()).not.toContain("-X DELETE");
  });

  it("makes the lease push through ci-git.sh with the job token and the merged SHA (Safe Merge keeps no checkout credential)", () => {
    const sha = tip("fix/topic");
    const res = run(["fix/topic", sha]);
    expect(res.status, res.stdout + res.stderr).toBe(0);
    expect(tip("fix/topic")).toBe("");
    const auth = Buffer.from("x-access-token:test-token").toString("base64");
    const push = pushes();
    expect(push).toHaveLength(1);
    // ci-git.sh puts the header on the command line of this one git process, before the sub-command.
    expect(push[0]).toContain(
      `-c http.https://github.com/.extraheader=AUTHORIZATION: basic ${auth} push `,
    );
    expect(push[0]).toContain(`--force-with-lease=refs/heads/fix/topic:${sha}`);
    expect(push[0]).toContain("origin :refs/heads/fix/topic");
    expect(push[0]).not.toMatch(/ --force( |$)/);
    expect(calls()).not.toContain("-X DELETE");
  });

  it("does not add a second auth header when the checkout already persisted one (GitHub answers 400 Duplicate header)", () => {
    git(
      work,
      "config",
      "--local",
      "http.https://github.com/.extraheader",
      "AUTHORIZATION: basic cGVyc2lzdGVk",
    );
    const sha = tip("fix/topic");
    const res = run(["fix/topic", sha]);
    expect(res.status, res.stdout + res.stderr).toBe(0);
    expect(tip("fix/topic")).toBe("");
    const push = pushes();
    expect(push).toHaveLength(1);
    expect(push[0]).not.toContain("extraheader");
    expect(push[0]).toContain(`--force-with-lease=refs/heads/fix/topic:${sha}`);
  });

  it("keeps the branch when a commit was pushed after the merge", () => {
    const merged = tip("fix/topic");
    git(work, "commit", "-q", "--allow-empty", "-m", "after the merge");
    git(work, "push", "-q", "origin", "fix/topic");
    const res = run(["fix/topic", merged]);
    expect(res.status, res.stdout + res.stderr).toBe(0);
    expect(tip("fix/topic")).not.toBe("");
    expect(tip("fix/topic")).not.toBe(merged);
    expect(res.stdout).toMatch(/not deleted/);
    expect(calls()).not.toContain("-X DELETE");
  });

  it("keeps the branch when the tip moves between the read and the delete (the lease is the lock)", () => {
    const merged = tip("fix/topic");
    const res = run(["fix/topic", merged], { FAKE_ADVANCE_AFTER_READ: "1" });
    expect(res.status, res.stdout + res.stderr).toBe(0);
    expect(tip("fix/topic")).not.toBe("");
    expect(tip("fix/topic")).not.toBe(merged);
    expect(calls()).not.toContain("-X DELETE");
  });

  it("never falls back to the unconditional API delete when the lease push fails for another reason", () => {
    // The remote refuses the push for a reason that is not a moved tip (credential, network, a hook).
    const hooksDir = path.join(origin, "hooks");
    fs.mkdirSync(hooksDir, { recursive: true });
    const refuse = path.join(hooksDir, "refuse.cjs");
    fs.writeFileSync(refuse, "process.stderr.write('remote: refused\\n'); process.exit(1);\n");
    writeCommandStub(hooksDir, "pre-receive", refuse);
    const sha = tip("fix/topic");
    const res = run(["fix/topic", sha], { FRIDAY_DELETE_RETRY_PAUSE: "0" });
    expect(res.status, res.stdout + res.stderr).toBe(1);
    expect(tip("fix/topic")).toBe(sha);
    expect(calls()).not.toContain("-X DELETE");
    expect(res.stdout).toMatch(/compare-and-delete push failed/);
    expect(res.stdout + res.stderr).toMatch(/still on the remote after 5 attempts/);
  });

  it("with a merged SHA and no git remote it refuses instead of deleting through the API", () => {
    git(work, "remote", "remove", "origin");
    const sha = tip("fix/topic");
    const res = run(["fix/topic", sha]);
    expect(res.status, res.stdout + res.stderr).toBe(1);
    expect(tip("fix/topic")).toBe(sha);
    expect(calls()).not.toContain("-X DELETE");
    expect(res.stdout).toMatch(/no git remote/);
  });

  it("without a merged SHA the API delete is still the way (the sweep and the manual delete)", () => {
    git(work, "remote", "remove", "origin");
    const res = run(["fix/topic"]);
    expect(res.status, res.stdout + res.stderr).toBe(0);
    expect(tip("fix/topic")).toBe("");
    expect(calls()).toContain("-X DELETE");
  });

  it("keeps a branch an open pull request still uses as its head", () => {
    fs.writeFileSync(prs, JSON.stringify([{ headRefName: "fix/topic", baseRefName: "main" }]));
    const res = run(["fix/topic", tip("fix/topic")]);
    expect(res.status, res.stdout + res.stderr).toBe(0);
    expect(tip("fix/topic")).not.toBe("");
    expect(res.stdout).toMatch(/open pull request/);
  });

  it("keeps a branch that is the BASE of an open stacked pull request", () => {
    fs.writeFileSync(
      prs,
      JSON.stringify([{ headRefName: "fix/second", baseRefName: "fix/topic" }]),
    );
    const res = run(["fix/topic"]);
    expect(res.status, res.stdout + res.stderr).toBe(0);
    expect(tip("fix/topic")).not.toBe("");
    expect(res.stdout).toMatch(/open pull request/);
  });

  it("refuses to guess when the open pull requests cannot be read", () => {
    const res = run(["fix/topic"], { FAKE_PR_LIST_FAILS: "1" });
    expect(res.status).toBe(1);
    expect(tip("fix/topic")).not.toBe("");
  });

  it("rejects a malformed SHA instead of deleting without the guard", () => {
    const res = run(["fix/topic", "not-a-sha"]);
    expect(res.status).toBe(1);
    expect(tip("fix/topic")).not.toBe("");
  });

  it("never touches a protected branch and treats a missing one as done", () => {
    const protectedRun = run(["main", tip("main")]);
    expect(protectedRun.status).toBe(0);
    expect(tip("main")).not.toBe("");
    expect(calls()).toBe("");
    const gone = run(["fix/never-existed"]);
    expect(gone.status, gone.stdout + gone.stderr).toBe(0);
    expect(gone.stdout).toMatch(/already gone/);
  });

  it("does not mistake a longer branch name for the branch (exact ref only)", () => {
    git(work, "push", "-q", "origin", "fix/topic:refs/heads/fix/topic-longer");
    const gone = run(["fix/top"]);
    expect(gone.status, gone.stdout + gone.stderr).toBe(0);
    expect(gone.stdout).toMatch(/already gone/);
    expect(tip("fix/topic-longer")).not.toBe("");
  });
});

describe("the open-pull-request guard of the cleanup plan", () => {
  const branch = (name: string) => ({ name, merged: true, sha: "a".repeat(40) });

  it("a base of an open pull request is never deleted", () => {
    const plan = engine.planCleanup({
      branches: [branch("fix/first"), branch("fix/free")],
      openPullRequests: [{ headRefName: "fix/second", baseRefName: "fix/first" }],
    });
    expect(plan.branches).toEqual(["fix/free"]);
  });

  it("a head of an open pull request is never deleted, and a bare name list still works", () => {
    const plan = engine.planCleanup({
      branches: [branch("fix/first"), branch("fix/second"), branch("fix/free")],
      openPullRequests: [{ headRefName: "fix/second", baseRefName: "main" }],
      openPullRequestBranches: ["fix/first"],
    });
    expect(plan.branches).toEqual(["fix/free"]);
  });

  it("the cleanup command reads baseRefName from open-prs.json", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-base-"));
    try {
      fs.writeFileSync(path.join(dir, "branches.json"), JSON.stringify([branch("fix/first")]));
      fs.writeFileSync(
        path.join(dir, "open.json"),
        JSON.stringify([{ headRefName: "fix/second", baseRefName: "fix/first" }]),
      );
      const out = execFileSync(
        process.execPath,
        [
          path.join(ROOT, "scripts/merge-engine.cjs"),
          "cleanup",
          "--branches",
          "branches.json",
          "--open-prs",
          "open.json",
        ],
        { cwd: dir, encoding: "utf8" },
      );
      expect(JSON.parse(out).branches).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the shared state collector asks GitHub for the base too", () => {
    const src = fs.readFileSync(path.join(ROOT, "scripts/ci-branch-state.sh"), "utf8");
    expect(src).toContain("gh pr list --state open --limit 200 --json headRefName,baseRefName");
  });
});
