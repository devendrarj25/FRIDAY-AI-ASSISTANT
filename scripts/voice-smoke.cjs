#!/usr/bin/env node
/**
 * Run the voice files for real, not only look for them.
 *
 *   node scripts/voice-smoke.cjs        what Doctor runs
 *
 * The voice files are checked by size and digest when they download, but a file that is on disk can still
 * fail to load (a broken onnxruntime wheel, a half-written model, a changed package API). So the voice
 * runtime is run: it scores a window with the silero file through onnxruntime, checks the noise suppressor
 * and the end-of-turn file, and Supertonic speaks one short line to a temporary WAV.
 *
 * After the English line the same voice also speaks a Hindi line (Devanagari) and a Hinglish line, and when the Hindi
 * ear is on disk it decodes the Hindi clip back to text. Those rows only WARN (`warnings`, a "voice warn:" line): a
 * language row never fails the run. FRIDAY_VOICE_SMOKE_LANGS=0 turns them off for a slow PC.
 *
 * Then, only for what is on disk, the spoken English line is heard back by the speech ear (`stt.py --audio`; a problem
 * only when an ear loads and returns nothing, a note when no ear is installed yet or its words differ), the installed
 * FRIDAY Denoise engine runs over a synthetic noisy second (engine, real-time factor, length kept), and Silero scores a
 * frame of that speech against a frame of silence. The echo row says the kernel canceller is measure-only and the live
 * echo control is the browser's AEC3 plus the renderer's own canceller. The last log line says exactly what was proven
 * and what was not (microphone capture, echo cancellation, wake word and GPU use are never run here).
 *
 * `npm run setup` (scripts/setup-python.cjs) and Doctor use the same code; each gets the list of problems.
 * Windows only: the models are staged there. FRIDAY_VOICE_SMOKE=1 forces it on another system.
 */
"use strict";
// Colour that means something (ok green, FAIL red, a note yellow) on a real console; plain text everywhere else.
if (require.main === module) require("./live-console.cjs").installColorConsole();

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const KERNEL = path.resolve(__dirname, "..", "kernel");

/** The extra speak lines after the English one: Hindi in Devanagari, then Hinglish (Roman Hindi with English words). */
const LANGUAGE_LINES = [
  { id: "hindi", label: "Hindi", text: "नमस्ते, यह फ्राइडे की आवाज़ की जाँच है।", lang: "hi" },
  { id: "hinglish", label: "Hinglish", text: "Namaste, main FRIDAY bol rahi hoon.", lang: "hi" },
];
const DEVANAGARI = /[\u0900-\u097F]/;
/** The files the Hindi ear needs (kernel/hindi_ear.py REQUIRED); the decode round trip runs only when all are on disk. */
const HINDI_EAR_FILES = ["model.int8.onnx", "vocab.txt", "config.json"];

/** The speech ears whose folder under `<root>/models` means an English ear can be loaded (the speech worker's own catalog ids). */
const ENGLISH_EAR_DIRS = [
  "faster-whisper-small",
  "faster-whisper-base",
  "faster-whisper-tiny",
  "faster-whisper-medium",
  "faster-whisper-large-v3-turbo",
  "faster-whisper",
  "moonshine-en",
];
const DENOISE_DIRS = ["denoise-gtcrn", "denoise-dpdfnet"];
const ENGLISH_TEST_LINE = "FRIDAY voice check.";

/** True when at least one of `dirs` exists under `<root>/models`. */
function anyModelDir(root, dirs, exists) {
  return dirs.some((name) => exists(path.join(root, "models", name)));
}

/**
 * The catalog ids this PC's recorded setup plan carries (`<root>/runtime/setup-plan.json`, the `required` rows setup
 * fetched by, e.g. `stt-large-v3-turbo`, `hindi-ear`), or null when no plan was recorded yet. Read only, never planned here.
 */
function plannedVoiceIds(root, read = (file) => fs.readFileSync(file, "utf8")) {
  try {
    const record = JSON.parse(read(path.join(root, "runtime", "setup-plan.json")));
    const rows = record?.planData?.required;
    return Array.isArray(rows) ? new Set(rows.map((row) => String(row?.id || ""))) : null;
  } catch {
    return null;
  }
}

