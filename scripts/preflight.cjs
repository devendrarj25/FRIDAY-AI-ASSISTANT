#!/usr/bin/env node
/**
 * FRIDAY — one local gate.
 *
 * The same product checks PR Validation runs, in an order that puts the
 * cheap static checks first. A failure does not stop the rest: every gate
 * runs, then the process exits non-zero and prints one table. This command
 * does not dispatch GitHub Actions and does not publish a commit status.
 *
 *   node scripts/preflight.cjs
 *   node scripts/preflight.cjs --plan
 *   node scripts/preflight.cjs --full
 *   node scripts/preflight.cjs --changed
 *   node scripts/preflight.cjs --pack
 *   node scripts/preflight.cjs --job static   (one PR Validation job: static, kernel,
 *       kernel-windows, tests-windows, package-windows, update-windows, secrets, audit, or local)
 */
"use strict";

const { spawnSync } = require("node:child_process");
const crypto = require("node:crypto");
const os = require("node:os");
const path = require("node:path");
const { spawnDirect, spawnNpm } = require("./win-spawn.cjs");

const root = path.resolve(__dirname, "..");
const npmBin = process.platform === "win32" ? "npm.cmd" : "npm";
const nodeBin = process.execPath;

const WINDOWS_SKIP =
  "Windows NSIS, the installer smoke and the Windows kernel tests belong on windows-latest PR Validation or a local Windows CMD run; skipped on " +
  process.platform;

/**
 * The PR Validation jobs a gate can belong to, in workflow order, plus `local`
 * for the workstation-only fast tier. `--job <id>` runs exactly that job's gates.
 */
const JOBS = [
  "static",
  "tests-linux",
  "kernel",
  "kernel-windows",
  "tests-windows",
  "package-windows",
  "lifecycle-windows",
  "update-windows",
  "root-update-windows",
  "secrets",
  "audit",
  "local",
];

/**
 * A scanner that is not installed exits with this code (scripts/run-zizmor.cjs and
 * scripts/run-gitleaks.cjs). The row shows SKIP, never PASS.
 */
const TOOL_MISSING_EXIT = 78;
const TOOL_MISSING_DETAIL =
  "tool not installed or not the pinned version; it did not run (see above)";

/** check-main-contained.cjs exits with this when main could not be compared (no remote, offline). */
const MAIN_UNCHECKED_EXIT = 78;
const MAIN_UNCHECKED_DETAIL =
  "NOTICE: could not compare with origin/main (no remote or offline); the hosted run still checks it";

/** The Windows jobs that PR Validation runs on windows-latest and a Linux machine cannot run. */
const TESTS_LINUX_DETAIL =
  "ran on this OS; Windows semantics are covered only by test-winsim (a simulation) and hosted tests-windows";

/** The flag the `generated` gate runs this script with; see generatedCheck. */
const GENERATED_FLAG = "--generated-check";

function gate(row) {
  return row;
}

