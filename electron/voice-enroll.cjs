/**
 * FRIDAY · the owner's voice enrollment (desktop side).
 *
 * Settings → Voice records short samples of the owner's own voice. They are kept as 16 kHz WAV files with a text
 * file of what was said, in `<FRIDAY folder>/preferences/voice-enrollment/samples` (the same recording + text layout
 * the speech model check reads). The kernel's wake worker turns them into a profile (kernel/voice_enroll.py):
 * a voiceprint and a personal "Friday" template. The profile is encrypted with the Windows safe store, kept beside
 * the samples, and handed to the worker when it starts, so it is never on disk in the clear.
 *
 * The profile knows three things: his voice (the neural check of kernel/voice_enroll.py, or the basic one while its
 * model file is missing), his "Friday", and how FRIDAY herself sounds, so her echo is never taken for him. A profile
 * from an older FRIDAY, or one built before the model file was here, is built again by itself from his recordings.
 *
 * Nothing here leaves the PC. A voice match never approves an action (src/lib/friday/voice-session.ts), and
 * "Forget my voice" removes the samples, the profile and the older voiceprint file. Nothing is stored before the
 * owner has agreed (the consent record, electron/voice-privacy.cjs): a sample and a voiceprint need it.
 */
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const paths = require("./friday-paths.cjs");
const secretBox = require("./secret-box.cjs");
const privacy = require("./voice-privacy.cjs");

const RATE = 16_000;
const MIN_MS = 400;
const MAX_MS = 15_000;
const MIN_RMS = 0.004; // about -48 dBFS: quieter than this is the room, not a voice
const CLIP_LEVEL = 0.985;
const MAX_CLIPPED = 0.01;
const ID_PATTERN = /^[a-z0-9][a-z0-9_-]{2,63}$/;
const KINDS = new Set(["wake", "speech"]);

const CONSENT_REFUSAL = Object.freeze({
  ok: false,
  reason: "consent-required",
  detail: "agree to store your voice on this PC first",
});

/** The worker generation the profile was last loaded into. A restarted worker has none. */
let loadedGeneration = -1;

/** The shape kernel/voice_enroll.py builds today (PROFILE_VERSION). An older one is built again. */
const PROFILE_VERSION = 2;
/** The speaker model file of the neural check, and the name a hand-placed one has (kernel/ear_scene.py). */
const SPEAKER_FILES = [
  ["speaker-wespeaker", "voxceleb_ECAPA512_LM.onnx"],
  ["voice", "wespeaker-ecapa.onnx"],
  ["wespeaker-ecapa.onnx"],
];

/** Tests replace the wake worker and the safe store; the app never does. */
let injected = {};
function useForTests(deps = {}) {
  injected = deps;
  secretBox.useForTests(deps.safeStorage || null);
  loadedGeneration = -1;
  upgradeTried = "";
  upgrading = null;
  ownClips.clear();
  ownSettled.clear();
}

function wake() {
  return injected.wake || require("./wake-engine.cjs");
}

function baseDir() {
  const folder = paths.file("preferences", "voice-enrollment");
  return folder;
}

function samplesDir() {
  return path.join(baseDir(), "samples");
}

const manifestFile = () => path.join(baseDir(), "manifest.json");
const profileFile = () => path.join(baseDir(), "profile.enc");

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}

function readManifest() {
  const raw = readJson(manifestFile(), { samples: [], changedAt: 0 });
  return {
    samples: Array.isArray(raw.samples)
      ? raw.samples.filter((row) => row && ID_PATTERN.test(row.id))
      : [],
    changedAt: Number(raw.changedAt) || 0,
  };
}

function writeManifest(manifest) {
  writeJson(manifestFile(), { samples: manifest.samples, changedAt: Date.now() });
}

/**
 * A 16 kHz mono PCM16 WAV and what it holds: length, loudness, clipping. Refuses anything else, so a sample on
 * disk is always one the kernel can use and the owner can play back.
 */
