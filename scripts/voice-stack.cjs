#!/usr/bin/env node
/**
 * Voice stack inventory: is every runner, model, package, router, gate and system of the voice mode really there,
 * and really connected to the next one? Every row comes from the files of this checkout (and, when a FRIDAY folder
 * is given, from what is on disk). Nothing is assumed and nothing is started: it reads files and loads modules.
 *
 *   node scripts/voice-stack.cjs            STATE | ROW | DETAIL at the console width, exit code 1 when a row FAILs
 *                                           (a WARN never fails it)
 *   node scripts/voice-stack.cjs --summary  only the rows that need a look, then the count
 *   node scripts/voice-stack.cjs --json     the rows as JSON
 *   node scripts/voice-stack.cjs --root DIR also check which models are on disk under DIR
 *
 * A row is PASS, FAIL (a gap in the wiring: something that must be connected is not), WARN (a model or package this PC's
 * plan carries is not here yet: a NOTICE, never a stop, finished by `npm run doctor` or FRIDAY > Install Manager / Models)
 * or INFO (a fact, not a verdict; it is folded into the count and listed only in the full table). The printed states are
 * the shared words: PASS and INFO are KEPT, FAIL is FAILED, WARN is NOTICE. Doctor prints the same lines
 * (`stackLines`): one implementation.
 * What only a real PC can show (a microphone, a live account, a Windows run) is never reported here as PASS.
 */
const fs = require("node:fs");
// Colour that means something (ok green, FAIL red, a note yellow) on a real console; plain text everywhere else.
if (require.main === module) require("./live-console.cjs").installColorConsole();
const path = require("node:path");
const { jobHosts, sourceHosts, sourcesLine, probeModules } = require("./doctor-probes.cjs");
const consoleTable = require("./console-table.cjs");
/** The exact command that fetches a missing planned voice file: never the `npm run doctor` that may be the one running. */
const VOICE_MODELS_NEXT = "node scripts/setup-python.cjs --phase voice-models";

/**
 * The exact repair of a download job, from the phase table (doctor-probes phaseCommand): an engine job (the Ollama installer)
 * is the engines phase, a voice job its own setup-python phase, else the voice models. Never one constant for every row.
 */
function repairFor(job) {
  const probes = require("./doctor-probes.cjs");
  const phase = String((job && job.phase) || "");
  if (job && (job.kind === "installer" || phase === "engines"))
    return probes.phaseCommand("engines");
  if (phase && probes.REPAIR_PHASES.includes(phase)) return probes.phaseCommand(phase);
  return VOICE_MODELS_NEXT;
}

/** Why a voice item is not in the setup plan: an offline PC or an empty plan is a wait, not a missing item. */
function planWhyMissing(plan, why) {
  const empty = !Array.isArray(plan) || plan.length === 0;
  if (empty || String(process.env.FRIDAY_OFFLINE || "") === "1")
    return `${why} is not planned now (this PC is offline or the plan could not be built); it is planned once the PC is online`;
  return `${why} is NOT in the setup plan`;
}

const REPO = path.resolve(__dirname, "..");
const read = (rel) => {
  try {
    return fs.readFileSync(path.join(REPO, rel), "utf8");
  } catch {
    return "";
  }
};
const exists = (rel) => fs.existsSync(path.join(REPO, rel));

/** Never part of the voice stack (AGENTS.md): none may appear in a requirements file. */
const BANNED_PACKAGES = ["torch", "vllm", "vosk", "piper-tts", "kokoro-onnx", "silero-vad"];