const GATES = [
  gate({
    id: "main-contained",
    job: "static",
    name: "branch contains the current main",
    tier: "static",
    command: nodeBin,
    args: ["scripts/check-main-contained.cjs"],
    skipExit: MAIN_UNCHECKED_EXIT,
    skipDetail: MAIN_UNCHECKED_DETAIL,
    reproduce: "node scripts/check-main-contained.cjs",
  }),
  gate({
    id: "heal-check",
    job: "static",
    name: "version/documentation heal --check",
    tier: "static",
    command: nodeBin,
    args: ["scripts/release-engine.cjs", "heal", "--check"],
    reproduce: "node scripts/release-engine.cjs heal --check",
  }),
  gate({
    id: "typecheck",
    job: "static",
    name: "typecheck",
    tier: "static",
    command: npmBin,
    args: ["run", "typecheck"],
    reproduce: "npm run typecheck",
  }),
  gate({
    id: "docs",
    job: "static",
    name: "docs check",
    tier: "static",
    command: npmBin,
    args: ["run", "docs:check"],
    reproduce: "npm run docs:check",
  }),
  gate({
    id: "version",
    job: "static",
    name: "verify version",
    tier: "static",
    command: npmBin,
    args: ["run", "verify:version"],
    reproduce: "npm run verify:version",
  }),
  gate({
    id: "tests-required",
    job: "static",
    name: "tests changed with the code (warn only)",
    tier: "static",
    warn: true,
    command: nodeBin,
    args: ["scripts/tests-required.cjs", "origin/main"],
    reproduce: "node scripts/tests-required.cjs origin/main",
  }),
  gate({
    id: "provenance",
    job: "static",
    name: "commit provenance",
    tier: "static",
    command: nodeBin,
    args: ["scripts/check-provenance.cjs", "origin/main"],
    reproduce: "node scripts/check-provenance.cjs origin/main",
  }),
  gate({
    id: "added-files",
    job: "static",
    name: "no build output, caches or oversized files added",
    tier: "static",
    command: nodeBin,
    args: ["scripts/check-added-files.cjs", "origin/main"],
    reproduce: "node scripts/check-added-files.cjs origin/main",
  }),
  gate({
    id: "lint",
    job: "static",
    name: "eslint and kernel ruff",
    tier: "static",
    command: npmBin,
    args: ["run", "lint"],
    reproduce: "npm run lint",
  }),
  gate({
    id: "actionlint",
    job: "static",
    name: "workflow lint",
    tier: "static",
    command: nodeBin,
    args: ["scripts/run-actionlint.cjs"],
    reproduce: "node scripts/run-actionlint.cjs",
  }),
  gate({
    id: "zizmor",
    job: "static",
    name: "workflow security audit (zizmor)",
    tier: "static",
    command: nodeBin,
    args: ["scripts/run-zizmor.cjs"],
    skipExit: TOOL_MISSING_EXIT,
    reproduce: "node scripts/run-zizmor.cjs",
  }),
  gate({
    id: "test-literals",
    job: "static",
    name: "no bare Windows program name pinned in the tests",
    tier: "static",
    command: nodeBin,
    args: ["scripts/check-test-literals.cjs"],
    reproduce: "node scripts/check-test-literals.cjs",
  }),
  gate({
    id: "arrange",
    job: "static",
    name: "layout contract",
    tier: "static",
    command: nodeBin,
    args: ["scripts/arrange-project.cjs"],
    reproduce: "node scripts/arrange-project.cjs",
  }),
  gate({
    id: "deps",
    job: "static",
    name: "main-process dependencies",
    tier: "static",
    command: nodeBin,
    args: ["scripts/verify-deps.cjs"],
    reproduce: "node scripts/verify-deps.cjs",
  }),
  gate({
    id: "audit",
    job: "static",
    name: "clean-architecture audit --strict",
    tier: "static",
    command: nodeBin,
    args: ["scripts/audit-architecture.cjs", "--strict"],
    reproduce: "node scripts/audit-architecture.cjs --strict",
  }),
  gate({
    id: "generated",
    job: "static",
    name: "generated files are committed (docs sync and renderer build)",
    tier: "full",
    command: nodeBin,
    args: ["scripts/preflight.cjs", GENERATED_FLAG],
    reproduce: "node scripts/preflight.cjs --generated-check",
  }),
  gate({
    id: "secrets",
    job: "secrets",
    name: "secret scan (gitleaks)",
    tier: "full",
    command: nodeBin,
    args: ["scripts/run-gitleaks.cjs"],
    skipExit: TOOL_MISSING_EXIT,
    reproduce: "node scripts/run-gitleaks.cjs",
  }),
  gate({
    id: "advisory",
    job: "audit",
    name: "dependency advisories",
    tier: "full",
    command: nodeBin,
    args: ["scripts/advisory-audit.cjs"],
    reproduce: "node scripts/advisory-audit.cjs",
  }),
  gate({
    id: "kernel",
    job: "kernel",
    name: "kernel tests",
    tier: "kernel",
    command: npmBin,
    args: ["run", "test:kernel"],
    reproduce: "npm run test:kernel",
  }),
  gate({
    id: "pyright",
    job: "kernel",
    name: "kernel pyright baseline",
    tier: "kernel",
    command: npmBin,
    args: ["run", "typecheck:py"],
    reproduce: "npm run typecheck:py",
  }),
  gate({
    id: "kernel-windows",
    job: "kernel-windows",
    name: "kernel tests on Windows (without the pyright baseline)",
    tier: "full",
    windowsOnly: true,
    command: "python",
    args: ["-m", "pytest", "kernel/tests", "-q", "--ignore=kernel/tests/test_pyright_baseline.py"],
    reproduce: "python -m pytest kernel/tests -q --ignore=kernel/tests/test_pyright_baseline.py",
  }),
  gate({
    id: "test-fast",
    job: "local",
    name: "fast hermetic tests",
    tier: "fast",
    command: npmBin,
    args: ["run", "test:fast"],
    reproduce: "npm run test:fast",
  }),
  gate({
    id: "test-winsim",
    job: "static",
    name: "tests that read the Windows environment, run with a Windows-shaped one (simulation)",
    tier: "fast",
    command: nodeBin,
    args: ["scripts/test-win-sim.cjs"],
    reproduce: "npm run test:winsim",
  }),
  gate({
    id: "test",
    job: "tests-linux",
    name: "npm test",
    tier: "full",
    // On a Windows PC the test-windows row runs the same suite; it is not run twice.
    notOnWindows: true,
    command: npmBin,
    args: ["test"],
    reproduce: "npm test",
  }),
  gate({
    id: "test-windows",
    job: "tests-windows",
    name: "npm test on Windows",
    tier: "full",
    windowsOnly: true,
    command: npmBin,
    args: ["test"],
    reproduce: "npm test",
  }),
  gate({
    id: "electron",
    job: "package-windows",
    name: "Electron runtime",
    tier: "full",
    command: nodeBin,
    args: ["scripts/ensure-electron.cjs", "--quiet"],
    reproduce: "node scripts/ensure-electron.cjs --quiet",
  }),
  gate({
    id: "renderer",
    job: "package-windows",
    name: "build renderer bundle",
    tier: "full",
    command: npmBin,
    args: ["run", "build:desktop"],
    reproduce: "npm run build:desktop",
  }),
];

