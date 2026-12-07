/**
 * The ONE readiness verdict of setup, Doctor and the build.
 *
 * Every open item is either REQUIRED (the build and the running app need it: Node, Electron, Python, the CUDA libraries,
 * the packs inside the EXE ...) or LATER (FRIDAY installs it from FRIDAY > Install Manager / Models: models, agent tools,
 * voice packs). scripts/setup-categories.cjs requirementOf decides which, from config/setup-requirements.json. A required
 * item that is FAILED or NEEDS YOU makes the verdict NOT READY FOR BUILD, whatever else passed; a later item never does.
 *
 *   assess({ reasons, stoppedAt })       the verdict of the rows of the closing table (setup-notices resultModel reasons)
 *   assessNotices(notices, options)      the same verdict from the notice record alone (Doctor and the build)
 *   verdictLines(assessment)             the printed lines: `Later: ...`, the verdict, one `Fix:` line per blocker
 *   persist(assessment, options)         writes <root>/runtime/readiness.json bound to the PC identity, and the run record
 *   readRecord(options)                  the record, or null (none, damaged, or written for another PC)
 *   setupLeftNothingRequired(options)    true when the last setup of this PC left no required item open
 *
 * Wording: `ready` prints READY TO BUILD, `ready-with-later-items` prints READY TO BUILD with one `Later:` line before it,
 * `not-ready` prints NOT READY FOR BUILD with the fix list. Nothing here downloads or installs; every function is best
 * effort and never throws. Windows behaviour is unverified (Linux unit tests only).
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const FILE_NAME = "readiness.json";
const LATER_WHERE = "FRIDAY > Install Manager / Models";
const STATES = Object.freeze({
  READY: "ready",
  READY_LATER: "ready-with-later-items",
  NOT_READY: "not-ready",
});
/** The two states of an open row that make a required item a blocker. */
const OPEN_STATES = ["FAILED", "NEEDS YOU"];

const categories = () => require("./setup-categories.cjs");
const notices = () => require("./setup-notices.cjs");

/**
 * The verdict of a list of closing-table rows `{ state, item, why, next, at, cls, unreached? }`. A row counts as a blocker
 * when it is FAILED or NEEDS YOU and its class is `required`; as a later item when its class is `later` and it is open
 * (any state but SKIPPED, KEPT and NO RECORD). `stoppedAt` (the step a run stopped at) is a blocker of its own.
 */
function assess({ reasons = [], stoppedAt = 0, failure = "" } = {}) {
  const stopped = Number(stoppedAt) > 0 ? Math.floor(Number(stoppedAt)) : 0;
  const rows = Array.isArray(reasons) ? reasons : [];
  const blockers = rows
    .filter((row) => OPEN_STATES.includes(row.state) && row.cls !== "later")
    .map((row) => ({
      id: String(row.id || row.item || ""),
      label: String(row.item || row.id || ""),
      why: String(row.why || ""),
      next: String(row.next || ""),
      stage: Number(row.at) || 0,
      unreached: row.unreached === true,
    }));
  const later = rows.filter(
    (row) => row.cls === "later" && ["FAILED", "NEEDS YOU", "NOTICE"].includes(row.state),
  );
  const state =
    stopped || blockers.length
      ? STATES.NOT_READY
      : later.length
        ? STATES.READY_LATER
        : STATES.READY;
  return {
    state,
    ready: state !== STATES.NOT_READY,
    stoppedAt: stopped,
    failure: String(failure || ""),
    blockers,
    later: later.length,
    laterLabels: later.map((row) => String(row.item || row.id || "")),
  };
}

/** The verdict from the notice record alone (no stage tallies): what Doctor and the build can read at any time. */
function assessNotices(list, { stoppedAt = 0 } = {}) {
  try {
    const n = notices();
    const reasons = n
      .dedupeNotices(list || [])
      .map((item) => n.reasonOfNotice(item))
      .filter(Boolean);
    return assess({ reasons, stoppedAt });
  } catch {
    return assess({ reasons: [], stoppedAt });
  }
}

