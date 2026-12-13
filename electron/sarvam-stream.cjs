/**
 * Sarvam streaming speech over WebSocket, in the main process so a key never reaches the renderer.
 *
 * Two fixed endpoints, read from the provider's own pages on 2026-11-08 (nothing here has run against a live account):
 *   speech to text   wss://api.sarvam.ai/speech-to-text-realtime/ws   query: language_code, model, stream_type, mode,
 *                    endpointing, encoding, sample_rate, silence_duration_ms, keyterms (saaras:v4 only, up to 50 x 64)
 *                    client: {event:"audio_input", audio:<base64 PCM16>}, {event:"end"}; ping keeps it alive
 *                    server: session.begin, vad.speech_start, transcript.partial, vad.speech_end, transcript.final,
 *                            config.updated, pong, session.end{audio_duration_s}, error{code,is_fatal,message}
 *   text to speech   wss://api.sarvam.ai/text-to-speech/ws?model=bulbul:v4-flash&send_completion_event=true
 *                    client: {type:"config",data:{...}} then {type:"text",data:{text}} then {type:"flush"}
 *                    server: {type:"audio",data:{content_type,audio,request_id}}, {type:"event",data:{event_type:"final"}},
 *                            {type:"error",data:{message,code}}
 * The key goes in the `api-subscription-key` header (the WebSocket in Node and Electron accepts a `headers` option, as
 * `realtime-session.cjs` already relies on). The renderer never names an address: only a kind ("stt" or "tts") and a
 * small, validated option set. An error text is scrubbed of the key. Gates are the ones `voice-cloud.cjs` applies
 * (cloud voice on, provider allowed, privacy mode off, a key saved).
 */
const HOST = "api.sarvam.ai";
const MAX_MESSAGE = 4 * 1024 * 1024;
const MAX_AUDIO_B64 = 256 * 1024;
const MAX_TEXT = 2500;
const MAX_SESSIONS = 4;
const KEYTERM_LIMIT = 50;
const KEYTERM_LENGTH = 64;
const PING_MS = 15_000;
// A socket that has not opened by then is abandoned: a stream that never opens must not hold a turn for ever.
const OPEN_TIMEOUT_MS = 10_000;

const STT_LANGS = new Set([
  "auto",
  "en-IN",
  "hi-IN",
  "bn-IN",
  "kn-IN",
  "ml-IN",
  "mr-IN",
  "or-IN",
  "pa-IN",
  "ta-IN",
  "te-IN",
  "gu-IN",
  "ur-IN",
  "ne-IN",
]);
const STT_MODELS = new Set(["saaras:v3-realtime", "saaras:v4"]);
const STT_STREAMS = new Set(["fast", "balanced", "simulated"]);
const STT_RATES = new Set([8000, 16000]);
const TTS_MODELS = new Set(["bulbul:v2", "bulbul:v3", "bulbul:v4-flash"]);
const TTS_LANGS = /^(bn|en|gu|hi|kn|ml|mr|od|pa|ta|te)-IN$/;
const TTS_RATES = new Set([8000, 16000, 22050, 24000]);
const SPEAKER = /^[a-z0-9_]{2,48}$/;
// Codecs are provider-, model- and transport-specific, so the REST call and the WebSocket never share one list.
// WebSocket (docs.sarvam.ai text-to-speech streaming page, read 2026-11-10): the config message accepts mp3, wav,
// aac, opus, flac, linear16, mulaw and alaw, and mp3 is what the provider sends when none is named. This app plays
// each clause through an audio element, so it requests only the containers that element decodes. mulaw and alaw
// (telephony) and raw linear16 have no container to play. opus is listed by the page but the same provider reports
// it failing on its REST endpoint and nothing here has confirmed it on the socket, so it is not requested until a
// live run does. Only bulbul:v4-flash has a documented WebSocket codec list; bulbul:v2 and v3 keep to the default.
const WS_CODECS_BY_MODEL = Object.freeze({
  "bulbul:v4-flash": Object.freeze({
    listed: ["mp3", "wav", "aac", "opus", "flac", "linear16", "mulaw", "alaw"],
    requestable: ["mp3", "wav", "aac", "flac"],
  }),
  "bulbul:v3": Object.freeze({ listed: ["mp3"], requestable: ["mp3"] }),
  "bulbul:v2": Object.freeze({ listed: ["mp3"], requestable: ["mp3"] }),
});
// The one-shot REST call (voice-cloud.cjs) for bulbul:v3 and v4-flash: wav, mp3, aac, flac and linear16 work, opus
// is accepted by the schema and answers with an error. Kept apart from the WebSocket list on purpose.
const REST_CODECS = Object.freeze(["mp3", "wav", "aac", "flac", "linear16"]);