function packEnv() {
  return {
    ...process.env,
    CSC_IDENTITY_AUTO_DISCOVERY: "false",
    RUNNER_TEMP: process.env.RUNNER_TEMP || os.tmpdir(),
  };
}

function releaseVersion() {
  const result = spawnSync(
    nodeBin,
    ["scripts/release-engine.cjs", "identity", "--field", "releaseVersion"],
    { encoding: "utf8", cwd: root },
  );
  if (result.status !== 0) {
    throw new Error(
      (result.stderr || result.stdout || "identity --field releaseVersion failed")
        .toString()
        .trim(),
    );
  }
  return String(result.stdout || "").trim();
}

function windowsGates(version) {
  const installer = path.join("release", `FRIDAY-Setup-${version}.exe`);
  const ps = process.platform === "win32" ? "powershell.exe" : "powershell";
  return [
    gate({
      id: "nsis",
      job: "package-windows",
      name: "Windows NSIS installer (no release)",
      tier: "windows",
      command: nodeBin,
      args: ["scripts/electron-pack.cjs", "--win", "nsis"],
      env: packEnv(),
      reproduce: "node scripts/electron-pack.cjs --win nsis",
    }),
    gate({
      id: "verify-build",
      job: "package-windows",
      name: "verify packaged application",
      tier: "windows",
      command: nodeBin,
      args: ["scripts/verify-build.cjs", "nsis"],
      reproduce: "node scripts/verify-build.cjs nsis",
    }),
    gate({
      id: "smoke",
      job: "lifecycle-windows",
      name: "installer lifecycle smoke",
      tier: "windows",
      command: ps,
      args: [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        "scripts/windows-installer-smoke.ps1",
        "-Installer",
        installer,
        "-Product",
        "FRIDAY",
      ],
      env: packEnv(),
      reproduce:
        "powershell -NoProfile -ExecutionPolicy Bypass -File scripts/windows-installer-smoke.ps1",
    }),
    gate({
      id: "update-smoke",
      job: "update-windows",
      name: "installer update smoke (previous release to this build)",
      tier: "update",
      command: ps,
      args: [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        "scripts/windows-installer-smoke.ps1",
        "-Installer",
        installer,
        "-Product",
        "FRIDAY",
      ],
      env: { ...packEnv(), FRIDAY_SMOKE_SCENARIO: "update" },
      needsEnv: "FRIDAY_PREVIOUS_INSTALLER",
      reproduce:
        "FRIDAY_SMOKE_SCENARIO=update FRIDAY_PREVIOUS_INSTALLER=<earlier FRIDAY-Setup.exe> scripts/windows-installer-smoke.ps1",
    }),
    gate({
      id: "root-update-smoke",
      job: "root-update-windows",
      name: "root folder update on a bare mirror (happy, diverged, dirty collision)",
      tier: "update",
      command: nodeBin,
      args: [
        "scripts/root-update-smoke.cjs",
        "--repo",
        ".",
        "--base",
        "origin/main",
        "--head",
        "HEAD",
        // A fresh temp folder per run, removed at the end, so the gate runs again on the same PC.
        "--work-temp",
        "--json",
      ],
      reproduce:
        "node scripts/root-update-smoke.cjs --repo . --base origin/main --head HEAD --work <temp folder>",
    }),
  ];
}

