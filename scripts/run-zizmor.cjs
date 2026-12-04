#!/usr/bin/env node
/**
 * Workflow security audit (zizmor), the same call PR Validation makes.
 *
 * PR Validation installs the newest zizmor on every run (`python -m pip install --upgrade zizmor`), so there is no
 * version pin to read. This runs whatever zizmor is installed and prints its version; one that is not installed is
 * reported as not run (exit 78, which preflight shows as a SKIP row). It is never a pass. Nothing is installed here.
 *
 *   node scripts/run-zizmor.cjs
 */
"use strict";

const path = require("node:path");
const { spawnDirect } = require("./win-spawn.cjs");

const root = path.resolve(__dirname, "..");
/** Shared with scripts/preflight.cjs (TOOL_MISSING_EXIT). */
const SKIP_EXIT = 78;

function run(opts = {}) {
  const spawn = opts.spawn || ((cmd, args, extra) => spawnDirect(cmd, args, extra));
  const log = opts.log || ((line) => console.log(line));
  const probe = spawn("zizmor", ["--version"], { cwd: root, encoding: "utf8" });
  if (probe.error || probe.status !== 0) {
    log(
      "[FRIDAY] zizmor is not installed: not run. Install the newest with: python -m pip install --upgrade zizmor",
    );
    return SKIP_EXIT;
  }
  const found = /(\d+\.\d+\.\d+)/.exec(String(probe.stdout || ""));
  log(`[FRIDAY] zizmor ${found ? found[1] : "(version not printed)"}`);
  const result = spawn(
    "zizmor",
    ["--offline", "--no-progress", "--min-severity", "medium", ".github"],
    { cwd: root, stdio: "inherit" },
  );
  if (result.error) {
    log(`[FRIDAY] zizmor could not run: ${result.error.message}`);
    return 1;
  }
  return result.status == null ? 1 : result.status;
}

module.exports = { SKIP_EXIT, run };

if (require.main === module) process.exit(run());