/** What each transport may be asked for, per model. Pure. */
function codecCapabilities(model) {
  const ws = WS_CODECS_BY_MODEL[model] || { listed: [], requestable: [] };
  return {
    websocket: { listed: [...ws.listed], requestable: [...ws.requestable] },
    rest: [...REST_CODECS],
  };
}

const scrub = (text, key) => {
  const raw = String(text ?? "");
  return key ? raw.split(key).join("[key]") : raw;
};

function cleanKeyterms(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list) {
    const term = String(item ?? "").trim();
    if (term && term.length <= KEYTERM_LENGTH && !out.includes(term)) out.push(term);
    if (out.length >= KEYTERM_LIMIT) break;
  }
  return out;
}

/** @returns {{ok: true, url: string}|{ok: false, error: string}} */
function buildSttUrl(options = {}) {
  const language = String(options.language ?? "auto");
  if (!STT_LANGS.has(language))
    return { ok: false, error: "that language is not offered by the realtime speech-to-text" };
  const model = String(options.model ?? "saaras:v4");
  if (!STT_MODELS.has(model))
    return { ok: false, error: "that speech-to-text model is not offered" };
  const stream = String(options.streamType ?? "fast");
  if (!STT_STREAMS.has(stream)) return { ok: false, error: "that stream type is not offered" };
  const rate = Number(options.sampleRate ?? 16000);
  if (!STT_RATES.has(rate))
    return { ok: false, error: "the realtime speech-to-text takes 8000 or 16000 Hz audio only" };
  const params = new URLSearchParams({
    language_code: language,
    model,
    stream_type: stream,
    encoding: "linear16",
    sample_rate: String(rate),
    endpointing: options.endpointing === "manual" ? "manual" : "vad",
  });
  if (options.hinglish !== false) params.set("mode", "codemix");
  const silence = Number(options.silenceMs);
  if (Number.isFinite(silence) && silence >= 100 && silence <= 3000)
    params.set("silence_duration_ms", String(Math.round(silence)));
  const terms = model === "saaras:v4" ? cleanKeyterms(options.keyterms) : [];
  if (terms.length) params.set("keyterms", JSON.stringify(terms));
  return { ok: true, url: `wss://${HOST}/speech-to-text-realtime/ws?${params.toString()}` };
}

/** @returns {{ok: true, url: string, config: object}|{ok: false, error: string}} */
function buildTtsSession(options = {}) {
  const model = String(options.model ?? "bulbul:v4-flash");
  if (!TTS_MODELS.has(model)) return { ok: false, error: "that voice model is not offered" };
  const language = String(options.language ?? "hi-IN");
  if (!TTS_LANGS.test(language)) return { ok: false, error: "name the language as hi-IN or en-IN" };
  const speaker = String(options.speaker ?? "");
  if (!SPEAKER.test(speaker))
    return {
      ok: false,
      error: "name a voice (for bulbul:v4-flash a persona such as aparna_hi_customer)",
    };
  const rate = Number(options.sampleRate ?? 24000);
  if (!TTS_RATES.has(rate)) return { ok: false, error: "that sample rate is not offered" };
  const codec = String(options.codec ?? "mp3");
  const wsCodecs = WS_CODECS_BY_MODEL[model];
  if (!wsCodecs.requestable.includes(codec)) {
    return {
      ok: false,
      error: wsCodecs.listed.includes(codec)
        ? `${codec} is listed for the ${model} stream but this app cannot play or has not confirmed it; use ${wsCodecs.requestable.join(", ")}`
        : `${codec} is not an audio codec of the ${model} stream; use ${wsCodecs.requestable.join(", ")}`,
    };
  }
  const data = {
    model,
    language_code: language,
    speaker,
    speech_sample_rate: String(rate),
    output_audio_codec: codec,
  };
  const pace = Number(options.pace);
  if (Number.isFinite(pace) && Math.abs(pace - 1) > 0.01)
    data.pace = Math.min(2, Math.max(0.5, Math.round(pace * 100) / 100));
  return {
    ok: true,
    url: `wss://${HOST}/text-to-speech/ws?model=${encodeURIComponent(model)}&send_completion_event=true`,
    config: { type: "config", data },
  };
}