function inspectWav(bytes) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
  if (
    buf.length < 44 ||
    buf.toString("ascii", 0, 4) !== "RIFF" ||
    buf.toString("ascii", 8, 12) !== "WAVE"
  ) {
    return { ok: false, reason: "not-a-wav", detail: "the recording is not a WAV file" };
  }
  let offset = 12;
  let format = null;
  let data = null;
  while (offset + 8 <= buf.length) {
    const id = buf.toString("ascii", offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === "fmt " && body + 16 <= buf.length) {
      format = {
        tag: buf.readUInt16LE(body),
        channels: buf.readUInt16LE(body + 2),
        rate: buf.readUInt32LE(body + 4),
        bits: buf.readUInt16LE(body + 14),
      };
    } else if (id === "data") {
      data = buf.subarray(body, Math.min(buf.length, body + size));
      break;
    }
    offset = body + size + (size % 2);
  }
  if (!format || !data)
    return { ok: false, reason: "not-a-wav", detail: "the WAV header is incomplete" };
  if (format.tag !== 1 || format.channels !== 1 || format.rate !== RATE || format.bits !== 16) {
    return { ok: false, reason: "wrong-format", detail: "needs 16 kHz mono 16-bit PCM" };
  }
  const count = Math.floor(data.length / 2);
  const durationMs = Math.round((count / RATE) * 1000);
  if (durationMs < MIN_MS)
    return { ok: false, reason: "too-short", detail: "the recording is too short" };
  if (durationMs > MAX_MS)
    return { ok: false, reason: "too-long", detail: "the recording is too long" };
  let sum = 0;
  let peak = 0;
  let clipped = 0;
  for (let i = 0; i < count; i += 1) {
    const v = data.readInt16LE(i * 2) / 32768;
    const a = Math.abs(v);
    sum += v * v;
    if (a > peak) peak = a;
    if (a >= CLIP_LEVEL) clipped += 1;
  }
  const rms = Math.sqrt(sum / count);
  if (rms < MIN_RMS) {
    return {
      ok: false,
      reason: "too-quiet",
      detail: "too quiet: move closer to the microphone",
      rms,
      peak,
      durationMs,
    };
  }
  if (clipped / count > MAX_CLIPPED) {
    return {
      ok: false,
      reason: "clipped",
      detail: "too loud and distorted: speak a little softer",
      rms,
      peak,
      durationMs,
    };
  }
  return { ok: true, durationMs, rms: Number(rms.toFixed(5)), peak: Number(peak.toFixed(4)) };
}

function cleanText(value) {
  return String(value || "")
    .replace(/[\r\n]+/g, " ")
    .trim()
    .slice(0, 240);
}

function saveSample({ id, kind, promptId, text, language, wavBytes } = {}) {
  if (!ID_PATTERN.test(String(id || "")))
    return { ok: false, reason: "bad-id", detail: "bad sample id" };
  if (!KINDS.has(kind)) return { ok: false, reason: "bad-kind", detail: "kind is wake or speech" };
  if (!paths.root())
    return { ok: false, reason: "no-root", detail: "choose a FRIDAY folder first" };
  if (!privacy.hasConsent()) return CONSENT_REFUSAL;
  const verdict = inspectWav(wavBytes);
  if (!verdict.ok) return verdict;
  fs.mkdirSync(samplesDir(), { recursive: true });
  const file = path.join(samplesDir(), `${id}.wav`);
  fs.writeFileSync(file, Buffer.from(wavBytes));
  const said = cleanText(text);
  fs.writeFileSync(path.join(samplesDir(), `${id}.txt`), `${said}\n`, "utf8");
  const manifest = readManifest();
  const row = {
    id,
    kind,
    promptId: String(promptId || "").slice(0, 60),
    text: said,
    language: String(language || "").slice(0, 12),
    durationMs: verdict.durationMs,
    rms: verdict.rms,
    peak: verdict.peak,
    createdAt: Date.now(),
  };
  manifest.samples = [...manifest.samples.filter((item) => item.id !== id), row];
  writeManifest(manifest);
  return { ok: true, sample: row, counts: counts(manifest) };
}

function removeFiles(id) {
  for (const ext of ["wav", "txt"]) {
    try {
      fs.rmSync(path.join(samplesDir(), `${id}.${ext}`), { force: true });
    } catch {
      /* a file that stays is removed with the folder */
    }
  }
}

function deleteSample(id) {
  if (!ID_PATTERN.test(String(id || ""))) return { ok: false, reason: "bad-id" };
  const manifest = readManifest();
  manifest.samples = manifest.samples.filter((row) => row.id !== id);
  removeFiles(id);
  writeManifest(manifest);
  return { ok: true, counts: counts(manifest) };
}

function readSample(id) {
  if (!ID_PATTERN.test(String(id || ""))) return { ok: false, reason: "bad-id" };
  try {
    return { ok: true, bytes: fs.readFileSync(path.join(samplesDir(), `${id}.wav`)) };
  } catch {
    return { ok: false, reason: "missing" };
  }
}

