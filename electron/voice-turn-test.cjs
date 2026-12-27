/**
 * FRIDAY · the voice test: one whole turn without a microphone, with the real time of each part.
 *
 * The three parts run one after the other, each through the lane a spoken turn uses:
 *
 *   speaking  her voice in use says a fixed Hinglish line into memory; the time to its first sound
 *   hearing   that same sound goes to the ear in use as a finished clip; the time to its words
 *   thinking  the voice brain answers a short question; the time to its first word and to its first clause
 *
 * A part on this PC runs twice: the first time may include a load, the second is what a talk feels like. A cloud part
 * runs once, because each run counts against the owner's limits. Nothing is played or stored here, no microphone is
 * opened, and a part that fails says why while the others still run. Nothing leaves this PC without his yes for this one
 * press: `preview` tells the page beforehand which model would get the question (in Auto that can be a cloud one), and a
 * run without `cloudYes` keeps every part here. The page works out which part is slow and which
 * button repairs it (src/lib/friday/voice-engine/turn-test.ts).
 */
"use strict";

const { pcm16To16k, wavAtPeak } = require("./voice-verify.cjs");

/** What she says into memory. The words an ear must bring back stand beside it, in both letters it may write. */
const TEST_LINE = "नमस्ते, आज का मौसम बहुत अच्छा है। चलो काम शुरू करते हैं।";
const TEST_WORDS = [
  ["नमस्ते", "namaste"],
  ["मौसम", "mausam", "mosam"],
  ["अच्छा", "accha", "achha", "acha"],
  ["काम", "kaam", "kam"],
  ["शुरू", "shuru"],
];
const WORDS_NEEDED = 2;
const TEST_QUESTION = "Ek line mein apna haal batao.";
const THINK_LIMIT_MS = 90_000;
const PEAK = 0.5;
/** The ear is asked again while it loads or reads a sentence of a real talk; the wait is not part of its time. */
const EAR_WAIT_MS = 40_000;
const EAR_AGAIN_MS = 400;
const EAR_BUSY = new Set(["busy", "not-ready", "restarting"]);
const ROUTES = new Set(["local-only", "cloud-only", "hybrid"]);
const CLOUD_SPEAKERS = new Set(["gemini", "sarvam", "azure-speech"]);

const text = (value, max = 160) =>
  String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
const number = (value, low, high, fallback) =>
  Number.isFinite(Number(value)) ? Math.min(high, Math.max(low, Number(value))) : fallback;

/** How many of the line's own words came back. */
function wordsHeard(said) {
  const line = String(said || "").toLowerCase();
  return TEST_WORDS.filter((forms) => forms.some((form) => line.includes(form))).length;
}

/** The end of the first piece she could already say: a clause of four words, or a whole sentence. */
function firstClauseReady(answer) {
  const sentence = /[.!?\u0964](?:\s|$)/u.test(answer);
  const clause = /^\s*(?:\S+\s+){3,}\S*[,;:\u2013-]\s/u.test(answer);
  return sentence || clause;
}

/** What the page may ask for; anything else is dropped. */
function cleanRequest(payload) {
  const raw = payload && typeof payload === "object" ? payload : {};
  const speaker = CLOUD_SPEAKERS.has(raw.speaker) || raw.speaker === "edge" ? raw.speaker : "";
  return {
    speaker,
    style: text(raw.style, 60),
    rate: number(raw.rate, 0.5, 2, 1),
    pitchSt: number(raw.pitchSt, -4, 4, 0),
    cloudEar: raw.cloudEar === true,
    routeMode: ROUTES.has(raw.routeMode) ? raw.routeMode : "",
    cloudYes: raw.cloudYes === true,
    system: typeof raw.system === "string" ? raw.system.slice(0, 8000) : "",
  };
}