/** One server frame of the speech-to-text socket, as a small normalised event. */
function parseSttEvent(frame) {
  if (!frame || typeof frame !== "object") return null;
  const type = String(frame.event ?? frame.type ?? "");
  const body = frame.data && typeof frame.data === "object" ? frame.data : frame;
  switch (type) {
    case "session.begin":
      return { type: "begin" };
    case "vad.speech_start":
      return { type: "speech-start" };
    case "vad.speech_end":
      return { type: "speech-end" };
    case "transcript.partial":
    case "transcript.final": {
      const text = String(body.text ?? body.transcript ?? "").trim();
      const out = { type: type === "transcript.partial" ? "partial" : "final", text };
      if (body.language) out.language = String(body.language);
      if (typeof body.language_confidence === "number")
        out.languageConfidence = body.language_confidence;
      return out;
    }
    case "session.end": {
      const seconds = Number(body.audio_duration_s);
      return { type: "end", ...(Number.isFinite(seconds) ? { audioSeconds: seconds } : {}) };
    }
    case "config.updated":
      return { type: "config" };
    case "pong":
      return { type: "pong" };
    case "error":
      return {
        type: "error",
        code: Number.isFinite(Number(body.code)) ? Number(body.code) : 0,
        fatal: body.is_fatal === true,
        message: String(body.message ?? "the provider reported an error"),
      };
    default:
      return null;
  }
}

/** What a close code means for a retry, from the provider's page. */
function classifyClose(code) {
  switch (Number(code)) {
    case 1003:
      return { retry: false, reason: "the key, quota or rate limit was refused" };
    case 1008:
      return { retry: true, reason: "the connection sat idle" };
    case 1011:
      return { retry: true, reason: "the provider had an internal error" };
    case 4000:
      return {
        retry: false,
        reason: "the model, language or an option was refused, or the account is not enabled",
      };
    default:
      return { retry: Number(code) !== 1000, reason: "the connection closed" };
  }
}

/** One server frame of the text-to-speech socket. */
function parseTtsEvent(frame) {
  if (!frame || typeof frame !== "object") return null;
  const body = frame.data && typeof frame.data === "object" ? frame.data : {};
  if (frame.type === "audio") {
    const audio = typeof body.audio === "string" ? body.audio : "";
    if (!audio || audio.length > MAX_AUDIO_B64 * 8) return null;
    return {
      type: "audio",
      audioBase64: audio,
      mime: String(body.content_type ?? "audio/mp3"),
      ...(body.request_id ? { requestId: String(body.request_id) } : {}),
    };
  }
  if (frame.type === "event") return body.event_type === "final" ? { type: "complete" } : null;
  if (frame.type === "error") {
    return {
      type: "error",
      code: Number.isFinite(Number(body.code)) ? Number(body.code) : 0,
      message: String(body.message ?? "the provider reported an error"),
    };
  }
  return null;
}

