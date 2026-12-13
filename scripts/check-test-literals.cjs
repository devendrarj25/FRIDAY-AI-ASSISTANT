#!/usr/bin/env node
/**
 * FRIDAY - stale Windows literals in tests.
 *
 * Production resolves some Windows programs through a function of the environment: with SystemRoot
 * set (always on a Windows runner, never on Linux) `taskkillExe()` and `powershellExe()` return the
 * absolute System32 path, otherwise the bare name. A test that pins the bare name passes on Linux
 * and fails on windows-latest. A test file that exercises such a resolver and compares a command to
 * the bare program name must take its expectation from core/__tests__/helpers/windows-host.ts
 * (isTaskkill, isPowershell), which accepts the bare name or the System32 path and nothing else.
 *
 *   node scripts/check-test-literals.cjs [--json]
 *
 * An exception goes in config/test-literals-allow.json with a reason (a pure label, or a test that
 * pins the resolver's own bare-name branch with an explicit empty environment).
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const ALLOW_FILE = path.join("config", "test-literals-allow.json");
const HELPER = "helpers/windows-host";

/**
 * A resolver: the production module that owns it, and the bare names that a test must not pin
 * with a plain equality while it exercises that module.
 */
const RESOLVERS = [
  {
    module: "app-lifecycle",
    helper: "isTaskkill / isPowershell",
    literal: /["'`](?:taskkill(?:\.exe)?|powershell(?:\.exe)?)["'`]/,
  },
];

/** An assertion on a value (expect(...).toBe / toEqual / calledWith, or an array expected whole). */
const EQUALITY = /\b(?:toBe|toEqual|toStrictEqual|toHaveBeenCalledWith|toHaveBeenNthCalledWith)\(/;

function readAllow(rootDir = root) {
  const file = path.join(rootDir, ALLOW_FILE);
  if (!fs.existsSync(file)) return [];
  const data = JSON.parse(fs.readFileSync(file, "utf8"));
  return Array.isArray(data.allow) ? data.allow : [];
}

function scanText(text, resolver) {
  if (!text.includes(resolver.module)) return [];
  if (text.includes(HELPER)) return [];
  const hits = [];
  text.split(/\r?\n/).forEach((line, index) => {
    if (EQUALITY.test(line) && resolver.literal.test(line)) {
      hits.push({ line: index + 1, text: line.trim() });
    }
  });
  return hits;
}

function scan({ rootDir = root, allow = readAllow(rootDir) } = {}) {
  const dir = path.join(rootDir, "core", "__tests__");
  const allowed = new Map(allow.map((entry) => [entry.file, entry]));
  const findings = [];
  const usedAllow = new Set();
  for (const name of fs.readdirSync(dir)) {
    if (!/\.test\.(?:ts|tsx)$/.test(name)) continue;
    const rel = `core/__tests__/${name}`;
    const text = fs.readFileSync(path.join(dir, name), "utf8");
    for (const resolver of RESOLVERS) {
      const hits = scanText(text, resolver);
      if (!hits.length) continue;
      if (allowed.has(rel)) {
        usedAllow.add(rel);
        continue;
      }
      for (const hit of hits) findings.push({ file: rel, ...hit, helper: resolver.helper });
    }
  }
  const stale = allow.filter((entry) => !usedAllow.has(entry.file)).map((entry) => entry.file);
  const noReason = allow.filter((entry) => !String(entry.reason || "").trim()).map((e) => e.file);
  return { findings, stale, noReason };
}

function main(argv = process.argv.slice(2)) {
  const result = scan();
  if (argv.includes("--json")) console.log(JSON.stringify(result, null, 2));
  for (const hit of result.findings) {
    console.error(
      `[FRIDAY] ${hit.file}:${hit.line}: a bare Windows program name is pinned (${hit.text}). ` +
        `Production passes the System32 path when SystemRoot is set; use ${hit.helper} from ${HELPER}.`,
    );
  }
  for (const file of result.stale) {
    console.error(`[FRIDAY] ${ALLOW_FILE}: "${file}" no longer needs an exception; remove it.`);
  }
  for (const file of result.noReason) {
    console.error(`[FRIDAY] ${ALLOW_FILE}: "${file}" has no reason.`);
  }
  const bad = result.findings.length + result.stale.length + result.noReason.length;
  if (!bad) console.log("[FRIDAY] test-literals: no stale Windows literal in the tests");
  return bad ? 1 : 0;
}

module.exports = { RESOLVERS, scanText, scan, readAllow, main };

if (require.main === module) process.exit(main());
