/**
 * FRIDAY · the owner's voice privacy (desktop side).
 *
 * No raw audio is kept by default. Six things hold voice data on this PC, and this file is the one place that
 * knows them all:
 *   1. the enrolment samples, the encrypted voiceprint and the older voiceprint file (electron/voice-enroll.cjs);
 *   2. the utterance WAVs the speech worker keeps only when the owner turns the retention setting on
 *      (`<FRIDAY folder>/debug/reports/utterances`, written by kernel/stt.py);
 *   3. the consent record: the time the owner agreed that FRIDAY may store a voice sample. It holds that time and a
 *      notice number, nothing else (no name, no address, no device id).
 *
 *   4. the audio caches the speech paths leave in the cache folder: the spoken replies (`cache/tts`), raw clips a
 *      crash left behind (`cache/stt-in`, `cache/voice-enroll-in`, `cache/voice-upload-…`), wake-word temp clips (`cache/wake-in`, and the temp folder when no
 *      folder was chosen) and the system-voice clips in the temp folder (`friday-sapi`). Only FRIDAY's own
 *      folders and, in the shared temp folder, only files FRIDAY names that way are touched.
 *
 *   5. the own-voice clone consent and the clone records (`models/voice-tuned/vc-*`): a clone of the owner's OWN voice,
 *      made on this PC only. It needs its own consent record that names the owner and says no other person's voice is
 *      used. A clone is a label and a folder, deleted on request; it never leaves the PC and a speaker match never
 *      approves an action (the gate itself is `clone_plan` in kernel/voice_enroll.py).
 *
 *   6. the hearing log (`debug/reports/voice-hearing.jsonl`) and the library voices made from the owner's own voice.
 *
 * Saving an enrolment sample or building a voiceprint needs the consent record. "Delete my voice data" removes all
 * of them and says what it removed and what is left. Nothing here leaves the PC.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const paths = require("./friday-paths.cjs");

/** Bumped when the wording the owner agrees to changes, so an old record is not mistaken for a new agreement. */
const NOTICE_VERSION = 1;
const DAY_MS = 86_400_000;
const MIN_DAYS = 1;
const MAX_DAYS = 90;
const DEFAULT_DAYS = 7;

/** Tests replace the enrolment module and the clock; the app never does. */
let injected = {};
function useForTests(deps = {}) {
  injected = deps;
}

const now = () => (injected.now ? injected.now() : Date.now());
const enroll = () => injected.enroll || require("./voice-enroll.cjs");
const tmpRoot = () => (injected.tmpdir ? injected.tmpdir() : require("node:os").tmpdir());
const voiceprint = () => injected.voiceprint || require("./voiceprint.cjs");

function privacyDir() {
  return paths.file("preferences", "voice-privacy");
}

const consentFile = () => path.join(privacyDir(), "consent.json");
const cloneConsentFile = () => path.join(privacyDir(), "clone-consent.json");
const retentionFile = () => path.join(privacyDir(), "retention.json");

/** Where the speech worker keeps utterance WAVs (kernel/stt.py `_record_hearing`), under the same data root. */
function wavsDir() {
  return path.join(paths.root() || "", "debug", "reports", "utterances");
}

/** What the ear measured and heard, one line per utterance (kernel/stt.py `_record_hearing`). */
const hearingLog = () => path.join(paths.root() || "", "debug", "reports", "voice-hearing.jsonl");

/** The folders of library voices made from the owner's own voice (`voices/library/<id>/voice.json`, consent source "own"). */
function ownLibraryVoices() {
  const base = path.join(paths.root() || "", "voices", "library");
  let names = [];
  try {
    names = paths.root() ? fs.readdirSync(base) : [];
  } catch {
    return [];
  }
  return names
    .map((name) => path.join(base, name))
    .filter((folder) => {
      const row = readJson(path.join(folder, "voice.json"));
      return row?.consent?.source === "own" || row?.origin === "own";
    });
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}