/**
 * @param {object} deps
 * @param {(request: object, onFrame: (frame: {pcm: Buffer, sampleRate: number}) => void) => Promise<object>} deps.speakLocal
 * @param {(provider: string, request: object, onAudio: (piece: {pcm: Buffer, sampleRate: number}) => void) => Promise<object>} deps.speakCloud
 * @param {(line: string) => Promise<object>} deps.speakEdge
 * @param {(request: object) => Promise<object>} deps.transcribe
 * @param {(request: object, on: (text: string) => void) => Promise<object>} deps.think  One private chat turn.
 * @param {(request: object) => Promise<{cloud: boolean, model: string}>} [deps.thinker]  Who would answer the question now.
 * @param {() => boolean} deps.private  "Keep speech on this PC" is on: every part stays here.
 * @param {() => boolean} deps.halted
 * @param {() => ({pcm: Buffer, sampleRate: number}|null)} [deps.spareClip]  A clip for the ear when no voice of this PC speaks.
 */
function createVoiceTurnTest(deps) {
  const now = deps.now || (() => performance.now());
  const pause = deps.pause || ((ms) => new Promise((done) => setTimeout(done, ms)));
  let running = false;

  async function speakOnce(request, id) {
    const started = now();
    const pieces = [];
    let firstMs = null;
    let sampleRate = 0;
    const take = (piece) => {
      if (firstMs === null) firstMs = Math.round(now() - started);
      sampleRate = Number(piece?.sampleRate) || sampleRate;
      if (Buffer.isBuffer(piece?.pcm)) pieces.push(piece.pcm);
      return true;
    };
    let out;
    if (request.speaker === "edge") out = await deps.speakEdge(TEST_LINE);
    else if (request.speaker)
      out = await deps.speakCloud(request.speaker, { text: TEST_LINE, language: "hi-IN" }, take);
    else
      out = await deps.speakLocal(
        {
          text: TEST_LINE,
          lang: "hi",
          style: request.style,
          rate: request.rate,
          pitchSt: request.pitchSt,
          first: true,
          trusted: true,
          stream: id,
          utt: id,
        },
        take,
      );
    const totalMs = Math.round(now() - started);
    if (out?.ok === false || (!out?.ok && !out?.audioBase64)) {
      // Where it was tried goes with a failure too: "use this PC" helps only a part that was not on it.
      return {
        ok: false,
        place: request.speaker ? "cloud" : "pc",
        reason: text(out?.reason || out?.error || "no voice answered"),
      };
    }
    const pcm = Buffer.concat(pieces);
    const audioMs = pcm.length && sampleRate ? (pcm.length / 2 / sampleRate) * 1000 : 0;
    return {
      ok: true,
      // A voice that hands over the whole clip at once is first heard when the clip is there.
      ms: firstMs ?? totalMs,
      totalMs,
      speed: audioMs > 0 && totalMs > 0 ? Math.round((audioMs / totalMs) * 10) / 10 : null,
      engine: text(out.engine || out.provider || request.speaker, 40),
      voice: text(out.voiceId || out.voice, 60),
      place: request.speaker ? "cloud" : "pc",
      clip: pcm.length ? { pcm, sampleRate } : null,
    };
  }

  async function hearOnce(request, clip) {
    const audioBytes = wavAtPeak(pcm16To16k(clip.pcm, clip.sampleRate), PEAK);
    const until = now() + EAR_WAIT_MS;
    let started;
    let out;
    for (;;) {
      started = now();
      out = await deps.transcribe({
        audioBytes,
        mime: "audio/wav",
        language: "hi",
        // A finished clip, as at the end of a sentence: an ear that is not loaded loads for it, an early read never would.
        localOnly: !request.cloudEar,
        utteranceId: "voice-turn-test",
      });
      if (out?.ok === true || !EAR_BUSY.has(out?.reason) || now() >= until || deps.halted()) break;
      await pause(EAR_AGAIN_MS);
    }
    const ms = Math.round(now() - started);
    if (out?.ok !== true)
      return {
        ok: false,
        place: request.cloudEar ? "cloud" : "pc",
        reason: text(out?.error || out?.reason || "the ear did not answer"),
      };
    const heard = text(out.text, 200);
    const engine = text(out.engine, 40);
    const base = {
      ms,
      text: heard,
      engine,
      model: text(out.model, 40),
      place: out.cloud === true || out.lane === "cloud" ? "cloud" : "pc",
    };
    if (wordsHeard(heard) < WORDS_NEEDED)
      return {
        ...base,
        ok: false,
        reason: heard ? `misheard the test line as "${heard.slice(0, 60)}"` : "heard no words",
      };
    return { ...base, ok: true };
  }

  async function thinkOnce(request) {
    const started = now();
    let answer = "";
    let firstWordMs = null;
    let clauseMs = null;
    const out = await deps.think(
      {
        prompt: TEST_QUESTION,
        ...(request.system ? { system: request.system } : {}),
        ...(request.routeMode ? { routeMode: request.routeMode } : {}),
        limitMs: THINK_LIMIT_MS,
      },
      (piece) => {
        const at = Math.round(now() - started);
        if (firstWordMs === null && piece.trim()) firstWordMs = at;
        answer += piece;
        if (clauseMs === null && firstClauseReady(answer)) clauseMs = at;
      },
    );
    const totalMs = Math.round(now() - started);
    if (out?.ok !== true || !answer.trim())
      return {
        ok: false,
        place: out?.local === false || request.routeMode === "cloud-only" ? "cloud" : "pc",
        reason: text(out?.error || "no model answered"),
      };
    return {
      ok: true,
      ms: clauseMs ?? totalMs,
      firstWordMs,
      totalMs,
      model: text(out.model, 80),
      place: out.local === false ? "cloud" : "pc",
      text: answer.trim().slice(0, 400),
    };
  }

  /** Twice on this PC (first time, then as in a talk), once in the cloud. The clip and the words are of the last good run. */
  async function twice(once) {
    const first = await once();
    if (!first.ok || first.place === "cloud") return first;
    const again = await once();
    return again.ok ? { ...again, coldMs: first.ms } : first;
  }

  const guarded = async (run) => {
    try {
      return await run();
    } catch (error) {
      return { ok: false, reason: text(error?.message || error) };
    }
  };

  /** Which model would get the question now, before anything is sent: `{ cloud, model }`. */
  async function preview(payload) {
    const request = cleanRequest(payload);
    if (deps.private() || request.routeMode === "local-only") return { cloud: false, model: "" };
    const cloudOnly = request.routeMode === "cloud-only";
    try {
      const found = await deps.thinker?.(request);
      return { cloud: cloudOnly || found?.cloud === true, model: text(found?.model, 80) };
    } catch {
      // Not known: the page asks, and nothing is sent on a guess.
      return { cloud: true, model: "" };
    }
  }

  async function run(payload, onStage = () => undefined) {
    if (running) return { ok: false, reason: "The test is running already." };
    if (deps.halted()) return { ok: false, reason: "Stop everything is on. Resume FRIDAY first." };
    running = true;
    const request = cleanRequest(payload);
    if (deps.private() || !request.cloudYes) {
      request.speaker = "";
      request.cloudEar = false;
      request.routeMode = "local-only";
    }
    try {
      onStage("speaking");
      let count = 0;
      const id = `turn-test-${Date.now().toString(36)}`;
      const spoken = await guarded(() => twice(() => speakOnce(request, `${id}-${(count += 1)}`)));
      const { clip: made, ...speaking } = spoken;
      if (deps.halted()) return { ok: false, reason: "Stopped." };

      onStage("hearing");
      const clip = made || deps.spareClip?.() || null;
      const hearing = clip
        ? await guarded(() => twice(() => hearOnce(request, clip)))
        : { ok: false, reason: "there was no sound to hear" };
      if (deps.halted()) return { ok: false, reason: "Stopped." };

      onStage("thinking");
      const thinking = await guarded(() => twice(() => thinkOnce(request)));
      const stages = { hearing, thinking, speaking };
      return { ok: Object.values(stages).every((stage) => stage.ok), stages };
    } finally {
      running = false;
      onStage("");
    }
  }

  return { run, preview, busy: () => running };
}

module.exports = {
  createVoiceTurnTest,
  TEST_LINE,
  TEST_WORDS,
  TEST_QUESTION,
  wordsHeard,
  firstClauseReady,
  cleanRequest,
};
