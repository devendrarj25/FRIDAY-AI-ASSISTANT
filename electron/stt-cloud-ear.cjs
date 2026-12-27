/**
 * FRIDAY · the cloud ear's own safety rules (pure helpers for electron/stt.cjs).
 *
 * A cloud ear is an extra, never the only way FRIDAY listens: the local ear always answers when a cloud lane is
 * refused, cooling, offline, slow or wrong. Three small pieces keep a dead network or a refused key from ever
 * becoming a wait before the local ear:
 *   · lane health: a hard failure (key refused, rate limit, no such model, timeout, offline, a server fault) closes
 *     that lane for 60 s, doubling to 10 min on each repeat; a success opens it again. A lane that is closed is
 *     skipped at once, so the next utterance is heard locally with no upload. Nothing here counts toward the local
 *     speech worker's own crash-loop breaker.
 *   · a deadline: one upload may take at most 15 s (a spoken turn is a few seconds of audio), whatever the provider
 *     client would have waited.
 *   · model choice: the transcription model id is read from the provider's own model list at run time and the
 *     conservative default is used only until it can be read, so a retired id is a one-time fallback, not a dead ear.
 * Clocks and lists are injected, so none of this reads the date or the network by itself.
 */

const COOLDOWN_BASE_MS = 60_000;
const COOLDOWN_MAX_MS = 600_000;
/** The longest one cloud ear upload may take, retry included. */
const EAR_DEADLINE_MS = 15_000;
/** The model list read is bounded much tighter: it must never hold a turn. */
const MODEL_LIST_MS = 4_000;
/** A resolved model id is read again after a day. */
const MODEL_TTL_MS = 24 * 60 * 60 * 1000;

/** HTTP answers that say the clip itself was the problem, not the lane: no cooldown, only this clip is heard locally. */
const CLIP_PROBLEM = new Set([400, 413, 415, 422]);

/**
 * Short plain reason for a failed upload and whether it closes the lane. Provider bodies are never copied: only the
 * class of the failure is kept, so no key or account text can reach a status line.
 * @param {{ status?: number, error?: string, reason?: string }} failure
 * @returns {{ hard: boolean, why: string, modelMissing: boolean }}
 */
function classifyFailure(failure) {
  const status =
    Number(failure?.status) || Number(/HTTP (\d{3})/.exec(String(failure?.error || ""))?.[1]) || 0;
  const text = String(failure?.error || "").toLowerCase();
  const modelWords =
    /model/.test(text) &&
    /(not found|does not exist|deprecated|decommission|no longer|invalid)/.test(text);
  if (status === 401 || status === 403 || /key was refused/.test(text))
    return { hard: true, why: "the key was refused", modelMissing: false };
  if (status === 429 || /rate or quota|rate limit|quota/.test(text))
    return { hard: true, why: "the rate or quota limit was reached", modelMissing: false };
  if (status === 404 || (status === 400 && modelWords))
    return { hard: true, why: "the model was not found", modelMissing: true };
  if (/did not answer in time|timed out|timeout|aborted/.test(text))
    return { hard: true, why: "the provider did not answer in time", modelMissing: false };
  if (status >= 500 || status === 408)
    return { hard: true, why: "the provider had a fault", modelMissing: false };
  if (CLIP_PROBLEM.has(status))
    return { hard: false, why: "the provider could not read this clip", modelMissing: false };
  if (!status && /fetch failed|network|econn|enotfound|eai_again|socket|offline/.test(text))
    return { hard: true, why: "the network did not answer", modelMissing: false };
  return { hard: false, why: "the cloud ear gave no text", modelMissing: false };
}

/**
 * Per-lane cooldown. `failure` opens the lane for `60 s * 2^(fails - 1)`, at most 10 min; `success` clears it.
 * @param {{ now?: () => number }} [deps]
 */
