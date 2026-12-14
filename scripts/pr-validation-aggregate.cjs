#!/usr/bin/env node
/**
 * Combine the parallel PR Validation jobs into the one commit status.
 *
 * The validate job hands over `toJSON(needs)` through the NEEDS_JSON environment variable, so the job list comes
 * from the workflow graph itself: a new job in `validate.needs` is judged with no flag edit here.
 *
 *   NEEDS_JSON='{"gate":{"result":"success","outputs":{...}},...}' \
 *     node scripts/pr-validation-aggregate.cjs --needs-env NEEDS_JSON --sha <sha> --healed <sha>
 *   node scripts/pr-validation-aggregate.cjs --summary decision.json
 *
 * Rules: every job must succeed. A skipped job passes only for a documentation-only change (gate output
 * docs_only=true), and only for the jobs that change cannot reach; `docs-only` itself is skipped on every other
 * change. A branch behind main fails at once ("branch behind main"). A cancelled job is an error, a missing,
 * unknown or empty result is a failure, and a job of the required floor that is absent from needs is a failure.
 */
"use strict";

const fs = require("node:fs");

/** Where each job's failure is reproduced on a developer machine. */
const REPRODUCE = {
  gate: "re-run PR Validation (the gate job decides the scope)",
  static: "npm run preflight",
  "tests-linux": "npm test",
  kernel: "npm run test:kernel",
  "kernel-windows":
    "python -m pytest kernel/tests -q --ignore=kernel/tests/test_pyright_baseline.py",
  "tests-windows": "npm test",
  "package-windows": "npm run build:win",
  "lifecycle-windows":
    "FRIDAY_SMOKE_SCENARIO=lifecycle scripts/windows-installer-smoke.ps1 -Installer release/FRIDAY-Setup-<version>.exe",
  "update-windows": "FRIDAY_SMOKE_SCENARIO=update scripts/windows-installer-smoke.ps1",
  "root-update-windows":
    "node scripts/root-update-smoke.cjs --repo . --base origin/main --head HEAD --work <temp folder>",
  audit: "node scripts/advisory-audit.cjs",
  secrets: "gitleaks detect --source . --redact",
  "docs-only": "npm run docs:check && npm test",
};

/** The area a reader looks for first, in the order the summary lists them. */
const AREAS = [
  ["package-windows", "CMD chain (setup, doctor, build)"],
  ["lifecycle-windows", "Installer lifecycle"],
  ["update-windows", "Update from last release"],
  ["root-update-windows", "Root folder update"],
  ["tests-windows", "Windows unit tests"],
  ["tests-linux", "Linux unit tests"],
  ["kernel", "Kernel Linux"],
  ["kernel-windows", "Kernel Windows"],
  ["static", "Static"],
  ["secrets", "Secrets"],
  ["audit", "Advisories and dependency review"],
  ["docs-only", "Documentation-only checks"],
  ["gate", "Gate"],
];
const AREA = new Map(AREAS);

/**
 * The floor: these jobs must be in needs. Removing one from `validate.needs` fails closed instead of turning green.
 * A job added to the workflow is judged without being listed here.
 */
const REQUIRED_JOBS = [
  "gate",
  "static",
  "tests-linux",
  "kernel",
  "kernel-windows",
  "tests-windows",
  "package-windows",
  "lifecycle-windows",
  "update-windows",
  "root-update-windows",
  "audit",
  "secrets",
];

/** A documentation-only change cannot reach these, so the gate skips them; any other skip is a failure. */
const DOCS_ONLY_SKIPPABLE = new Set([
  "tests-linux",
  "kernel",
  "kernel-windows",
  "tests-windows",
  "package-windows",
  "lifecycle-windows",
  "update-windows",
  "root-update-windows",
]);
/** Replaced by the docs-only job on a documentation-only change, so skipped only when that job succeeded. */
const DOCS_ONLY_REPLACED = new Set(["static", "audit"]);

const KNOWN_RESULTS = new Set(["success", "failure", "cancelled", "skipped"]);

/** The first failing tests a sharded job published as failures_<n>, one line per shard. */
function shardFailures(outputs) {
  const rows = [];
  for (const [key, value] of Object.entries(outputs || {})) {
    const match = /^failures_(\d+)$/.exec(key);
    if (!match || !String(value || "").trim()) continue;
    rows.push({ shard: Number(match[1]), text: String(value).trim().slice(0, 600) });
  }
  return rows.sort((a, b) => a.shard - b.shard);
}

/**
 * Judge the needs map of the validate job.
 * @param {Record<string, {result?: string, outputs?: Record<string, string>}>} needs
 * @param {{ required?: string[] }} [options] the required floor (REQUIRED_JOBS by default)
 */
