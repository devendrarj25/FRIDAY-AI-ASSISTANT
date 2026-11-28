#!/usr/bin/env node
/**
 * Workflow security audit (zizmor), the same call PR Validation makes.
 *
 * The version comes from the `zizmor==X` line in .github/workflows/pr-validation.yml,
 * which is the one pin source. A zizmor that is not installed, or is not that
 * version, is reported as not run (exit 78, which preflight shows as a SKIP row).
 * It is never a pass. Nothing is installed here.
 *
 *   node scripts/run-zizmor.cjs
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawnDirect } = require("./win-spawn.cjs");

const root = path.resolve(__dirname, "..");
const WORKFLOW = path.join(root, ".github", "workflows", "pr-validation.yml");
/** Shared with scripts/preflight.cjs (TOOL_MISSING_EXIT). */
const SKIP_EXIT = 78;

function readPin(text) {
  const found = new Set(
    [...String(text).matchAll(/zizmor==(\d+\.\d+\.\d+)/g)].map((match) => match[1]),
  );
  if (found.size !== 1) {
    throw new Error(
      `expected one zizmor pin in pr-validation.yml, found ${found.size ? [...found].join(", ") : "none"}`,
    );
  }
  return [...found][0];
}

function run(opts = {}) {
  const spawn = opts.spawn || ((cmd, args, extra) => spawnDirect(cmd, args, extra));
  const log = opts.log || ((line) => console.log(line));
  const text = opts.text != null ? opts.text : fs.readFileSync(WORKFLOW, "utf8");
  const pin = readPin(text);
  const probe = spawn("zizmor", ["--version"], { cwd: root, encoding: "utf8" });
  if (probe.error || probe.status !== 0) {
    log(
      `[friday] zizmor ${pin} is not installed: not run. Install it with: python -m pip install "zizmor==${pin}"`,
    );
    return SKIP_EXIT;
  }
  const found = /(\d+\.\d+\.\d+)/.exec(String(probe.stdout || ""));
  if (!found || found[1] !== pin) {
    log(
      `[friday] zizmor ${found ? found[1] : "of unknown version"} is installed, PR Validation pins ${pin}: not run. Install it with: python -m pip install "zizmor==${pin}"`,
    );
    return SKIP_EXIT;
  }
  const result = spawn(
    "zizmor",
    ["--offline", "--no-progress", "--min-severity", "medium", ".github"],
    { cwd: root, stdio: "inherit" },
  );
  if (result.error) {
    log(`[friday] zizmor could not run: ${result.error.message}`);
    return 1;
  }
  return result.status == null ? 1 : result.status;
}

module.exports = { SKIP_EXIT, readPin, run };

if (require.main === module) process.exit(run());
