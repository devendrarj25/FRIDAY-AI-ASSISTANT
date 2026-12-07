#!/usr/bin/env node
"use strict";
/**
 * The Windows SDK signtool: detect the newest installed one (a numeric compare of the SDK folders), and, only when a
 * signing certificate is configured (CSC_LINK / WIN_CSC_LINK), keep the Windows SDK at the newest version winget offers.
 * Nothing is pinned: the newest SDK package id is read from winget's own listing at run time (`Microsoft.WindowsSDK.<build>`),
 * compared by value with the installed SDK folder, and installed only when signtool is missing or older. The decision is
 * recorded once in the setup ledger and the install inventory (`tool:signtool`: action, newest, checkedAt, runId, path), so
 * a later stage of the same run (Doctor, the build) reads it and neither asks winget nor installs again.
 *
 *   node scripts/ensure-signtool.cjs        detect; with a certificate configured also update or install
 *
 * Without a certificate nothing is installed: a build is signed afterwards with `npm run sign:win` and an unsigned build needs
 * no signtool. Windows only. Stdlib only. Probes are injectable (`deps`) so the logic is tested on fixtures.
 */
const SDK_ID = /^Microsoft\.WindowsSDK\.(\d+(?:\.\d+)+)$/i;
const LEDGER_ID = "tool:signtool";

const certificateConfigured = (env = process.env) =>
  Boolean(String(env.CSC_LINK || env.WIN_CSC_LINK || "").trim());

/** `{ path, version }` of the newest installed signtool (numeric compare of the SDK folders), or null. */
function detect(env = process.env) {
  return require("./no-sign.cjs").findSignTool(env);
}

/** The `Microsoft.WindowsSDK.<build>` ids in a winget listing, newest first, as `{ id, version }` (numeric order). */
function parseSdkIds(text) {
  const { compareSdk } = require("./no-sign.cjs");
  const seen = new Map();
  for (const word of String(text || "").split(/\s+/)) {
    const match = SDK_ID.exec(word);
    if (match) seen.set(word, match[1]);
  }
  return [...seen.entries()]
    .map(([id, version]) => ({ id, version }))
    .sort((a, b) => compareSdk(b.version, a.version));
}

/** The newest SDK package winget lists, `{ id, version }`, or null. `capture(cmd, args)` returns the output text or "". */
function newestSdk(capture) {
  const out = capture("winget", [
    "search",
    "--id",
    "Microsoft.WindowsSDK",
    "--source",
    "winget",
    "--accept-source-agreements",
    "--disable-interactivity",
  ]);
  return parseSdkIds(out)[0] || null;
}

/** "reuse" (installed, not older), "update" (installed, older) or "install" (missing), by numeric SDK compare. */
function decide(installed, newest) {
  const { compareSdk } = require("./no-sign.cjs");
  if (!installed) return "install";
  return newest && compareSdk(newest.version, installed.version) > 0 ? "update" : "reuse";
}

function loadLedger(deps) {
  try {
    return deps.ledger || require("./setup-ledger.cjs");
  } catch {
    return null;
  }
}

/** What the ledger holds for this run when it vouches for the signtool at its recorded path, else null. */
function recordedThisRun(deps) {
  const ledger = loadLedger(deps);
  const runId = String((deps.env || process.env).FRIDAY_RUN_ID || "").trim();
  if (!ledger || !runId) return null;
  const opts = { root: deps.root };
  try {
    const seen = ledger.checkedThisRun(LEDGER_ID, runId, opts);
    if (!seen || !ledger.isVerified(LEDGER_ID, opts)) return null;
    const entry = ledger.readInventory(opts).entries[LEDGER_ID];
    return entry && entry.path ? { ...seen, version: entry.version, path: entry.path } : null;
  } catch {
    return null;
  }
}

function record(deps, found, entry) {
  const ledger = loadLedger(deps);
  if (!ledger) return;
  const opts = { root: deps.root };
  try {
    ledger.setItem(
      LEDGER_ID,
      {
        state: "verified",
        stage: "node-deps",
        kind: "tool",
        version: found.version,
        action: entry.action,
        newest: entry.newest || found.version,
        checkedAt: new Date().toISOString(),
        runId: String((deps.env || process.env).FRIDAY_RUN_ID || "").trim(),
      },
      opts,
    );
    ledger.recordInventory(
      LEDGER_ID,
      { kind: "tool", version: found.version, path: found.path, home: "machine" },
      opts,
    );
  } catch {
    /* the record only saves a later check */
  }
}