const countText = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/**
 * The lines a closing prints for a verdict, in this order: `Later: ...` (only when later items are open), the verdict line,
 * then `Fix: <item>: <command>` for every blocker. `READY TO BUILD` is only ever printed for a ready verdict.
 */
function verdictLines(assessment, { buildCommand = "npm run build:win" } = {}) {
  const a = assessment || assess();
  const lines = [];
  if (a.later > 0)
    lines.push(
      `Later: ${countText(a.later, "item installs", "items install")} from ${LATER_WHERE}`,
    );
  if (a.stoppedAt) {
    lines.push(
      `NOT READY FOR BUILD  setup stopped at step ${a.stoppedAt}; run npm run setup again`,
    );
  } else if (a.blockers.length) {
    lines.push(
      `NOT READY FOR BUILD  ${countText(a.blockers.length, "required item", "required items")} open (listed above)`,
    );
  } else {
    lines.push(`READY TO BUILD  ${buildCommand}`);
  }
  if (!a.ready)
    for (const blocker of a.blockers.filter((row) => !row.unreached))
      lines.push(`Fix: ${blocker.label}${blocker.next ? `: ${blocker.next}` : ""}`);
  return lines;
}

function defaultRoot() {
  try {
    return require("./friday-root.cjs").workspaceRootOrDev({ record: false }).root || "";
  } catch {
    return "";
  }
}

const fileOf = (root) => {
  const base = root || defaultRoot();
  return base ? path.join(base, "runtime", FILE_NAME) : "";
};

/**
 * Writes the verdict to <root>/runtime/readiness.json with the PC identity (setup-ledger currentPc) and, when this process
 * has a run id, to the run record of the step `by` (`ready`, `blockers`, `later`). True when the file was written.
 */
function persist(assessment, { root, by = "setup", now = Date.now(), runId } = {}) {
  try {
    const file = fileOf(root);
    if (!file || !assessment) return false;
    const ledger = require("./setup-ledger.cjs");
    const record = {
      schema: 1,
      pc: ledger.currentPc(root),
      at: new Date(now).toISOString(),
      by,
      runId: runId || process.env.FRIDAY_RUN_ID || "",
      state: assessment.state,
      ready: assessment.ready,
      stoppedAt: assessment.stoppedAt || 0,
      // package.json and package-lock.json at the time of the verdict: a changed dependency set is not "ready" any more.
      pkg: require("./npm-newest.cjs").fingerprint(path.resolve(__dirname, "..")),
      later: assessment.later,
      blockers: assessment.blockers.map(({ id, label, next, stage }) => ({
        id,
        label,
        next,
        stage,
      })),
    };
    require("./atomic-json.cjs").atomicWriteJson(file, record);
    return true;
  } catch {
    return false;
  }
}

/** The persisted verdict, or null when there is none, it is damaged, or it was written for another PC. */
function readRecord({ root, pc } = {}) {
  try {
    const file = fileOf(root);
    if (!file) return null;
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!raw || raw.schema !== 1 || !Object.values(STATES).includes(raw.state)) return null;
    const now = pc === undefined ? require("./setup-ledger.cjs").currentPc(root) : pc;
    if (raw.pc && now && raw.pc !== now) return null;
    return raw;
  } catch {
    return null;
  }
}

/** True when the last verdict of this PC was ready (nothing required open): Doctor and the build then repeat nothing. */
function setupLeftNothingRequired(options = {}) {
  const record = readRecord(options);
  return Boolean(record && record.ready === true && !(record.blockers || []).length);
}

module.exports = {
  FILE_NAME,
  LATER_WHERE,
  STATES,
  assess,
  assessNotices,
  verdictLines,
  persist,
  readRecord,
  setupLeftNothingRequired,
};