function aggregateNeeds(needs, options = {}) {
  const map = needs && typeof needs === "object" && !Array.isArray(needs) ? needs : {};
  const required = options.required || REQUIRED_JOBS;
  const gateOut = (map.gate && map.gate.outputs) || {};
  const docsOnly = String(gateOut.docs_only || "") === "true";
  const behind = String(gateOut.behind || "") === "true";
  const names = [...new Set([...required, ...Object.keys(map)])];
  const docsOnlyPassed = String((map["docs-only"] && map["docs-only"].result) || "") === "success";
  const rows = names.map((name) => {
    const entry = map[name];
    const raw = entry ? String(entry.result || "") : "";
    const status = !entry ? "missing" : KNOWN_RESULTS.has(raw) ? raw : raw ? "unknown" : "missing";
    let ok = status === "success";
    if (status === "skipped") {
      if (name === "docs-only") ok = !docsOnly;
      else if (docsOnly && DOCS_ONLY_SKIPPABLE.has(name)) ok = true;
      else if (docsOnly && DOCS_ONLY_REPLACED.has(name)) ok = docsOnlyPassed;
    }
    return {
      name,
      status,
      ok,
      shards: shardFailures(entry && entry.outputs),
    };
  });
  const bad = rows.filter((row) => !row.ok);
  let state = "success";
  if (behind) state = "failure";
  else if (bad.some((row) => row.status !== "cancelled")) state = "failure";
  else if (bad.length) state = "error";
  const failedNames = bad.map((row) => row.name);
  const reason = behind ? "branch behind main" : failedNames.length ? failedNames.join(", ") : "";
  // A documentation-only change is labelled as such: its status must not read like a full Windows validation.
  const label = docsOnly
    ? "FRIDAY PR validation (docs only, Windows build skipped)"
    : "FRIDAY PR validation";
  const description = state === "success" ? `${label}: success` : `${label}: ${state} (${reason})`;
  const order = (name) => {
    const index = AREAS.findIndex(([job]) => job === name);
    return index < 0 ? AREAS.length : index;
  };
  return {
    state,
    description: description.slice(0, 140),
    behind,
    docsOnly,
    failed: bad
      .sort((a, b) => order(a.name) - order(b.name))
      .map((row) => ({
        name: row.name,
        area: AREA.get(row.name) || row.name,
        status: row.status,
        reproduce: REPRODUCE[row.name] || "npm run preflight",
        shards: row.shards,
      })),
  };
}

/**
 * The older flag-shaped call (one argument per job), judged against exactly the jobs it names. Kept so a caller that
 * passes the results one by one still fails closed on a skipped, missing or cancelled job.
 */
const LEGACY_KEYS = [
  ["static", "static"],
  ["kernel", "kernel"],
  ["kernelWindows", "kernel-windows"],
  ["tests", "tests-windows"],
  ["package", "package-windows"],
  ["update", "update-windows"],
  ["audit", "audit"],
  ["secrets", "secrets"],
];
function aggregate(input) {
  const needs = { gate: { result: "success", outputs: { docs_only: "false", behind: "false" } } };
  for (const [key, name] of LEGACY_KEYS) {
    const value = String((input && input[key]) || "");
    if (value) needs[name] = { result: value };
  }
  const decision = aggregateNeeds(needs, {
    required: ["gate", ...LEGACY_KEYS.map(([, name]) => name)],
  });
  return {
    ...decision,
    sha: (input && input.sha) || "",
    healed: (input && input.healed) || "",
  };
}

function summaryText(decision) {
  const lines = ["### PR Validation", `Result: ${decision.state}`, decision.description];
  if (decision.behind) {
    lines.push(
      "- Branch behind main: no heavy job started. Run `git fetch origin && git merge origin/main`, then push.",
    );
  }
  for (const row of decision.failed || []) {
    lines.push(
      `- ${row.area || row.name} (${row.name}): ${row.status}. Reproduce: \`${row.reproduce}\``,
    );
    for (const shard of row.shards || []) {
      lines.push(`  - shard ${shard.shard}: ${shard.text.replace(/\s*\n\s*/g, "; ")}`);
    }
  }
  if (!decision.failed || !decision.failed.length) {
    lines.push("Every parallel gate succeeded.");
  }
  return lines.join("\n");
}

function writeSummary(text) {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (file) fs.appendFileSync(file, `${text}\n`);
  else process.stdout.write(`${text}\n`);
}

function readFlag(argv, name) {
  const index = argv.indexOf(name);
  if (index < 0 || !argv[index + 1]) return "";
  return argv[index + 1];
}

/** Parse NEEDS_JSON; anything that is not an object judges as "every job missing", never as a pass. */
function parseNeeds(text) {
  try {
    const value = JSON.parse(String(text || ""));
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

function main(argv = process.argv, env = process.env) {
  const summary = readFlag(argv, "--summary");
  if (summary) {
    const decision = JSON.parse(fs.readFileSync(summary, "utf8"));
    writeSummary(summaryText(decision));
    return 0;
  }
  const variable = readFlag(argv, "--needs-env") || "NEEDS_JSON";
  const decision = {
    ...aggregateNeeds(parseNeeds(env[variable])),
    sha: readFlag(argv, "--sha"),
    healed: readFlag(argv, "--healed"),
  };
  process.stdout.write(`${JSON.stringify(decision)}\n`);
  return 0;
}

module.exports = {
  aggregate,
  aggregateNeeds,
  parseNeeds,
  summaryText,
  REPRODUCE,
  REQUIRED_JOBS,
  DOCS_ONLY_SKIPPABLE,
  AREAS,
};

if (require.main === module) process.exitCode = main();