/**
 * Detects the signtool and, with a certificate configured, brings the Windows SDK to the newest version. Returns
 * `{ applies, action, ok, version, path, newest, note }`: `applies` is false off Windows. Never throws.
 * deps: env, platform, capture(cmd, args) -> text, install(id) -> { ok, reason }, log, ledger, root, detect.
 */
function ensureSigntool(deps = {}) {
  const env = deps.env || process.env;
  const platform = deps.platform || process.platform;
  const log = deps.log || ((line) => process.stdout.write(`${line}\n`));
  if (platform !== "win32") return { applies: false, ok: true, action: "none", note: "" };
  const find = deps.detect || detect;
  const have = find(env);
  if (!certificateConfigured(env)) {
    return {
      applies: true,
      ok: true,
      action: "none",
      version: have ? have.version : "",
      path: have ? have.path : "",
      note: have
        ? ""
        : "no signing certificate is configured, so no Windows SDK was installed (sign afterwards with npm run sign:win)",
    };
  }
  const before = recordedThisRun(deps);
  if (before && have && have.path === before.path)
    return {
      applies: true,
      ok: true,
      action: before.action,
      version: have.version,
      path: have.path,
      newest: before.newest,
    };

  const capture = deps.capture || (() => "");
  let newest = null;
  try {
    newest = newestSdk(capture);
  } catch {
    newest = null;
  }
  if (!newest) {
    if (have) {
      log(
        `[FRIDAY] signtool ${have.version} in use; the newest Windows SDK was not read from winget.`,
      );
      record(deps, have, { action: "reuse" });
      return { applies: true, ok: true, action: "reuse", version: have.version, path: have.path };
    }
    log("[FRIDAY] error    signtool is missing and winget gave no Windows SDK package to install.");
    return {
      applies: true,
      ok: false,
      action: "install",
      note: "winget listed no Windows SDK package",
    };
  }
  const action = decide(have, newest);
  if (action === "reuse") {
    record(deps, have, { action, newest: newest.version });
    return {
      applies: true,
      ok: true,
      action,
      version: have.version,
      path: have.path,
      newest: newest.version,
    };
  }
  log(
    have
      ? `[FRIDAY] updating the Windows SDK ${have.version} -> ${newest.version} (signtool)`
      : `[FRIDAY] installing the Windows SDK ${newest.version} (signtool)`,
  );
  const done = deps.install ? deps.install(newest.id) : { ok: false, reason: "no installer" };
  const after = find(env);
  if (!done.ok && !(after && have && after.version !== have.version)) {
    log(`[FRIDAY] error    the Windows SDK install failed: ${done.reason || "winget refused"}`);
    return {
      applies: true,
      ok: false,
      action,
      version: have ? have.version : "",
      path: have ? have.path : "",
      newest: newest.version,
      note: String(done.reason || ""),
    };
  }
  if (!after) {
    log("[FRIDAY] error    the Windows SDK installed but no signtool.exe was found in it.");
    return { applies: true, ok: false, action, newest: newest.version };
  }
  record(deps, after, { action, newest: newest.version });
  return {
    applies: true,
    ok: true,
    action,
    version: after.version,
    path: after.path,
    newest: newest.version,
  };
}

/** The real probes: winget through the shell-less spawn. */
function realDeps() {
  const { spawnSync } = require("node:child_process");
  return {
    capture: (cmd, args) => {
      const out = spawnSync(cmd, args, { encoding: "utf8", timeout: 60000 });
      return out && !out.error ? String(out.stdout || "") : "";
    },
    install: (id) => {
      const out = spawnSync(
        "winget",
        [
          "install",
          "-e",
          "--id",
          id,
          "--silent",
          "--accept-package-agreements",
          "--accept-source-agreements",
          "--disable-interactivity",
        ],
        { stdio: "inherit", timeout: 45 * 60 * 1000 },
      );
      // 0 is installed; 0x8A150061 (no applicable update) means it was already current.
      const status = out.status === null ? 1 : out.status;
      return status === 0 || status === 0x8a150061 || status === -1978335135
        ? { ok: true }
        : { ok: false, reason: out.error ? out.error.message : `winget exited ${status}` };
    },
  };
}

module.exports = {
  certificateConfigured,
  detect,
  parseSdkIds,
  newestSdk,
  decide,
  ensureSigntool,
  realDeps,
  LEDGER_ID,
};

if (require.main === module) {
  const result = ensureSigntool(realDeps());
  if (result.note && result.ok) process.stdout.write(`[FRIDAY] ${result.note}\n`);
  process.exit(result.ok ? 0 : 1);
}