function packageNames(text) {
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/#.*$/, "").trim())
    .filter(Boolean)
    .map((line) =>
      line
        .split(/[<>=!~;\[ ]/)[0]
        .toLowerCase()
        .replace(/_/g, "-"),
    );
}

const RESOLVED_HOW = "revision and SHA-256 resolved from the publisher when it downloads";

/** True when the pin table can resolve this id (`pinSpec` names its files); false for a table without that function. */
function resolvable(pins, id) {
  try {
    return typeof pins?.pinSpec === "function" && pins.pinSpec(id).length > 0;
  } catch {
    return false;
  }
}

/** How one download source is verified: its own SHA-256, or a repository pin with a revision and a digest per file. */
function sourceVerdict(src, pins) {
  if (src?.sha256) return { ok: true, how: "pinned SHA-256" };
  // A source that names a resolver record (`resolveId`) or takes its digest from one (`sha256From`) is settled by the
  // pin resolver before a byte moves: the revision and the SHA-256 come from the publisher at download time.
  if (src?.resolveId || src?.sha256From) return { ok: true, how: RESOLVED_HOW };
  const pin = src?.kind === "hf-repo" && src.repo ? pins.pinForRepo(src.repo) : null;
  const files = Object.values(pin?.files || {});
  if (
    /^[0-9a-f]{40}$/.test(pin?.revision || "") &&
    files.length > 0 &&
    files.every((file) => /^[0-9a-f]{64}$/.test(file?.sha256 || ""))
  )
    return {
      ok: true,
      how: `pinned revision ${pin.revision.slice(0, 8)}, SHA-256 for ${files.length} files`,
    };
  // A repository pin the resolver knows (`pinSpec`) is verified by it when it downloads, even before the first resolve.
  if (src?.kind === "hf-repo" && src.repo && resolvable(pins, src.repo))
    return { ok: true, how: RESOLVED_HOW };
  return { ok: false, how: "" };
}

/** Is every file row of a plan a 64-hex SHA-256 with a size? */
const fullyHashed = (files) =>
  files.length > 0 &&
  files.every(
    (file) =>
      /^[0-9a-f]{64}$/.test(file?.sha256 || "") && Number.isInteger(file?.bytes) && file.bytes > 0,
  );

/**
 * A derived ear that has simply not been planned yet: its pinned community conversion has no resolved record on this PC
 * (a fresh PC, or offline), and the pin resolver settles it when the setup downloads it. That is a notice with the next
 * action, never a fault. It is a fault (null) when nothing can resolve the conversion.
 */
function unplannedEar(job, pins, deps) {
  const weights = require(path.join(REPO, "electron", "voice-weights.cjs"));
  const ear = (weights.DERIVED_EARS || []).find((row) => row.catalogId === job.id);
  if (!ear?.community) return null;
  if (!resolvable({ pinSpec: deps.pinSpec || pins.pinSpec }, ear.community)) return null;
  // Installable from inside FRIDAY only: a later install, never a failure or a notice, and no command to run here.
  return {
    ok: true,
    later: true,
    how: `${job.id}: install later from FRIDAY > Install Manager / Models`,
  };
}

/**
 * The two job kinds that carry no repository source of their own: a `plan-pin` (the Kokoro and Lekhani files of
 * `PLAN_PINS`: a 40-hex revision and a SHA-256 for every file, and the job's own file rows equal to the pin) and a
 * `derived-ear` (the community conversion plan of a converted ear: a SHA-256 for every file). Anything else, a pin that
 * is missing, a file without a digest or a job row that differs from the pin, is not verified here (null). A derived
 * ear with no plan yet answers `{ ok: true, later: true }` (see `unplannedEar`): installed later from FRIDAY > Install Manager / Models. `deps` is the injected pack and pins.
 */
function verifiedByPlan(job, pins, deps = {}) {
  if (job.kind === "plan-pin") {
    const id = job.planPin?.id || job.id;
    const pin = typeof pins.planPinFor === "function" ? pins.planPinFor(id) : null;
    const files = Object.entries(pin?.files || {});
    const rows = Array.isArray(job.planPin?.files) ? job.planPin.files : [];
    const same = rows.every((row) => pin?.files?.[row.name]?.sha256 === row.sha256);
    if (
      /^[0-9a-f]{40}$/.test(pin?.revision || "") &&
      fullyHashed(files.map(([, row]) => row)) &&
      same
    )
      return {
        ok: true,
        how: `pinned revision ${pin.revision.slice(0, 8)}, SHA-256 for ${files.length} files`,
      };
    // Not resolved yet: the pin resolver reads the commit and the digests when it downloads.
    if (pin && same && resolvable(pins, id)) return { ok: true, how: RESOLVED_HOW };
    return null;
  }
  if (job.kind === "derived-ear") {
    const plan = require(path.join(REPO, "electron", "voice-weights.cjs")).communityEarPlan(
      job.id,
      deps,
    );
    if (plan && fullyHashed(plan.files))
      return {
        ok: true,
        how: `community conversion plan, SHA-256 for ${plan.files.length} files`,
      };
    return plan ? null : unplannedEar(job, pins, deps);
  }
  return null;
}

/**
 * Is a setup job verified, and how? EVERY source of the job is looked at (a mirror without a digest is a way in
 * for unverified bytes): a source digest; the publisher's own listing (speech, voice, chat); or a repository pin in
 * electron/voice-pins.cjs with a full revision AND a SHA-256 for every file (the Hindi ears and the other pinned
 * models, fetched by revision). Anything else is not verified, and the row names the first source that has no digest.
 */
function verifiedBy(job, pins = require(path.join(REPO, "electron", "voice-pins.cjs")), deps = {}) {
  const sources = Array.isArray(job.job?.sources) ? job.job.sources : [];
  if (sources.length && sources.every((src) => src?.sha256))
    return {
      ok: true,
      how:
        sources.length > 1 ? `pinned SHA-256 on all ${sources.length} sources` : "pinned SHA-256",
    };
  if (["stt", "tts", "chat"].includes(job.kind))
    return { ok: true, how: "checked against the publisher's listing" };
  const byPlan = verifiedByPlan(job, pins, deps);
  if (byPlan) return byPlan;
  const verdicts = sources.map((src) => sourceVerdict(src, pins));
  if (verdicts.length && verdicts.every((v) => v.ok)) {
    const hows = [...new Set(verdicts.map((v) => v.how))];
    return {
      ok: true,
      how: verdicts.length > 1 ? `all ${verdicts.length} sources: ${hows.join("; ")}` : hows[0],
    };
  }
  const bad = verdicts.findIndex((v) => !v.ok);
  const host = bad >= 0 && sources.length > 1 ? sourceHosts([sources[bad]])[0] : "";
  return {
    ok: false,
    how: host ? `${job.id} source ${host} has no digest` : `${job.id} has no digest`,
  };
}

/** Engines that need no download: always there, so every role has a last fallback. */
const BUILT_IN_ENGINES = new Set([
  "edge-tts",
  "sapi",
  "formant",
  "energy-vad",
  "silence-timer",
  "transcript-wake",
  "script-ratio",
]);

/** Engines that live in a Python package or the kernel, not in a model folder: Doctor's voice-files step checks them. */
const UNCHECKED_ENGINES = new Set([
  "rnnoise",
  "openwakeword",
  "wespeaker-ecapa",
  "fasttext-lid218",
  "moonshine-en",
]);

/** Engines that send audio or text to an online service: never "active" unless the owner opted in (FRIDAY_CLOUD_SPEECH). */
const CLOUD_ENGINES = new Set(["edge-tts"]);

/** The kernel's own opt-in test for online speech (kernel/main.py): "1", "true" or "on". */
const cloudSpeechOn = (env) =>
  ["1", "true", "on"].includes(
    String(env?.FRIDAY_CLOUD_SPEECH ?? "")
      .trim()
      .toLowerCase(),
  );

/** The fallback chains of src/lib/friday/voice-engine/voice-engine-table.ts, read as text (node cannot load TS). */
function engineChains(text) {
  const whisper = [
    ...(/const WHISPER_SIZES = \[([^\]]*)\]/.exec(text)?.[1] || "").matchAll(/"([^"]+)"/g),
  ].map((m) => m[1]);
  const at = text.indexOf("export const VOICE_CHAINS");
  const chains = {};
  let role = "";
  const scan = /^ {2}(\w+): \{|\b(hi|en|hinglish):\s*\[([^\]]*)\]/gm;
  for (const m of at < 0 ? [] : text.slice(at).matchAll(scan)) {
    if (m[1]) {
      role = m[1];
      chains[role] = {};
    } else if (role) {
      chains[role][m[2]] = [...m[3].matchAll(/"([^"]+)"|\.\.\.WHISPER_SIZES/g)].flatMap((x) =>
        x[1] ? [x[1]] : whisper,
      );
    }
  }
  return chains;
}

/** INFO rows: per role (and language for listening and speaking) the engine in use and the installed fallbacks. */
function engineRows(chains, installed, proof = {}, env = {}) {
  const rows = [];
  const cloudOn = cloudSpeechOn(env);
  for (const [role, langs] of Object.entries(chains)) {
    const perLang = role === "stt" || role === "tts";
    for (const lang of perLang ? ["hi", "en", "hinglish"] : ["hi"]) {
      const chain = langs[lang] || [];
      if (!chain.length) continue;
      const name = perLang ? `${role} ${lang}` : role;
      if (!installed) {
        rows.push({
          layer: "engine",
          name,
          state: "INFO",
          detail: `chain ${chain.join(" > ")} (disk state needs --root)`,
        });
        continue;
      }
      const here = chain.filter(
        (id) => BUILT_IN_ENGINES.has(id) || installed.has(id) || proof.present?.has(id),
      );
      // An engine in a Python package is "not checked" only when no venv python answered; with an answer it is
      // either here (the package is importable) or not installed.
      const unchecked = chain.filter(
        (id) => UNCHECKED_ENGINES.has(id) && !here.includes(id) && !proof.absent?.has(id),
      );
      const missing = chain.filter((id) => !here.includes(id) && !unchecked.includes(id));
      const none = role === "stt" ? "no listening engine installed" : "no engine installed";
      // The first LOCAL engine is the one in use; an online engine is named as off (opt-in) until the owner turns it on.
      const local = here.filter((id) => cloudOn || !CLOUD_ENGINES.has(id));
      const offCloud = cloudOn ? [] : here.filter((id) => CLOUD_ENGINES.has(id));
      const cloudNote = offCloud.map((id) => `${id} cloud, off (opt-in)`).join("; ");
      const detail = local.length
        ? `active ${local[0]}${local.length > 1 ? `; fallbacks ${local.slice(1).join(", ")}` : "; no fallback installed"}${cloudNote ? `; ${cloudNote}` : ""}`
        : cloudNote
          ? `${none}; ${cloudNote}`
          : none;
      rows.push({
        layer: "engine",
        name,
        state: "INFO",
        detail: `${detail}${missing.length ? ` (not installed: ${missing.length})` : ""}${unchecked.length ? ` (not checked here: ${unchecked.join(", ")})` : ""}`,
      });
    }
  }
  return rows;
}