function createSarvamStreams({
  WebSocketImpl = globalThis.WebSocket,
  gate,
  setInterval: setIntervalImpl = globalThis.setInterval,
  clearInterval: clearIntervalImpl = globalThis.clearInterval,
  setTimeout: setTimeoutImpl = globalThis.setTimeout,
  clearTimeout: clearTimeoutImpl = globalThis.clearTimeout,
  openTimeoutMs = OPEN_TIMEOUT_MS,
} = {}) {
  /** @type {Map<string, {socket: any, kind: string, key: string, timer: any, cfg?: object, state: string, waiters: Array<(r: {ok: boolean, error?: string}) => void>, openTimer: any}>} */
  const sessions = new Map();

  function open(id, kind, options, handlers) {
    if (typeof WebSocketImpl !== "function")
      return { ok: false, error: "this app has no WebSocket" };
    if (kind !== "stt" && kind !== "tts")
      return { ok: false, error: "name the stream as stt or tts" };
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id))
      return { ok: false, error: "that stream id is not valid" };
    if (sessions.has(id)) return { ok: false, error: "that stream is already open" };
    if (sessions.size >= MAX_SESSIONS)
      return { ok: false, error: "too many speech streams are open" };
    const allowed = gate("sarvam", kind === "stt" ? "ear" : "speaker");
    if (!allowed.ok) return allowed;
    const spec = kind === "stt" ? buildSttUrl(options) : buildTtsSession(options);
    if (!spec.ok) return spec;
    let socket;
    try {
      socket = new WebSocketImpl(spec.url, { headers: { "api-subscription-key": allowed.key } });
    } catch (error) {
      return {
        ok: false,
        error: `could not connect (${scrub(error?.message || error, allowed.key)})`,
      };
    }
    socket.binaryType = "arraybuffer";
    const session = {
      socket,
      kind,
      key: allowed.key,
      timer: null,
      cfg: spec.config?.data,
      // "connecting" until the socket's own open event; a send or a ready signal before that is refused.
      state: "connecting",
      waiters: [],
      openTimer: null,
    };
    sessions.set(id, session);
    const parse = kind === "stt" ? parseSttEvent : parseTtsEvent;
    const settle = (result) => {
      clearTimeoutImpl(session.openTimer);
      session.openTimer = null;
      for (const waiter of session.waiters.splice(0)) waiter(result);
    };
    session.openTimer = setTimeoutImpl(() => {
      if (session.state !== "connecting") return;
      // Settle first (so the reason is the timeout, not the close it causes), then drop the socket.
      finish(1006, "the connection did not open in time");
      try {
        socket.close(1000);
      } catch {
        /* already closing */
      }
    }, openTimeoutMs);
    session.openTimer?.unref?.();
    socket.addEventListener("open", () => {
      if (!sessions.has(id) || session.state !== "connecting") return;
      session.state = "open";
      if (kind === "tts" && spec.config) socket.send(JSON.stringify(spec.config));
      session.timer = setIntervalImpl(() => {
        if (socket.readyState === 1)
          socket.send(JSON.stringify(kind === "stt" ? { event: "ping" } : { type: "ping" }));
      }, PING_MS);
      session.timer?.unref?.();
      settle({ ok: true });
      handlers.onOpen?.();
    });
    socket.addEventListener("message", (event) => {
      const raw = typeof event.data === "string" ? event.data : "";
      if (!raw || raw.length > MAX_MESSAGE) return;
      let json;
      try {
        json = JSON.parse(raw);
      } catch {
        return;
      }
      const next = parse(json);
      if (next) handlers.onEvent?.(next);
    });
    const finish = (code, reason) => {
      if (!sessions.has(id)) return;
      clearIntervalImpl(session.timer);
      const neverOpened = session.state === "connecting";
      session.state = "closed";
      sessions.delete(id);
      const verdict = classifyClose(code);
      settle({
        ok: false,
        error: neverOpened
          ? `the stream closed before it opened (${scrub(reason || verdict.reason, session.key)})`
          : "the stream closed",
      });
      handlers.onClose?.({
        code: Number(code) || 0,
        retry: verdict.retry,
        reason: scrub(reason || verdict.reason, session.key),
      });
    };
    socket.addEventListener("close", (event) => finish(event?.code, event?.reason));
    socket.addEventListener("error", () => finish(1011, "the connection failed"));
    return { ok: true, id, kind };
  }

  /**
   * Resolves when the socket's own open event has happened ({ok: true}), or when it closed or timed out first
   * ({ok: false, error}). The renderer is told "ready" from this, never from the request having been accepted.
   */
  function whenOpen(id) {
    const session = sessions.get(id);
    if (!session) return Promise.resolve({ ok: false, error: "that stream is not open" });
    if (session.state === "open") return Promise.resolve({ ok: true });
    return new Promise((resolve) => session.waiters.push(resolve));
  }

  function send(id, message) {
    const session = sessions.get(id);
    if (!session) return { ok: false, error: "that stream is not open" };
    if (session.state === "connecting")
      return { ok: false, error: "that stream is still connecting" };
    if (session.socket.readyState !== 1) return { ok: false, error: "that stream is not open" };
    const m = message || {};
    let frame = null;
    if (session.kind === "stt") {
      if (m.type === "audio") {
        const audio = String(m.audioBase64 ?? "");
        if (!audio || audio.length > MAX_AUDIO_B64)
          return { ok: false, error: "that audio chunk is the wrong size" };
        frame = { event: "audio_input", audio };
      } else if (m.type === "end") frame = { event: "end" };
      else if (m.type === "flush") frame = { event: "flush" };
    } else if (m.type === "text") {
      const text = String(m.text ?? "").trim();
      if (!text || text.length > MAX_TEXT)
        return { ok: false, error: `send 1 to ${MAX_TEXT} characters at a time` };
      frame = { type: "text", data: { text } };
    } else if (m.type === "flush") frame = { type: "flush" };
    else if (m.type === "config" && session.cfg) {
      // A new language or pace on the open socket. The provider flushes buffered text first, so a clause already
      // sent is made with the old setting. Only these two may change; the voice and model stay as opened.
      const language = String(m.language ?? session.cfg.language_code);
      if (!TTS_LANGS.test(language))
        return { ok: false, error: "name the language as hi-IN or en-IN" };
      const next = { ...session.cfg, language_code: language };
      const pace = Number(m.pace);
      if (Number.isFinite(pace) && Math.abs(pace - 1) > 0.01)
        next.pace = Math.min(2, Math.max(0.5, Math.round(pace * 100) / 100));
      else delete next.pace;
      session.cfg = next;
      frame = { type: "config", data: next };
    }
    if (!frame) return { ok: false, error: "that message is not allowed on this stream" };
    session.socket.send(JSON.stringify(frame));
    return { ok: true };
  }

  function close(id) {
    const session = sessions.get(id);
    if (!session) return { ok: true };
    try {
      session.socket.close(1000);
    } catch {
      /* already closing */
    }
    return { ok: true };
  }

  const count = () => sessions.size;
  return { open, whenOpen, send, close, count };
}

module.exports = {
  createSarvamStreams,
  buildSttUrl,
  buildTtsSession,
  parseSttEvent,
  parseTtsEvent,
  classifyClose,
  cleanKeyterms,
  codecCapabilities,
  OPEN_TIMEOUT_MS,
  HOST,
};
