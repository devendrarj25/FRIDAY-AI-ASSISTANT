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
    // How many of them only the owner can finish (a restart, free disk): the closing words them as waiting, not as installs.
    laterOwner: later.filter((row) => row.owner === true).length,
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
function verdictLines(assessment, { buildCommand = "npm run build:win", listedAbove = true } = {}) {
  const a = assessment || assess();
  const lines = [];
  const owner = Math.min(Number(a.laterOwner) || 0, a.later);
  if (a.later > 0)
    lines.push(
      owner === 0
        ? `Later: ${countText(a.later, "item installs", "items install")} from ${LATER_WHERE}`
        : owner === a.later
          ? `Later: ${countText(a.later, "item waits", "items wait")} for you (listed above)`
          : `Later: ${countText(a.later, "item waits", "items wait")} for you or install from ${LATER_WHERE}`,
    );
  if (a.stoppedAt) {
    lines.push(
      `NOT READY FOR BUILD  setup stopped at step ${a.stoppedAt}; run npm run setup again`,
    );
  } else if (a.blockers.length) {
    lines.push(
      `NOT READY FOR BUILD  ${countText(a.blockers.length, "required item", "required items")} open (${listedAbove ? "listed above" : "each with its fix below"})`,
    );
  } else {
    lines.push(`READY TO BUILD  ${buildCommand}`);
  }
  if (!a.ready)
    for (const blocker of a.blockers.filter((row) => !row.unreached))
      lines.push(`Fix: ${blocker.label}${blocker.next ? `: ${blocker.next}` : ""}`);
  return lines;
}

/** The plan record setup wrote (<root>/runtime/setup-plan.json): the hardware and the picks of this PC. Null when there is none. */
function readPlanRecord({ root } = {}) {
  try {
    const base = root || defaultRoot();
    if (!base) return null;
    const record = JSON.parse(
      fs.readFileSync(path.join(base, "runtime", "setup-plan.json"), "utf8"),
    );
    return record && typeof record === "object" && record.pc && typeof record.pc === "object"
      ? record
      : null;
  } catch {
    return null;
  }
}

const VENDOR_NAMES = { nvidia: "NVIDIA", amd: "AMD", intel: "Intel" };

/**
 * The kind of this PC in one line, from the plan record: CPU only, an NVIDIA, AMD or Intel card, or a hybrid (the chat models
 * share the GPU and the CPU). `where` is the place column of the picks (GPU, CPU, GPU+CPU) of the chat models.
 */
function pcKind(record) {
  const pc = (record && record.pc) || {};
  const chosen = Array.isArray(record && record.chosen) ? record.chosen : [];
  const places = new Set(
    chosen
      .filter((row) => /^chat/i.test(String(row.role)))
      .map((row) => String(row.where).toUpperCase()),
  );
  const listening = chosen.find((row) => /^listening/i.test(String(row.role)));
  const ear = listening ? `; listening on the ${String(listening.where).toUpperCase()}` : "";
  if (!pc.gpu)
    return {
      kind: "cpu",
      text: pc.integratedOnly
        ? "CPU only: the integrated graphics share system memory and count as no GPU; chat, voice and models run on the CPU"
        : "CPU only: no GPU was found; chat, voice and models run on the CPU",
    };
  const name = VENDOR_NAMES[String(pc.gpu.vendor || "").toLowerCase()] || "GPU";
  if (places.has("GPU+CPU") || (places.has("GPU") && places.has("CPU")))
    return {
      kind: "hybrid",
      text: `hybrid: the ${name} card and the CPU share the chat models (the large one is split between video memory and RAM)${ear}`,
    };
  if (places.size && !places.has("GPU"))
    return {
      kind: "cpu-chat",
      text: `${name} card found, chat models run on the CPU (the plan lines above say why)${ear}`,
    };
  return { kind: "gpu", text: `${name} GPU: chat models on the GPU${ear}` };
}