/** The Python module behind each engine that lives in a package (the importable name, not the pip name). */
const ENGINE_MODULES = {
  rnnoise: "pyrnnoise",
  openwakeword: "openwakeword",
  "fasttext-lid218": "fasttext",
  "moonshine-en": "moonshine_voice",
};

/** Every module a language, engine or role row needs from the venv, probed together in one python run. */
const VOICE_MODULES = [
  ...new Set([
    ...Object.values(ENGINE_MODULES),
    "pyaec",
    "supertonic",
    "numpy",
    "onnx_asr",
    "sentencepiece",
    "faster_whisper",
    "onnxruntime",
  ]),
];

/** Pip names for the modules whose import name differs, for the detail text. */
const PIP_NAME = {
  onnx_asr: "onnx-asr",
  moonshine_voice: "moonshine-voice",
  faster_whisper: "faster-whisper",
};

/** Folders `kernel/voice_runtime.py find_named` looks in for the speaker file. */
const SPEAKER_FILE = "wespeaker-ecapa.onnx";
const SPEAKER_DIRS = ["", "voice", "silero-vad", "kokoro-v1", "smart-turn"];

function speakerFileThere(root, exists) {
  return SPEAKER_DIRS.some((dir) => exists(path.join(root, "models", dir, SPEAKER_FILE)));
}

/**
 * Proof for the engines in UNCHECKED_ENGINES: `present` and `absent` sets of engine ids. A package engine is proven by
 * the venv python (`mods`: `{ module: boolean }`, or null when no python answered, which proves nothing); the Moonshine
 * English streaming ear also needs its model folder; the speaker file is a file, checked on disk.
 */
function engineProof({ mods, root, exists, moonshineReady }) {
  const present = new Set();
  const absent = new Set();
  const mark = (id, ok) => (ok ? present : absent).add(id);
  if (mods) {
    for (const [id, mod] of Object.entries(ENGINE_MODULES)) {
      if (id === "moonshine-en") mark(id, mods[mod] === true && moonshineReady === true);
      else mark(id, mods[mod] === true);
    }
  }
  if (root) mark("wespeaker-ecapa", speakerFileThere(root, exists));
  return { present, absent };
}

/** The same switch prefetch-models.cjs reads: only the value 0 turns a download off. */
const switchedOff = (value) => String(value ?? "1").trim() === "0";

/**
 * The voice plan as setup followed it (the required rows of `readPlanSync`, the same object check-environment.cjs builds),
 * so the disk rows and the language rows cannot disagree about what this PC carries.
 */
function planAsVoicePlan(planData, weights) {
  const skipped = new Map((planData.skipped || []).map((row) => [row.id, row.reason]));
  return {
    items: planData.required
      .filter((row) => row.kind === "voice-model")
      .map((row) => ({ id: row.id, state: row.action === "present" ? "on-disk" : "download" })),
    blocked: weights.SIZE_ORDER.filter((size) => skipped.has(size)).map((size) => ({
      id: size,
      size,
      reason: skipped.get(size),
    })),
  };
}

/** The plan record setup wrote for this folder, or null (missing, unreadable). */
function readPlanRecord(root) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, "runtime", "setup-plan.json"), "utf8"));
  } catch {
    return null;
  }
}

/** What this PC's plan says about a voice model: planned, skipped (with its reason) or not part of the plan. */
function planView(planData, voicePlan) {
  const planned = new Set();
  const skipped = new Map();
  if (planData && Array.isArray(planData.required)) {
    for (const row of planData.required) if (row.kind === "voice-model") planned.add(row.id);
    for (const row of planData.skipped || []) skipped.set(row.id, row.reason);
    return { source: "plan", planned, skipped };
  }
  if (voicePlan && Array.isArray(voicePlan.items)) {
    for (const item of voicePlan.items) {
      if (item.state === "skipped") skipped.set(item.id, item.reason);
      else planned.add(item.id);
    }
    return { source: "voice plan", planned, skipped };
  }
  return { source: "", planned, skipped };
}

/**
 * One row per language and role (Hindi, English, Hinglish: ears, speaking, punctuation, the light voice, the fallback
 * ear) plus the language-free noise and echo rows. A model that this PC's plan carries and that is not on disk is WARN
 * (MISSING, with the repair command); one the plan skipped is INFO with the plan's reason; one that is not part of the
 * plan is INFO. A package the row needs is WARN when absent from the venv on a PC that must have it, INFO when it was not
 * checked. A row that only has an optional fallback (noise suppression) is PASS only when that package is installed.
 */
