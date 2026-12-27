/**
 * The Gemini streaming ear in the main process: one socket that takes the microphone's words and gives them back as text
 * while he speaks (`gemini-transcribe-live-…`, read from the provider's list at run time, only a model proven free or
 * covered by paid access). It answers the same calls and gives the same events as the Sarvam stream
 * (electron/sarvam-stream.cjs), so the renderer reads both with one consumer (voice-engine/sarvam-realtime-stt.ts).
 *
 * The socket, the first message and the close reasons are those of electron/realtime-session.cjs. What is added here:
 *   · the settled words of one utterance can come in pieces; they are joined and given once the pieces stop;
 *   · a session may last 10 minutes and dies after 2 without a message (official pages, 2026-12-26): it is closed after
 *     90 s without speech and, before the limit, in a pause between two utterances. Both read `idle`: the next speech
 *     opens a new one, and nothing is wrong.
 * The key stays here and is in no text. Not run against a live account.
 */
const { createRealtimeSessions, GEMINI_EAR } = require("./realtime-session.cjs");

const OPEN_LIMIT_MS = 8_000;
const IDLE_CLOSE_MS = 90_000;
const RENEW_AFTER_MS = 9 * 60_000;
/** How long after the last settled piece the utterance is whole. */
const SETTLE_MS = 250;
const MAX_AUDIO_B64 = 512 * 1024;

/**
 * @param {{
 *   gate: (facts?: { model?: string }) => { ok: boolean, key?: string, error?: string },
 *   model: (key: string) => Promise<string | null>,
 *   sessions?: ReturnType<typeof createRealtimeSessions>,
 *   setTimer?: (fn: () => void, ms: number) => any,
 *   clearTimer?: (handle: any) => void,
 *   now?: () => number,
 * }} deps
 */
