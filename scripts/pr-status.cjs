#!/usr/bin/env node
/**
 * FRIDAY - read-only PR Validation status.
 *
 * Shows the latest PR Validation run for this branch, whether it ran on this HEAD, every job with
 * its conclusion and failing steps, and (with --logs) the failing lines of the failed jobs.
 * It only reads (GET through `gh api`, REST). It never dispatches, reruns, cancels, comments or
 * posts, and it needs no write scope. Offline or without `gh` it prints a NOTICE and exits 0.
 *
 *   node scripts/pr-status.cjs [--branch <name>] [--sha <sha>] [--run <id>] [--logs]
 *
 * Exit 1 when the latest run on this HEAD failed (or HEAD has no finished green run and a run
 * for another commit failed), 0 otherwise.
 */
"use strict";

const path = require("node:path");
const { spawnDirect } = require("./win-spawn.cjs");

const root = path.resolve(__dirname, "..");
const WORKFLOW = "pr-validation.yml";
const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;
const TIMESTAMP = /^\d{4}-\d\d-\d\dT[\d:.]+Z /;

function stripAnsi(text) {
  return String(text).replace(ANSI, "");
}

/**
 * The lines of a job log that say why it failed: GitHub's ##[error] annotations and the
 * Vitest "FAIL <file> > <test>" lines. Pure; takes the raw log text.
 */
function parseLog(text) {
  const errors = [];
  const failedTests = [];
  for (const raw of stripAnsi(text).split(/\r?\n/)) {
    const line = raw
      .replace(/^\uFEFF/u, "")
      .replace(TIMESTAMP, "")
      .trim();
    if (!line) continue;
    if (line.startsWith("##[error]")) {
      const message = line.slice("##[error]".length).trim();
      if (!/^Process completed with exit code/.test(message)) errors.push(message);
    } else if (/^FAIL\s+\S+\.test\.\w+/.test(line)) {
      failedTests.push(line.replace(/^FAIL\s+/, ""));
    }
  }
  return { errors: [...new Set(errors)], failedTests: [...new Set(failedTests)] };
}

/** Which of the runs is the one to report: the newest, preferring one on `sha`. */
function pickRun(runs, sha) {
  const list = Array.isArray(runs) ? runs : [];
  const sameSha = sha ? list.filter((run) => run.head_sha === sha) : [];
  return sameSha[0] || list[0] || null;
}

function summarizeJobs(jobs) {
  return (Array.isArray(jobs) ? jobs : []).map((job) => ({
    name: job.name,
    id: job.id,
    state: job.status === "completed" ? job.conclusion || "unknown" : job.status,
    failedSteps: (job.steps || [])
      .filter((step) => step.conclusion === "failure")
      .map((step) => step.name),
  }));
}

function verdict(run, sha) {
  if (!run) return { ok: true, text: "no PR Validation run found for this branch" };
  const onHead = !sha || run.head_sha === sha;
  const where = onHead ? "on this HEAD" : `on ${String(run.head_sha).slice(0, 7)}, NOT this HEAD`;
  if (run.status !== "completed") return { ok: true, text: `${run.status} ${where}` };
  if (run.conclusion === "success") {
    return { ok: true, text: `success ${where}${onHead ? "" : " (HEAD has no run yet)"}` };
  }
  return { ok: !onHead && run.conclusion !== "failure", text: `${run.conclusion} ${where}` };
}

function gh(args, run = spawnDirect) {
  const result = run("gh", ["api", ...args], { cwd: root, encoding: "utf8", timeout: 60000 });
  if (result.error || result.status !== 0) {
    return { ok: false, detail: String(result.stderr || result.error?.message || "gh failed") };
  }
  return { ok: true, text: String(result.stdout || "") };
}

function git(args, run = spawnDirect) {
  const result = run("git", args, { cwd: root, encoding: "utf8" });
  return result.status === 0 ? String(result.stdout || "").trim() : "";
}

function repoSlug(run = spawnDirect) {
  const url = git(["remote", "get-url", "origin"], run);
  const match = /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/.exec(url);
  return match ? match[1] : "";
}

function option(argv, name) {
  const at = argv.indexOf(name);
  return at !== -1 && argv[at + 1] && !argv[at + 1].startsWith("--") ? argv[at + 1] : "";
}

function main(argv = process.argv.slice(2), io = {}) {
  const log = io.log || ((line) => console.log(line));
  const run = io.spawn || spawnDirect;
  const slug = repoSlug(run);
  const branch = option(argv, "--branch") || git(["rev-parse", "--abbrev-ref", "HEAD"], run);
  const sha = option(argv, "--sha") || git(["rev-parse", "HEAD"], run);
  const runId = option(argv, "--run");
  if (!slug) {
    log("[FRIDAY] pr:status NOTICE: no GitHub origin remote; nothing to read");
    return 0;
  }
  const query = runId
    ? gh([`repos/${slug}/actions/runs/${runId}`], run)
    : gh(
        [
          `repos/${slug}/actions/workflows/${WORKFLOW}/runs?branch=${encodeURIComponent(branch)}&per_page=10`,
        ],
        run,
      );
  if (!query.ok) {
    log(
      `[FRIDAY] pr:status NOTICE: could not read GitHub (offline, no gh, or no access): ${query.detail.trim().split("\n")[0]}`,
    );
    return 0;
  }
  const data = JSON.parse(query.text);
  const target = runId ? data : pickRun(data.workflow_runs, sha);
  const state = verdict(target, runId ? "" : sha);
  log(`[FRIDAY] PR Validation (${branch}): ${state.text}`);
  if (!target) return 0;
  log(`[FRIDAY] run ${target.id} ${target.html_url || ""}`.trim());
  const jobsResult = gh([`repos/${slug}/actions/runs/${target.id}/jobs?per_page=100`], run);
  if (!jobsResult.ok) {
    log("[FRIDAY] pr:status NOTICE: could not read the jobs of that run");
    return state.ok ? 0 : 1;
  }
  const jobs = summarizeJobs(JSON.parse(jobsResult.text).jobs);
  const width = Math.max(4, ...jobs.map((job) => job.name.length));
  for (const job of jobs) {
    log(
      `[FRIDAY] ${job.name.padEnd(width)}  ${job.state}${job.failedSteps.length ? `  failed: ${job.failedSteps.join("; ")}` : ""}`,
    );
  }
  if (argv.includes("--logs")) {
    for (const job of jobs.filter((entry) => entry.state === "failure")) {
      const text = gh([`repos/${slug}/actions/jobs/${job.id}/logs`], run);
      if (!text.ok) {
        log(`[FRIDAY] ${job.name}: log not readable`);
        continue;
      }
      const parsed = parseLog(text.text);
      log(
        `[FRIDAY] ${job.name}: ${parsed.failedTests.length} failing test(s), ${parsed.errors.length} error line(s)`,
      );
      for (const line of parsed.failedTests) log(`  FAIL ${line}`);
      for (const line of parsed.errors) log(`  ${line}`);
    }
  }
  return state.ok ? 0 : 1;
}

module.exports = { stripAnsi, parseLog, pickRun, summarizeJobs, verdict, repoSlug, main };

if (require.main === module) process.exit(main());