function languageRows({
  onDisk,
  view,
  mods,
  packagesRequired = false,
  moonshine = { ready: false },
  env = {},
  hasPython = true,
}) {
  const rows = [];
  const modelPart = (id) => {
    if (onDisk.has(id)) return { state: "ok", text: `${id} on disk` };
    if (view.skipped.has(id))
      return {
        state: "skipped",
        plan: true,
        text: `${id}: ${String(view.skipped.get(id)).slice(0, 110)}`,
      };
    if (view.planned.has(id))
      return {
        state: "missing",
        text: `${id} MISSING: planned for this PC, run ${VOICE_MODELS_NEXT}`,
      };
    if (!view.source)
      return { state: "unknown", text: `${id} not on disk (this PC's plan could not be read)` };
    return {
      state: "unplanned",
      text: `${id} not on disk (the Models page installs it)`,
    };
  };
  const moonshinePart = () => {
    if (moonshine.ready) return { state: "ok", text: "moonshine-en on disk" };
    if (switchedOff(env.FRIDAY_PREFETCH_MOONSHINE) || switchedOff(env.FRIDAY_PREFETCH))
      return {
        state: "skipped",
        text: "moonshine-en: its prefetch is switched off",
      };
    if (!hasPython)
      return {
        state: "skipped",
        text: "moonshine-en: no Python runtime yet (npm run setup:python fetches it)",
      };
    // The tiny English ear is planned on a lite or low-end PC only (electron/voice-weights.cjs englishTinyEarPlanned).
    if (view.planned.has("moonshine-en"))
      return {
        state: "missing",
        text: "moonshine-en MISSING: planned for this lite or low-end PC, run node scripts/prefetch-models.cjs",
      };
    if (view.skipped.has("moonshine-en"))
      return {
        state: "skipped",
        plan: true,
        text: `moonshine-en: ${String(view.skipped.get("moonshine-en")).slice(0, 110)}`,
      };
    if (!view.source)
      return {
        state: "unknown",
        text: "moonshine-en not on disk (this PC's plan could not be read; setup fetches it on lite or low-end PCs only)",
      };
    return {
      state: "unplanned",
      text: "moonshine-en not on disk (setup fetches it on lite or low-end PCs only)",
    };
  };
  const packagePart = (mod) => {
    const name = PIP_NAME[mod] || mod;
    if (!mods) return { state: "unchecked", text: `package ${name} not checked (no venv python)` };
    return mods[mod] === true
      ? { state: "ok", text: `package ${name} present` }
      : { state: "absent", text: `package ${name} NOT installed in the venv` };
  };
  const optionalPart = (mod) => {
    const name = PIP_NAME[mod] || mod;
    if (!mods) return { state: "unchecked", text: `package ${name} not checked (no venv python)` };
    return mods[mod] === true
      ? { state: "ok", text: `package ${name} present (fallback)` }
      : { state: "ok", text: `own runner (fallback ${name} not installed)` };
  };
  const add = (name, models, modules, optional = []) => {
    const parts = [...models.map((m) => (m === "moonshine-en" ? moonshinePart() : modelPart(m)))];
    const needed = !parts.length || parts.some((p) => p.state === "ok" || p.state === "missing");
    const pkgs = modules.map(packagePart);
    const extras = optional.map(optionalPart);
    let state = "INFO";
    let detail = null;
    // A row whose models the plan left out (or that nothing requires here) only states what this PC does not get.
    let decision = parts.length > 0 && parts.every((p) => p.state === "skipped" && p.plan === true);
    if (parts.some((p) => p.state === "missing")) state = "WARN";
    else if (needed && pkgs.some((p) => p.state === "absent"))
      state = packagesRequired ? "WARN" : "INFO";
    else if (!models.length && !modules.length && optional.length) {
      // Nothing is required here: PASS only when the optional package is really installed.
      if (extras.some((p) => p.state === "ok" && /present/.test(p.text))) state = "PASS";
      else {
        detail = mods ? "not required here" : null;
        decision = Boolean(mods);
      }
    } else if (
      needed &&
      parts.every((p) => p.state === "ok") &&
      pkgs.every((p) => p.state === "ok")
    )
      state = "PASS";
    rows.push({
      layer: "language",
      name,
      state,
      ...(state === "INFO" && decision ? { decision: true } : {}),
      detail: detail || [...parts, ...pkgs, ...extras].map((p) => p.text).join("; "),
    });
  };
  add("hindi ears (STT)", ["hindi-ear"], ["numpy", "onnxruntime"], ["onnx_asr"]);
  add("hindi fallback ear", ["hindi-fallback-ear"], ["faster_whisper"]);
  add("live voice (TTS)", ["friday-live-voice"], ["onnxruntime", "sentencepiece"]);
  add("hindi speaking (TTS)", ["supertonic-3"], ["supertonic"]);
  add("hindi light TTS", ["hindi-light-tts"], []);
  add("hindi punctuation", ["hindi-punct"], ["sentencepiece"]);
  add("english ears (STT)", ["moonshine-en"], ["moonshine_voice"]);
  add("english speaking (TTS)", ["supertonic-3"], ["supertonic"]);
  add("hinglish ears (STT)", ["hinglish-ear"], ["faster_whisper"]);
  add("hinglish speaking (TTS)", ["supertonic-3"], ["supertonic"]);
  add("hinglish punctuation", ["hindi-punct"], ["sentencepiece"]);
  add("noise suppression (all languages)", [], [], ["pyrnnoise"]);
  add("echo canceller (all languages)", [], ["pyaec"]);
  // Two rows that only say what each part does, so a present package is not read as a live feature. INFO, never a failure.
  rows.push({
    layer: "language",
    name: "echo control, live path (all languages)",
    state: "INFO",
    decision: true,
    detail:
      "the kernel canceller above only measures (it gates nothing); live echo control is the browser's AEC3 on the microphone and the renderer's own canceller",
  });
  rows.push({
    layer: "language",
    name: "wake word (all languages)",
    state: "INFO",
    decision: true,
    detail:
      "matched on the transcript; the pymicro-wakeword and sounddevice packages are installed, not used yet (no wake model ships)",
  });
  return rows;
}

function ipcChannels(source, pattern) {
  return [...source.matchAll(pattern)].map((m) => m[1]);
}

const VOICE_CHANNEL = /^(voice|realtime|wake|stt|neural|sapi|speech|voiceprint)[:-]/;

/**
 * `planData` is this PC's setup plan as plain data (`readPlanSync` of prefetch-models.cjs); `python` the FRIDAY venv
 * interpreter (it proves the Python packages); `reach(hosts)` answers `{ host: { state } }` for the sources line of a
 * download. Each is optional: without one the row says "not checked" and never guesses.
 */
