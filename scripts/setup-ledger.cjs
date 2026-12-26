#!/usr/bin/env node
"use strict";
/**
 * The setup ledger and the install inventory: what the PC's one plan asked for and what became of each item, kept on
 * disk so a later process (a Doctor, a build, a setup after a reboot or in a new window) continues from the record
 * instead of detecting, planning or downloading again. Stdlib only; every write is atomic (scripts/atomic-json.cjs);
 * nothing here throws.
 *
 *  - <root>/runtime/setup-ledger.json   { schema, pc, changedAt, items: { <id>: { state, stage, kind, version, at,
 *    reason, attempts, action, newest, checkedAt, runId } } }. State: planned | installing | installed | verified |
 *    failed | skipped | reboot-required. `action` is the run's one decision from the one version check (nothing is pinned):
 *    reuse (installed and newest: silent), update (installed and older than the newest) or install (missing); `newest`
 *    is the newest stable version that check saw, `checkedAt` when, `runId` the run that made it. A later step of the same
 *    run reads it with `checkedThisRun` and does not ask again.
 *  - <root>/runtime/install-inventory.json   { schema, pc, entries: { <id>: { kind, version, path, mtimeMs, contents?,
 *    at, home, expected } } }. A path and its modification time (a folder: `contents`, a digest of what it holds, since
 *    Windows does not keep a folder's own write time current): a later reader trusts an entry while the path is there and
 *    has not changed. `home` is where the item lives (HOMES of electron/install-inventory.cjs: a machine home is a system path,
 *    every friday-* home is under <FRIDAY_ROOT>); `inventoryStatus` answers `wrong-place` when the path is not under it.
 *
 * Both are bound to the PC identity (`identity.hash` of runtime/pc-measure.json). Another PC, or the same PC after a
 * driver, memory or Windows change, reads every item as planned again and every inventory entry as unknown. With no
 * PC record yet nothing is bound (a bare process measures nothing here).
 */
const fs = require("node:fs");
const path = require("node:path");
const { atomicWriteJson, readJsonSafe, updateJson } = require("./atomic-json.cjs");

const LEDGER_FILE = "setup-ledger.json";
const INVENTORY_FILE = "install-inventory.json";
const DECISIONS_FILE = "toolkit-decisions.json";
const STATES = [
  "planned",
  "installing",
  "installed",
  "verified",
  "failed",
  "skipped",
  "reboot-required",
];
/** A state that still needs work (or a check) before the item counts as done. */
const OPEN_STATES = ["planned", "installing", "installed", "failed", "reboot-required"];
/** A state that changes what is on the PC, so rows recorded before it may be out of date. */
const CHANGING_STATES = ["installing", "installed", "failed", "reboot-required"];

function defaultRoot() {
  try {
    return require("./friday-root.cjs").workspaceRootOrDev({ record: false }).root || "";
  } catch {
    return "";
  }
}

const rootOf = (root) => root || defaultRoot();
const fileOf = (root, name) => {
  const base = rootOf(root);
  return base ? path.join(base, "runtime", name) : "";
};
/** The version check's decision: not installed -> install; installed and the newest is newer -> update; else reuse. */
const ACTIONS = ["reuse", "update", "install"];
const newerThan = (latest, have) =>
  require("./electron-module.cjs").load("vendor-sources.cjs").isNewerVersion(latest, have);
function actionFor({ installed, version, newest } = {}) {
  if (!installed) return "install";
  return newerThan(newest, version) ? "update" : "reuse";
}
const iso = (now) => new Date(now === undefined ? Date.now() : now).toISOString();
const clean = (value, max) =>
  String(value == null ? "" : value)
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .trim()
    .slice(0, max);

/** The stable identity hash of this PC from its durable record, or "" (no record: nothing is bound). */
function currentPc(root) {
  try {
    const file = fileOf(root, "pc-measure.json");
    const record = file ? readJsonSafe(file, null) : null;
    const hash = record && !record.facts?.probeFailed ? record.identity?.hash : "";
    return typeof hash === "string" ? hash : "";
  } catch {
    return "";
  }
}

/**
 * The ONE accessor of the PC identity (`identity.hash` of runtime/pc-measure.json): the setup ledger, the install inventory,
 * the verified stamps (scripts/verified-stamp.cjs recordedIdentity) and the readiness record (scripts/setup-readiness.cjs)
 * all bind to it. (The plan's `pcIdentity` and the PowerShell `.fingerprint` read the record's stamp-bound `fingerprint`,
 * which equals this hash until a refined measurement keeps the older binding.) CLI: `node scripts/setup-ledger.cjs pc`.
 */