function counts(manifest = readManifest()) {
  const byPrompt = {};
  let wakeTakes = 0;
  let speechClips = 0;
  let seconds = 0;
  for (const row of manifest.samples) {
    byPrompt[row.promptId] = (byPrompt[row.promptId] || 0) + 1;
    if (row.kind === "wake") wakeTakes += 1;
    else {
      speechClips += 1;
      seconds += (row.durationMs || 0) / 1000;
    }
  }
  return {
    total: manifest.samples.length,
    wakeTakes,
    speechClips,
    speechSeconds: Math.round(seconds),
    byPrompt,
  };
}

// ----------------------------------------------------------------------------- profile (encrypted at rest)
function readProfileFile() {
  const raw = readJson(profileFile(), null);
  return raw && typeof raw.enc === "string" ? raw : null;
}

async function decryptProfile() {
  const raw = readProfileFile();
  if (!raw || !(await secretBox.available())) return null;
  const opened = await secretBox.decryptText(raw.enc);
  if (!opened.ok) return null;
  try {
    return JSON.parse(opened.text);
  } catch {
    return null;
  }
}

/**
 * Counts "Forget my voice". Building takes minutes and runs by itself, so its answer can come after he deleted
 * everything: a profile from before the last forget is never written, and never handed to the worker.
 */
let forgets = 0;

/** Encrypt and save the profile. The old file stays if encryption or the write fails. False when he has forgotten it. */
async function saveProfile(profile, summary, since, builtAt = Date.now()) {
  const enc = await secretBox.encryptText(JSON.stringify(profile));
  if (since !== forgets) return false;
  writeJson(profileFile(), { v: PROFILE_VERSION, enc, builtAt, summary });
  ownSettled.clear();
  return true;
}

/** What the running worker added to the profile (a turn of his, or her own voice). Kept only while he still has one. */
async function keepGrown(result, since) {
  const file = readProfileFile();
  if (!file || !result?.profile || !result.summary?.built) return;
  try {
    await saveProfile(result.profile, result.summary, since, file.builtAt);
  } catch {
    /* the saved profile stays as it was; the worker knows it until it ends */
  }
}

/** Is the file of the neural check on this PC? */
function speakerModelThere() {
  const root = paths.root();
  return Boolean(
    root &&
    SPEAKER_FILES.some((parts) => {
      try {
        return fs.statSync(path.join(root, "models", ...parts)).size > 0;
      } catch {
        return false;
      }
    }),
  );
}

let upgrading = null;
let upgradeTried = "";

/**
 * What an older or weaker profile needs: "" nothing, "ready" it can be built again by itself, "record-again" his
 * recordings are gone, "model-missing" only the download is missing.
 */
function upgradeNeed(file = readProfileFile(), manifest = readManifest()) {
  if (!file) return "";
  const neural = file.summary?.speaker?.check === "neural";
  if (Number(file.summary?.version) >= PROFILE_VERSION && neural) return "";
  if (!speakerModelThere()) return "model-missing";
  return manifest.samples.length && privacy.hasConsent() ? "ready" : "record-again";
}

/** Build the profile again when that is all it needs: once for each saved profile, never while one is building. */
function upgradeProfile() {
  const file = readProfileFile();
  if (upgrading || upgradeNeed(file) !== "ready" || upgradeTried === String(file.builtAt))
    return upgrading;
  upgradeTried = String(file.builtAt);
  upgrading = build().finally(() => {
    upgrading = null;
    // Whatever came out rests until he records or builds: a model file that cannot be opened is not tried in a loop.
    upgradeTried = String(readProfileFile()?.builtAt);
  });
  return upgrading;
}

function status() {
  const manifest = readManifest();
  const file = readProfileFile();
  const built = Boolean(file);
  return {
    ok: true,
    folder: paths.root() ? samplesDir() : "",
    encryption: secretBox.availableNow(),
    counts: counts(manifest),
    samples: manifest.samples.map((row) => ({
      id: row.id,
      kind: row.kind,
      promptId: row.promptId,
      durationMs: row.durationMs,
      createdAt: row.createdAt,
    })),
    profile: {
      built,
      builtAt: file?.builtAt || 0,
      stale: built && manifest.changedAt > (file?.builtAt || 0),
      summary: file?.summary || null,
      /** Which check answers: "neural", "basic", or "" without a profile. */
      check: built ? file?.summary?.speaker?.check || "basic" : "",
      upgrade: upgrading ? "building" : upgradeNeed(file, manifest),
    },
    speakerModel: speakerModelThere(),
  };
}

/**
 * The status with a fresh answer from the OS about encryption. Auto mode asks it at its start and Settings on opening,
 * so this is also where an older profile is built again and the worker opens the current one: the first sentence is
 * then judged in time.
 */