function createGeminiEar({
  gate,
  model,
  sessions = createRealtimeSessions({ providers: { gemini: GEMINI_EAR } }),
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  now = Date.now,
}) {
  /** @type {Map<string, any>} */
  const streams = new Map();
  let opening = "";

  const arm = (fn, ms) => {
    const handle = setTimer(fn, ms);
    handle?.unref?.();
    return handle;
  };

  async function open(id, options = {}, handlers = {}) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id))
      return { ok: false, error: "that stream id is not valid" };
    if (streams.size || opening) return { ok: false, error: "that stream is already open" };
    const first = gate();
    if (!first.ok) return { ok: false, error: first.error };
    opening = id;
    const named = await model(first.key).catch(() => null);
    if (opening !== id) return { ok: false, error: "that stream was closed" };
    opening = "";
    if (!named) return { ok: false, error: "no free streaming ear is listed for this key" };
    // The settings may have changed while the list was read, and the billing firewall is asked for this very model.
    const allowed = gate({ model: named });
    if (!allowed.ok) return { ok: false, error: allowed.error };
    const stream = {
      ready: false,
      settle: null,
      idle: null,
      text: "",
      bornAt: now(),
      waiter: null,
      limit: null,
      done: false,
    };
    streams.set(id, stream);

    const quiet = () => {
      clearTimer(stream.idle);
      stream.idle = arm(() => finish("idle"), IDLE_CLOSE_MS);
    };
    const finish = (reason, info = {}) => {
      if (stream.done) return;
      stream.done = true;
      for (const timer of [stream.settle, stream.idle, stream.limit]) clearTimer(timer);
      if (stream.text) handlers.onEvent?.({ type: "final", text: stream.text });
      stream.text = "";
      streams.delete(id);
      sessions.close(id);
      stream.waiter?.({ ok: false, error: info.reason || reason });
      // A drop of the line is worth another try; an idle close, a refused key and a used-up limit are not.
      const refused = /api key|permission|quota|limit|exhausted|not found|not supported/i.test(
        info.reason || "",
      );
      if (stream.ready)
        handlers.onClose?.({
          code: info.code || 0,
          reason: reason === "idle" ? "idle" : info.reason || "the connection closed",
          retry: reason !== "idle" && !refused,
        });
    };
    stream.finish = finish;
    stream.told = (info) => handlers.onClose?.(info);

    const settled = () => {
      const text = stream.text.replace(/\s+/g, " ").trim();
      stream.text = "";
      if (text) handlers.onEvent?.({ type: "final", text });
      if (now() - stream.bornAt >= RENEW_AFTER_MS) finish("idle");
    };
    const started = sessions.startCloud(id, "gemini", named, allowed.key, {
      onEvent: (event) => {
        if (stream.done) return;
        if (event.type === "session.created") {
          stream.ready = true;
          clearTimer(stream.limit);
          stream.waiter?.({ ok: true });
          stream.waiter = null;
          handlers.onOpen?.();
          quiet();
          return;
        }
        if (event.type === "partial") {
          // The words go on: a piece that already settled belongs to the same sentence.
          clearTimer(stream.settle);
          if (stream.text) stream.settle = arm(settled, SETTLE_MS * 4);
          handlers.onEvent?.({
            type: "partial",
            text: `${stream.text}${stream.text ? " " : ""}${event.text}`.trim(),
          });
          return;
        }
        if (event.type === "final") {
          stream.text = `${stream.text}${event.text}`;
          clearTimer(stream.settle);
          stream.settle = arm(settled, SETTLE_MS);
          return;
        }
        if (event.type === "go-away") {
          stream.bornAt = Number.NEGATIVE_INFINITY; // closed after the sentence in hand
          return;
        }
        if (event.type === "error") handlers.onEvent?.(event);
      },
      onClose: (_why, info) => finish("closed", info || {}),
    });
    if (!started.ok) {
      stream.done = true;
      streams.delete(id);
      return { ok: false, error: started.error };
    }
    const ready = new Promise((resolve) => {
      stream.waiter = resolve;
      stream.limit = arm(
        () => finish("closed", { reason: "the provider did not answer in time" }),
        OPEN_LIMIT_MS,
      );
    });
    sessions.send(id, {
      type: "session.update",
      session: { vocabulary: Array.isArray(options.keyterms) ? options.keyterms : [] },
    });
    stream.touch = quiet;
    const answer = await ready;
    return answer.ok ? { ok: true, id, kind: "stt", model: named } : answer;
  }

  function send(id, message) {
    const stream = streams.get(id);
    if (!stream?.ready) return { ok: false, error: "that stream is not open" };
    if (message?.type === "audio") {
      const audio = String(message.audioBase64 ?? "");
      if (!audio || audio.length > MAX_AUDIO_B64)
        return { ok: false, error: "that audio chunk is the wrong size" };
      stream.touch();
      return sessions.send(id, { type: "input_audio_buffer.append", audio });
    }
    if (message?.type === "end" || message?.type === "flush")
      return sessions.send(id, { type: "input_audio_buffer.pause" });
    return { ok: false, error: "that message is not allowed on this stream" };
  }

  function close(id, tell = false) {
    if (opening === id) opening = "";
    const stream = streams.get(id);
    if (stream) {
      stream.text = "";
      stream.done = true;
      for (const timer of [stream.settle, stream.idle, stream.limit]) clearTimer(timer);
      streams.delete(id);
      sessions.close(id, { forget: true });
      stream.waiter?.({ ok: false, error: "that stream was closed" });
      // Closed from here and not by the page: it is told, as after a silence, so his next words may open a new one.
      try {
        if (tell && stream.ready) stream.told({ code: 0, reason: "idle", retry: false });
      } catch {
        /* the page is gone: there is nobody to tell */
      }
    }
    return { ok: true };
  }

  return {
    open,
    send,
    close,
    has: (id) => streams.has(id) || opening === id,
    /** Privacy on, Stop everything, leaving Auto: nothing stays connected. */
    closeAll: () => {
      opening = "";
      for (const id of [...streams.keys()]) close(id, true);
    },
    count: () => streams.size,
  };
}

module.exports = { createGeminiEar, IDLE_CLOSE_MS, RENEW_AFTER_MS, SETTLE_MS, OPEN_LIMIT_MS };