const pcIdentity = (root) => currentPc(root);

const sameMachine = (recorded, now) => !recorded || !now || recorded === now;

/* ------------------------------------------------------------------------------------------------ ledger */

/**
 * The ledger as a reader should see it: `{ pc, changedAt, items, stale }`. When it was written for another PC every item
 * reads as `planned` (`stale: true`), because nothing it recorded is known to be true here.
 */
function readLedger({ root, pc } = {}) {
  const empty = { pc: "", changedAt: "", items: {}, stale: false };
  try {
    const file = fileOf(root, LEDGER_FILE);
    const raw = file ? readJsonSafe(file, null) : null;
    if (!raw || raw.schema !== 1 || typeof raw.items !== "object" || !raw.items) return empty;
    const now = pc === undefined ? currentPc(root) : pc;
    const stale = !sameMachine(raw.pc, now);
    const items = {};
    for (const [id, item] of Object.entries(raw.items)) {
      if (!item || typeof item !== "object" || !STATES.includes(item.state)) continue;
      items[id] = stale
        ? { ...item, state: "planned", reason: "this PC changed since it was recorded" }
        : item;
    }
    return { pc: raw.pc || "", changedAt: raw.changedAt || "", items, stale };
  } catch {
    return empty;
  }
}

/**
 * Records what became of one item: `setItem("model:qwen3:8b", { state: "verified", stage: "ollama-models", version })`.
 * `installing` counts an attempt. A ledger written for another PC starts over first. True when written.
 */