async function statusFresh() {
  if (await secretBox.available()) {
    if (!upgradeProfile() && readProfileFile())
      void ensureLoaded().catch(() => {
        /* the first score tries again and says why */
      });
  }
  return status();
}

// ----------------------------------------------------------------------------- the worker
async function ensureLoaded() {
  const since = forgets;
  const { result, generation } = await wake().workerCall({ op: "enroll_summary" }, 30_000);
  if (generation === loadedGeneration && result?.summary?.built) return true;
  const profile = await decryptProfile();
  if (!profile || since !== forgets) return false;
  const loaded = await wake().workerCall({ op: "enroll_load", profile }, 30_000);
  loadedGeneration = loaded.generation;
  return Boolean(loaded.result?.ok);
}

/** He deleted his voice while it was being built: the worker, which holds what it just made, lets it go as well. */
async function forgottenMeanwhile() {
  await wake()
    .workerCall({ op: "enroll_clear" }, 10_000)
    .catch(() => undefined);
  return { ok: false, reason: "forgotten", error: "your voice was deleted meanwhile" };
}

async function build() {
  if (!paths.root()) return { ok: false, reason: "no-root", error: "choose a FRIDAY folder first" };
  if (!(await secretBox.available())) {
    return {
      ok: false,
      reason: "no-safe-store",
      error: "the Windows safe store is not available, so the voiceprint cannot be saved encrypted",
    };
  }
  if (!privacy.hasConsent()) return { ...CONSENT_REFUSAL, error: CONSENT_REFUSAL.detail };
  const manifest = readManifest();
  if (!manifest.samples.length)
    return { ok: false, reason: "no-samples", error: "record some samples first" };
  const samples = manifest.samples.map((row) => ({
    id: row.id,
    kind: row.kind,
    path: path.join(samplesDir(), `${row.id}.wav`),
  }));
  const since = forgets;
  let answer;
  try {
    answer = await wake().workerCall({ op: "enroll_build", samples, consent: true }, 180_000);
  } catch (error) {
    return { ok: false, reason: "worker", error: String((error && error.message) || error) };
  }
  const result = answer.result;
  if (!result?.ok || !result.profile) {
    return {
      ok: false,
      reason: result?.reason || "build-failed",
      error: result?.error || "the profile was not built",
    };
  }
  try {
    if (!(await saveProfile(result.profile, result.summary, since))) return forgottenMeanwhile();
  } catch {
    return { ok: false, reason: "save-failed", error: "the profile could not be saved encrypted" };
  }
  // The speaker-model centroid for the streaming ear's speaker tag: stored in the safe store, never returned.
  try {
    const voiceprint = require("./voiceprint.cjs");
    const saved = Array.isArray(result.ownerEmbedding)
      ? await voiceprint.save(result.ownerEmbedding)
      : { ok: false };
    if (!saved.ok || since !== forgets) voiceprint.clear();
  } catch {
    /* no centroid: the speaker stays unknown */
  }
  if (since !== forgets) return forgottenMeanwhile();
  loadedGeneration = answer.generation;
  return { ok: true, summary: result.summary, skipped: result.skipped || [] };
}