function createLaneHealth({ now = Date.now } = {}) {
  /** @type {Map<string, { fails: number, until: number, lastError: string }>} */
  const lanes = new Map();
  const retryInS = (id) => {
    const row = lanes.get(id);
    return row && row.until > now() ? Math.max(1, Math.ceil((row.until - now()) / 1000)) : 0;
  };
  return {
    /** Seconds until the lane is tried again, or 0 when it is open. */
    cooling: retryInS,
    failure(id, why) {
      const fails = (lanes.get(id)?.fails || 0) + 1;
      const wait = Math.min(COOLDOWN_MAX_MS, COOLDOWN_BASE_MS * 2 ** (fails - 1));
      lanes.set(id, { fails, until: now() + wait, lastError: String(why || "") });
    },
    success(id) {
      lanes.delete(id);
    },
    /** What voice:mode-status shows next to a lane that has failed: `{ id: { state, retryInS, fails, lastError } }`. */
    view() {
      const out = {};
      for (const [id, row] of lanes)
        out[id] = {
          state: retryInS(id) > 0 ? "cooling" : "retrying",
          retryInS: retryInS(id),
          fails: row.fails,
          lastError: row.lastError,
        };
      return out;
    },
    clear() {
      lanes.clear();
    },
  };
}

/**
 * The minutes of audio in one clip, for the quota. A WAV carries its byte rate in the header; any other container is
 * estimated at 32 kbit/s (a compressed speech clip), which over-counts a little, never under.
 * @param {Uint8Array|Buffer} bytes
 * @param {string} ext
 */
function clipMinutes(bytes, ext) {
  const size = bytes?.length || 0;
  if (!size) return 0;
  if (/wav/i.test(ext) && size > 44) {
    const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length);
    const rate = view.readUInt32LE(28);
    if (rate > 0) return (size - 44) / rate / 60;
  }
  return size / 4000 / 60;
}

/** Resolve to `onTimeout()` when `promise` has not settled after `ms`; the late settle is ignored. */
function withDeadline(promise, ms, onTimeout) {
  let timer = null;
  return Promise.race([
    Promise.resolve(promise),
    new Promise((resolve) => {
      timer = setTimeout(() => resolve(onTimeout()), ms);
      if (timer && typeof timer.unref === "function") timer.unref();
    }),
  ]).finally(() => clearTimeout(timer));
}

/** Names a transcription request here cannot use: speaker-labelling, live or realtime sessions, and speech output. */
const NOT_A_PLAIN_EAR = /(diariz|realtime|live|tts|speech$|^tts)/i;

/**
 * The newest transcription model a provider lists, or null. `rows` is the provider's own list (`[{ id, created }]`).
 * OpenAI: any id with `transcribe` in it (a `mini` one only when nothing else is listed). Groq: a Whisper id, not
 * the distilled or English-only ones. `exclude` names ids that already failed, so a retry never picks the same one.
 * @param {string} provider
 * @param {Array<{ id?: unknown, created?: unknown }>} rows
 * @param {string[]} [exclude]
 */
function pickTranscribeModel(provider, rows, exclude = []) {
  const fits =
    provider === "groq"
      ? (id) => /^whisper/i.test(id) && !/(distil|\.en$)/i.test(id)
      : provider === "openrouter"
        ? // OpenRouter names a model `<maker>/<model>`: a transcribe or Whisper model, never a live or realtime one.
          (id) =>
            /(transcribe|whisper)/i.test(id) &&
            !NOT_A_PLAIN_EAR.test(id.split("/").pop() || id) &&
            !/realtime|live/i.test(id)
        : (id) => /transcribe/i.test(id) && !NOT_A_PLAIN_EAR.test(id);
  const found = (Array.isArray(rows) ? rows : [])
    .map((row) => ({ id: String(row?.id || ""), created: Number(row?.created) || 0 }))
    .filter((row) => row.id && fits(row.id) && !exclude.includes(row.id));
  if (!found.length) return null;
  const weight = (id) => (/mini/i.test(id) ? 1 : 0);
  // Groq: the turbo Whisper answers several times faster than the full one at the same accuracy class (Groq
  // speech-to-text page, read 2026-12-20), so it is preferred for a spoken turn; the newest still wins among equals.
  const speed = (id) => (provider === "groq" && !/turbo/i.test(id) ? 1 : 0);
  found.sort(
    (a, b) =>
      weight(a.id) - weight(b.id) ||
      speed(a.id) - speed(b.id) ||
      b.created - a.created ||
      a.id.localeCompare(b.id),
  );
  return found[0].id;
}