/** The speech sizes in the order the round trip tries them when no plan names one: light first, so a weak PC answers in time. */
const UNPLANNED_SIZE_ORDER = ["small", "base", "tiny", "medium", "large-v3-turbo", "large-v3"];

/**
 * The English ear the round trip listens with: `{ found, size }`. Setup stores the speech sizes in `<root>/cache/stt/<size>`
 * (electron/voice-weights.cjs installedSizes, the folder kernel/stt.py opens), so those are read first, and of them the
 * largest one this PC's plan carries (the live ear setup fetched, e.g. large-v3-turbo; the plan's tiny and small are its
 * lighter companions). Without a planned size on disk the lightest installed size answers. Then the older folders under
 * `<root>/models` (`faster-whisper-<size>`, or an ear whose folder names no size, which leaves `size` ""). An ear the plan
 * no longer carries (the tiny English ear of a lite PC) is used only when no speech size is on disk at all.
 */
function englishEar(root, exists, planned = null) {
  let sizes = [];
  try {
    sizes = require("../electron/voice-weights.cjs").installedSizes(root, exists);
  } catch {
    sizes = [];
  }
  if (sizes.length) {
    const plannedSizes = planned ? sizes.filter((size) => planned.has(`stt-${size}`)) : [];
    if (plannedSizes.length) return { found: true, size: plannedSizes[plannedSizes.length - 1] };
    return {
      found: true,
      size: UNPLANNED_SIZE_ORDER.find((size) => sizes.includes(size)) || sizes[0],
    };
  }
  for (const name of ENGLISH_EAR_DIRS) {
    if (name.startsWith("faster-whisper-") && exists(path.join(root, "models", name)))
      return { found: true, size: name.slice("faster-whisper-".length) };
  }
  return { found: anyModelDir(root, ENGLISH_EAR_DIRS, exists), size: "" };
}

