/**
 * Voice hardware validation: scoring and the report check, with no hardware in them.
 *
 * The scenarios and their numeric criteria are config/voice-hardware-validation.json. A person runs them on the
 * installed Windows app with real devices and writes the measured numbers into a report file; this module scores
 * speech transcripts (word error rate), and judges a report against the criteria. It never invents a number and
 * never calls a run verified unless the report itself says the installed, packaged app ran on Windows.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const CATALOG_FILE = path.join(ROOT, "config", "voice-hardware-validation.json");
const PHRASES_FILE = path.join(ROOT, "testing", "voice-hardware", "phrases.json");
const TUNING_FILE = path.join(ROOT, "config", "voice-audio-tuning.json");

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const catalog = () => readJson(CATALOG_FILE);
const phrases = () => readJson(PHRASES_FILE);
/** The limits the app's tuning loop uses (config/voice-audio-tuning.json): the one file both read. */
const tuningLimits = () => readJson(TUNING_FILE);

/** Words of a sentence for scoring: NFC, lower case, punctuation removed, split on spaces. */
function words(text) {
  return String(text || "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/[\p{P}\p{S}]+/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
}

/** Word-level edit distance (substitutions, insertions, deletions). */
function editDistance(reference, hypothesis) {
  const a = reference;
  const b = hypothesis;
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= b.length; j += 1) {
      row[j] = Math.min(
        previous[j] + 1,
        row[j - 1] + 1,
        previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    previous = row;
  }
  return previous[b.length];
}

/**
 * Word error rate per group and overall: edits divided by the words that were said. A phrase with no transcript
 * counts every word as missed, so skipping a hard phrase cannot lower the rate.
 */
function scoreTranscripts(phraseList, transcripts) {
  const groups = {};
  const missing = [];
  for (const phrase of phraseList) {
    const reference = words(phrase.text);
    const hypothesis = Object.hasOwn(transcripts, phrase.id) ? words(transcripts[phrase.id]) : [];
    if (!Object.hasOwn(transcripts, phrase.id)) missing.push(phrase.id);
    const g = (groups[phrase.group] ??= { words: 0, edits: 0, phrases: 0 });
    g.words += reference.length;
    g.edits += editDistance(reference, hypothesis);
    g.phrases += 1;
  }
  const rate = (g) => (g && g.words ? Number((g.edits / g.words).toFixed(4)) : null);
  const total = Object.values(groups).reduce(
    (sum, g) => ({ words: sum.words + g.words, edits: sum.edits + g.edits }),
    { words: 0, edits: 0 },
  );
  return {
    phrases: phraseList.length - missing.length,
    hindiWer: rate(groups.hindi),
    hinglishWer: rate(groups.hinglish),
    englishWer: rate(groups.english),
    overallWer: total.words ? Number((total.edits / total.words).toFixed(4)) : null,
    missing,
  };
}

/** Judge measured numbers against a scenario's criteria. A metric that was not measured fails. */
function judgeScenario(scenario, measured) {
  const rows = scenario.criteria.map((criterion) => {
    const value = measured ? measured[criterion.metric] : undefined;
    const known = typeof value === "number" && Number.isFinite(value);
    let pass = known;
    if (known && criterion.max !== undefined) pass = value <= criterion.max;
    if (known && criterion.min !== undefined) pass = pass && value >= criterion.min;
    return {
      metric: criterion.metric,
      value: known ? value : null,
      limit: criterion.max !== undefined ? `<= ${criterion.max}` : `>= ${criterion.min}`,
      pass,
    };
  });
  return { id: scenario.id, pass: rows.every((r) => r.pass), rows };
}

/** Is this machine block proof that the installed Windows app ran? Each missing piece is named. */
function machineProblems(machine) {
  const problems = [];
  const m = machine || {};
  if (m.os !== "win32")
    problems.push("machine.os must be win32 (this report was not made on Windows)");
  if (m.appPackaged !== true)
    problems.push(
      "machine.appPackaged must be true (the installed or portable build, not a dev run)",
    );
  if (!String(m.appVersion || "").trim()) problems.push("machine.appVersion is empty");
  if (!String(m.inputDevice || "").trim())
    problems.push("machine.inputDevice is empty (name the real microphone)");
  if (!String(m.outputDevice || "").trim())
    problems.push("machine.outputDevice is empty (name the real speaker or headphones)");
  if (!String(m.testedBy || "").trim()) problems.push("machine.testedBy is empty");
  if (!/^\d{4}-\d{2}-\d{2}/.test(String(m.date || "")))
    problems.push("machine.date must be an ISO date");
  return problems;
}

/** A blank report with every scenario waiting for its numbers. */
function blankReport() {
  const scenarios = {};
  for (const scenario of catalog().scenarios) {
    scenarios[scenario.id] = {
      status: "not-run",
      measured: Object.fromEntries(scenario.criteria.map((c) => [c.metric, null])),
      evidence: "",
    };
  }
  return {
    version: 1,
    machine: {
      os: "",
      osVersion: "",
      appPackaged: false,
      appVersion: "",
      cpu: "",
      ramGb: null,
      gpu: "",
      inputDevice: "",
      outputDevice: "",
      testedBy: "",
      date: "",
    },
    scenarios,
  };
}

/**
 * Judge a whole report. `verified` is true only when the machine block proves an installed Windows run AND every
 * scenario's measured numbers meet every criterion. Anything else says exactly what is missing.
 */
function checkReport(report) {
  const cat = catalog();
  const problems = machineProblems(report && report.machine);
  const results = cat.scenarios.map((scenario) => {
    const entry = (report && report.scenarios && report.scenarios[scenario.id]) || {};
    const judged = judgeScenario(scenario, entry.measured);
    const evidenced = String(entry.evidence || "").trim().length > 0;
    return {
      ...judged,
      title: scenario.title,
      evidenced,
      ran: entry.status !== "not-run" && entry.status !== undefined,
      pass: judged.pass && evidenced,
    };
  });
  const failed = results.filter((r) => !r.pass);
  return {
    verified: problems.length === 0 && failed.length === 0,
    machineProblems: problems,
    results,
    summary: `${results.length - failed.length} of ${results.length} scenarios meet their criteria`,
  };
}

/**
 * A long session from the app's soak record (Voice diagnostics > copy diagnostics, "soak"): the numbers the
 * session-30-minutes scenario asks for. `samples` are one per minute; `turns` carry the first-sound time.
 */
function analyseSoak(record) {
  const samples = (record && record.samples) || [];
  const turns = (record && record.turns) || [];
  const startedAt = record && record.startedAt;
  const endedAt = record && record.endedAt;
  const heap = samples.map((s) => s.heapMb).filter((v) => typeof v === "number");
  const times = turns.map((t) => t.firstSoundMs).filter((v) => typeof v === "number" && v >= 0);
  const median = (list) => {
    if (!list.length) return null;
    const sorted = [...list].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  };
  const fifth = Math.max(1, Math.floor(times.length / 5));
  const early = median(times.slice(0, fifth));
  const late = median(times.slice(-fifth));
  return {
    durationMinutes:
      typeof startedAt === "number" && typeof endedAt === "number"
        ? Number(((endedAt - startedAt) / 60000).toFixed(1))
        : null,
    turns: turns.length,
    stuckInterventions: Number((record && record.interventions) || 0),
    unrecoveredFaults: Number((record && record.unrecoveredFaults) || 0),
    heapGrowthMb: heap.length >= 2 ? Number((heap[heap.length - 1] - heap[0]).toFixed(1)) : null,
    firstSoundLateVsEarlyRatio: early && late ? Number((late / early).toFixed(2)) : null,
  };
}

/** The median (lower middle) of a list of numbers; null for an empty list. */
function median(values) {
  const list = values
    .filter((v) => typeof v === "number" && Number.isFinite(v))
    .sort((a, b) => a - b);
  return list.length ? list[Math.floor((list.length - 1) / 2)] : null;
}

/**
 * Judge an exported run of the app's measured figures against the limits the tuning loop uses. The input is
 * `{ decodes: [{ decodeMs, audioMs }], turns: [{ endWaitMs, falseCut }], firstPartialMs: [number] }`. The answer says
 * what the loop would do with these figures (a step down, a step up, a longer wait, nothing), never that a PC is
 * good or verified: a figure is only a figure, and the report check still needs the real Windows run.
 */
function analyseTuning(run, limits = tuningLimits().tuner) {
  const decodes = Array.isArray(run && run.decodes) ? run.decodes : [];
  const turns = Array.isArray(run && run.turns) ? run.turns : [];
  const decodeMs = decodes.map((d) => d.decodeMs);
  const rtfs = decodes
    .filter((d) => typeof d.audioMs === "number" && d.audioMs > 200)
    .map((d) => d.decodeMs / d.audioMs);
  const decodeP50 = median(decodeMs);
  const rtfP50 = median(rtfs);
  const cuts = turns.filter((t) => t.falseCut === true).length;
  const cutRate = turns.length ? cuts / turns.length : null;
  const waitP50 = median(turns.map((t) => t.endWaitMs));
  const decision = [];
  if (decodes.length < limits.minDecodes) {
    decision.push(
      `ear size: only ${decodes.length} decodes, ${limits.minDecodes} are needed before any step`,
    );
  } else if (decodeP50 > limits.slowDecodeMs || (rtfP50 !== null && rtfP50 > limits.slowRtf)) {
    decision.push("ear size: slow, the loop would step to the next smaller installed size");
  } else if (decodeP50 < limits.fastDecodeMs && (rtfP50 === null || rtfP50 < limits.fastRtf)) {
    decision.push("ear size: fast, a size that was stepped down could grow back");
  } else {
    decision.push("ear size: inside the dead band, no step");
  }
  if (turns.length < limits.minTurns) {
    decision.push(`end-of-speech wait: only ${turns.length} turns, ${limits.minTurns} are needed`);
  } else if (cutRate > limits.cutRaiseAbove) {
    decision.push("end-of-speech wait: too many early closes, the loop would wait longer");
  } else {
    decision.push("end-of-speech wait: no step");
  }
  return {
    decodes: decodes.length,
    decodeMsP50: decodeP50,
    rtfP50: rtfP50 === null ? null : Number(rtfP50.toFixed(2)),
    firstPartialMsP50: median(Array.isArray(run && run.firstPartialMs) ? run.firstPartialMs : []),
    turns: turns.length,
    endWaitMsP50: waitP50,
    falseCutRate: cutRate === null ? null : Number(cutRate.toFixed(2)),
    decision,
    verified: false,
  };
}

/**
 * The on-PC checklist for the listening front end: what to try on each route and what to write down. It lists
 * steps, never results; nothing here measures a room or a device.
 */
function frontEndChecklist() {
  return [
    {
      id: "echo-speakers",
      needs: ["microphone", "speaker"],
      steps: [
        "Open Settings > Voice > Listening plan and press Re-read this PC; note the route and the echo choice shown.",
        "On the speakers, let her speak a long answer in Auto mode with nobody talking; note whether she answers herself.",
        "Interrupt her mid-sentence from a normal sitting distance; note whether she stops.",
        "Pin the echo to Browser's echo control only, repeat, and note the difference; set it back to Auto.",
      ],
      record: ["selfEchoTurns", "interruptStopsMs", "missedInterruptions"],
    },
    {
      id: "echo-headset",
      needs: ["microphone", "headset"],
      steps: [
        "Plug in the headset and press Re-read this PC; note that the route reads headset and the subtractor is off.",
        "Let her speak and interrupt her; note any self-echo or missed interruption.",
      ],
      record: ["selfEchoTurns", "missedInterruptions"],
    },
    {
      id: "noise-room",
      needs: ["microphone", "noisy-room"],
      steps: [
        "With a fan or music playing, end an Auto session so the room's noise is recorded, then start another.",
        "Press Re-read this PC; note whether a clean-up engine was chosen, and whether one was only suggested for download.",
        "Say the same ten phrases with the choice on Auto, then pinned to the browser's filter only; note the words missed.",
      ],
      record: ["wordsMissedAuto", "wordsMissedBrowserOnly", "cleanupRtf"],
    },
    {
      id: "tuning-latency",
      needs: ["microphone"],
      steps: [
        "Talk to her for at least thirty turns in Auto mode with the ear size on Auto and tuning on Auto.",
        "Export the measured figures (decode ms and speech length per turn, first-words ms, end-of-speech wait, early closes) to a file.",
        "Run: node scripts/voice-hardware-validate.cjs tuning --samples FILE",
      ],
      record: ["decodeMsP50", "firstPartialMsP50", "endWaitMsP50", "falseCutRate"],
    },
  ];
}

module.exports = {
  catalog,
  phrases,
  words,
  editDistance,
  scoreTranscripts,
  judgeScenario,
  machineProblems,
  blankReport,
  checkReport,
  analyseSoak,
  tuningLimits,
  analyseTuning,
  frontEndChecklist,
};