/**
 * The cloud ears that upload a clip to an OpenAI-compatible `/audio/transcriptions` with a key from the Models store,
 * in the order they are tried, each with its conservative default (used only until the provider's own list is read).
 *   · openai      gpt-transcribe (gpt-4o-transcribe, its mini and whisper-1 end on 2027-02-26: OpenAI's deprecations
 *                 page, read 2026-12-26)
 *   · groq        whisper-large-v3-turbo (the fast one; the resolver still reads the newest listed id at run time)
 *   · openrouter  an OpenAI-compatible `/api/v1/audio/transcriptions` (openrouter.ai/docs/features/multimodal/audio,
 *                 read 2026-12-20) with its own list at `/api/v1/audio/transcriptions/models`; the default id is
 *                 unverified against a live account and is replaced by the list as soon as it is read.
 * electron/stt.cjs keeps its `CLOUD_STT` literal in step with this table (a test reads both).
 */
const CLOUD_EAR_LANES = Object.freeze([
  Object.freeze({ id: "openai", model: "gpt-transcribe" }),
  Object.freeze({ id: "groq", model: "whisper-large-v3-turbo" }),
  Object.freeze({ id: "openrouter", model: "openai/gpt-transcribe" }),
]);

/** The model-list address of one ear lane: OpenRouter lists its transcription models apart from its chat models. */
function earModelListUrl(id, fallback = "") {
  if (id === "openrouter") return "https://openrouter.ai/api/v1/audio/transcriptions/models";
  return String(fallback || "");
}

/** The rows of a model list answer, whatever key the provider puts them under (`data`, `models`, or a bare array). */
function listRows(json) {
  if (Array.isArray(json)) return json;
  if (Array.isArray(json?.data)) return json.data;
  if (Array.isArray(json?.models)) return json.models;
  return null;
}

/** The local ear is slow when its last read took longer than this, or when it runs on the CPU fallback. */
const LOCAL_EAR_SLOW_MS = 2_500;

/** A read is confident: it has text and the local ear's own hard-clip rule does not call it unsure. */
function confidentRead(result) {
  if (!result || result.ok === false) return false;
  if (!String(result.text ?? "").trim()) return false;
  return !require("./voice-mode.cjs").isHardClip(result);
}

/**
 * Hybrid race: the local ear and one cloud ear read the same clip at once, and the first confident answer wins; the
 * other one is cancelled (its AbortSignal fires) and its late answer is ignored. When the first answer is not
 * confident the other one is awaited; when neither is confident the local words stand (they never left this PC),
 * else the cloud's. The cloud leg is bounded by `deadlineMs` (a missed deadline is a failed cloud read), the local
 * leg is not (the local ear is the safety net and always answers). The caller asks every gate (privacy mode,
 * SENSITIVE context, mode, consent, billing, key, lane health) before it calls this: nothing here opens a lane.
 * @param {{
 *   local: Promise<any> | ((signal: AbortSignal) => Promise<any>),
 *   cloud: { lane: string, run: (signal: AbortSignal) => Promise<any> },
 *   deadlineMs?: number,
 *   confident?: (result: any) => boolean,
 *   cancelLocal?: () => void,
 * }} input
 * `cancelLocal` stops a local read that was handed in as a bare promise (the speech worker's own cancel); a local read
 * given as a function gets the AbortSignal instead. Either one only runs when the cloud answer won.
 * @returns {Promise<{ ok: boolean, text: string, language: string, by: "local" | "cloud" | "none", cancelled: "local" | "cloud" | null, lane: string, result: any, other: any }>}
 */
