#!/usr/bin/env node
"use strict";
/**
 * What the setup ledger and the install inventory (scripts/setup-ledger.cjs) already vouch for in this run, as Doctor and
 * the environment check read it. An item the ledger records as verified in the same run (`FRIDAY_RUN_ID`), whose inventory
 * path is still there and unchanged, is checked at its recorded path and version and is not resolved, downloaded or started
 * again: the Electron binary (`electron-binary`), the NSIS installer tools (`nsis-tools`), the signtool (`tool:signtool`),
 * the training environments (`training:<env>`) and the toolchain and toolkit items (`tool:<label>`) carry
 * `{ action, newest, checkedAt, runId }`. Read-only; never throws; stdlib only.
 */

/**
 * The record of the first id in `ids` the ledger vouches for in this run, as
 * `{ id, version, path, action, newest, checkedAt }`, or null: not this run, not verified, or the recorded path is gone or
 * changed. `deps`: root, env, ledger (tests).
 */
function vouched(ids, deps = {}) {
  const env = deps.env || process.env;
  const runId = String(env.FRIDAY_RUN_ID || "").trim();
  if (!runId) return null;
  try {
    const ledger = deps.ledger || require("./setup-ledger.cjs");
    const opts = { root: deps.root || env.FRIDAY_ROOT || undefined };
    for (const id of Array.isArray(ids) ? ids : [ids]) {
      const seen = ledger.checkedThisRun(id, runId, opts);
      if (!seen || !ledger.isVerified(id, opts)) continue;
      const entry = ledger.readInventory(opts).entries[id];
      const item = ledger.readLedger(opts).items[id];
      const version = String((entry && entry.version) || (item && item.version) || "");
      const place = String((entry && entry.path) || "");
      if (!version || !place) continue;
      return { id, version, path: place, ...seen };
    }
  } catch {
    /* no record: the caller checks the item itself */
  }
  return null;
}

module.exports = { vouched };
