#!/usr/bin/env node
/**
 * FRIDAY - does this branch contain the current main?
 *
 * The local twin of the PR Validation step "Branch contains the current main": the same two
 * `git merge-base --is-ancestor` questions, so a branch that fell behind is refused here and
 * not only on the hosted run.
 *
 *   node scripts/check-main-contained.cjs [--base main] [--no-fetch]
 *
 * Exit 0: the branch contains main (or is already part of it).
 * Exit 1: main has commits this branch lacks; merge main and push.
 * Exit 78: main could not be compared (no remote, offline, no clone history). A visible
 *   SKIP/NOTICE in preflight, never a PASS and never a failure.
 */
"use strict";

const path = require("node:path");
const { spawnDirect } = require("./win-spawn.cjs");

const root = path.resolve(__dirname, "..");
const SKIP_EXIT = 78;

/**
 * Pure decision from three facts, so it is testable without git.
 * headInBase: HEAD is an ancestor of origin/<base>. baseInHead: origin/<base> is an ancestor of HEAD.
 */
function decide({ base = "main", headInBase, baseInHead, behind = 0, refreshed = true }) {
  if (headInBase) {
    return { status: "pass", detail: `this head is already part of ${base}` };
  }
  if (baseInHead) {
    return refreshed
      ? { status: "pass", detail: `the branch contains the current ${base}` }
      : {
          status: "skip",
          detail: `could not refresh origin/${base} (offline?); the branch contains the last fetched one`,
        };
  }
  return {
    status: "fail",
    detail: `${behind} commit(s) of ${base} are not in this branch. Run git fetch origin && git merge origin/${base}, then push.`,
  };
}

function git(args, cwd) {
  return spawnDirect("git", args, { cwd, encoding: "utf8", timeout: 60000 });
}

function check({ cwd = root, base = "main", fetch = true } = {}) {
  const inside = git(["rev-parse", "--is-inside-work-tree"], cwd);
  if (inside.status !== 0) return { status: "skip", detail: "not a git work tree" };
  const remote = git(["remote", "get-url", "origin"], cwd);
  if (remote.status !== 0) return { status: "skip", detail: "no origin remote to compare with" };
  let refreshed = false;
  if (fetch) {
    refreshed = git(["fetch", "--no-tags", "origin", base], cwd).status === 0;
  }
  const ref = `origin/${base}`;
  if (git(["rev-parse", "--verify", "-q", ref], cwd).status !== 0) {
    return { status: "skip", detail: `${ref} is not in this clone and could not be fetched` };
  }
  // Without a refresh the last fetched ref still proves "behind"; only "contained" is unproven.
  if (!fetch) refreshed = true;
  const headInBase = git(["merge-base", "--is-ancestor", "HEAD", ref], cwd).status === 0;
  const baseInHead = git(["merge-base", "--is-ancestor", ref, "HEAD"], cwd).status === 0;
  let behind = 0;
  if (!headInBase && !baseInHead) {
    behind = Number(String(git(["rev-list", "--count", `HEAD..${ref}`], cwd).stdout).trim()) || 0;
  }
  return decide({ base, headInBase, baseInHead, behind, refreshed });
}

function main(argv = process.argv.slice(2)) {
  const at = argv.indexOf("--base");
  const base = at !== -1 && argv[at + 1] ? argv[at + 1] : "main";
  const result = check({ cwd: process.cwd(), base, fetch: !argv.includes("--no-fetch") });
  const label = { pass: "PASS", fail: "FAIL", skip: "NOTICE" }[result.status];
  console.log(`[FRIDAY] main-contained ${label}: ${result.detail}`);
  if (result.status === "fail") process.exit(1);
  if (result.status === "skip") process.exit(SKIP_EXIT);
  process.exit(0);
}

module.exports = { SKIP_EXIT, decide, check, main };

if (require.main === module) main();