/** `text` wrapped to `width`, the first line after `first` and the next lines after `rest` (default: as wide as `first`). */
function hang(first, text, width, rest = " ".repeat(first.length)) {
  const consoleTable = require("./console-table.cjs");
  const room = Math.max(20, width - Math.max(first.length, rest.length));
  const [head, ...tail] = consoleTable.wrap(String(text), room);
  return [`${first}${head ?? ""}`, ...tail.map((line) => `${rest}${line}`)];
}

/**
 * The details block of the setup closing, built from the plan record and the run: `This PC` (with its kind), `What this PC got`
 * (ROLE | PICK | WHERE | SIZE, rows that add up to the plan total), the download of this run against the plan, the items that
 * install later and the next command. Pure; empty when no plan record exists. The verdict lines stay last (closingLines).
 */
function detailLines({
  record = null,
  reasons = [],
  assessment = null,
  bytes = 0,
  planned = 0,
  earlierBytes = 0,
  stoppedAt = 0,
  width = 80,
  env = process.env,
} = {}) {
  const consoleTable = require("./console-table.cjs");
  const a = assessment || assess({ reasons });
  const stopped = Number(stoppedAt) > 0 ? Math.floor(Number(stoppedAt)) : 0;
  const lines = [];
  if (record) {
    try {
      const models = require("./prefetch-models.cjs");
      const pc = models.thisPcLines(record, { width, env });
      lines.push(
        pc[0],
        ...hang(`  ${"Type".padEnd(8)}`, pcKind(record).text, width),
        ...pc.slice(1),
      );
      const gets = models.getsLines(record, { width, env });
      lines.push("", "What this PC got", ...gets.slice(1));
    } catch {
      /* the details are a courtesy: the verdict below never depends on them */
    }
  }
  if (planned > 0) {
    const diff = Math.abs(planned - bytes);
    // A run that continues an interrupted one: what that run fetched is named apart, and only the rest is "already here".
    const earlier = Math.max(0, Math.min(Number(earlierBytes) || 0, planned - bytes));
    const rest = planned - bytes - earlier;
    const note =
      stopped > 0 && bytes < planned
        ? // A run that stopped did not get as far as the plan: that is why the bytes are short, not "already on this PC".
          `setup stopped at step ${stopped}, so ${consoleTable.formatBytes(diff)} of the plan was not reached`
        : diff < 50e6
          ? "this run fetched what the plan said"
          : bytes < planned
            ? earlier >= 50e6
              ? `${consoleTable.formatBytes(earlier)} was fetched by the interrupted run before this one, ${consoleTable.formatBytes(Math.max(0, rest))} was already on this PC or waits for later`
              : `${consoleTable.formatBytes(diff)} of the plan was already on this PC or waits for later`
            : `${consoleTable.formatBytes(diff)} more than the plan (retries and newer files)`;
    // A short download names where the plan's bytes were (the stages of 100 MB and over, biggest first), so "waits for later"
    // points at the training kit or the chat model, not at nothing.
    const big =
      bytes < planned && diff >= 50e6
        ? (Array.isArray(record?.download?.byStage) ? record.download.byStage : [])
            .filter((row) => Number(row?.bytes) >= 100e6)
            .sort((x, y) => Number(y.bytes) - Number(x.bytes))
            .slice(0, 3)
            .map((row) => `${row.stage} ${consoleTable.formatBytes(Number(row.bytes))}`)
        : [];
    const where = big.length ? ` (largest in the plan: ${big.join(", ")})` : "";
    lines.push("", ...hang("", `Download vs plan ${note}${where}`, width, "  "));
  }
  const later = (Array.isArray(reasons) ? reasons : []).filter(
    (row) => row.cls === "later" && ["FAILED", "NEEDS YOU", "NOTICE"].includes(row.state),
  );
  if (later.length) {
    // The items themselves are the NOTICE rows of the step tables above (each one is named once); this block says where they go.
    lines.push(
      "",
      `LATER, IN ${LATER_WHERE}`,
      ...hang(
        "  ",
        `${later.length === 1 ? "1 item is" : `${later.length} items are`} listed as NOTICE above. Open Install Manager or Models, pick the item and press Install, or run npm run doctor. The build does not wait for ${later.length === 1 ? "it" : "them"}.`,
        width,
      ),
    );
  }
  if (!a.ready)
    lines.push(
      "",
      ...hang(
        "",
        "Next: fix the items marked FAILED or NEEDS YOU (the Fix lines below), run npm run setup again, then npm run build:win",
        width,
        "      ",
      ),
    );
  return lines;
}

