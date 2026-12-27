/**
 * FRIDAY · the owner's own voices
 *
 * A voice made from a recording the owner recorded or uploaded, for FRIDAY to speak with. Each lives in its own folder
 * under `voices/library/` in the FRIDAY root (his data: an update and an uninstall with keep data leave it alone):
 *
 *   voices/library/<id>/voice.wav   the part of the recording that was used
 *   voices/library/<id>/voice.npy   the voice itself
 *   voices/library/<id>/voice.json  its label, the consent he gave, the hashes
 *
 * The recording is checked and the voice is made by the speech worker on this PC (`voice-check`, `voice-make` in
 * kernel/tts_pocket.py); nothing leaves the PC. A voice is made only after he ticked that it is his own voice or that he
 * has the person's permission, and only from bytes he handed over in the app: a web address is never taken. The upload
 * waits in the cache of the FRIDAY folder and is deleted when the answer is there, whatever it is.
 */
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const ID = /^[a-z0-9][a-z0-9-]{0,47}$/;
const MAX_BYTES = 60 * 1024 * 1024;
const MAX_VOICES = 50;
const LABEL_CHARS = 60;
const EXTENSIONS = new Set([
  ".wav",
  ".mp3",
  ".m4a",
  ".aac",
  ".ogg",
  ".oga",
  ".opus",
  ".flac",
  ".webm",
  ".mp4",
]);
/** What the page may say yes to. */
const CONSENTS = new Set(["own-voice", "permission"]);
/** Where a voice came from, for the list: his own voice, a recording he uploaded, made from words by FRIDAY. */
const ORIGINS = new Set(["own", "uploaded", "made"]);
const REASONS = {
  consent: "Confirm that this is your own voice or that you have permission to use it.",
  type: "Use a sound file: WAV, MP3, M4A, OGG, FLAC or WEBM.",
  empty: "The recording is empty.",
  big: "The file is too big. Use a recording of up to 60 MB.",
  many: "There are 50 voices already. Remove one first.",
  gone: "This voice is not there any more.",
  label: "Give the voice a name.",
};

const cleanLabel = (value) =>
  String(value ?? "")
    .replace(/[\u0000-\u001f\u007f<>]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, LABEL_CHARS);

/**
 * @param {object} deps
 * @param {() => string} deps.dir  The `voices/library` folder of the running profile.
 * @param {(payload: object, timeoutMs: number) => Promise<object|null>} deps.ask  One request to the speech worker.
 * @param {() => string} deps.temp  Where an upload waits (inside the FRIDAY cache).
 * @param {() => string} [deps.now]  ISO time, injectable for tests.
 * @param {() => string} [deps.tail]  The random end of an id, injectable for tests.
 */