/** Every gate, the Windows pack gates included (they are built from the release version). */
function allGates(version = "<releaseVersion>") {
  return [...GATES, ...windowsGates(version)];
}

function windowsGatesEnabled(opts = {}) {
  const pack = Boolean(opts.pack);
  const platform = String(opts.platform || process.platform);
  return pack || platform === "win32";
}

function gitNames(args) {
  const result = spawnDirect("git", args, { cwd: root, encoding: "utf8" });
  if (result.status !== 0) return [];
  return String(result.stdout || "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

function changedFiles(opts = {}) {
  if (Array.isArray(opts.files)) return opts.files.map(String);
  const base = gitNames(["rev-parse", "--verify", "origin/main"]).length ? "origin/main" : "";
  if (base) {
    const diff = gitNames(["diff", "--name-only", `${base}...HEAD`]);
    if (diff.length) return diff;
  }
  return gitNames(["diff", "--name-only", "HEAD"]);
}

function changedGateIds(files) {
  // Cheap, and a mistake here comes from the commits, not from the files: always run.
  const ids = new Set([
    "main-contained",
    "heal-check",
    "tests-required",
    "provenance",
    "added-files",
  ]);
  const blob = files.join("\n");
  if (/\.(ts|tsx|js|cjs|mjs|jsx)$/.test(blob)) {
    ids.add("typecheck");
    ids.add("lint");
    ids.add("test-fast");
    ids.add("test-literals");
    ids.add("test-winsim");
  }
  if (/\.py$/.test(blob)) {
    ids.add("kernel");
    ids.add("pyright");
    ids.add("lint");
  }
  if (/\.(md|json)$/.test(blob) || /(^|\/)docs\//.test(blob)) {
    ids.add("docs");
    ids.add("version");
  }
  if (/\.(yml|yaml)$/.test(blob)) {
    ids.add("actionlint");
    ids.add("zizmor");
  }
  if (/(^|\/)scripts\//.test(blob) || /\.ps1$/.test(blob)) {
    ids.add("arrange");
    ids.add("deps");
    ids.add("audit");
    ids.add("actionlint");
  }
  if (ids.size === 5) {
    for (const id of [
      "typecheck",
      "docs",
      "version",
      "lint",
      "actionlint",
      "arrange",
      "deps",
      "audit",
    ]) {
      ids.add(id);
    }
  }
  return ids;
}

function provenanceSkip() {
  const result = spawnDirect("git", ["rev-parse", "--verify", "origin/main"], {
    cwd: root,
    stdio: "ignore",
  });
  if (result.status === 0) return null;
  return "origin/main is not in this clone; provenance and added-file checks skipped";
}

const WINDOWS_JOBS = new Set([
  "kernel-windows",
  "package-windows",
  "lifecycle-windows",
  "update-windows",
  "root-update-windows",
]);

function assertJob(job) {
  if (job != null && !JOBS.includes(job)) {
    throw new Error(`unknown job "${job}". Jobs: ${JOBS.join(", ")}`);
  }
}

function buildPlan(opts = {}) {
  const full = Boolean(opts.full);
  const changed = Boolean(opts.changed);
  const job = opts.job || null;
  assertJob(job);
  const wantWindows = full || Boolean(opts.pack) || WINDOWS_JOBS.has(job);
  const runWindows = windowsGatesEnabled(opts);
  const version = opts.version || "<releaseVersion>";
  // A job selects its gates by the job field alone: the tier, --full and --changed do not narrow it.
  const selected = !job && changed && !full ? changedGateIds(changedFiles(opts)) : null;
  const env = opts.env || process.env;
  const steps = [];
  for (const row of GATES) {
    if (job) {
      if (row.job !== job) continue;
    } else {
      if (row.id === "test-fast" && full) continue;
      if (row.tier === "full" && !full) continue;
      if (row.tier === "windows" && !wantWindows) continue;
      if (selected && !selected.has(row.id)) continue;
    }
    let skip = null;
    if (row.id === "provenance" || row.id === "added-files") skip = provenanceSkip();
    if ((row.tier === "windows" || row.windowsOnly) && !runWindows) skip = WINDOWS_SKIP;
    if (row.notOnWindows && String(opts.platform || process.platform) === "win32") {
      skip = "this PC is Windows: the test-windows row runs the same suite";
    }
    steps.push({ ...row, skip });
  }
  if (wantWindows) {
    for (const row of windowsGates(version)) {
      if (job && row.job !== job) continue;
      let skip = runWindows ? null : WINDOWS_SKIP;
      if (!skip && row.needsEnv && !env[row.needsEnv]) {
        skip = `needs ${row.needsEnv}: the earlier published FRIDAY-Setup.exe to update from`;
      }
      steps.push({ ...row, skip });
    }
  }
  return steps;
}

function printTable(rows) {
  const gateWidth = Math.max(4, ...rows.map((row) => row.id.length));
  console.log(`[FRIDAY] ${"gate".padEnd(gateWidth)}  result  reproduce`);
  for (const row of rows) {
    console.log(`[FRIDAY] ${row.id.padEnd(gateWidth)}  ${row.status.padEnd(6)}  ${row.reproduce}`);
    if (row.detail) console.log(`[FRIDAY] ${"".padEnd(gateWidth)}          ${row.detail}`);
  }
}

/** The PR Validation jobs no preflight gate stands for (see core/__tests__/one-gate.test.ts). */
const HOSTED_ONLY =
  "gate (decides what runs, refuses a branch behind main), validate (publishes the one status), docs-only";

/**
 * One line per PR Validation job, in workflow order, then the verdict a reader needs: does
 * a green local table mean a green PR? Not by itself: a SKIP row is unverified, and the hosted
 * Windows jobs and the validate rollup never run here. Pure; returns the lines.
 */
function summarizeJobs(rows, opts = {}) {
  const lines = [];
  const byJob = new Map();
  for (const row of rows) {
    const job = row.job || "local";
    if (!byJob.has(job)) byJob.set(job, []);
    byJob.get(job).push(row);
  }
  const jobWidth = Math.max(...JOBS.map((job) => job.length));
  lines.push("by PR Validation job (a gate that did not run is unverified, never green):");
  for (const job of JOBS) {
    const group = byJob.get(job);
    if (!group) continue;
    const count = (status) => group.filter((row) => row.status === status).length;
    const parts = ["pass", "fail", "warn", "skip"]
      .filter((status) => count(status))
      .map((status) => `${count(status)} ${status}`);
    const ran = group.some((row) => row.status !== "skip");
    lines.push(`${job.padEnd(jobWidth)}  ${parts.join(", ")}${ran ? "" : "  (nothing ran here)"}`);
  }
  const failed = rows.filter((row) => row.status === "fail").map((row) => row.id);
  const unverified = rows.filter((row) => row.status === "skip").map((row) => row.id);
  lines.push(
    failed.length
      ? `would block merge: yes. Failing: ${failed.join(", ")}`
      : "would block merge: no failing local gate",
  );
  if (unverified.length) lines.push(`unverified here (skipped): ${unverified.join(", ")}`);
  lines.push(`never run locally: ${HOSTED_ONLY}. A green table is not a green PR Validation.`);
  if (opts.hooksSet === false) {
    lines.push(
      "hint: npm run setup:hooks makes the pre-push hook run this table before every push",
    );
  }
  return lines;
}

function printJobSummary(rows, opts) {
  for (const line of summarizeJobs(rows, opts)) console.log(`[FRIDAY] ${line}`);
}

function hooksPathSet() {
  const result = spawnDirect("git", ["config", "--get", "core.hooksPath"], {
    cwd: root,
    encoding: "utf8",
  });
  return result.status === 0 && /git-hooks/.test(String(result.stdout || ""));
}

function runStep(step) {
  if (step.skip) return { status: "skip", detail: step.skip };
  const extra = {
    cwd: root,
    stdio: "inherit",
    env: step.env || process.env,
  };
  const base = path.basename(String(step.command)).toLowerCase();
  const result =
    base === "npm" || base === "npm.cmd"
      ? spawnNpm(step.args, extra)
      : spawnDirect(step.command, step.args, extra);
  if (result.error) return { status: "fail", detail: result.error.message };
  if (step.skipExit != null && result.status === step.skipExit) {
    return { status: "skip", detail: step.skipDetail || TOOL_MISSING_DETAIL };
  }
  if (result.status !== 0) {
    if (step.warn) return { status: "warn", detail: `exit ${result.status}` };
    return { status: "fail", detail: `exit ${result.status == null ? 1 : result.status}` };
  }
  return { status: "pass", detail: "" };
}

function run(opts = {}) {
  const planOnly = Boolean(opts.plan);
  const pack = windowsGatesEnabled({ ...opts, pack: Boolean(opts.pack) || Boolean(opts.full) });
  let version = opts.version || "<releaseVersion>";
  if (!planOnly && (pack || opts.full || WINDOWS_JOBS.has(opts.job))) {
    try {
      version = releaseVersion();
    } catch (error) {
      version = "<releaseVersion>";
    }
  }
  const steps = buildPlan({ ...opts, version });
  if (planOnly) {
    console.log("[FRIDAY] local validation plan (does not dispatch GitHub Actions)");
    for (const step of steps) {
      if (step.skip) {
        console.log(`[FRIDAY] skip  ${step.name}`);
        console.log(`[FRIDAY]       ${step.skip}`);
      } else {
        console.log(`[FRIDAY] run   ${step.name}`);
        console.log(`[FRIDAY]       ${step.reproduce}`);
      }
    }
    return { steps, rows: [], ok: true };
  }
  console.log("[FRIDAY] preflight — no GitHub runner, no commit status");
  const rows = [];
  for (const step of steps) {
    console.log(`[FRIDAY] run   ${step.name}`);
    const outcome = runStep(step);
    rows.push({
      id: step.id,
      job: step.job,
      name: step.name,
      status: outcome.status,
      reproduce: step.reproduce,
      detail:
        outcome.detail ||
        (step.id === "test" && outcome.status === "pass" && process.platform !== "win32"
          ? TESTS_LINUX_DETAIL
          : ""),
    });
    console.log(`[FRIDAY] ${outcome.status.padEnd(4)}  ${step.name}`);
  }
  printTable(rows);
  printJobSummary(rows, { hooksSet: hooksPathSet() });
  const failed = rows.filter((row) => row.status === "fail");
  return { steps, rows, ok: failed.length === 0, failed };
}

/**
 * The same proof as the static job's "Generated files are committed" step: the documentation map, the flow registry
 * and the route tree are regenerated (docs:sync, then the renderer build), and nothing may differ from what the work
 * tree held before. The snapshot is the hash of the diff plus the names of the untracked files, so edits that are
 * not committed yet do not count against the check.
 */
function generatedSnapshot(spawn = spawnDirect) {
  const read = (args) => {
    const result = spawn("git", args, { cwd: root, encoding: "utf8" });
    return result.status === 0 ? String(result.stdout || "") : `git ${args.join(" ")} failed`;
  };
  const text = `${read(["diff"])}\n--untracked--\n${read(["ls-files", "--others", "--exclude-standard"])}`;
  return crypto.createHash("sha256").update(text).digest("hex");
}

function generatedCheck(deps = {}) {
  const snapshot = deps.snapshot || (() => generatedSnapshot());
  const step =
    deps.step || ((args) => spawnNpm(args, { cwd: root, stdio: "inherit", env: process.env }));
  const log = deps.log || ((line) => console.log(line));
  const before = snapshot();
  for (const args of [
    ["run", "docs:sync"],
    ["run", "build:desktop"],
  ]) {
    const result = step(args);
    if (result.error || result.status !== 0) {
      log(
        `[FRIDAY] npm ${args.join(" ")} failed${result.error ? `: ${result.error.message}` : ""}`,
      );
      return result.status || 1;
    }
  }
  if (snapshot() !== before) {
    log(
      "[FRIDAY] generated files are out of date. Run 'npm run docs:sync' and 'npm run build:desktop' and commit the result.",
    );
    return 1;
  }
  log("[FRIDAY] generated files match what is committed");
  return 0;
}

/** `--job <id>` or `--job=<id>`; null when absent, "" when the id is missing. */
function parseJob(argv) {
  const inline = argv.find((arg) => arg.startsWith("--job="));
  if (inline) return inline.slice("--job=".length);
  const at = argv.indexOf("--job");
  if (at === -1) return null;
  const value = argv[at + 1];
  return value === undefined || value.startsWith("--") ? "" : value;
}

function parseArgs(argv) {
  return {
    job: parseJob(argv),
    plan: argv.includes("--plan"),
    full: argv.includes("--full"),
    changed: argv.includes("--changed"),
    pack: argv.includes("--pack"),
    platform: process.platform,
  };
}

function main(argv = process.argv.slice(2)) {
  if (argv.includes(GENERATED_FLAG)) process.exit(generatedCheck());
  const opts = parseArgs(argv);
  if (opts.job !== null && !JOBS.includes(opts.job)) {
    console.error(
      `[FRIDAY] unknown job "${opts.job}". Jobs: ${JOBS.join(", ")} (PR Validation job ids, plus local)`,
    );
    process.exit(2);
  }
  const result = run(opts);
  if (!result.ok) process.exit(1);
}

module.exports = {
  GATES,
  JOBS,
  summarizeJobs,
  TOOL_MISSING_EXIT,
  allGates,
  WINDOWS_SKIP,
  buildPlan,
  windowsGatesEnabled,
  changedGateIds,
  runStep,
  generatedCheck,
  generatedSnapshot,
  GENERATED_FLAG,
  run,
  parseArgs,
  main,
};

if (require.main === module) main();