function cleanDays(value) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return DEFAULT_DAYS;
  return Math.min(MAX_DAYS, Math.max(MIN_DAYS, n));
}

// ----------------------------------------------------------------------------- consent
/** The consent on record, or null. A record from an older notice does not count. */
function readConsent() {
  if (!paths.root()) return null;
  const raw = readJson(consentFile());
  if (!raw || raw.notice !== NOTICE_VERSION || !Number.isFinite(raw.givenAt) || raw.givenAt <= 0)
    return null;
  return { givenAt: raw.givenAt, notice: raw.notice };
}

function hasConsent() {
  return readConsent() !== null;
}

/** Record the owner's agreement. Only the time and the notice number are written. */
function grantConsent() {
  if (!paths.root())
    return { ok: false, reason: "no-root", detail: "choose a FRIDAY folder first" };
  const existing = readConsent();
  if (existing) return { ok: true, consent: existing };
  const record = { v: 1, notice: NOTICE_VERSION, givenAt: now() };
  writeJson(consentFile(), record);
  return { ok: true, consent: { givenAt: record.givenAt, notice: record.notice } };
}

// ----------------------------------------------------------------------------- own-voice clone consent
const CLONE_SCOPE = "own-voice-tts";
const CLONE_ID = /^vc-[a-z0-9-]{1,40}-[0-9a-f]{8}$/;
const CLONE_LABEL = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/;