function tempAudio(mime) {
  const ext = /ogg/.test(mime || "") ? "ogg" : /wav/.test(mime || "") ? "wav" : "webm";
  const dir = path.join(paths.root() ? paths.ensureDir("cache") : os.tmpdir(), "voice-enroll-in");
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${crypto.randomBytes(8).toString("hex")}.${ext}`);
}

/**
 * Score one utterance against the saved profile: speaker similarity and the personal wake match. With no profile
 * it answers `enrolled: false` at once, without starting the worker. Never throws.
 */
async function score({ audioBytes, mime, learn } = {}) {
  if (!readProfileFile()) return { ok: true, enrolled: false, speaker: null, wake: null };
  const bytes =
    audioBytes && (audioBytes.length || audioBytes.byteLength) ? Buffer.from(audioBytes) : null;
  if (!bytes) return { ok: false, reason: "no-audio" };
  const file = tempAudio(mime);
  const since = forgets;
  try {
    fs.writeFileSync(file, bytes);
    if (!(await ensureLoaded())) return { ok: false, reason: "profile-unreadable" };
    const { result } = await wake().workerCall(
      { op: "enroll_score", audio: file, ...(learn === true ? { learn: true } : {}) },
      30_000,
    );
    if (!result?.ok) return { ok: false, reason: result?.reason || "score-failed" };
    if (result.profile) await keepGrown(result, since);
    return {
      ok: true,
      enrolled: Boolean(result.speaker?.enrolled),
      engine: result.engine,
      evidence: result.evidence,
      speaker: result.speaker,
      wake: result.wake,
    };
  } catch (error) {
    return { ok: false, reason: "worker", error: String((error && error.message) || error) };
  } finally {
    try {
      fs.rmSync(file, { force: true });
    } catch {
      /* a temporary clip that stays is cleared with the cache */
    }
  }
}

// ----------------------------------------------------------------------------- FRIDAY's own voice
const OWN_CLIPS = 3;
const OWN_MIN_S = 1.5;
const OWN_MAX_S = 5;
/** voice name -> clips she just spoke with it, until there are enough to teach the profile. */
const ownClips = new Map();
/** Voices that need no more asking, so a spoken line does not read the profile file. Emptied when the profile changes. */
const ownSettled = new Set();

/** The saved profile already knows this voice as hers, or there is nothing to teach (no profile, or the basic check). */
function knowsOwnVoice(voice) {
  if (ownSettled.has(voice)) return true;
  const speaker = readProfileFile()?.summary?.speaker;
  const settled = speaker?.check !== "neural" || (speaker.knowsHerself || []).includes(voice);
  if (settled) ownSettled.add(voice);
  return settled;
}

function wavOf(pcm, rate) {
  const head = Buffer.alloc(44);
  head.write("RIFF", 0, "ascii");
  head.writeUInt32LE(36 + pcm.length, 4);
  head.write("WAVEfmt ", 8, "ascii");
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36, "ascii");
  head.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([head, pcm]);
}

/**
 * A line FRIDAY just spoke on this PC (16-bit mono samples and their rate). Three of them teach the profile how she
 * sounds with that voice, so her echo in the microphone is "herself" and never the owner. Costs nothing without a
 * profile or once the voice is known; the audio is held in memory and in one short-lived cache file, never kept.
 */
function noteOwnVoice({ pcm, sampleRate, voice } = {}) {
  const rate = Number(sampleRate);
  const name = String(voice || "").slice(0, 60);
  if (!name || !Buffer.isBuffer(pcm) || !(rate >= 8000 && rate <= 48_000)) return null;
  if (pcm.length < rate * 2 * OWN_MIN_S || knowsOwnVoice(name)) return null;
  const clips = ownClips.get(name) || [];
  if (clips.length >= OWN_CLIPS) return null; // being taught, or refused once in this run
  clips.push(wavOf(Buffer.from(pcm.subarray(0, Math.floor(rate * OWN_MAX_S) * 2)), rate));
  ownClips.set(name, clips);
  if (clips.length < OWN_CLIPS) return null;
  return teachOwnVoice(name, clips).catch(() => false);
}

async function teachOwnVoice(voice, clips) {
  const since = forgets;
  const files = clips.map((clip) => {
    const file = tempAudio("audio/wav");
    fs.writeFileSync(file, clip);
    return file;
  });
  try {
    if (!(await ensureLoaded())) return false;
    const { result } = await wake().workerCall({ op: "enroll_self", voice, audio: files }, 30_000);
    if (!result?.ok) return false;
    await keepGrown(result, since);
    return true;
  } finally {
    clips.fill(null);
    for (const file of files) fs.rmSync(file, { force: true });
  }
}

function clearRecordings() {
  try {
    fs.rmSync(samplesDir(), { recursive: true, force: true });
  } catch {
    /* reported by the status that follows */
  }
  const manifest = { samples: [] };
  writeManifest(manifest);
  return { ok: true, counts: counts(manifest) };
}

/** Everything: the recordings, the profile, the older voiceprint file, and the worker's copy. */
async function forget() {
  forgets += 1;
  try {
    fs.rmSync(baseDir(), { recursive: true, force: true });
  } catch {
    /* the status that follows says what is left */
  }
  try {
    require("./voiceprint.cjs").clear();
  } catch {
    /* no older voiceprint */
  }
  loadedGeneration = -1;
  ownClips.clear();
  ownSettled.clear();
  try {
    await wake().workerCall({ op: "enroll_clear" }, 10_000);
  } catch {
    /* no worker running: nothing is held in memory */
  }
  const left = fs.existsSync(baseDir()) || require("./voiceprint.cjs").status().enrolled;
  return { ...status(), ok: !left };
}

module.exports = {
  statusFresh,
  MIN_MS,
  MAX_MS,
  inspectWav,
  saveSample,
  deleteSample,
  readSample,
  clearRecordings,
  forget,
  build,
  score,
  status,
  counts,
  samplesDir,
  ensureLoaded,
  speakerModelThere,
  upgradeNeed,
  upgradeProfile,
  noteOwnVoice,
  useForTests,
};