/**
 * The closing lines with colour on a real console, plain text anywhere else (NO_COLOR, a log, a pipe). The words never change,
 * only the colour codes around them: green for what passed (READY TO BUILD, a clean step), red for what failed (FAILED, NOT
 * READY FOR BUILD, `Fix:`), yellow for notices and what needs the owner, cyan for headings and labels, the existing palette of
 * scripts/live-console.cjs. Pure given `wanted`.
 */
function paintClosing(lines, { wanted } = {}) {
  const list = Array.isArray(lines) ? lines : [];
  let live;
  try {
    live = require("./live-console.cjs");
  } catch {
    return list;
  }
  const on = wanted === undefined ? live.colorWanted(process.stdout, process.env) : wanted;
  if (!on) return list;
  const code = (c) => (t) => (t === "" ? t : `\x1b[${c}m${t}\x1b[0m`);
  const dim = code("2");
  const green = code("32");
  const yellow = code("33");
  const boldGreen = code("1;32");
  const boldRed = code("1;31");
  const boldCyan = code("1;36");
  const cyan = code("36");
  const out = [];
  let region = "";
  let afterRule = false;
  const heading = /^(This PC|What this PC got|Python on this PC|LATER, IN .+|Steps? \d.*)\s*$/;
  for (let i = 0; i < list.length; i += 1) {
    const line = String(list[i]);
    if (!line.trim()) {
      region = "";
      afterRule = false;
      out.push(line);
      continue;
    }
    if (/^-{10,}\s*$/.test(line)) {
      afterRule = true;
      out.push(dim(line));
      continue;
    }
    if (heading.test(line)) {
      region = "";
      out.push(boldCyan(line));
      continue;
    }
    if (/^-{10,}\s*$/.test(String(list[i + 1] ?? ""))) {
      // The header of a table: the first word names the table.
      region = /^STAGE\b/.test(line) ? "stage" : /^STATE\b/.test(line) ? "reasons" : "table";
      out.push(boldCyan(line));
      continue;
    }
    if (afterRule && region === "stage") {
      const row = /^(.*?)(\s+)(\d+)(\s+)(\d+)(\s+)(\d+)(\s+)(\d+)$/.exec(line);
      if (row) {
        const [, name, g1, done, g2, kept, g3, failed, g4, needs] = row;
        const tone =
          Number(failed) > 0
            ? boldRed
            : Number(needs) > 0
              ? yellow
              : Number(done) + Number(kept) > 0
                ? green
                : (t) => t;
        out.push(
          `${tone(name)}${g1}${done}${g2}${kept}${g3}${Number(failed) > 0 ? boldRed(failed) : failed}${g4}${Number(needs) > 0 ? yellow(needs) : needs}`,
        );
        continue;
      }
    }
    if (afterRule && region === "reasons") {
      const row = /^(FAILED|NEEDS YOU|NOTICE)(\s.*)$/.exec(line);
      if (row) {
        out.push(`${row[1] === "FAILED" ? boldRed(row[1]) : yellow(row[1])}${row[2]}`);
        continue;
      }
    }
    const label = /^(\s{2})(Type|CPU|RAM|GPU|Disk|Windows|Driver|Line|Floor)(\s{2,})(.*)$/.exec(
      line,
    );
    if (label) {
      const text =
        label[2] === "Type"
          ? /^CPU only/.test(label[4])
            ? yellow(label[4])
            : green(label[4])
          : label[4];
      out.push(`${label[1]}${cyan(label[2])}${label[3]}${text}`);
      continue;
    }
    if (/^READY TO BUILD\b/.test(line)) out.push(boldGreen(line));
    else if (/^NOT READY FOR BUILD\b/.test(line)) out.push(boldRed(line));
    else if (/^Fix:/.test(line)) out.push(`${boldRed("Fix:")}${line.slice(4)}`);
    else if (/^Later:/.test(line)) out.push(`${yellow("Later:")}${line.slice(6)}`);
    else if (/^Next:/.test(line)) out.push(`${boldCyan("Next:")}${line.slice(5)}`);
    else if (/^Download vs plan\b/.test(line))
      out.push(`${cyan("Download vs plan")}${line.slice(16)}`);
    else if (/^Downloaded this run\b/.test(line))
      out.push(`${cyan("Downloaded this run")}${line.slice(19)}`);
    else if (/^\s+- /.test(line) && !afterRule) out.push(yellow(line));
    else out.push(line);
  }
  return out;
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
      // What the Python packages and the packs for the EXE were made from (scripts/build-gate.cjs refreshes only what changed).
      inputs: require("./npm-newest.cjs").inputsFingerprint(path.resolve(__dirname, "..")),
      later: assessment.later,
      laterOwner: assessment.laterOwner || 0,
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

/** A module of electron/: beside this folder in a checkout, inside app.asar when this runs from an installed app. */
function electronModule(name) {
  try {
    return require(`../electron/${name}`);
  } catch (first) {
    if (!process.resourcesPath) throw first;
    return require(path.join(process.resourcesPath, "app.asar", "electron", name));
  }
}

/**
 * After `npm run update:root` (or any step that leaves node_modules installed from the package files that are in the folder now):
 * a record that is ready with nothing required open takes the fingerprint of those package files, so the next build does
 * not see a changed dependency set that was already installed. The verdict, its author and its time stay as they were.
 * `installState` (tests) answers like npmInstallState. False when nothing was re-recorded.
 */
function rerecordPackages({ root, project, installState } = {}) {
  try {
    const repo = project || path.resolve(__dirname, "..");
    const record = readRecord({ root });
    if (!record || record.ready !== true || (record.blockers || []).length) return false;
    const state = (installState || electronModule("source-update.cjs").npmInstallState)(repo);
    if (state !== "match") return false;
    const pkg = require("./npm-newest.cjs").fingerprint(repo);
    if (record.pkg === pkg) return false;
    require("./atomic-json.cjs").atomicWriteJson(fileOf(root), { ...record, pkg });
    return true;
  } catch {
    return false;
  }
}

/**
 * What an applied update leaves for the build to refresh beyond `npm ci` and the Python requirements: the Electron binary
 * when package-lock.json names a release other than the one under node_modules/electron/dist, and the packs for the EXE
 * when config/wheelhouse.lock.json or the toolchain files differ from the fingerprint the last verdict recorded. Only inputs
 * that changed are listed; a record with no fingerprints lists nothing (the build then re-checks once). Reads, never writes.
 * Returns labels, e.g. ["electron binary", "offline packs"].
 */
function pendingRefresh({ root, project, packageFilesChanged = true } = {}) {
  const out = [];
  try {
    const repo = project || path.resolve(__dirname, "..");
    if (packageFilesChanged) {
      const read = (file) => {
        try {
          return fs.readFileSync(file, "utf8");
        } catch {
          return "";
        }
      };
      let want = "";
      try {
        const lock = JSON.parse(read(path.join(repo, "package-lock.json")));
        want = String(((lock.packages || {})["node_modules/electron"] || {}).version || "");
      } catch {
        want = "";
      }
      const have = read(path.join(repo, "node_modules", "electron", "dist", "version"))
        .trim()
        .replace(/^v/, "");
      if (want && have !== want) out.push("electron binary");
    }
    const record = readRecord({ root });
    if (record && record.inputs && record.inputs.packs) {
      if (record.inputs.packs !== require("./npm-newest.cjs").inputsFingerprint(repo).packs)
        out.push("offline packs");
    }
  } catch {
    /* nothing is listed; the build checks everything once */
  }
  return out;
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
  readPlanRecord,
  pcKind,
  detailLines,
  paintClosing,
  persist,
  readRecord,
  rerecordPackages,
  pendingRefresh,
  setupLeftNothingRequired,
};