/** A display name only: letters, spaces, dot, dash, apostrophe. No address, number or account in it. */
function cleanOwnerName(value) {
  const text = typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
  if (!text || text.length > 60) return "";
  return /^[\p{L}][\p{L} .'-]*$/u.test(text) ? text : "";
}

function readCloneConsent() {
  if (!paths.root()) return null;
  const raw = readJson(cloneConsentFile());
  const name = raw ? cleanOwnerName(raw.ownerName) : "";
  if (!raw || raw.scope !== CLONE_SCOPE || raw.notice !== NOTICE_VERSION || !name) return null;
  if (!Number.isFinite(raw.givenAt) || raw.givenAt <= 0) return null;
  return {
    speaker: "owner",
    ownerName: name,
    scope: CLONE_SCOPE,
    thirdPartyVoice: false,
    notice: raw.notice,
    givenAt: raw.givenAt,
  };
}

/** The owner agrees, by name, that FRIDAY may make a clone of the owner's own voice on this PC. Needs the storage consent. */
function grantCloneConsent(input = {}) {
  if (!paths.root())
    return { ok: false, reason: "no-root", detail: "choose a FRIDAY folder first" };
  if (!hasConsent())
    return { ok: false, reason: "consent-required", detail: "agree to voice storage first" };
  const name = cleanOwnerName(input.ownerName);
  if (!name || input.ownVoiceOnly !== true)
    return {
      ok: false,
      reason: "consent-required",
      detail: "the owner's name and the own-voice-only statement are needed",
    };
  const record = {
    v: 1,
    scope: CLONE_SCOPE,
    notice: NOTICE_VERSION,
    ownerName: name,
    givenAt: now(),
  };
  writeJson(cloneConsentFile(), record);
  return { ok: true, consent: readCloneConsent() };
}

/** Withdraw the clone consent and delete every clone made under it. */
function revokeCloneConsent() {
  const removed = listClones().filter((row) => deleteClone(row.id)).length;
  try {
    fs.rmSync(cloneConsentFile(), { force: true });
  } catch {
    /* the status check names a record that stayed */
  }
  return { ok: !fs.existsSync(cloneConsentFile()), removed };
}

const clonesDir = () => path.join(paths.root() || "", "models", "voice-tuned");

/** The clones on this PC: a folder named `vc-...` that holds a clone record. Audio is never read. */
function listClones() {
  if (!paths.root()) return [];
  let names = [];
  try {
    names = fs.readdirSync(clonesDir());
  } catch {
    return [];
  }
  const rows = [];
  for (const name of names) {
    if (!CLONE_ID.test(name)) continue;
    const record = readJson(path.join(clonesDir(), name, "clone.json"));
    if (record && record.kind === "own-voice-clone")
      rows.push({ id: name, label: String(record.label || "") });
  }
  return rows;
}

/** Delete one clone on request. Only a named clone folder that holds its record goes. */
function deleteClone(id) {
  if (!paths.root() || typeof id !== "string" || !CLONE_ID.test(id)) return false;
  const folder = path.join(clonesDir(), id);
  if (!isFile(path.join(folder, "clone.json"))) return false;
  fs.rmSync(folder, { recursive: true, force: true });
  return !fs.existsSync(folder);
}

/**
 * Build the request the kernel gate (`clone_plan`) judges: the clone consent, the owner's own enrolment recordings as
 * the reference, and the label. Without both consents nothing is built. No audio is read and no network is opened.
 */
function prepareClone(input = {}) {
  if (!paths.root())
    return { ok: false, reason: "no-root", detail: "choose a FRIDAY folder first" };
  const consent = readCloneConsent();
  if (!consent || !hasConsent())
    return {
      ok: false,
      reason: "consent-required",
      detail: "the owner has not agreed to an own-voice clone",
    };
  const label = typeof input.label === "string" ? input.label.trim() : "";
  if (!CLONE_LABEL.test(label))
    return { ok: false, reason: "label", detail: "a clone needs a short label" };
  const folder = path.join(paths.file("preferences", "voice-enrollment"), "samples");
  let files = [];
  try {
    files = fs
      .readdirSync(folder)
      .filter((name) => /\.wav$/i.test(name))
      .sort()
      .map((name) => path.join(folder, name));
  } catch {
    files = [];
  }
  if (!files.length)
    return {
      ok: false,
      reason: "no-reference",
      detail: "record the owner's own enrolment samples first",
    };
  return {
    ok: true,
    request: {
      root: paths.root(),
      consent,
      speaker: "owner",
      reference: { speaker: "owner", files },
      label,
    },
  };
}

// ----------------------------------------------------------------------------- kept utterance WAVs
function listWavs() {
  const dir = wavsDir();
  try {
    return fs
      .readdirSync(dir)
      .filter((name) => /\.wav$/i.test(name))
      .map((name) => {
        const file = path.join(dir, name);
        const stat = fs.statSync(file);
        return { file, bytes: stat.size, modifiedAt: stat.mtimeMs };
      });
  } catch {
    return [];
  }
}

function wavSummary() {
  const rows = listWavs();
  return {
    folder: paths.root() ? wavsDir() : "",
    count: rows.length,
    bytes: rows.reduce((sum, row) => sum + row.bytes, 0),
  };
}

/** The retention the renderer last told us about (it is copied here so the app can clean up at start). */
function readRetention() {
  const raw = (paths.root() && readJson(retentionFile())) || {};
  return { keep: raw.keep === true, days: cleanDays(raw.days) };
}

/**
 * Remove kept WAVs older than the retention, or all of them when retention is off. Never touches a file that is
 * not a `.wav` inside the utterances folder.
 */
function pruneWavs({ keep, days } = readRetention()) {
  const limit = keep === true ? now() - cleanDays(days) * DAY_MS : Infinity;
  let removed = 0;
  for (const row of listWavs()) {
    if (row.modifiedAt >= limit) continue;
    try {
      fs.rmSync(row.file, { force: true });
      removed += 1;
    } catch {
      /* a clip that stays is reported by the next status */
    }
  }
  return { ok: true, removed, ...wavSummary() };
}

/** Remember the owner's retention choice and apply it at once. Off removes every kept clip. */
function setRetention({ keep, days } = {}) {
  if (!paths.root())
    return { ok: false, reason: "no-root", detail: "choose a FRIDAY folder first" };
  const next = { keep: keep === true, days: cleanDays(days) };
  writeJson(retentionFile(), { v: 1, ...next });
  return { ...pruneWavs(next), retention: next };
}

// ----------------------------------------------------------------------------- audio caches
/** Files FRIDAY writes into the shared temp folder: a random hex name, an audio extension (wake-engine.cjs). */
const TEMP_CLIP = /^[0-9a-f]{16}\.(?:webm|ogg|wav)$/;
/** The same for the bootstrap cache used before a folder is chosen: a raw clip, or a cloud reply named by its sha1. */
const BOOT_CLIP = /^(?:[0-9a-f]{16}\.(?:webm|ogg|wav)|[0-9a-f]{40}\.mp3)$/;
/** What "delete voice data" removes from the spoken-reply cache: the names above plus a local reply (sha1 wav). */
const REPLY_CLIP = /^(?:[0-9a-f]{16}\.(?:webm|ogg|wav)|[0-9a-f]{40}\.(?:mp3|wav))$/;

/** A recording he handed over to make a voice, left behind when FRIDAY ended in that moment (own-voices.cjs). */
const UPLOAD_FOLDER = /^voice-upload-[A-Za-z0-9]{6}$/;
const UPLOAD_CLIP = /^recording\.[a-z0-9]{3,4}$/;

/** Every audio cache location with the group it is counted under. A `names` filter limits a shared folder.
 * The left-over uploads are found by a folder walk; a caller that only wants the replies leaves it out. */
function cacheTargets({ uploads = true } = {}) {
  const targets = [];
  const cache = paths.dir("cache");
  if (paths.root()) {
    const base = paths.root();
    targets.push(
      { group: "replies", dir: path.join(cache, "tts"), base, own: true },
      { group: "rawClips", dir: path.join(cache, "stt-in"), base, own: true },
      { group: "wakeClips", dir: path.join(cache, "wake-in"), base, own: true },
      { group: "rawClips", dir: path.join(cache, "voice-enroll-in"), base, own: true },
      ...(uploads ? uploadFolders(cache) : []).map((dir) => ({
        group: "rawClips",
        dir,
        base,
        own: false,
        names: UPLOAD_CLIP,
      })),
    );
  } else {
    // No folder chosen: the speech paths write into the bootstrap cache, so their clips live there.
    const base = path.dirname(cache);
    targets.push(
      { group: "replies", dir: path.join(cache, "tts"), base, own: false, names: BOOT_CLIP },
      { group: "rawClips", dir: path.join(cache, "stt-in"), base, own: false, names: BOOT_CLIP },
    );
  }
  const tmp = tmpRoot();
  targets.push(
    { group: "wakeClips", dir: path.join(tmp, "wake-in"), base: tmp, own: false },
    { group: "systemClips", dir: path.join(tmp, "friday-sapi"), base: tmp, own: true },
  );
  return targets;
}

function uploadFolders(cache) {
  try {
    return fs
      .readdirSync(cache, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && UPLOAD_FOLDER.test(entry.name))
      .map((entry) => path.join(cache, entry.name));
  } catch {
    return [];
  }
}

function cacheFiles(target) {
  try {
    return fs
      .readdirSync(target.dir, { withFileTypes: true })
      .filter(
        (entry) => entry.isFile() && (target.own || (target.names || TEMP_CLIP).test(entry.name)),
      )
      .map((entry) => path.join(target.dir, entry.name));
  } catch {
    return [];
  }
}

function cacheSummary() {
  let count = 0;
  let bytes = 0;
  for (const target of cacheTargets()) {
    for (const file of cacheFiles(target)) {
      count += 1;
      try {
        bytes += fs.statSync(file).size;
      } catch {
        /* a file that vanished is not counted */
      }
    }
  }
  return { count, bytes };
}

/** Remove the spoken-reply, raw-clip, wake and system-voice audio. Returns how many files went, per group. */
function clearCaches() {
  resetTtsCacheIndex();
  const cleared = { replies: 0, rawClips: 0, wakeClips: 0, systemClips: 0 };
  for (const target of cacheTargets()) {
    for (const file of cacheFiles(target)) {
      try {
        fs.rmSync(file, { force: true });
        cleared[target.group] += 1;
      } catch {
        /* named by the check that follows */
      }
    }
  }
  return cleared;
}

/** A folder that is a real folder (not a link) and whose real path stays inside its base (the root or the temp folder). */
function insideBase(target) {
  try {
    if (!fs.lstatSync(target.dir).isDirectory()) return false;
    const rel = path.relative(fs.realpathSync(target.base), fs.realpathSync(target.dir));
    return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
  } catch {
    return false;
  }
}

// ----------------------------------------------------------------------------- spoken-reply cache bound
/** The most the spoken-reply cache (`cache/tts`) may hold: total bytes and file count. Oldest files go first. */
const TTS_CACHE_MAX_BYTES = 200 * 1024 * 1024;
const TTS_CACHE_MAX_FILES = 2000;
/** What FRIDAY writes there: a random clip (16 hex), a cloud reply (sha1 mp3) or a local reply (sha1 wav). */
const TTS_CACHE_NAME = /^(?:[0-9a-f]{16}\.(?:webm|ogg|wav|mp3)|[0-9a-f]{40}\.(?:mp3|wav))$/;

/**
 * Keep the spoken-reply cache inside its limits: the oldest FRIDAY-named regular files go first until both the size
 * and the count fit. A link, a stranger's file and a folder that links out of the FRIDAY folder are never touched.
 * `keep` lists paths that stay whatever the limits say (the file just written). Called at the first speech and after
 * each write; safe to call twice.
 * @param {{ maxBytes?: number, maxFiles?: number, keep?: string[] }} [options]
 * @returns {{ removed: number, freed: number, kept: number, keptBytes: number }}
 */
function boundTtsCache({
  maxBytes = TTS_CACHE_MAX_BYTES,
  maxFiles = TTS_CACHE_MAX_FILES,
  keep = [],
} = {}) {
  const none = { removed: 0, freed: 0, kept: 0, keptBytes: 0 };
  resetTtsCacheIndex();
  const target = cacheTargets({ uploads: false }).find((entry) => entry.group === "replies");
  if (!target || !insideBase(target)) return none;
  const protectedNames = new Set(keep.map((file) => path.basename(String(file))));
  let entries = [];
  try {
    entries = fs.readdirSync(target.dir, { withFileTypes: true });
  } catch {
    return none;
  }
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile() || !TTS_CACHE_NAME.test(entry.name)) continue;
    const file = path.join(target.dir, entry.name);
    try {
      const stat = fs.lstatSync(file);
      if (stat.isFile()) files.push({ file, name: entry.name, size: stat.size, at: stat.mtimeMs });
    } catch {
      /* a file that vanished is not counted */
    }
  }
  files.sort((a, b) => a.at - b.at || (a.name < b.name ? -1 : 1));
  let count = files.length;
  let bytes = files.reduce((sum, item) => sum + item.size, 0);
  let removed = 0;
  let freed = 0;
  for (const item of files) {
    if (count <= maxFiles && bytes <= maxBytes) break;
    if (protectedNames.has(item.name)) continue;
    if (removeClip(item.file) < 0) continue;
    count -= 1;
    bytes -= item.size;
    removed += 1;
    freed += item.size;
  }
  return { removed, freed, kept: count, keptBytes: bytes };
}