function setItem(id, patch = {}, { root, now, pc } = {}) {
  const file = fileOf(root, LEDGER_FILE);
  const key = clean(id, 160);
  if (!file || !key || !STATES.includes(patch.state)) return false;
  try {
    const machine = pc === undefined ? currentPc(root) : pc;
    updateJson(
      file,
      (all) => {
        const known = all && all.schema === 1 && all.items && typeof all.items === "object";
        const fresh = !known || !sameMachine(all.pc, machine);
        const items = fresh ? {} : { ...all.items };
        const before = items[key] || {};
        const attempts = Number(before.attempts) || 0;
        items[key] = {
          state: patch.state,
          stage: clean(patch.stage ?? before.stage, 60),
          kind: clean(patch.kind ?? before.kind, 40),
          version: clean(patch.version ?? before.version, 80),
          at: iso(now),
          reason: ["verified", "installed"].includes(patch.state) ? "" : clean(patch.reason, 240),
          attempts: patch.state === "installing" ? attempts + 1 : attempts,
          action: ACTIONS.includes(patch.action) ? patch.action : before.action || "",
          newest: clean(patch.newest ?? before.newest, 80),
          checkedAt:
            patch.checkedAt !== undefined ? clean(patch.checkedAt, 40) : before.checkedAt || "",
          runId: clean(patch.runId ?? before.runId, 80),
          by: clean(patch.by ?? before.by, 10),
          moved: clean(patch.moved ?? before.moved, 240),
        };
        return {
          schema: 1,
          pc: machine || (fresh ? "" : all.pc || ""),
          changedAt: CHANGING_STATES.includes(patch.state)
            ? iso(now)
            : (!fresh && all.changedAt) || "",
          items,
        };
      },
      { fallback: () => ({}) },
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * What the run's one version check found for an item, as the ledger reads it back: `{ action, newest, checkedAt }` when
 * the item was checked in run `runId` (so a later step of the same run reuses it and asks nobody), else null.
 */
function checkedThisRun(id, runId, { root, pc } = {}) {
  const item = readLedger({ root, pc }).items[clean(id, 160)];
  if (!item || !runId || item.runId !== runId || !item.checkedAt) return null;
  return { action: item.action, newest: item.newest, checkedAt: item.checkedAt };
}

/** The plan's rows (`{ id, stage, kind, reason }`) as `planned`, leaving an item that is already verified or installed. */
function seedPlan(rows, { root, now, pc } = {}) {
  const file = fileOf(root, LEDGER_FILE);
  if (!file || !Array.isArray(rows)) return false;
  try {
    const machine = pc === undefined ? currentPc(root) : pc;
    updateJson(
      file,
      (all) => {
        const known = all && all.schema === 1 && all.items && typeof all.items === "object";
        const fresh = !known || !sameMachine(all.pc, machine);
        const items = fresh ? {} : { ...all.items };
        for (const row of rows) {
          const key = clean(row && row.id, 160);
          if (!key || (items[key] && ["verified", "installed"].includes(items[key].state)))
            continue;
          items[key] = {
            state: "planned",
            stage: clean(row.stage, 60),
            kind: clean(row.kind, 40),
            version: "",
            at: iso(now),
            reason: clean(row.reason, 240),
            attempts: Number(items[key]?.attempts) || 0,
          };
        }
        return {
          schema: 1,
          pc: machine || (fresh ? "" : all.pc || ""),
          changedAt: (!fresh && all.changedAt) || "",
          items,
        };
      },
      { fallback: () => ({}) },
    );
    return true;
  } catch {
    return false;
  }
}

/** The ids that still need work, `[{ id, state, stage, reason }]`; `stage` narrows to one setup stage. */
function unverified({ root, stage, pc } = {}) {
  const ledger = readLedger({ root, pc });
  return Object.entries(ledger.items)
    .filter(([, item]) => OPEN_STATES.includes(item.state) && (!stage || item.stage === stage))
    .map(([id, item]) => ({ id, state: item.state, stage: item.stage, reason: item.reason }));
}

/** `{ total, verified, open, failed, reboot, stale }`: what a continuing run still has to do. */
function resumeSummary({ root, pc } = {}) {
  const ledger = readLedger({ root, pc });
  const items = Object.values(ledger.items);
  return {
    total: items.length,
    verified: items.filter((item) => item.state === "verified").length,
    open: items.filter((item) => OPEN_STATES.includes(item.state)).length,
    failed: items.filter((item) => item.state === "failed").length,
    reboot: items.filter((item) => item.state === "reboot-required").length,
    stale: ledger.stale,
  };
}

/* ---------------------------------------------------------------------------------------------- inventory */

function readInventory({ root, pc } = {}) {
  try {
    const file = fileOf(root, INVENTORY_FILE);
    const raw = file ? readJsonSafe(file, null) : null;
    if (!raw || raw.schema !== 1 || typeof raw.entries !== "object" || !raw.entries)
      return { pc: "", entries: {}, stale: false };
    const now = pc === undefined ? currentPc(root) : pc;
    const stale = !sameMachine(raw.pc, now);
    return { pc: raw.pc || "", entries: stale ? {} : raw.entries, stale };
  } catch {
    return { pc: "", entries: {}, stale: false };
  }
}

const mtimeOf = (target) => {
  try {
    return target ? fs.statSync(target).mtimeMs : null;
  } catch {
    return null;
  }
};

/** The most entries of one folder the inventory reads; a bigger folder is judged by its first ones, sorted by name. */
const CONTENTS_CAP = 4000;

/**
 * What a recorded FOLDER is compared by: never its own modification time. Windows does not keep a folder's write time
 * current (the path stat Node uses there reads the copy NTFS keeps in the parent folder's index and updates lazily), so
 * the same untouched folder reads two different times minutes apart and would look changed. Instead: the folder's own
 * file id (a folder replaced by another is another folder) and, for each entry directly inside it, its name, whether it
 * is a folder, its file id and, for a file, its size. So an entry added, removed, renamed, replaced or cut off is a
 * change, as a moved folder time was on Linux. A sha256 of that list, or null when the path is gone or not a folder.
 */
function folderContentsOf(target) {
  try {
    if (!target) return null;
    const self = fs.statSync(target, { bigint: true });
    if (!self.isDirectory()) return null;
    const names = fs.readdirSync(target).sort().slice(0, CONTENTS_CAP);
    const lines = [`self ${self.ino}`];
    for (const name of names) {
      try {
        const st = fs.lstatSync(path.join(target, name), { bigint: true });
        lines.push(st.isDirectory() ? `d ${name} ${st.ino}` : `f ${name} ${st.ino} ${st.size}`);
      } catch {
        lines.push(`? ${name}`);
      }
    }
    return require("node:crypto").createHash("sha256").update(lines.join("\n")).digest("hex");
  } catch {
    return null;
  }
}

// Homes outside <root>: this PC, npm and Ollama's stores, and the toolkits that ship in the program (`friday-toolkits`).
const SYSTEM_HOMES = new Set(["machine", "npm-global", "ollama-store", "friday-toolkits"]);
const HOME_FOLDERS = {
  "friday-python-env": ["runtime"],
  "friday-runtime": ["runtime"],
  "friday-training": ["training"],
  "friday-models": ["models", "brain-data", "runtime"],
  "friday-speech": ["cache"],
};
/**
 * Where an item of this `home` belongs: a friday-* home is a folder under <FRIDAY_ROOT> (runtime/.venv, runtime, models,
 * cache/stt), the machine, npm-global, ollama-store and friday-toolkits homes are outside the root (no folder under it;
 * Ollama's store is OLLAMA_MODELS, else the user's .ollama/models). "" when unknown.
 */
function expectedPlace(home, root) {
  const base = rootOf(root);
  if (home in HOME_FOLDERS) return base ? path.join(base, HOME_FOLDERS[home][0]) : "";
  return SYSTEM_HOMES.has(home) ? "system" : "";
}
const within = (child, parent) => {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};
/** True when `place` is where a `home` item belongs: under <root> for a friday-* home, outside runtime/ for a system home. */
function inRightHome(home, place, root) {
  const base = rootOf(root);
  if (!home || !place || !base) return true;
  if (home in HOME_FOLDERS) return within(place, base);
  if (home === "machine" || home === "npm-global")
    return !within(place, path.join(base, "runtime"));
  // ollama-store: wherever OLLAMA_MODELS points (the owner may set it under <root>), so no place is wrong for it.
  return true;
}

/** Remembers what is installed: id, kind, version and where, with the path's modification time. True when written. */
function recordInventory(
  id,
  { kind, version, path: where, home, usedBy } = {},
  { root, now, pc } = {},
) {
  const file = fileOf(root, INVENTORY_FILE);
  const key = clean(id, 160);
  if (!file || !key) return false;
  try {
    const machine = pc === undefined ? currentPc(root) : pc;
    const place = clean(where, 500);
    const contents = place ? folderContentsOf(place) : null;
    updateJson(
      file,
      (all) => {
        const known = all && all.schema === 1 && all.entries && typeof all.entries === "object";
        const fresh = !known || !sameMachine(all.pc, machine);
        const entries = fresh ? {} : { ...all.entries };
        entries[key] = {
          kind: clean(kind, 40),
          version: clean(version, 80),
          path: place,
          mtimeMs: place ? mtimeOf(place) : null,
          // A folder is judged by what it holds, not by its own write time (folderContentsOf).
          ...(contents ? { contents } : {}),
          at: iso(now),
          home: clean(home, 40),
          expected: clean(home ? expectedPlace(home, root) : "", 500),
          ...(usedBy ? { usedBy: clean(usedBy, 200) } : {}),
        };
        return { schema: 1, pc: machine || (fresh ? "" : all.pc || ""), entries };
      },
      { fallback: () => ({}) },
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * `unknown` (no entry, or none with a path), `ok` (the path is there and unchanged), `changed` (a file's modification
 * time moved, or a folder's contents differ: see folderContentsOf), `missing` (the path is gone) or `wrong-place` (it
 * sits where its recorded home does not belong: a machine item inside the FRIDAY runtime folder, a FRIDAY item outside
 * it). A cheap stat, never a probe of the tool itself. A folder entry written before `contents` was recorded is judged by
 * its time as before: at worst it reads `changed` once, the step runs and records it again.
 */
function inventoryStatus(id, { root, pc } = {}) {
  const kept = readInventory({ root, pc }).entries[clean(id, 160)];
  if (!kept || !kept.path) return "unknown";
  // Recorded with its full path: after a move of the FRIDAY folder the same item is looked for inside it as it is now.
  const base = kept.home in HOME_FOLDERS ? rootOf(root) : "";
  const entry = base
    ? {
        ...kept,
        path: require("./electron-module.cjs")
          .load("managed-install.cjs")
          .placeNow(base, kept.path),
      }
    : kept;
  const now = mtimeOf(entry.path);
  if (now === null) return "missing";
  if (!inRightHome(entry.home, entry.path, root)) return "wrong-place";
  if (typeof entry.contents === "string" && entry.contents)
    return folderContentsOf(entry.path) === entry.contents ? "ok" : "changed";
  return entry.mtimeMs === now ? "ok" : "changed";
}

/** The inventory ids whose path is gone or changed (all of them, or only `ids`). */
function staleInventory({ root, pc, ids } = {}) {
  const inventory = readInventory({ root, pc });
  const want = Array.isArray(ids) ? new Set(ids.map(String)) : null;
  return Object.keys(inventory.entries).filter((id) => {
    if (want && !want.has(id)) return false;
    return ["missing", "changed", "wrong-place"].includes(inventoryStatus(id, { root, pc }));
  });
}

/**
 * True when the ledger calls the item verified AND what it left on disk is still there and unchanged. A deleted model or
 * pack is never reported as verified, whatever the ledger says.
 */
function isVerified(id, { root, pc } = {}) {
  const item = readLedger({ root, pc }).items[clean(id, 160)];
  if (!item || item.state !== "verified") return false;
  return !["missing", "changed", "wrong-place"].includes(inventoryStatus(id, { root, pc }));
}

/** The ids of one setup stage that the ledger lists and that are not verified or are no longer intact. */
function brokenInStage(stage, { root, pc } = {}) {
  const ledger = readLedger({ root, pc });
  return Object.entries(ledger.items)
    .filter(([, item]) => item.stage === stage && item.state !== "skipped")
    .filter(([id]) => !isVerified(id, { root, pc }))
    .map(([id]) => id);
}

/** The items of one stage whose recorded file or folder is gone or changed (a deleted model is one of them). */
function movedInStage(stage, { root, pc } = {}) {
  try {
    const ledger = readLedger({ root, pc });
    return staleInventory({ root, pc }).filter((id) => ledger.items[id]?.stage === stage);
  } catch {
    return [];
  }
}

/**
 * A repair touched these items: they go back to `planned` (reason given) and leave the inventory, so the next reader
 * checks exactly them and nothing else. Returns the ids it marked.
 */
function touch(ids, { root, now, pc, reason = "a repair changed it" } = {}) {
  const list = (Array.isArray(ids) ? ids : []).map((id) => clean(id, 160)).filter(Boolean);
  if (!list.length) return [];
  try {
    const machine = pc === undefined ? currentPc(root) : pc;
    const ledgerFile = fileOf(root, LEDGER_FILE);
    const inventoryFile = fileOf(root, INVENTORY_FILE);
    if (ledgerFile)
      updateJson(
        ledgerFile,
        (all) => {
          const known = all && all.schema === 1 && all.items && typeof all.items === "object";
          // Another PC's ledger is never rebound to this one: a changed PC starts empty, like setItem and seedPlan.
          const fresh = !known || !sameMachine(all.pc, machine);
          const items = fresh ? {} : { ...all.items };
          for (const id of list)
            items[id] = {
              ...(items[id] || { stage: "", kind: "", version: "", attempts: 0 }),
              state: "planned",
              at: iso(now),
              reason,
            };
          return {
            schema: 1,
            pc: machine || (fresh ? "" : all.pc || ""),
            changedAt: iso(now),
            items,
          };
        },
        { fallback: () => ({}) },
      );
    if (inventoryFile)
      updateJson(
        inventoryFile,
        (all) => {
          const known = all && all.schema === 1 && all.entries && typeof all.entries === "object";
          const fresh = !known || !sameMachine(all.pc, machine);
          const entries = fresh ? {} : { ...all.entries };
          for (const id of list) delete entries[id];
          return { schema: 1, pc: machine || (fresh ? "" : all.pc || ""), entries };
        },
        { fallback: () => ({}) },
      );
    return list;
  } catch {
    return [];
  }
}

/**
 * Checks again only the items that need it (`ids`, else every item that is open or whose inventory entry is gone or
 * changed) with `probe(id)` -> `{ ok, version?, path?, reason? }`, and records each answer. Items that are verified and
 * intact are never probed. Returns `{ probed: [ids], failed: [ids] }`.
 */
async function reprobe(probe, { root, ids, now, pc } = {}) {
  const probed = [];
  const failed = [];
  try {
    const ledger = readLedger({ root, pc });
    const candidates = Array.isArray(ids)
      ? ids.map(String)
      : Object.keys(ledger.items).filter((id) => !isVerified(id, { root, pc }));
    for (const id of candidates) {
      const item = ledger.items[id];
      if (item && item.state === "skipped") continue;
      probed.push(id);
      let answer;
      try {
        answer = await probe(id);
      } catch (error) {
        answer = { ok: false, reason: String((error && error.message) || error) };
      }
      if (answer && answer.ok) {
        setItem(id, { state: "verified", version: answer.version }, { root, now, pc });
        recordInventory(
          id,
          { kind: item && item.kind, version: answer.version, path: answer.path },
          { root, now, pc },
        );
      } else {
        failed.push(id);
        setItem(
          id,
          { state: "failed", reason: (answer && answer.reason) || "not found" },
          { root, now, pc },
        );
      }
    }
  } catch {
    /* what could not be recorded is probed again by the next reader */
  }
  return { probed, failed };
}

/* ---------------------------------------------------------------------------------- readers' validity rules */

/**
 * Whether a recorded environment check (runtime/env-check.json: `{ pc, at, rows }`) still describes this PC: it was
 * written for this PC identity, nothing was installed, repaired or failed after it, and nothing it found has moved.
 * This replaces the old same-run, 30-minute rule. No PC record means no.
 */
function envRecordUsable(record, { root, pc } = {}) {
  try {
    const machine = pc === undefined ? currentPc(root) : pc;
    if (!record || !machine || record.pc !== machine || !Array.isArray(record.rows)) return false;
    const at = Date.parse(record.at);
    if (!Number.isFinite(at)) return false;
    const ledger = readLedger({ root, pc: machine });
    if (ledger.stale) return false;
    const changed = Date.parse(ledger.changedAt);
    if (Number.isFinite(changed) && changed > at) return false;
    return staleInventory({ root, pc: machine }).length === 0;
  } catch {
    return false;
  }
}

/**
 * Whether Doctor may trust a stage's verified stamp with no minute window: the ledger lists items for the stage's phases,
 * none is failed or open, and what they left on disk is still there. A stage the ledger knows nothing about is `false`
 * (the caller keeps its short window): only positive evidence replaces the clock.
 */
function stageIntact(phases, { root, pc } = {}) {
  try {
    const want = new Set(Array.isArray(phases) ? phases : [phases]);
    const ledger = readLedger({ root, pc });
    if (ledger.stale) return false;
    const mine = Object.entries(ledger.items).filter(([, item]) => want.has(item.stage));
    if (!mine.length) return false;
    return mine.every(([id, item]) => item.state === "skipped" || isVerified(id, { root, pc }));
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------------------------- toolkit decisions */

/** Writes the toolkit's decisions with the PC they were made for (`pc`), so another PC never reads them. */
function writeDecisions(root, decisions, { now, pc } = {}) {
  try {
    const file = fileOf(root, DECISIONS_FILE);
    if (!file) return false;
    atomicWriteJson(
      file,
      {
        schema: 2,
        at: iso(now),
        pc: pc === undefined ? currentPc(root) : pc,
        decisions: Array.isArray(decisions) ? decisions : [],
      },
      { space: 0, newline: false },
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * The decisions that still apply: none when they were made for another PC, or with no PC identity at all while this PC
 * has one (an older file). A tool declined on an old PC is asked about again after a memory, disk, card or Windows change.
 */
function readDecisions(root, { pc } = {}) {
  try {
    const file = fileOf(root, DECISIONS_FILE);
    const raw = file ? readJsonSafe(file, null) : null;
    if (!raw || !Array.isArray(raw.decisions)) return [];
    const machine = pc === undefined ? currentPc(root) : pc;
    if (machine && raw.pc !== machine) return [];
    return raw.decisions;
  } catch {
    return [];
  }
}

module.exports = {
  pcIdentity,
  LEDGER_FILE,
  INVENTORY_FILE,
  DECISIONS_FILE,
  STATES,
  ACTIONS,
  OPEN_STATES,
  actionFor,
  checkedThisRun,
  inRightHome,
  expectedPlace,
  currentPc,
  readLedger,
  setItem,
  seedPlan,
  unverified,
  resumeSummary,
  readInventory,
  recordInventory,
  folderContentsOf,
  inventoryStatus,
  staleInventory,
  isVerified,
  brokenInStage,
  movedInStage,
  touch,
  reprobe,
  envRecordUsable,
  stageIntact,
  writeDecisions,
  readDecisions,
};

if (require.main === module) {
  const [command] = process.argv.slice(2);
  const at = process.argv.indexOf("--root");
  const root = at >= 0 ? process.argv[at + 1] : undefined;
  if (command === "show") {
    console.log(
      JSON.stringify({ ledger: readLedger({ root }), resume: resumeSummary({ root }) }, null, 2),
    );
  } else if (command === "pc") {
    console.log(pcIdentity(root));
  } else if (command === "open") {
    // Exit 0 when nothing is left to do, 1 when at least one item is not verified.
    process.exit(unverified({ root }).length ? 1 : 0);
  }
}
