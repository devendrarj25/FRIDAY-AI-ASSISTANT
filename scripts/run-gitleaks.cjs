#!/usr/bin/env node
/**
 * Secret scan (gitleaks), the same call PR Validation's `secrets` job makes.
 *
 * The scanner tag and image digest come from pr-validation.yml, the one pin
 * source. It runs the pinned image through docker, or a local gitleaks of the
 * same version. With neither (or an image that cannot be pulled) it reports
 * "not run" with exit 78, which preflight shows as a SKIP row. It is never a
 * pass. Nothing is installed here.
 *
 *   node scripts/run-gitleaks.cjs
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawnDirect } = require("./win-spawn.cjs");

const root = path.resolve(__dirname, "..");
const WORKFLOW = path.join(root, ".github", "workflows", "pr-validation.yml");
/** Shared with scripts/preflight.cjs (TOOL_MISSING_EXIT). */
const SKIP_EXIT = 78;
const DETECT = ["detect", "--redact", "--no-banner", "--exit-code", "1"];

function readPin(text) {
  const images = new Map();
  for (const match of String(text).matchAll(
    /([\w./-]*gitleaks):(v\d+\.\d+\.\d+)@(sha256:[0-9a-f]{64})/g,
  )) {
    images.set(match[0], { image: match[0], tag: match[2], digest: match[3] });
  }
  if (images.size !== 1) {
    throw new Error(`expected one gitleaks image pin in pr-validation.yml, found ${images.size}`);
  }
  return [...images.values()][0];
}

/** The one x.y.z the scanner prints, or "" when there is none or more than a plain release number (8.30.1.2). */
function readVersion(output) {
  const found = /(?:^|[^\d.])v?(\d+\.\d+\.\d+)(?!\d|\.\d)/.exec(String(output || ""));
  return found ? found[1] : "";
}

function run(opts = {}) {
  const spawn = opts.spawn || ((cmd, args, extra) => spawnDirect(cmd, args, extra));
  const log = opts.log || ((line) => console.log(line));
  const text = opts.text != null ? opts.text : fs.readFileSync(WORKFLOW, "utf8");
  const pin = readPin(text);
  const exit = (result) => {
    if (result.error) {
      log(`[FRIDAY] secret scan could not run: ${result.error.message}`);
      return 1;
    }
    return result.status == null ? 1 : result.status;
  };

  const local = spawn("gitleaks", ["version"], { cwd: root, encoding: "utf8" });
  if (!local.error && local.status === 0 && readVersion(local.stdout) === pin.tag.slice(1)) {
    return exit(spawn("gitleaks", [...DETECT, "--source", root], { cwd: root, stdio: "inherit" }));
  }

  const docker = spawn("docker", ["info"], { cwd: root, encoding: "utf8" });
  if (docker.error || docker.status !== 0) {
    log(
      `[FRIDAY] gitleaks ${pin.tag} scanner is not available (no matching gitleaks, no running docker): not run`,
    );
    return SKIP_EXIT;
  }
  const pull = spawn("docker", ["pull", "--quiet", pin.image], { cwd: root, encoding: "utf8" });
  if (pull.error || pull.status !== 0) {
    log(`[FRIDAY] the gitleaks ${pin.tag} scanner image could not be pulled: not run`);
    return SKIP_EXIT;
  }
  return exit(
    spawn(
      "docker",
      ["run", "--rm", "-v", `${root}:/repo`, pin.image, ...DETECT, "--source", "/repo"],
      {
        cwd: root,
        stdio: "inherit",
      },
    ),
  );
}

module.exports = { SKIP_EXIT, readPin, run };

if (require.main === module) process.exit(run());