function inventory({
  root = "",
  platform = process.platform,
  env = process.env,
  planData = null,
  record,
  python = "",
  reach = null,
  run,
} = {}) {
  const rows = [];
  const row = (layer, name, state, detail, extra = {}) =>
    rows.push({ layer, name, state, detail, ...extra });
  const check = (layer, name, ok, good, bad) =>
    row(layer, name, ok ? "PASS" : "FAIL", ok ? good : bad);

  // ---- packages -----------------------------------------------------------------------------------------------
  const names = new Set([
    ...packageNames(read("kernel/requirements.txt")),
    ...packageNames(read("kernel/requirements-capabilities.txt")),
  ]);
  for (const [pkg, why] of [
    ["faster-whisper", "the speech engine"],
    ["av", "decodes any recording to PCM"],
    ["edge-tts", "the online neural voice"],
    ["fastapi", "the kernel server"],
  ])
    check(
      "package",
      pkg,
      names.has(pkg),
      `${why} is pinned in the kernel requirements`,
      `${why} is NOT in the kernel requirements`,
    );
  const bannedFound = BANNED_PACKAGES.filter((pkg) => names.has(pkg));
  check(
    "package",
    "banned voice packages",
    bannedFound.length === 0,
    "none of torch, vLLM, vosk, piper-tts, kokoro-onnx, silero-vad",
    `banned: ${bannedFound.join(", ")}`,
  );

  // ---- runners ------------------------------------------------------------------------------------------------
  const runners = JSON.parse(read("config/local-runners.json") || '{"runners":[]}').runners || [];
  const models = require(path.join(REPO, "electron", "models.cjs"));
  for (const id of ["ollama", "llamacpp"]) {
    const entry = runners.find((r) => r.id === id);
    // The release is the resolver's answer (config keeps only the choice: the runner's `source` spec): the newest official
    // release is read when setup runs, and a stored answer must carry a SHA-256.
    const specs = Array.isArray(entry?.source?.sources) ? entry.source.sources : [];
    const official = specs.some(
      (src) =>
        src?.kind === "ollama-update" ||
        (src?.kind === "github-releases" && /^[\w.-]+\/[\w.-]+$/.test(src.repo || "")),
    );
    let stored = null;
    try {
      stored = require(path.join(REPO, "electron", "pin-resolver.cjs")).readResolved(id);
    } catch {
      stored = null;
    }
    const storedOk =
      /^[0-9a-f]{64}$/i.test(stored?.sha256 || "") &&
      String(stored?.url || "").startsWith("https://");
    check(
      "runner",
      `${id} release pin`,
      official && (!stored || storedOk),
      storedOk
        ? `${stored.tag || stored.version} ${stored.assetName || ""} with a SHA-256`.replace(
            / +/g,
            " ",
          )
        : `newest official release resolved when setup runs (${specs.map((src) => src.repo || src.kind).join(", ")})`,
      `${id} has no official release source in config/local-runners.json, or its stored release has no SHA-256`,
    );
    check(
      "runner",
      `${id} start control`,
      Boolean(models.ENGINE_CONTROL?.[id]),
      "FRIDAY can probe and start it",
      `no ENGINE_CONTROL entry for ${id}`,
    );
  }
  check(
    "runner",
    "llama.cpp is a process FRIDAY can stop",
    models.ENGINE_CONTROL?.llamacpp?.modelStart?.managed === true,
    "started by FRIDAY, so stopped by FRIDAY",
    "llama.cpp start is not tracked, so it cannot be stopped",
  );
  const startup = require(path.join(REPO, "electron", "startup.cjs"));
  check(
    "runner",
    "engines start at launch",
    typeof startup.runStartupFlow === "function",
    "startup flow starts every engine that can start",
    "no startup flow",
  );

  // ---- setup plan (models and runners fetched before the build) ------------------------------------------------
  const prefetch = require(path.join(REPO, "scripts", "prefetch-models.cjs"));
  const winEnv = {
    ...env,
    CI: "",
    GITHUB_ACTIONS: "",
    FRIDAY_PREFETCH: "1",
    FRIDAY_AUTO_INSTALL: "1",
  };
  // With a folder given, the plan is the one setup follows on this PC (the voice profile of its memory and GPU), so a
  // speech size that setup deliberately leaves out is not reported as missing.
  const weightsApi = require(path.join(REPO, "electron", "voice-weights.cjs"));
  const voicePlan = !root
    ? null
    : planData && Array.isArray(planData.required)
      ? planAsVoicePlan(planData, weightsApi)
      : weightsApi.voiceInstallPlan(root, weightsApi.probeHardware(), { exists: fs.existsSync });
  const plan = [...prefetch.prefetchPlan(root || "/friday", winEnv, "win32", { plan: voicePlan })];
  // The Ollama installer joins the real plan once its release is resolved (a stored answer; nothing is fetched here). Until
  // then the inventory plans it from the runner's official release source, and the pin resolver settles it when setup runs.
  const ollamaEntry = runners.find((r) => r.id === "ollama");
  const ollamaRepo = String(ollamaEntry?.release?.repo || "");
  if (
    !plan.some((job) => job.id === "ollama-setup") &&
    Array.isArray(ollamaEntry?.source?.sources) &&
    ollamaEntry.source.sources.length &&
    /^[\w.-]+\/[\w.-]+$/.test(ollamaRepo) &&
    winEnv.FRIDAY_PREFETCH_OLLAMA !== "0"
  ) {
    const asset = String(ollamaEntry.release.asset || "OllamaSetup.exe");
    const dir = path.join(root || "/friday", "runtime", "installers");
    plan.push({
      id: "ollama-setup",
      kind: "installer",
      phase: "engines",
      ready: path.join(dir, "ollama", asset),
      job: {
        modelId: "ollama",
        dir,
        sources: [
          {
            kind: "url",
            // Host only: the inventory fetches nothing. The pin resolver settles the real address and digest at run time.
            url: `https://github.com/${ollamaRepo}/releases`,
            resolveId: "ollama",
          },
        ],
      },
    });
  }
  const planned = new Set(plan.map((job) => job.id));
  for (const [id, why] of [
    ["smart-turn", "end-of-turn detector"],
    ["silero-vad", "speech detector"],
    ["stt-base", "fast listening"],
    ["stt-tiny", "lite listening fallback"],
    ["stt-small", "Hindi and Hinglish listening"],
    ["supertonic-3", "offline voice"],
    ["ollama-setup", "Ollama"],
  ]) {
    // An offline PC, a plan that could not be built or a deferred job is a wait (NOTICE), never a failure of the stack.
    const waiting =
      !planned.has(id) &&
      (!Array.isArray(plan) ||
        plan.length === 0 ||
        String(process.env.FRIDAY_OFFLINE || "") === "1" ||
        (planData && planData.pc && planData.pc.network && planData.pc.network.online === false) ||
        (planData && Array.isArray(planData.deferred) && planData.deferred.length > 0));
    if (waiting) row("setup", id, "WARN", planWhyMissing(plan, why));
    else
      check(
        "setup",
        id,
        planned.has(id),
        `${why} is downloaded by npm run setup`,
        planWhyMissing(plan, why),
      );
  }
  // Every source of every download, in the order setup tries them, and which of them answers now.
  const reachMap = reach ? reach([...new Set(plan.flatMap((job) => jobHosts(job)))]) : {};
  const sourcesOf = (job, missing = false) => sourcesLine(jobHosts(job), reachMap, { missing });
  for (const job of plan) {
    const verdict = verifiedBy(job);
    const sources = sourcesOf(job);
    const text = sources ? `${verdict.how}; ${sources}` : verdict.how;
    if (verdict.later) row("setup", `${job.id} is verified`, "INFO", text);
    else check("setup", `${job.id} is verified`, verdict.ok, text, text);
  }
  const bigStt = [...planned].filter((id) => /^stt-(medium|large-v3$)/.test(id));
  // Planned is the good answer (the big sizes are part of setup); INFO only when none is planned.
  row(
    "setup",
    "big speech sizes in the plan",
    bigStt.length ? "PASS" : "INFO",
    bigStt.length ? bigStt.join(", ") : "none",
  );

  // ---- speech models on disk (only when a folder is given) -----------------------------------------------------
  if (root) {
    // What the plan setup recorded (<root>/runtime/setup-plan.json) wins over a later reading of this PC: a model it
    // left out is INFO "skipped by the plan", never missing, and its stale notice is cleared.
    const planSkips = require("./doctor-probes.cjs").planSkipMap({
      record: record === undefined ? readPlanRecord(root) : record,
      planData,
    });
    const skipReasonOf = (job) =>
      [...planSkips].find(
        ([id]) => job.id === id || job.id === `stt-${id}` || job.id === prefetch.voiceJobId(id),
      )?.[1];
    const ramGb = require("node:os").totalmem() / 1024 ** 3;
    const ollamaHere = Boolean(prefetch.findOllama());
    for (const job of plan) {
      const here = prefetch.alreadyThere(job);
      const sources = (missing) => {
        const line = sourcesOf(job, missing);
        return line ? `; ${line}` : "";
      };
      // The Ollama installer is only downloaded when Ollama is not on the PC: an installed Ollama is the proof.
      if (job.kind === "installer" && !here && ollamaHere) {
        row("disk", job.id, "PASS", "Ollama is installed, so its installer was not needed");
        continue;
      }
      // A download phase the environment switched off (FRIDAY_PREFETCH=0, FRIDAY_PREFETCH_OLLAMA=0 for the engines) planned
      // nothing here: the item is not fetched on purpose, a later install from FRIDAY > Install Manager / Models.
      const isEngine = job.kind === "installer" || job.phase === "engines";
      const phaseOff =
        String(env.FRIDAY_PREFETCH ?? "").trim() === "0" ||
        (isEngine && String(env.FRIDAY_PREFETCH_OLLAMA ?? "").trim() === "0");
      if (!here && phaseOff) {
        row(
          "disk",
          job.id,
          "INFO",
          `not fetched on purpose (${isEngine && String(env.FRIDAY_PREFETCH_OLLAMA ?? "").trim() === "0" && String(env.FRIDAY_PREFETCH ?? "").trim() !== "0" ? "FRIDAY_PREFETCH_OLLAMA=0" : "FRIDAY_PREFETCH=0"}); later from FRIDAY > Install Manager / Models${sources(true)}`,
          { left: true, decision: true },
        );
        continue;
      }
      // Setup skips a size this PC has too little memory for, and an optional download may not have landed:
      // neither is a gap, so they are reported but never fail the check.
      const left = skipReasonOf(job);
      if (!here && left) {
        row(
          "disk",
          job.id,
          "INFO",
          `${require("./doctor-probes.cjs").planSkippedFound(left)}${sources(true)}`,
          { left: true, decision: true },
        );
      } else if (!here && job.skipReason) {
        row("disk", job.id, "INFO", `${job.skipReason}${sources(true)}`, { decision: true });
      } else if (!here && job.minRamGb && ramGb < job.minRamGb) {
        row(
          "disk",
          job.id,
          "INFO",
          `needs ${job.minRamGb} GB, this PC has ${Math.floor(ramGb)}${sources(true)}`,
          { decision: true },
        );
      } else if (!here && job.optional) {
        row("disk", job.id, "INFO", `not planned for this PC, not on disk${sources(true)}`, {
          decision: true,
        });
      } else {
        row(
          "disk",
          job.id,
          here ? "PASS" : "WARN",
          here ? `on disk${sources(false)}` : `missing — run ${repairFor(job)}${sources(true)}`,
          { repair: repairFor(job) },
        );
      }
    }
  }

  // The disk rows of the engine jobs of this plan (the Ollama installer) belong to the engines step, not to the voice models.
  const engineJobs = new Set(
    plan.filter((job) => job.kind === "installer" || job.phase === "engines").map((job) => job.id),
  );
  for (const r of rows) if (r.layer === "disk" && engineJobs.has(r.name)) r.engine = true;

  const weights = require(path.join(REPO, "electron", "voice-weights.cjs"));
  // ---- engines per role: the one in use and the fallbacks that are installed (information, never a verdict) -------
  const onDisk = root
    ? new Set(weights.voiceModelsOnDisk(root, fs.existsSync).map((found) => found.catalogId))
    : null;
  // Engines in a Python package are proven with the venv python (importlib.util.find_spec), not assumed.
  const mods = root && python ? probeModules(python, VOICE_MODULES, { run }) : null;
  const moonshineReady = root
    ? prefetch.moonshineReady(path.join(root, ...prefetch.MOONSHINE_DIR))
    : false;
  rows.push(
    ...engineRows(
      engineChains(read("src/lib/friday/voice-engine/voice-engine-table.ts")),
      onDisk,
      root ? engineProof({ mods, root, exists: fs.existsSync, moonshineReady }) : {},
      env,
    ),
  );
  if (root) {
    rows.push(
      ...languageRows({
        onDisk,
        view: planView(planData, voicePlan),
        mods,
        packagesRequired:
          platform === "win32" &&
          env.FRIDAY_OFFLINE !== "1" &&
          String(env.FRIDAY_PREFETCH_STRICT ?? "1").trim() !== "0",
        moonshine: { ready: moonshineReady },
        env,
        hasPython: Boolean(python),
      }),
    );
  }

  // ---- speech sizes: every list that names a size must agree with the weights map ---------------------------------
  const sizes = Object.keys(weights.STT_REPOS || {});
  const SIZE = /"(tiny|base|small|medium|large-v3-turbo|large-v3)"/g;
  const sizesIn = (text, startMarker, span) => {
    const at = text.indexOf(startMarker);
    return at < 0 ? [] : [...text.slice(at, at + span).matchAll(SIZE)].map((m) => m[1]);
  };
  const lists = {
    "kernel/stt.py known sizes": sizesIn(
      read("kernel/stt.py").replace(/'/g, '"'),
      "OWNER_SIZES = frozenset({",
      140,
    ),
    "electron/stt.cjs MODELS": sizesIn(read("electron/stt.cjs"), "const MODELS = [", 120),
    "electron/voice-verify.cjs": sizesIn(
      read("electron/voice-verify.cjs"),
      "const STT_SIZES = [",
      120,
    ),
    "electron/voice-install.cjs": sizesIn(
      read("electron/voice-install.cjs"),
      "const MODEL_ORDER = [",
      120,
    ),
    "src voice-session ladder": sizesIn(
      read("src/lib/friday/voice-session.ts"),
      "const SPEECH_LADDER = [",
      120,
    ),
    "src preferences sttSize": sizesIn(
      read("src/lib/friday/preferences.ts"),
      "export const STT_SIZE_PICKS = [",
      200,
    ),
  };
  for (const [name, found] of Object.entries(lists)) {
    const missing = sizes.filter((size) => !found.includes(size));
    check(
      "speech",
      name,
      missing.length === 0,
      `names all ${sizes.length} sizes`,
      `missing: ${missing.join(", ") || "(list not found)"}`,
    );
  }
  check(
    "speech",
    "every size has a Models-page row",
    sizes.every((size) =>
      read("src/lib/friday/model-catalog.ts").includes(
        `"${(weights.STT_CATALOG || {})[size] || "?"}"`,
      ),
    ),
    "each size maps to a catalogue id",
    "a size has no catalogue row",
  );

  // ---- kernel voice files and routes --------------------------------------------------------------------------
  for (const [file, why] of [
    ["kernel/stt.py", "faster-whisper worker"],
    ["kernel/voice_runtime.py", "VAD, Smart Turn, Supertonic voice"],
    ["kernel/wake_word.py", "wake scorer"],
    ["kernel/language_segmenter.py", "script spans"],
    ["kernel/hindi_ear.py", "Hindi ear (IndicConformer int8)"],
    ["kernel/whisper_ears.py", "Hinglish ear and Hindi fallback (faster-whisper folders)"],
    ["kernel/hindi_punct.py", "Hindi punctuation (sentencepiece)"],
    ["kernel/tts_pocket.py", "FRIDAY Voice Live (streamed speech)"],
    ["kernel/tts_hindi_light.py", "light Hindi voice (speak-pcm engine hindi-light)"],
    ["kernel/router.py", "model router"],
    ["kernel/privacy.py", "privacy firewall"],
    ["kernel/billing.py", "billing firewall"],
  ])
    check("kernel", file, exists(file), why, `${file} is missing`);

  // ---- IPC wiring: every voice channel the page can call has a handler and a time budget ------------------------
  const preload = read("electron/preload.cjs");
  const main = read("electron/main.cjs");
  const budget = read("electron/ipc-budget-table.cjs");
  const invoked = new Set(
    ipcChannels(preload, /ipcRenderer\.invoke\(\s*"([^"]+)"/g).filter((c) => VOICE_CHANNEL.test(c)),
  );
  const handled = new Set(ipcChannels(main, /ipcMain\.handle\(\s*"([^"]+)"/g));
  const unhandled = [...invoked].filter((c) => !handled.has(c));
  const unbudgeted = [...invoked].filter((c) => !budget.includes(`"${c}"`));
  check(
    "ipc",
    "voice channels have a handler",
    invoked.size > 0 && unhandled.length === 0,
    `${invoked.size} channels, all handled in main`,
    `no handler for: ${unhandled.join(", ")}`,
  );
  check(
    "ipc",
    "voice channels have a time budget",
    unbudgeted.length === 0,
    "all in the IPC budget table",
    `no budget for: ${unbudgeted.join(", ")}`,
  );

  // ---- routers ------------------------------------------------------------------------------------------------
  const voiceRouter = read("src/lib/friday/voice-engine/voice-provider-router.ts");
  check(
    "router",
    "voice provider router",
    /export function routeVoice/.test(voiceRouter) && /class UsageLedger/.test(voiceRouter),
    "capability table, quota ledger, zero-spend default",
    "routeVoice or UsageLedger is missing",
  );
  // The local engines are one table (kernel/local_engines.json) read by the router and the billing firewall.
  const engineTable = read("kernel/local_engines.json");
  const tableHasBothEngines = /"llamacpp"/.test(engineTable) && /"ollama"/.test(engineTable);
  const modelRouter = read("electron/model-router.cjs");
  check(
    "router",
    "model router knows llama.cpp and Ollama as local",
    (/"llamacpp"/.test(modelRouter) && /ollama/.test(modelRouter)) ||
      (/local-engines/.test(modelRouter) && tableHasBothEngines),
    "both are local providers",
    "a local engine is missing from the model router",
  );
  check(
    "router",
    "cloud speech goes through the router first",
    /routeVoice\(/.test(read("src/lib/friday/voice-engine/voice-cloud-client.ts")),
    "quota and privacy are checked before every cloud call",
    "speakWithCloud does not ask the router",
  );

  // ---- gates --------------------------------------------------------------------------------------------------
  const cloud = read("electron/voice-cloud.cjs");
  const gateBody = cloud.slice(
    cloud.indexOf("function gate("),
    cloud.indexOf("function gate(") + 1400,
  );
  check(
    "gate",
    "cloud speech gate order",
    /cloudEnabled|cloudVoice/.test(gateBody) && /privacy/i.test(gateBody) && /key/i.test(gateBody),
    "cloud on, provider allowed, privacy off, key saved",
    "the main-process gate misses a condition",
  );
  check(
    "gate",
    "streaming speech uses the same gate",
    /createSarvamStreams\(\{\s*gate: \(provider(?:, stage)?\) => voiceCloudApi\.gate\(provider(?:, stage)?\)/.test(
      main.replace(/\s+/g, " ").replace(/\{ gate/g, "{ gate"),
    ) || /voiceCloudApi\.gate\(provider\)/.test(main),
    "voice-stream:open goes through voiceCloudApi.gate",
    "streaming speech opens without the gate",
  );
  check(
    "gate",
    "realtime cloud gate",
    /voicePrivacyOn\(\)/.test(main) && /paidUnlocked/.test(main),
    "privacy, paid access and consent are re-checked in main",
    "realtime:open-cloud misses privacy or paid access",
  );
  const billing = read("electron/billing-firewall.cjs");
  check(
    "gate",
    "billing firewall treats local engines as free",
    (/llamacpp/.test(billing) && /ollama/.test(billing)) ||
      (/local-engines/.test(billing) && tableHasBothEngines),
    "llama.cpp and Ollama are local",
    "a local engine is not in the billing firewall's local list",
  );
  const kernelYaml = read("config/kernel.yaml");
  check(
    "gate",
    "execution is not auto-approved",
    /auto_approve_exec:\s*false/.test(kernelYaml),
    "automation.auto_approve_exec is false",
    "auto_approve_exec is not false",
  );
  const cloudDefaults = read("src/lib/friday/voice-engine/voice-cloud-settings.ts");
  check(
    "gate",
    "cloud speech is off by default",
    /cloudEnabled:\s*false/.test(cloudDefaults) &&
      /streaming:\s*false/.test(cloudDefaults) &&
      /streamCaptions:\s*false/.test(cloudDefaults),
    "cloud, streaming and captions default to off",
    "a cloud path defaults to on",
  );

  // ---- systems ------------------------------------------------------------------------------------------------
  const audioFiles = ["src", "electron"].flatMap((dir) =>
    fs
      .readdirSync(path.join(REPO, dir), { recursive: true })
      .map(String)
      .filter((f) => /\.(ts|tsx|cjs)$/.test(f))
      .map((f) => path.join(dir, f)),
  );
  const micCalls = audioFiles.filter((f) => {
    const text = read(f);
    return (
      /getUserMedia\(\s*\{[^}]*audio\s*:(?!\s*false\b)/.test(text) && !/voice-audio\.ts$/.test(f)
    );
  });
  check(
    "system",
    "one microphone owner",
    micCalls.length === 0,
    "only voice-audio.ts opens an audio stream",
    `another file opens a microphone: ${micCalls.join(", ")}`,
  );
  check(
    "system",
    "voice state machine",
    exists("src/lib/friday/voice-state.ts") &&
      /VoiceState/.test(read("src/lib/friday/voice-state.ts")),
    "one event-driven state machine",
    "voice-state.ts is missing",
  );
  check(
    "system",
    "hands-free starts off",
    /handsFree:\s*false/.test(read("src/lib/friday/assistant-mode.ts")),
    "the in-memory flag starts false",
    "handsFree does not start false",
  );
  const assistant = read("src/lib/friday/assistant-mode.ts");
  check(
    "system",
    "spoken task words are classified by the router",
    /classifyVoiceControl/.test(read("src/lib/friday/voice-engine/utterance-router.ts")),
    "the utterance router classifies the spoken task words",
    "utterance-router.ts does not use classifyVoiceControl",
  );
  for (const [needle, why] of [
    ["createRealtimeStt", "live captions"],
    ["createStreamingSpeak", "streaming voice"],
    ["createWakeFrameFeed", "live wake"],
    ["BargeShadow", "barge-in shadow"],
    ["voiceNotes", "voice notes"],
    ["StageClock", "stage stamps"],
    ["speakWithCloud", "cloud voice clips"],
    ["startVoiceTask", "background tasks"],
    ["routeUtterance", "spoken task words"],
    ["applyTaskRoute", "task routes"],
    ["SpeechArbiter", "one speech queue"],
  ])
    check(
      "system",
      `${why} is wired into Auto mode`,
      assistant.includes(needle),
      `${needle} is used by assistant-mode.ts`,
      `${needle} is not used by assistant-mode.ts`,
    );

  return rows;
}

/** The word a row state is printed as (the one vocabulary of console-table.cjs). */
const STATE_WORD = Object.freeze({ PASS: "KEPT", FAIL: "FAILED", WARN: "NOTICE", INFO: "KEPT" });
/**
 * A row that only says what this PC does not get (a model the plan left out, a package nothing requires here) carries
 * `decision: true` when it is built. It is a plan decision (data): never a printed row and never part of the count.
 */
const isDecision = (row) => Boolean(row && row.decision === true);

/**
 * A long chain shown as its first three and `+N more`: `a > b > c > d > e` and `fallbacks a, b, c, d` and
 * `not checked here: a, b, c, d` (the whole chain is in the JSON rows). Pure.
 */
function shortChains(detail) {
  const more = (items, glue) =>
    items.length > 3
      ? `${items.slice(0, 3).join(glue)} +${items.length - 3} more`
      : items.join(glue);
  return String(detail ?? "")
    .replace(/\S+(?: > \S+){3,}/g, (chain) => more(chain.split(" > "), " > "))
    .replace(/(fallbacks |not checked here: )([^;()]+)/g, (whole, lead, list) => {
      const items = list.split(", ").map((item) => item.trim());
      return items.length > 3 ? `${lead}${more(items, ", ")}` : whole;
    });
}

/**
 * The lines of the voice stack, ONE implementation for this command and for Doctor: STATE | ROW | DETAIL wrapped at
 * `width` (grouped by layer), then the count with the INFO rows folded in. `summary` lists only the rows that need a look
 * (a WARN or a FAIL). The engine row `denoise` is left out when the language layer carries the noise suppression row (the
 * same fact twice). Pure.
 */
function stackLines(rows, { summary = false, width = consoleTable.consoleWidth() } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const noise = list.some((r) => r.layer === "language" && /^noise suppression/.test(r.name));
  const unique = list.filter((r) => !(noise && r.layer === "engine" && r.name === "denoise"));
  // Only a row that was shown is counted: a decision row is data, and a fact (INFO) is noted, never called kept.
  const counted = unique.filter((r) => !isDecision(r));
  const count = (state) => counted.filter((r) => r.state === state).length;
  const shown = summary ? counted.filter((r) => r.state === "WARN" || r.state === "FAIL") : counted;
  const lines = [];
  if (shown.length) {
    const table = [];
    let layer = "";
    for (const r of shown) {
      // The heading names what the rows are: files on disk, and the engine installers under their own heading.
      const heading =
        r.layer === "disk" ? (r.engine ? "engine installers" : "files on disk") : r.layer;
      if (heading !== layer) {
        layer = heading;
        table.push({ section: `[${heading}]` });
      }
      table.push({
        state: STATE_WORD[r.state] || "NOTICE",
        row: r.name,
        detail: shortChains(r.detail),
      });
    }
    lines.push(
      ...consoleTable
        .renderTable(
          table,
          [
            { key: "state", title: "STATE", cut: "never" },
            { key: "row", title: "ROW", wrap: true, max: 30 },
            { key: "detail", title: "DETAIL", wrap: true },
          ],
          { width },
        )
        .split("\n"),
      "",
    );
  }
  const warns = count("WARN");
  lines.push(
    ...consoleTable.wrap(
      `${counted.length} rows: ${count("PASS")} kept, ${count("FAIL")} failed, ${warns} notice${count("INFO") ? `, ${count("INFO")} noted` : ""}`,
      width - 1,
    ),
  );
  // The summary shows only the rows that need a look; the facts it counts as noted say where they are listed.
  if (summary && count("INFO"))
    lines.push(
      ...consoleTable.wrap(
        `the ${count("INFO")} noted rows are facts about this PC, not faults: FRIDAY_VERBOSE=1 npm run doctor, or node scripts/voice-stack.cjs, lists each one`,
        width - 1,
      ),
    );
  if (warns)
    lines.push(
      ...consoleTable.wrap(
        `${consoleTable.countText(warns, "notice")}: finish with the command on each row or in FRIDAY > Install Manager / Models`,
        width - 1,
      ),
    );
  return lines;
}

function print(rows, log = console.log, { summary = false } = {}) {
  for (const line of stackLines(rows, { summary })) log(line);
  return rows.filter((r) => r.state === "FAIL").length;
}

/**
 * The notices a run of this check leaves: one per WARN row of the disk layer (`voice:<download job>`, the id the model
 * step records, so setup and Doctor record the same item once) and one per language row that waits for a package
 * (`package:voice-stack:<row>`). Pure.
 */
function noticeEntries(rows) {
  const out = [];
  for (const r of rows || []) {
    if (r.state !== "WARN") continue;
    if (r.layer === "disk" && r.engine)
      out.push({
        id: `runtime:${r.name}`,
        kind: "runtime",
        label: `Engine installer: ${r.name}`,
        reason: String(r.detail).split(";")[0],
        repair: r.repair || "node scripts/setup-python.cjs --phase engines",
      });
    else if (r.layer === "disk")
      out.push({
        id: `voice:${r.name}`,
        kind: "voice",
        label: `Voice file: ${r.name}`,
        reason: String(r.detail).split(";")[0],
        repair: r.repair || VOICE_MODELS_NEXT,
      });
    else if (r.layer === "language" && /NOT installed in the venv/.test(r.detail))
      out.push({
        id: `package:voice-stack:${r.name}`,
        kind: "package",
        label: `Voice package: ${r.name}`,
        reason:
          String(r.detail)
            .split(";")
            .find((part) => /NOT installed/.test(part))
            ?.trim() || "a package is missing",
        repair: "npm run setup:python",
      });
  }
  return out;
}

/** The ids of the notices a passing row settles (the same ids `noticeEntries` records for a WARN row). Pure. */
function noticeClearIds(rows) {
  const out = [];
  for (const r of rows || []) {
    const leftOut = r.state === "INFO" && r.layer === "disk" && r.left === true;
    if (r.state !== "PASS" && !leftOut) continue;
    // An engine row also settles the voice notice an earlier run recorded for it under the wrong step.
    if (r.layer === "disk")
      out.push(...(r.engine ? [`runtime:${r.name}`, `voice:${r.name}`] : [`voice:${r.name}`]));
    else if (r.layer === "language") out.push(`package:voice-stack:${r.name}`);
  }
  return out;
}

module.exports = {
  repairFor,
  inventory,
  print,
  stackLines,
  shortChains,
  packageNames,
  verifiedBy,
  engineChains,
  engineRows,
  engineProof,
  languageRows,
  planView,
  noticeEntries,
  noticeClearIds,
  VOICE_MODULES,
  BANNED_PACKAGES,
};

if (require.main === module) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--root");
  const root = at >= 0 ? args[at + 1] : "";
  const probes = require("./doctor-probes.cjs");
  const rows = inventory({
    root,
    // The same plan Setup and the environment check read, so the language rows follow it (MISSING only for what the plan carries).
    planData: root ? require("./prefetch-models.cjs").readPlanSync(process.env, { root }) : null,
    record: root ? readPlanRecord(root) : null,
    python: root ? probes.venvPython(process.env) : "",
    reach: (hosts) => probes.reachSync(hosts),
  });
  // What is missing is recorded for FRIDAY > Install Manager / Models (best effort, never a stop).
  if (root) {
    const notices = require("./setup-notices.cjs");
    for (const id of noticeClearIds(rows)) notices.clearNotice(id);
    for (const entry of noticeEntries(rows)) notices.recordNotice(entry, { print: false });
  }
  if (args.includes("--json")) {
    console.log(JSON.stringify(rows, null, 2));
    process.exitCode = rows.some((r) => r.state === "FAIL") ? 1 : 0;
  } else {
    process.exitCode = print(rows, console.log, { summary: args.includes("--summary") }) ? 1 : 0;
  }
}