/** Words of a line, lower case, letters and digits only. */
function wordsOf(text) {
  return String(text || "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** The share (0 to 1) of the spoken words that the ear returned, each counted once. */
function wordMatch(spoken, heard) {
  const want = wordsOf(spoken);
  if (!want.length) return 0;
  const got = new Set(wordsOf(heard));
  return want.filter((word) => got.has(word)).length / want.length;
}

/** Language rows run unless FRIDAY_VOICE_SMOKE_LANGS=0 (or the caller says `langs: false`). */
function languageRowsOn(env = process.env) {
  return String(env.FRIDAY_VOICE_SMOKE_LANGS ?? "") !== "0";
}

/** The last JSON line of a worker's output, or null. */
function lastJson(text) {
  try {
    return JSON.parse(
      String(text || "")
        .trim()
        .split(/\r?\n/)
        .pop() || "null",
    );
  } catch {
    return null;
  }
}

function capture(exe, args, opts = {}) {
  return spawnSync(exe, args, { encoding: "utf8", shell: false, timeout: 120000, ...opts });
}

/**
 * What one voice child is doing, in words: the runtime check, the English / Hindi / Hinglish test line, the Hindi ear.
 * It names the line on the live "still working" row beside the (silent, minutes-long) model load.
 */
function phaseLabel(args) {
  const list = args.map(String);
  if (list.includes("--check")) return "checking the voice runtime";
  if (list.some((arg) => /stt\.py$/.test(arg)))
    return "decoding the Hindi test clip with the Hindi ear";
  const at = list.indexOf("--text");
  const text = at === -1 ? "" : String(list[at + 1] || "");
  const row = LANGUAGE_LINES.find((line) => line.text === text);
  const name = row ? row.label : "English";
  return `speaking the ${name} test line with the offline voice`;
}

/** `capture` with a ticker process beside it (scripts/with-activity.cjs): the synchronous child cannot move a spinner, the ticker prints the phase and the time. */
function captureLive(exe, args, opts = {}) {
  return require("./with-activity.cjs").withActivity(
    phaseLabel(args),
    [],
    () => capture(exe, args, opts),
    { first: 4000, every: 10000 },
  );
}

/** The OPTIONAL rows of `voice_runtime.py --check`: parts FRIDAY runs well without (an energy VAD, a timer, no speaker model). */
const OPTIONAL_ROW = /^OPTIONAL\s+/;

/**
 * The id of an OPTIONAL row that is a voice model setup plans only on some PCs (electron/voice-weights.cjs isPlanOptional:
 * hindi-light-tts, hindi-fallback-ear, hinglish-ear, ...) and that this PC's plan does not carry (`planned`, null when
 * no plan was recorded: nothing then says it is wanted). Such a row is an INFO line, never a NOTICE or a note. "" otherwise.
 */
function unplannedOptionalId(line, planned = null) {
  const id = OPTIONAL_ROW.test(String(line)) ? String(line).trim().split(/\s+/)[1] || "" : "";
  if (!id) return "";
  try {
    if (!require("../electron/voice-weights.cjs").isPlanOptional(id)) return "";
  } catch {
    return "";
  }
  return planned && planned.has(id) ? "" : id;
}

/**
 * One row of the runtime check as console text: the kernel's own row word (OPTIONAL) and its "optional - " lead are
 * kernel vocabulary and never reach the console. A part that is not on this PC is a NOTICE line that names what stays in use;
 * a voice model this PC's plan does not carry is an INFO line that says so and names what is in use instead.
 */
function plainRow(line, planned = null) {
  const unplanned = unplannedOptionalId(line, planned);
  if (unplanned) {
    let instead = "";
    try {
      instead = require("../electron/voice-weights.cjs").planFallback(unplanned);
    } catch {
      instead = "";
    }
    return `INFO ${unplanned} not in this PC's voice plan${instead ? `; ${instead} is in use` : ""}`;
  }
  return String(line)
    .replace(OPTIONAL_ROW, "NOTICE ")
    .replace(/^(\S+\s+\S+\s+)optional - /i, "$1")
    .replace(/\boptional - /gi, "");
}

/**
 * Lines of `voice_runtime.py --check` that mean a real problem right after setup fetched the files.
 * Every FAIL is one (but a disk reading, which can be unmeasurable on a locked-down PC), and so is the offline voice
 * (Supertonic) reported as not installed: it was just downloaded and the voice cannot speak offline without it.
 * Every other OPTIONAL row (silero, Smart Turn, the speaker model, the echo canceller) is only a note: the energy VAD
 * and the silence timer are the fallbacks.
 */
function problemsIn(lines) {
  const problems = [];
  for (const line of lines) {
    const noVoice = /^OPTIONAL\s+local-tts\b/.test(line);
    if ((/^FAIL\s/.test(line) && !/^FAIL\s+disk/.test(line)) || noVoice) {
      problems.push(`voice runtime: ${plainRow(line).replace(/^(FAIL|NOTICE)\s+/, "")}`);
    }
  }
  return problems;
}

/** The OPTIONAL rows that are not a problem, as plain text. Never a failure. A voice model this PC's plan does not carry is no note. */
function notesIn(lines, planned = null) {
  return lines
    .filter(
      (line) =>
        OPTIONAL_ROW.test(line) &&
        !/^OPTIONAL\s+local-tts\b/.test(line) &&
        !unplannedOptionalId(line, planned),
    )
    .map((line) => plainRow(line, planned).replace(/^NOTICE\s+/, ""));
}

/**
 * @param {{python: string, fridayRoot: string, kernelDir?: string, run?: Function, log?: Function, langs?: boolean, exists?: Function}} options
 * @returns {{ok: boolean, problems: string[], notes: string[], warnings?: string[]}} `warnings` is present only when a
 *   language row (Hindi or Hinglish speech, the Hindi ear round trip) did not pass; it never changes `ok`.
 */
function voiceSmoke({
  python,
  fridayRoot,
  kernelDir = KERNEL,
  run = capture,
  log = console.log,
  langs = languageRowsOn(),
  exists = fs.existsSync,
  gpuProof = null,
}) {
  const problems = [];
  const warnings = [];
  const proven = [];
  const script = path.join(kernelDir, "voice_runtime.py");
  const env = { ...process.env, FRIDAY_ROOT: fridayRoot, PYTHONIOENCODING: "utf-8" };
  const checked = run(python, [script, "--check"], { env, timeout: 300000 });
  const lines = String(checked.stdout || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (checked.status !== 0 || !lines.length) {
    log("voice runtime check did not run");
    problems.push("the voice runtime check did not run");
  }
  // What this PC's setup plan carries: an optional voice model it leaves out is INFO, and the round trip uses its ear.
  const planned = plannedVoiceIds(fridayRoot);
  for (const line of lines) log(`voice runtime: ${plainRow(line, planned)}`);
  problems.push(...problemsIn(lines));
  const notes = notesIn(lines, planned);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-voice-"));
  try {
    const wav = path.join(dir, "check.wav");
    const spoken = run(python, [script, "--speak", "--text", "FRIDAY voice check.", "--out", wav], {
      env,
      timeout: 600000,
    });
    const said = lastJson(spoken.stdout);
    const size = fs.existsSync(wav) ? fs.statSync(wav).size : 0;
    if (said && said.ok && size > 1000) {
      log(`offline voice (Supertonic) spoke a test line (${size} bytes)`);
      proven.push("the offline voice spoke the English test line");
    } else {
      const why = (said && said.reason) || "no audio came out";
      log(`offline voice (Supertonic) did not speak: ${why}`);
      problems.push(`the offline voice (Supertonic) did not speak (${String(why).slice(0, 120)})`);
    }
    // A voice that did not speak the English line cannot speak the others: no second long wait.
    if (langs && said && said.ok && size > 1000)
      warnings.push(
        ...languageRows({ python, script, kernelDir, env, run, log, exists, dir, fridayRoot }),
      );
    // The spoken line is heard back, cleaned and scored, for the parts that are on disk.
    if (said && said.ok && size > 1000)
      hearBackRows({
        python,
        script,
        kernelDir,
        env,
        run,
        log,
        exists,
        fridayRoot,
        wav,
        problems,
        notes,
        proven,
        planned,
      });
    echoRow(lines, log);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  if (!problems.length) log(summaryLine(proven, { gpuProof }));
  return {
    ok: problems.length === 0,
    problems,
    notes,
    ...(warnings.length ? { warnings } : {}),
  };
}

/** The words for when the GPU speech proof passed (`gpuProof.when`): this run, or a proof stored today. */
const GPU_PROOF_WHEN = { "this run": "this run", today: "today" };

/**
 * What was proven, in plain words, and what this check never runs. The first part lists only rows that ran and passed;
 * the second names what this check does not exercise: the microphone, echo cancellation and the wake word always, and
 * the GPU unless the GPU speech proof passed (`gpuProof: { proven: true, when: "this run" | "today" }`, from setup's GPU
 * speech proof step). Then the GPU is not listed as not run; the line says which proof covered it instead.
 */
function summaryLine(proven, { gpuProof = null } = {}) {
  const did = proven.length
    ? proven.join("; ")
    : "nothing beyond the file checks above (the offline voice did not speak)";
  const when = gpuProof?.proven === true ? GPU_PROOF_WHEN[gpuProof.when] : "";
  if (when)
    return `voice runtime: PASS. Proven here: ${did}. GPU: proven by the GPU speech proof (${when}). Not run here: microphone capture, echo cancellation, the wake word`;
  return `voice runtime: PASS. Proven here: ${did}. Not run here: microphone capture, echo cancellation, the wake word, GPU use`;
}

/**
 * The echo row, from the runtime check's own line: the kernel canceller (WebRTC AEC3 or SpeexDSP) only measures and
 * gates nothing; the live control is the browser's AEC3 on the microphone and the renderer's own canceller.
 */
function echoRow(lines, log) {
  const row = lines.find((line) => /^(PASS|OPTIONAL)\s+echo-canceller\b/.test(line));
  if (!row) return;
  const present = /^PASS/.test(row);
  const text = present
    ? "echo: the kernel canceller is measure-only (it gates nothing); live echo control is the browser's AEC3 and the renderer's own canceller, not run by this check"
    : "echo: no kernel canceller is installed, which changes nothing live: echo control is the browser's AEC3 and the renderer's own canceller, not run by this check";
  log(text);
}

/**
 * The rows that listen to the line the voice just spoke. Each runs only when its files are on disk, so a PC that does
 * not have them yet is told so (a note) and a PC that does is tested. A row is a problem only when something that loaded
 * returned nothing.
 */
function hearBackRows({
  python,
  script,
  kernelDir,
  env,
  run,
  log,
  exists,
  fridayRoot,
  wav,
  problems,
  notes,
  proven,
  planned = null,
}) {
  const note = (text) => {
    notes.push(text);
    log(`NOTICE ${text}`);
  };
  const ear = englishEar(fridayRoot, exists, planned);
  if (ear.found) {
    let reply = null;
    const earSize = ear.size;
    try {
      const heard = run(
        python,
        [
          path.join(kernelDir, "stt.py"),
          "--audio",
          wav,
          "--language",
          "en",
          ...(earSize ? ["--model", earSize] : []),
        ],
        { env, timeout: 300000 },
      );
      reply = lastJson(heard?.stdout);
    } catch {
      reply = null;
    }
    if (reply && reply.ok === true) {
      const text = String(reply.text || "").trim();
      if (!text) {
        problems.push("the speech ear loaded but heard nothing from the spoken English test line");
        log("English ear round trip: the ear loaded and returned no text");
      } else {
        const share = wordMatch(ENGLISH_TEST_LINE, text);
        if (share >= 0.6) {
          log(
            `English ear round trip: the spoken test line was heard back as "${text.slice(0, 80)}"`,
          );
          proven.push("the English test line was heard back by the speech ear");
        } else
          note(
            `the English test line was heard back as "${text.slice(0, 80)}", which is not the words spoken (the ear loaded and returned text)`,
          );
      }
    } else
      note(
        `the English test line was not heard back: the ${earSize || "default"} speech ear did not answer (${String((reply && (reply.reason || reply.error)) || "no reply").slice(0, 100)})`,
      );
  } else
    // Nothing to test yet (setup fetches an ear): a log line only, never a note or a problem.
    log(
      "NOTICE the English test line was not heard back: no speech ear is on disk yet (setup fetches one; FRIDAY has no ear to test until then)",
    );

  if (anyModelDir(fridayRoot, DENOISE_DIRS, exists)) {
    let denoise = null;
    try {
      denoise = lastJson(
        run(python, [script, "--selftest-denoise"], { env, timeout: 120000 })?.stdout,
      );
    } catch {
      denoise = null;
    }
    if (denoise && denoise.ran === true && denoise.lengthOk === true) {
      const rtf = Number(denoise.rtf);
      const speed = Number.isFinite(rtf)
        ? `${rtf} times the length of the sound`
        : "speed not measured";
      if (Number.isFinite(rtf) && rtf > 1)
        note(
          `noise suppression (${denoise.engine}) ran but slower than the sound it cleans (${speed})`,
        );
      else {
        log(
          `noise suppression self-test: ${denoise.engine} cleaned one noisy second, same length back, ${speed}`,
        );
        proven.push(`noise suppression ran (${denoise.engine}, ${speed})`);
      }
    } else
      note(
        `noise suppression did not run its self-test (${String((denoise && denoise.reason) || (denoise && denoise.ran === true ? "the clip came back a different length" : "no answer")).slice(0, 100)})`,
      );
  }

  if (anyModelDir(fridayRoot, ["silero-vad"], exists)) {
    let vad = null;
    try {
      vad = lastJson(
        run(python, [script, "--selftest-vad", "--audio", wav], { env, timeout: 120000 })?.stdout,
      );
    } catch {
      vad = null;
    }
    if (vad && vad.ran === true && vad.speechProbability > 0.5 && vad.silenceProbability < 0.3) {
      log(
        `Silero self-test: speech scored ${vad.speechProbability}, silence scored ${vad.silenceProbability}`,
      );
      proven.push("Silero told the spoken line from silence");
    } else
      note(
        vad && vad.ran === true
          ? `Silero scored the spoken line ${vad.speechProbability} and silence ${vad.silenceProbability}, which does not separate them well`
          : `Silero did not run its self-test (${String((vad && vad.reason) || "no answer").slice(0, 100)})`,
      );
  }
}

/**
 * The Hindi and Hinglish speak lines and the Hindi ear round trip. Every miss is a warning string (and a log line that
 * starts with "WARN"); nothing here throws and nothing here is a problem. Returns the warnings.
 */
function languageRows({ python, script, kernelDir, env, run, log, exists, dir, fridayRoot }) {
  const warnings = [];
  const warn = (text) => {
    warnings.push(text);
    log(`WARN ${text}`);
  };
  let hindiWav = "";
  for (const row of LANGUAGE_LINES) {
    const wav = path.join(dir, `${row.id}.wav`);
    let said = null;
    try {
      const spoken = run(
        python,
        [script, "--speak", "--text", row.text, "--lang", row.lang, "--out", wav],
        {
          env,
          timeout: 600000,
        },
      );
      said = lastJson(spoken?.stdout);
    } catch {
      said = null;
    }
    const size = fs.existsSync(wav) ? fs.statSync(wav).size : 0;
    if (said && said.ok && size > 1000) {
      log(`offline voice (Supertonic) spoke a ${row.label} test line (${size} bytes)`);
      if (row.id === "hindi") hindiWav = wav;
    } else {
      const why = (said && said.reason) || "no audio came out";
      warn(
        `the offline voice did not speak the ${row.label} test line (${String(why).slice(0, 120)})`,
      );
    }
  }
  const earDir = path.join(fridayRoot, "models", "hindi-ear");
  if (!HINDI_EAR_FILES.every((name) => exists(path.join(earDir, name)))) {
    log(
      "Hindi ear decode check skipped: the Hindi ear is not installed (FRIDAY uses faster-whisper for Hindi)",
    );
    return warnings;
  }
  if (!hindiWav) {
    log("Hindi ear decode check skipped: there was no Hindi test clip to read back");
    return warnings;
  }
  try {
    const heard = run(
      python,
      [path.join(kernelDir, "stt.py"), "--audio", hindiWav, "--language", "hi"],
      {
        env,
        timeout: 300000,
      },
    );
    const text = String(lastJson(heard?.stdout)?.text || "").trim();
    if (DEVANAGARI.test(text))
      log(
        `Hindi ear decoded the Hindi test line back to Devanagari text (${text.length} characters)`,
      );
    else warn("the Hindi ear did not return Devanagari text for the Hindi test clip");
  } catch {
    warn("the Hindi ear decode check could not run");
  }
  return warnings;
}

module.exports = {
  voiceSmoke,
  phaseLabel,
  captureLive,
  problemsIn,
  notesIn,
  plainRow,
  languageRowsOn,
  LANGUAGE_LINES,
  wordMatch,
  summaryLine,
  hearBackRows,
  englishEar,
  plannedVoiceIds,
};

if (require.main === module) {
  if (process.platform !== "win32" && process.env.FRIDAY_VOICE_SMOKE !== "1") {
    console.log("[FRIDAY] voice smoke test: skipped (the voice models are staged on Windows)");
    process.exitCode = 0;
  } else {
    let python = require("./explicit-python.cjs").explicitPython(process.env.FRIDAY_PYTHON);
    if (!python) {
      try {
        python = require("./python-runtime.cjs").resolveVenvPython() || "";
      } catch {
        python = "";
      }
    }
    if (!python) {
      console.error(
        "[FRIDAY] voice smoke test: no FRIDAY Python was found; run npm run setup:python",
      );
      process.exitCode = 1;
    } else {
      const root = require("./friday-root.cjs").workspaceRootOrDev().root;
      // Doctor runs this check as its own process: the GPU speech proof stored on this PC (a model that really ran on the
      // card within the last day) says whether GPU use was proven, so the summary never contradicts the proof row.
      let gpuProof = null;
      try {
        const proofs = require("./gpu-speech-proof.cjs");
        gpuProof = proofs.storedProofOutcome(proofs.readRecord(root));
      } catch {
        gpuProof = null;
      }
      const result = voiceSmoke({
        python,
        fridayRoot: root,
        gpuProof,
        run: captureLive,
        log: (line) => console.log(`[FRIDAY] ${line}`),
      });
      for (const note of result.notes) console.log(`[FRIDAY] voice note: ${note}`);
      for (const warning of result.warnings || []) console.log(`[FRIDAY] voice warn: ${warning}`);
      for (const problem of result.problems) console.error(`[FRIDAY] voice problem: ${problem}`);
      if (!result.ok) {
        console.error(
          "[FRIDAY] Fix it with: npm run setup:python (fetches the voice files), then npm run doctor",
        );
      }
      process.exitCode = result.ok ? 0 : 1;
    }
  }
}