// ----------------------------------------------------------------------------- the bound on the speaking path
// Every new spoken line used to walk the whole folder (a directory read and one lstat per file, up to 2000) on the
// thread that owns the window; on Windows each lstat passes the antivirus filter, so the HUD stuttered while FRIDAY
// spoke. The speaking path keeps an index instead: built once, off the thread, then kept by each write and removal.
// The owner's own actions (delete voice data, the sync bound above) drop it, so it is rebuilt from the disk.

/** { key, dir, files: Map<name, { size, at }>, bytes } once built, else null. */
let ttsIndex = null;
let ttsChain = Promise.resolve();

function resetTtsCacheIndex() {
  ttsIndex = null;
}

/** insideBase without blocking the thread. */
async function insideBaseAsync(target) {
  try {
    if (!(await fs.promises.lstat(target.dir)).isDirectory()) return false;
    const [base, dir] = await Promise.all([
      fs.promises.realpath(target.base),
      fs.promises.realpath(target.dir),
    ]);
    const rel = path.relative(base, dir);
    return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
  } catch {
    return false;
  }
}

/** Runs `work` over `items`, at most `limit` at a time. */
async function eachLimited(items, limit, work) {
  let next = 0;
  const lane = async () => {
    while (next < items.length) {
      const item = items[next];
      next += 1;
      await work(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
}

async function lstatRegular(file) {
  try {
    const stat = await fs.promises.lstat(file);
    return stat.isFile() ? stat : null;
  } catch {
    return null;
  }
}

async function buildTtsIndex(key) {
  const target = cacheTargets({ uploads: false }).find((entry) => entry.group === "replies");
  if (!target || !(await insideBaseAsync(target))) return null;
  let entries;
  try {
    entries = await fs.promises.readdir(target.dir, { withFileTypes: true });
  } catch {
    return null;
  }
  const index = { key, dir: target.dir, files: new Map(), bytes: 0 };
  const names = entries
    .filter((entry) => entry.isFile() && TTS_CACHE_NAME.test(entry.name))
    .map((entry) => entry.name);
  await eachLimited(names, 16, async (name) => {
    const stat = await lstatRegular(path.join(target.dir, name));
    if (!stat) return;
    index.files.set(name, { size: stat.size, at: stat.mtimeMs });
    index.bytes += stat.size;
  });
  return index;
}

/** Puts a file just written into the index (or takes it out when it is gone). */
async function noteTtsFile(index, file) {
  const name = path.basename(String(file || ""));
  if (!TTS_CACHE_NAME.test(name) || path.dirname(String(file)) !== index.dir) return;
  const before = index.files.get(name);
  if (before) index.bytes -= before.size;
  index.files.delete(name);
  const stat = await lstatRegular(file);
  if (!stat) return;
  index.files.set(name, { size: stat.size, at: stat.mtimeMs });
  index.bytes += stat.size;
}

async function boundOnce({
  maxBytes = TTS_CACHE_MAX_BYTES,
  maxFiles = TTS_CACHE_MAX_FILES,
  keep = [],
  added = [],
} = {}) {
  const none = { removed: 0, freed: 0, kept: 0, keptBytes: 0 };
  const key = `${paths.root() || ""}`;
  if (!ttsIndex || ttsIndex.key !== key) {
    ttsIndex = await buildTtsIndex(key);
    if (!ttsIndex) return none;
  } else {
    for (const file of added) await noteTtsFile(ttsIndex, file);
  }
  const index = ttsIndex;
  let count = index.files.size;
  let bytes = index.bytes;
  let removed = 0;
  let freed = 0;
  if (count > maxFiles || bytes > maxBytes) {
    const protectedNames = new Set(keep.map((file) => path.basename(String(file))));
    const ordered = [...index.files.entries()].sort(
      (a, b) => a[1].at - b[1].at || (a[0] < b[0] ? -1 : 1),
    );
    for (const [name, item] of ordered) {
      if (count <= maxFiles && bytes <= maxBytes) break;
      if (protectedNames.has(name)) continue;
      const file = path.join(index.dir, name);
      // Looked at again just before it goes: a link put there since the index was built is never removed.
      const stat = await lstatRegular(file);
      if (stat) {
        try {
          await fs.promises.rm(file, { force: true });
        } catch {
          continue;
        }
        removed += 1;
        freed += stat.size;
      }
      index.files.delete(name);
      index.bytes -= item.size;
      count -= 1;
      bytes -= item.size;
    }
  }
  return { removed, freed, kept: count, keptBytes: bytes };
}

/**
 * boundTtsCache for the speaking path: the same limits, names and link rules, with no synchronous file call. `added`
 * lists files just written (they join the index); `keep` the ones that stay whatever the limits say. Calls run one
 * after another, and a failure is an empty answer, never a throw.
 */
function boundTtsCacheAsync(options = {}) {
  const run = ttsChain.then(() => boundOnce(options));
  ttsChain = run.catch(() => {});
  return run.catch(() => ({ removed: 0, freed: 0, kept: 0, keptBytes: 0 }));
}

/** Remove one FRIDAY-named regular file (never a link). Returns its size, or -1 when it stayed. */
function removeClip(file) {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile()) return -1;
    fs.rmSync(file, { force: true });
    return stat.size;
  } catch {
    return -1;
  }
}

/**
 * The first half of "Delete voice data": the voiceprint and every audio cache the speech paths leave behind. Strict: only a
 * file named the way FRIDAY names it (16 hex and an audio extension, or 40 hex and mp3, or 40 hex and wav in the reply cache) goes, a link is never followed
 * or removed, and a cache folder that links out of its root is skipped. Safe to call twice.
 * Answers how many files went (the voiceprint counts as one), their size, and how many stayed.
 */
function clearVoiceData() {
  resetTtsCacheIndex();
  let removed = 0;
  let bytes = 0;
  let failed = 0;
  const print = voiceprint();
  try {
    if (print.status().enrolled) {
      // Every place it was ever kept in, not only the one of today.
      bytes += print.clear().bytes || 0;
      removed += 1;
    }
  } catch {
    failed += 1;
  }
  for (const target of cacheTargets()) {
    if (!insideBase(target)) continue;
    let names = [];
    try {
      names = fs.readdirSync(target.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    // Local replies (40 hex and wav) are written only into the spoken-reply cache, so only that group matches them.
    const named = target.names || (target.group === "replies" ? REPLY_CLIP : BOOT_CLIP);
    for (const entry of names) {
      if (!entry.isFile() || !named.test(entry.name)) continue;
      const size = removeClip(path.join(target.dir, entry.name));
      if (size < 0) failed += 1;
      else {
        removed += 1;
        bytes += size;
      }
    }
  }
  let enrolled = false;
  try {
    enrolled = print.status().enrolled === true;
  } catch {
    /* an unreadable store is reported through `failed` above */
  }
  return { ok: failed === 0 && !enrolled, removed, bytes, failed, enrolled };
}

/**
 * The "Delete voice data" button: everything `deleteAll` knows (his recordings, the voiceprint, kept clips, the hearing
 * log, voices made from his own voice, the consent) plus the caches above, counted together. The button once removed
 * only the last of these while its dialog promised the recordings; now the two buttons delete the same things.
 */
async function deleteVoiceData() {
  const quick = clearVoiceData();
  if (!paths.root()) return quick;
  const all = await deleteAll();
  const gone = all.removed || {};
  return {
    ...quick,
    ok: quick.ok && all.ok,
    removed:
      quick.removed +
      (gone.samples || 0) +
      (gone.wavs || 0) +
      (gone.ownVoices || 0) +
      (gone.profile ? 1 : 0),
    failed: quick.failed + all.left.length,
    enrolled: Boolean(all.status?.enrolment.profile),
    left: all.left,
  };
}

function isFile(file) {
  try {
    return fs.lstatSync(file).isFile();
  } catch {
    return false;
  }
}

// ----------------------------------------------------------------------------- status and delete
function status() {
  const consent = readConsent();
  let enrolment = { samples: 0, profile: false };
  try {
    const row = enroll().status();
    enrolment = { samples: row.counts.total, profile: row.profile.built };
  } catch {
    /* the enrolment module is not loaded: nothing is held through it */
  }
  return {
    ok: true,
    consent: { given: consent !== null, givenAt: consent ? consent.givenAt : 0 },
    enrolment,
    wavs: wavSummary(),
    caches: cacheSummary(),
    retention: readRetention(),
    clone: {
      consent: readCloneConsent() !== null,
      ownerName: (readCloneConsent() || {}).ownerName || "",
      clones: listClones(),
    },
    limits: { minDays: MIN_DAYS, maxDays: MAX_DAYS, defaultDays: DEFAULT_DAYS },
  };
}

/** What `deleteAll` finds still on disk, so a failure is named and never hidden. */
function leftovers() {
  const left = [];
  if (!paths.root()) return left;
  const enrolment = paths.file("preferences", "voice-enrollment");
  if (fs.existsSync(enrolment)) left.push("voice enrolment");
  if (listWavs().length) left.push("kept utterance clips");
  if (cacheSummary().count) left.push("spoken-reply and clip caches");
  if (fs.existsSync(consentFile())) left.push("consent record");
  if (fs.existsSync(cloneConsentFile())) left.push("clone consent record");
  if (listClones().length) left.push("own-voice clones");
  if (fs.existsSync(hearingLog())) left.push("hearing log");
  if (ownLibraryVoices().length) left.push("voices made from your own voice");
  return left;
}

/**
 * Delete every piece of voice data FRIDAY holds: enrolment samples and voiceprint, kept utterance WAVs, the audio caches
 * and the consent record. The answer says how much went and whether anything is left.
 */
async function deleteAll() {
  if (!paths.root()) {
    // Wake clips and clips of an unchosen folder sit in temp folders: they go even though nothing else can be reached.
    return {
      ok: false,
      reason: "no-root",
      detail: "choose a FRIDAY folder first",
      cleared: clearCaches(),
      left: [],
    };
  }
  const before = status();
  try {
    await enroll().forget();
  } catch {
    /* the check below names anything that stayed */
  }
  try {
    // Only the utterances folder is ours; the reports folder beside it stays.
    fs.rmSync(wavsDir(), { recursive: true, force: true });
  } catch {
    /* named by the check below */
  }
  const cleared = clearCaches();
  const clones = revokeCloneConsent();
  const ownVoices = ownLibraryVoices();
  for (const target of [hearingLog(), ...ownVoices]) {
    try {
      fs.rmSync(target, { recursive: true, force: true });
    } catch {
      /* named by the check below */
    }
  }
  try {
    fs.rmSync(consentFile(), { force: true });
  } catch {
    /* named by the check below */
  }
  const left = leftovers();
  return {
    ok: left.length === 0,
    removed: {
      samples: before.enrolment.samples,
      profile: before.enrolment.profile,
      wavs: before.wavs.count,
      ownVoices: ownVoices.length,
      consent: before.consent.given,
    },
    clonesRemoved: clones.removed,
    cleared,
    left,
    status: status(),
  };
}

module.exports = {
  NOTICE_VERSION,
  MIN_DAYS,
  MAX_DAYS,
  DEFAULT_DAYS,
  hasConsent,
  readConsent,
  grantConsent,
  CLONE_SCOPE,
  readCloneConsent,
  grantCloneConsent,
  revokeCloneConsent,
  listClones,
  deleteClone,
  prepareClone,
  wavsDir,
  pruneWavs,
  setRetention,
  readRetention,
  status,
  deleteAll,
  deleteVoiceData,
  clearVoiceData,
  boundTtsCache,
  boundTtsCacheAsync,
  resetTtsCacheIndex,
  TTS_CACHE_MAX_BYTES,
  TTS_CACHE_MAX_FILES,
  useForTests,
};
