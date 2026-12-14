#!/usr/bin/env node
/**
 * Dependency advisory policy.
 *
 * High, critical, and unknown severity fail the run unless the advisory id
 * is listed in config/advisory-allow.json and that entry's expiry is still
 * ahead of the clock (each entry carries a `reason`, and an unfixable one is
 * re-read before it expires). Moderate and low severities warn and do not fail.
 * A missing audit tool fails the run. The clock is injectable so a test
 * does not depend on today's date.
 *
 * `--diff --repo <owner/name> --base <ref> --head <ref>` asks the dependency
 * graph what a pull request adds or removes (`gh api repos/<repo>/dependency-graph/compare/<base>...<head>`,
 * or `--compare-json <file>` for a saved response). An added package with a
 * high, critical, or unknown advisory that is not allow-listed fails, and so
 * does an added package under a GPL, AGPL, or LGPL licence unless
 * config/advisory-allow.json lists it under `licenseEntries` (package, ecosystem,
 * reason, expiry). A refused or malformed API answer exits 2 and is never a pass.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawnCaptured } = require("./win-spawn.cjs");

const root = path.resolve(__dirname, "..");
const DEFAULT_ALLOW = path.join(root, "config", "advisory-allow.json");

function parseClock(value) {
  const ms = Date.parse(String(value || ""));
  return Number.isFinite(ms) ? ms : null;
}

function loadAllow(file, nowMs) {
  const doc = JSON.parse(fs.readFileSync(file, "utf8"));
  const active = new Set();
  const ignored = [];
  for (const entry of doc.entries || []) {
    const id = entry && typeof entry.id === "string" ? entry.id.trim() : "";
    const expires = parseClock(entry && entry.expires);
    if (!id || expires == null) {
      ignored.push(entry);
      continue;
    }
    if (expires > nowMs) active.add(id);
  }
  return { active, ignored };
}

function ghsaIds(via) {
  const ids = [];
  if (!Array.isArray(via)) return ids;
  for (const item of via) {
    if (!item || typeof item !== "object") continue;
    for (const field of [item.url, item.source, item.title]) {
      if (typeof field !== "string") continue;
      const match = field.match(/GHSA-[a-z0-9-]+/i);
      if (match) ids.push(match[0]);
    }
  }
  return [...new Set(ids)];
}

function classifyNpm(report) {
  const findings = [];
  const vulns = report && report.vulnerabilities ? report.vulnerabilities : {};
  for (const [name, row] of Object.entries(vulns)) {
    const severity = String((row && row.severity) || "unknown").toLowerCase();
    const ids = ghsaIds(row && row.via);
    const id = ids[0] || `npm:${name}`;
    findings.push({ ecosystem: "npm", id, ids: ids.length ? ids : [id], package: name, severity });
  }
  return findings;
}

function classifyPip(report) {
  const findings = [];
  const deps = report && Array.isArray(report.dependencies) ? report.dependencies : [];
  for (const dep of deps) {
    for (const vuln of dep.vulns || []) {
      const aliases = Array.isArray(vuln.aliases) ? vuln.aliases.map(String) : [];
      const id = String(vuln.id || aliases[0] || `pip:${dep.name}`);
      const severity = String(vuln.severity || "unknown").toLowerCase();
      findings.push({
        ecosystem: "pip",
        id,
        ids: [...new Set([id, ...aliases])],
        package: dep.name,
        severity,
      });
    }
  }
  return findings;
}

function isInformational(severity) {
  return severity === "low" || severity === "moderate" || severity === "info";
}

function decide(findings, allow) {
  const blocking = [];
  const inform = [];
  for (const finding of findings) {
    if (finding.ids.some((id) => allow.has(id))) continue;
    if (isInformational(finding.severity)) inform.push(finding);
    else blocking.push(finding);
  }
  return { blocking, inform };
}

function evaluate({ npm, pip, allow, nowMs }) {
  const findings = [...classifyNpm(npm), ...classifyPip(pip)];
  return decide(findings, allow.active || allow);
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

// ---- --diff: what a change adds to the dependency graph ----

const COPYLEFT = /\b(?:A|L)?GPL(?![A-Za-z])|\bGNU (?:Affero |Lesser |Library )?General Public/i;

function licenseTokens(expression) {
  return String(expression || "")
    .replace(/[()]/g, (paren) => ` ${paren} `)
    .split(/\s+/)
    .filter(Boolean);
}

// SPDX expression: OR is a choice (denied only when every choice is denied),
// AND needs all parts (denied when any part is denied). WITH keeps its licence.
function deniedLicense(expression) {
  const tokens = licenseTokens(expression);
  let at = 0;
  const parseOr = () => {
    let denied = parseAnd();
    while (tokens[at] && /^or$/i.test(tokens[at])) {
      at += 1;
      const right = parseAnd();
      denied = denied && right;
    }
    return denied;
  };
  const parseAnd = () => {
    let denied = parseTerm();
    while (tokens[at] && /^and$/i.test(tokens[at])) {
      at += 1;
      const right = parseTerm();
      denied = denied || right;
    }
    return denied;
  };
  const parseTerm = () => {
    const token = tokens[at];
    if (token === "(") {
      at += 1;
      const inner = parseOr();
      if (tokens[at] === ")") at += 1;
      return inner;
    }
    let text = "";
    while (tokens[at] && !/^(?:and|or)$/i.test(tokens[at]) && tokens[at] !== ")") {
      text += ` ${tokens[at]}`;
      at += 1;
    }
    return COPYLEFT.test(text);
  };
  if (!tokens.length) return false;
  return parseOr();
}

function loadLicenseAllow(file, nowMs) {
  const doc = JSON.parse(fs.readFileSync(file, "utf8"));
  const active = new Set();
  for (const entry of doc.licenseEntries || []) {
    const name = entry && typeof entry.package === "string" ? entry.package.trim() : "";
    const ecosystem = entry && typeof entry.ecosystem === "string" ? entry.ecosystem.trim() : "";
    const expires = parseClock(entry && entry.expires);
    const reason = entry && typeof entry.reason === "string" ? entry.reason.trim() : "";
    if (!name || !ecosystem || !reason || expires == null) continue;
    if (expires > nowMs) active.add(`${ecosystem.toLowerCase()}:${name.toLowerCase()}`);
  }
  return active;
}

function describeChange(change) {
  const version = change.version ? `@${change.version}` : "";
  const license = change.license ? ` (${change.license})` : "";
  return `${change.ecosystem || "unknown"} ${change.name}${version}${license}`;
}

function evaluateDiff({ changes, allow, licenseAllow }) {
  const rows = Array.isArray(changes) ? changes : [];
  const added = rows.filter((row) => row && row.change_type === "added");
  const removed = rows.filter((row) => row && row.change_type === "removed");
  const blocking = [];
  const inform = [];
  for (const change of added) {
    for (const vuln of Array.isArray(change.vulnerabilities) ? change.vulnerabilities : []) {
      const severity = String((vuln && vuln.severity) || "unknown").toLowerCase();
      const ids = [vuln && vuln.advisory_ghsa_id, vuln && vuln.advisory_id]
        .filter((id) => typeof id === "string" && id)
        .map(String);
      const listed = ids.some((id) => allow.has(id));
      const id = ids[0] || String((vuln && vuln.advisory_url) || "unknown advisory");
      if (listed) continue;
      const finding = { kind: "advisory", change, severity, id };
      if (isInformational(severity)) inform.push(finding);
      else blocking.push(finding);
    }
    if (change.license && deniedLicense(change.license)) {
      const key = `${String(change.ecosystem || "").toLowerCase()}:${String(change.name || "").toLowerCase()}`;
      if (!licenseAllow.has(key)) {
        blocking.push({ kind: "license", change, severity: "denied", id: String(change.license) });
      }
    } else if (!change.license) {
      inform.push({ kind: "license", change, severity: "unknown", id: "no license reported" });
    }
  }
  return { added, removed, blocking, inform };
}

const REF = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;

function compareEndpoint({ repo, base, head }) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(String(repo || ""))) {
    throw new Error("--diff needs --repo <owner/name>");
  }
  for (const [label, ref] of [
    ["--base", base],
    ["--head", head],
  ]) {
    if (!REF.test(String(ref || "")) || String(ref).includes("..")) {
      throw new Error(`${label} is not a commit or ref name: ${ref || "(missing)"}`);
    }
  }
  return `repos/${repo}/dependency-graph/compare/${base}...${head}`;
}

// Fails closed: a 403, a 404 (graph off), a missing gh, or a body that is not
// the compare array throws, so a broken call can never read as "no changes".
function fetchCompare(opts, run) {
  const endpoint = compareEndpoint(opts);
  const exec =
    run ||
    ((command, args) => {
      const result = spawnCaptured(command, args, { cwd: root });
      return {
        status: result.status,
        error: result.error ? result.error.message : "",
        stdout: String(result.stdout || ""),
        stderr: String(result.stderr || ""),
      };
    });
  const ran = exec("gh", ["api", "-H", "Accept: application/vnd.github+json", endpoint]);
  if (ran.error) throw new Error(`dependency graph compare could not start gh: ${ran.error}`);
  if (ran.status !== 0) {
    const detail = `${ran.stderr || ""} ${ran.stdout || ""}`.trim().split("\n")[0] || "no output";
    throw new Error(`dependency graph compare was refused (${detail.slice(0, 300)})`);
  }
  let parsed;
  try {
    parsed = JSON.parse(ran.stdout);
  } catch {
    throw new Error("dependency graph compare did not return JSON");
  }
  if (!Array.isArray(parsed)) {
    const message = parsed && parsed.message ? `: ${String(parsed.message).slice(0, 200)}` : "";
    throw new Error(`dependency graph compare returned no change list${message}`);
  }
  return parsed;
}

function reportDiff(result) {
  for (const change of result.added) console.log(`added: ${describeChange(change)}`);
  for (const change of result.removed) console.log(`removed: ${describeChange(change)}`);
  for (const finding of result.inform) {
    console.log(
      `::warning title=dependency diff::${finding.severity} ${describeChange(finding.change)} ${finding.id}`,
    );
  }
  for (const finding of result.blocking) {
    console.error(
      `::error title=dependency diff::${finding.severity} ${describeChange(finding.change)} ${finding.id}`,
    );
  }
  console.log(
    `dependency diff: ${result.added.length} added, ${result.removed.length} removed, ${result.blocking.length} blocking, ${result.inform.length} informational`,
  );
}

function runDiff(opts) {
  let changes;
  try {
    changes = opts.compareJson
      ? readJson(opts.compareJson)
      : fetchCompare({ repo: opts.repo, base: opts.base, head: opts.head });
    if (!Array.isArray(changes)) throw new Error("the compare response is not a change list");
  } catch (error) {
    console.error(
      `::error title=dependency diff::${error instanceof Error ? error.message : String(error)}`,
    );
    return 2;
  }
  const allow = loadAllow(opts.allow, opts.nowMs);
  const result = evaluateDiff({
    changes,
    allow: allow.active,
    licenseAllow: loadLicenseAllow(opts.allow, opts.nowMs),
  });
  reportDiff(result);
  return !opts.reportOnly && result.blocking.length ? 1 : 0;
}

function jsonFromOutput(text) {
  const raw = String(text || "");
  const start = raw.indexOf("{");
  if (start < 0) return null;
  try {
    return JSON.parse(raw.slice(start));
  } catch {
    return null;
  }
}

function runTool(command, args) {
  const result = spawnCaptured(command, args, { cwd: root });
  return {
    status: result.status,
    error: result.error ? result.error.message : "",
    parsed: jsonFromOutput(result.stdout),
    stderr: String(result.stderr || ""),
  };
}

// An audit that could not reach its registry must never read as "no findings".
// npm prints a JSON error object and pip-audit prints nothing usable, so a
// report only counts when it has the shape the tool prints on success.
function npmReportProblem(report) {
  if (!report || typeof report !== "object") return "npm audit did not return JSON";
  if (report.error) {
    const detail = report.error.summary || report.error.code || report.message || "unknown";
    return `npm audit reported an error: ${detail}`;
  }
  if (!report.vulnerabilities || typeof report.vulnerabilities !== "object") {
    return "npm audit returned no vulnerabilities table";
  }
  return "";
}

function pipReportProblem(report) {
  if (!report || typeof report !== "object") return "pip-audit did not return JSON";
  if (!Array.isArray(report.dependencies)) return "pip-audit returned no dependencies list";
  return "";
}

// The registries are the network, so a transient failure is retried before it
// fails the check. Only a report that is missing or malformed is retried; a real
// finding (npm audit exits non-zero then) is a valid report and is never retried.
function auditWithRetry(
  command,
  args,
  problemOf,
  { attempts = 3, delayMs = 4000, run, sleep } = {},
) {
  const exec = run || runTool;
  const wait = sleep || ((ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms));
  let last = "";
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const ran = exec(command, args);
    last = problemOf(ran.parsed) || "";
    if (!last) return { report: ran.parsed, problem: "" };
    const why =
      ran.error ||
      String(ran.stderr || "")
        .trim()
        .split("\n")[0] ||
      "";
    last = why ? `${last} (${why})` : last;
    if (attempt < attempts) wait(delayMs * attempt);
  }
  return { report: null, problem: last };
}

function parseCli(argv) {
  const opts = {
    nowMs: Date.now(),
    allow: DEFAULT_ALLOW,
    npmJson: "",
    pipJson: "",
    reportOnly: false,
    diff: false,
    repo: process.env.GITHUB_REPOSITORY || "",
    base: "",
    head: "",
    compareJson: "",
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    const next = argv[i + 1];
    if (token === "--now" && next) {
      const ms = parseClock(next);
      if (ms == null) throw new Error(`--now is not a time: ${next}`);
      opts.nowMs = ms;
      i += 1;
    } else if (token === "--allow" && next) {
      opts.allow = path.resolve(next);
      i += 1;
    } else if (token === "--npm-json" && next) {
      opts.npmJson = path.resolve(next);
      i += 1;
    } else if (token === "--pip-json" && next) {
      opts.pipJson = path.resolve(next);
      i += 1;
    } else if (token === "--report-only") {
      opts.reportOnly = true;
    } else if (token === "--diff") {
      opts.diff = true;
    } else if (token === "--repo" && next) {
      opts.repo = next;
      i += 1;
    } else if (token === "--base" && next) {
      opts.base = next;
      i += 1;
    } else if (token === "--head" && next) {
      opts.head = next;
      i += 1;
    } else if (token === "--compare-json" && next) {
      opts.compareJson = path.resolve(next);
      i += 1;
    }
  }
  return opts;
}

function report(decision, ignored) {
  for (const entry of ignored) {
    console.log("::warning title=advisory allow-list::Ignored an entry with no id or no expiry.");
  }
  for (const finding of decision.inform) {
    console.log(
      `::warning title=${finding.ecosystem} advisory::${finding.severity} ${finding.package} ${finding.id}`,
    );
  }
  for (const finding of decision.blocking) {
    console.error(
      `::error title=${finding.ecosystem} advisory::${finding.severity} ${finding.package} ${finding.id}`,
    );
  }
  console.log(
    `advisory audit: ${decision.blocking.length} blocking, ${decision.inform.length} informational`,
  );
}

function main(argv) {
  const opts = parseCli(argv);
  if (opts.diff) process.exit(runDiff(opts));
  const allow = loadAllow(opts.allow, opts.nowMs);
  let npm;
  let pip;
  if (opts.npmJson) {
    npm = readJson(opts.npmJson);
  } else {
    // The whole tree, not `--omit=dev`: the renderer's packages are bundled into the installed app by Vite, and they
    // are devDependencies (only what the main process requires is a production dependency), so omitting dev would
    // leave almost everything that ships unaudited.
    const ran = auditWithRetry("npm", ["audit", "--json"], npmReportProblem);
    if (ran.problem) {
      console.error(`::error title=advisory audit::${ran.problem}`);
      process.exit(1);
    }
    npm = ran.report;
  }
  if (opts.pipJson) {
    pip = readJson(opts.pipJson);
  } else {
    const ran = auditWithRetry(
      "python",
      [
        "-m",
        "pip_audit",
        // Both lists: the startup packages and the optional capability packages (numpy, chromadb, bleak,
        // zeroconf, onnxruntime). The optional list was never audited, so a vulnerable chromadb went unseen.
        "-r",
        "kernel/requirements.txt",
        "-r",
        "kernel/requirements-capabilities.txt",
        "--format",
        "json",
      ],
      pipReportProblem,
    );
    if (ran.problem) {
      console.error(`::error title=advisory audit::${ran.problem}`);
      process.exit(1);
    }
    pip = ran.report;
  }
  const decision = evaluate({ npm, pip, allow, nowMs: opts.nowMs });
  report(decision, allow.ignored);
  process.exit(!opts.reportOnly && decision.blocking.length ? 1 : 0);
}

module.exports = {
  loadAllow,
  classifyNpm,
  classifyPip,
  decide,
  evaluate,
  parseCli,
  npmReportProblem,
  pipReportProblem,
  auditWithRetry,
  deniedLicense,
  loadLicenseAllow,
  evaluateDiff,
  compareEndpoint,
  fetchCompare,
  runDiff,
};

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