async function raceRead({
  local,
  cloud,
  deadlineMs = EAR_DEADLINE_MS,
  confident = confidentRead,
  cancelLocal = null,
}) {
  const localAbort = new AbortController();
  const cloudAbort = new AbortController();
  if (typeof cancelLocal === "function")
    localAbort.signal.addEventListener("abort", () => {
      try {
        cancelLocal();
      } catch {
        /* a local read that cannot be stopped is simply ignored when it answers */
      }
    });
  const lane = String(cloud?.lane || "");
  const settle = (promise) =>
    Promise.resolve(promise).then(
      (value) => value,
      (error) => ({ ok: false, error: String(error?.message || error) }),
    );
  const localRun = settle(typeof local === "function" ? local(localAbort.signal) : local);
  const cloudRun =
    cloud && typeof cloud.run === "function"
      ? withDeadline(settle(cloud.run(cloudAbort.signal)), deadlineMs, () => {
          cloudAbort.abort();
          return { ok: false, error: "the provider did not answer in time" };
        })
      : Promise.resolve({ ok: false, error: "no cloud lane" });
  const tagged = [
    localRun.then((result) => ({ by: "local", result })),
    cloudRun.then((result) => ({ by: "cloud", result })),
  ];
  const answer = (by, result, other, cancelled) => ({
    ok: Boolean(result && result.ok !== false && String(result.text ?? "").trim()),
    text: String(result?.text ?? "").trim(),
    language: String(result?.language ?? ""),
    by: result && String(result.text ?? "").trim() ? by : "none",
    cancelled,
    lane,
    result,
    other,
  });
  const first = await Promise.race(tagged);
  if (confident(first.result)) {
    const cancelled = first.by === "local" ? "cloud" : "local";
    (cancelled === "cloud" ? cloudAbort : localAbort).abort();
    return answer(first.by, first.result, null, cancelled);
  }
  const second = await (first.by === "local" ? tagged[1] : tagged[0]);
  if (confident(second.result)) return answer(second.by, second.result, first.result, null);
  const localResult = first.by === "local" ? first.result : second.result;
  const cloudResult = first.by === "cloud" ? first.result : second.result;
  if (String(localResult?.text ?? "").trim())
    return answer("local", localResult, cloudResult, null);
  if (cloudResult?.ok !== false && String(cloudResult?.text ?? "").trim())
    return answer("cloud", cloudResult, localResult, null);
  return answer("local", localResult, cloudResult, null);
}

/**
 * The transcription model per lane: the conservative default until the provider's list has been read, then the
 * newest id it lists. `list(lane)` reads the list (a bounded call, behind the cloud gate, made by the caller).
 * @param {{ now?: () => number, list: (lane: any) => Promise<Array<{ id?: unknown, created?: unknown }>|null> }} deps
 */
function createModelResolver({ now = Date.now, list }) {
  /** @type {Map<string, { model: string, at: number }>} */
  const resolved = new Map();
  const inFlight = new Map();
  return {
    /** The id to send now for a lane whose default is `fallback`. */
    modelFor: (id, fallback) => resolved.get(id)?.model || fallback,
    stale: (id) => !resolved.has(id) || now() - resolved.get(id).at > MODEL_TTL_MS,
    /** Read the list once (shared by concurrent callers) and keep the newest fitting id. Resolves the id, or null. */
    refresh(lane, exclude = []) {
      const key = `${lane.id}|${exclude.join(",")}`;
      if (inFlight.has(key)) return inFlight.get(key);
      const run = (async () => {
        let rows = null;
        try {
          rows = await list(lane);
        } catch {
          rows = null;
        }
        const model = pickTranscribeModel(lane.id, rows, exclude);
        if (model) resolved.set(lane.id, { model, at: now() });
        return model;
      })().finally(() => inFlight.delete(key));
      inFlight.set(key, run);
      return run;
    },
    /** Forget a resolved id that failed, so the default is used again. */
    forget: (id) => resolved.delete(id),
    clear() {
      resolved.clear();
      inFlight.clear();
    },
  };
}

module.exports = {
  COOLDOWN_BASE_MS,
  COOLDOWN_MAX_MS,
  EAR_DEADLINE_MS,
  MODEL_LIST_MS,
  MODEL_TTL_MS,
  classifyFailure,
  createLaneHealth,
  clipMinutes,
  withDeadline,
  pickTranscribeModel,
  createModelResolver,
  CLOUD_EAR_LANES,
  earModelListUrl,
  listRows,
  LOCAL_EAR_SLOW_MS,
  confidentRead,
  raceRead,
};