function createOwnVoices({
  dir,
  temp,
  ask,
  now = () => new Date().toISOString(),
  tail = () => crypto.randomBytes(3).toString("hex"),
}) {
  const refuse = (code, reason) => ({ ok: false, code, reason });
  const folderOf = (id) => (typeof id === "string" && ID.test(id) ? path.join(dir(), id) : null);

  function readRecord(id) {
    const folder = folderOf(id);
    if (!folder) return null;
    try {
      const record = JSON.parse(fs.readFileSync(path.join(folder, "voice.json"), "utf8"));
      return record && typeof record === "object" && record.consent ? record : null;
    } catch {
      return null;
    }
  }

  const view = (id, record) => ({
    id,
    style: `own:${id}`,
    label: cleanLabel(record.label) || id,
    seconds: Number(record.seconds) || 0,
    createdAt: typeof record.createdAt === "string" ? record.createdAt.slice(0, 40) : "",
    consent: CONSENTS.has(record.consent?.kind) ? record.consent.kind : "",
    origin: ORIGINS.has(record.origin) ? record.origin : "uploaded",
  });

  /** Every voice that is whole, the newest first. */
  function list() {
    let names = [];
    try {
      names = fs
        .readdirSync(dir(), { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && ID.test(entry.name))
        .map((entry) => entry.name);
    } catch {
      return [];
    }
    return names
      .map((id) => ({ id, record: readRecord(id) }))
      .filter((row) => row.record)
      .map((row) => view(row.id, row.record))
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  }

  /** The sound the page handed over as a file: `{ file, drop }`, or a refusal. */
  function hold(payload) {
    const name = path.basename(String(payload?.name || "recording.wav"));
    const extension = path.extname(name).toLowerCase();
    if (!EXTENSIONS.has(extension)) return refuse("type", REASONS.type);
    const raw = payload?.data;
    let bytes = null;
    if (raw instanceof ArrayBuffer) bytes = Buffer.from(raw);
    else if (ArrayBuffer.isView(raw))
      bytes = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
    else if (typeof payload?.dataBase64 === "string") {
      if (payload.dataBase64.length > (MAX_BYTES * 4) / 3 + 8)
        return refuse("too-big", REASONS.big);
      bytes = Buffer.from(payload.dataBase64, "base64");
    }
    if (!bytes?.length) return refuse("empty", REASONS.empty);
    if (bytes.length > MAX_BYTES) return refuse("too-big", REASONS.big);
    const folder = fs.mkdtempSync(path.join(temp(), "voice-upload-"));
    const file = path.join(folder, `recording${extension}`);
    fs.writeFileSync(file, bytes, { mode: 0o600 });
    return { file, drop: () => fs.rmSync(folder, { recursive: true, force: true }) };
  }

  const answer = (reply, fallback) =>
    reply && typeof reply === "object"
      ? reply
      : refuse(
          "no-answer",
          `${fallback} FRIDAY's voice engine did not answer. Open Models to repair it.`,
        );

  /** Is this recording good enough? `{ ok, code, reason, seconds, speechSeconds, noiseDb, from, to }`. */
  async function check(payload) {
    const held = hold(payload);
    if (!held.file) return held;
    try {
      return answer(
        await ask({ op: "voice-check", in: held.file }, 60000),
        "The recording was not checked.",
      );
    } finally {
      held.drop();
    }
  }

  /** Make a voice: `{ ok, voice }` or `{ ok: false, code, reason }`. Nothing of a failed try stays on the disk. */
  async function make(payload) {
    if (!CONSENTS.has(payload?.consent)) return refuse("consent-required", REASONS.consent);
    const label = cleanLabel(payload?.label);
    if (!label) return refuse("label", REASONS.label);
    if (list().length >= MAX_VOICES) return refuse("too-many", REASONS.many);
    const held = hold(payload);
    if (!held.file) return held;
    try {
      return await makeFrom(held.file, label, payload.consent);
    } finally {
      held.drop();
    }
  }

  /** A voice FRIDAY made from words (electron/voice-designer.cjs): the clip is hers, so no person has to be asked. */
  async function makeDesigned({ file, label, made } = {}) {
    const name = cleanLabel(label);
    if (!name) return refuse("label", REASONS.label);
    if (list().length >= MAX_VOICES) return refuse("too-many", REASONS.many);
    return makeFrom(file, name, "made", made);
  }

  async function makeFrom(file, label, consent, made = null) {
    const slug =
      label
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 36)
        .replace(/-+$/, "") || "voice";
    const id = `${slug}-${tail()}`;
    const reply = answer(
      await ask(
        {
          op: "voice-make",
          in: file,
          voice: id,
          label,
          consent: { kind: consent, given: true, givenAt: now() },
          ...(made ? { made } : {}),
        },
        180000,
      ),
      "The voice was not made.",
    );
    if (!reply.ok)
      return refuse(
        String(reply.code || "failed"),
        String(reply.reason || "The voice was not made."),
      );
    const record = readRecord(id);
    return record
      ? { ok: true, voice: view(id, record) }
      : refuse("failed", "The voice was not saved.");
  }

  /** The files of one voice, to carry to another PC or keep: the clip it speaks from. `{ ok, file, name }`. */
  function exportable(id) {
    const record = readRecord(id);
    const file = record && path.join(folderOf(id), "voice.wav");
    if (!file || !fs.existsSync(file)) return refuse("gone", REASONS.gone);
    return {
      ok: true,
      file,
      name: `${
        cleanLabel(record.label)
          .replace(/[\\/:*?"|]/g, " ")
          .trim() || id
      }.wav`,
    };
  }

  function rename(id, label) {
    const record = readRecord(id);
    if (!record) return refuse("gone", REASONS.gone);
    const next = cleanLabel(label);
    if (!next) return refuse("label", REASONS.label);
    const file = path.join(folderOf(id), "voice.json");
    fs.writeFileSync(`${file}.tmp`, `${JSON.stringify({ ...record, label: next }, null, 2)}\n`);
    fs.renameSync(`${file}.tmp`, file);
    return { ok: true, voice: view(id, { ...record, label: next }) };
  }

  /** Delete one voice: only a folder that holds a voice record is ever removed. */
  function remove(id) {
    if (!readRecord(id)) return refuse("gone", REASONS.gone);
    fs.rmSync(folderOf(id), { recursive: true, force: true });
    return { ok: true, id };
  }

  /** The recording a voice was made from, to listen to it: `{ ok, mime, audioBase64 }`. */
  function sample(id) {
    if (!readRecord(id)) return refuse("gone", REASONS.gone);
    try {
      const bytes = fs.readFileSync(path.join(folderOf(id), "voice.wav"));
      return { ok: true, mime: "audio/wav", audioBase64: bytes.toString("base64") };
    } catch {
      return refuse("gone", REASONS.gone);
    }
  }

  return { list, check, make, makeDesigned, rename, remove, sample, exportable };
}

module.exports = { createOwnVoices, MAX_BYTES, EXTENSIONS };
