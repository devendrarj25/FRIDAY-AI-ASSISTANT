/**
 * The connection to a speech-to-speech engine: on this PC, or one named cloud provider.
 *
 * A realtime engine speaks the Realtime-style JSON events over a WebSocket. This is only the pipe: it opens one
 * connection, passes JSON events both ways and closes it. What the events mean, and whether a session may start
 * at all, is decided in the renderer (`realtime-protocol.ts`).
 *
 * `start` accepts only a loopback address (127.0.0.1, localhost or ::1).
 * `startCloud` accepts only a provider id from the fixed `CLOUD_REALTIME` table, never an address from the
 * renderer. It sends the API key as an Authorization header (the WebSocket built into Node and Electron accepts a
 * `headers` option; checked against a local server) and the key is handed in by the main process, which reads it
 * from the encrypted store. The key never reaches the renderer or a log, and an error text is scrubbed of it.
 * The cloud path is paid, sends microphone audio off this PC and is unverified against the live provider; the
 * conditions that allow it (paid access, a saved key, privacy mode off, this session's consent) are re-checked in
 * `main.cjs` before this file is called.
 */
const {
  createGeminiAdapter,
  createGeminiTranscribeAdapter,
  renewalAfterMs,
  MAX_QUEUED_AUDIO,
} = require("./realtime-adapters.cjs");

/** A Gemini resumption handle is kept this long after a connection closes, so a renewal resumes the same talk. */
const RESUME_KEEP_MS = 10 * 60_000;
/** gemini-live-1 keeps a session without a client for an hour (its model page, 2026-12-26); a little less is trusted. */
const RESUME_KEEP_LONG_MS = 55 * 60_000;
const resumeKeepMs = (model) =>
  /^gemini-live-1(-|$)/i.test(String(model || "")) ? RESUME_KEEP_LONG_MS : RESUME_KEEP_MS;
/** A socket that reported an error and never its close is counted as closed after this long. */
const ERROR_CLOSE_MS = 500;
/** The most of a provider's own close text that is passed on. */
const CLOSE_TEXT_MAX = 200;

const LOOPBACK = /^wss?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/i;
const MAX_MESSAGE = 4 * 1024 * 1024;
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;

/**
 * The only cloud realtime endpoints. The address is built here from a provider id and a model id. No paid model is
 * defaulted: a realtime model that costs money is named by the owner. For Gemini, main may pass the newest
 * free-proven Live model from `pickLiveModel` (the provider's list and electron/model-access.cjs, read at run time).
 */
const CLOUD_REALTIME = {
  openai: {
    label: "OpenAI Realtime",
    host: "api.openai.com",
    url: (model) => `wss://api.openai.com/v1/realtime?model=${encodeURIComponent(model)}`,
    // The current (GA) socket takes the key as a Bearer header only: that is all the official openai-node client
    // sends (read 2026-11-08). A preview model belongs to the older beta interface and still needs the beta header.
    headers: (key, model) => ({
      Authorization: `Bearer ${key}`,
      ...(/preview/i.test(String(model || "")) ? { "OpenAI-Beta": "realtime=v1" } : {}),
    }),
  },
};

CLOUD_REALTIME.xai = {
  label: "xAI Grok Voice",
  host: "api.x.ai",
  // Same event vocabulary as the OpenAI style. The default audio is 24 kHz PCM16 according to secondary sources
  // only (the xAI pages read do not state a format), so this entry is unverified.
  url: (model) => `wss://api.x.ai/v1/realtime?model=${encodeURIComponent(model)}`,
  headers: (key) => ({ Authorization: `Bearer ${key}` }),
};

const GEMINI_LIVE_ADDRESS =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";

CLOUD_REALTIME.gemini = {
  label: "Google Gemini Live",
  host: "generativelanguage.googleapis.com",
  // The key travels in the `x-goog-api-key` header (the WebSocket built into Node and Electron accepts a `headers`
  // option), so it is in no address. When a socket that sent the header closes before it ever opened, the session is
  // tried once more with the key in the query string, as Google's own SDK sends it. Either way it is never logged
  // and is scrubbed from every error text.
  url: () => GEMINI_LIVE_ADDRESS,
  headers: (key) => ({ "x-goog-api-key": key }),
  queryUrl: (_model, key) => `${GEMINI_LIVE_ADDRESS}?key=${encodeURIComponent(key)}`,
  adapter: (model, resumeHandle = "") => createGeminiAdapter({ model, resumeHandle }),
};

/** The streaming ear of the same service and key (electron/gemini-ear.cjs): not a talk, so it is a table of its own. */
const GEMINI_EAR = {
  ...CLOUD_REALTIME.gemini,
  label: "Google Gemini live transcription",
  adapter: (model) => createGeminiTranscribeAdapter({ model }),
};

/** Live models this pipe can open (a plain Live session, not the duplex, translate or transcribe-only ones). */
const GEMINI_LIVE_MODEL = /^gemini-[a-z0-9.-]*(live|native-audio)[a-z0-9.-]*$/;
const NOT_A_TALK = /(duplex|translate|transcribe)/;

/**
 * The Gemini Live models that may be used, best first: those the provider's own list names and the billing firewall
 * calls free (`isFree`, electron/model-access.cjs per model), a released one before a preview, the highest version
 * first. Read at run time, never pinned. The second one is what a used-up free limit of the first falls back to.
 * @param {Array<{ name?: unknown, id?: unknown, supportedGenerationMethods?: unknown }>} rows
 * @param {(model: string) => boolean} isFree
 * @returns {string[]}
 */
function pickLiveModels(rows, isFree = () => false) {
  const ids = (Array.isArray(rows) ? rows : [])
    .filter((row) => {
      const methods = row?.supportedGenerationMethods;
      return !Array.isArray(methods) || methods.includes("bidiGenerateContent");
    })
    .map((row) =>
      String(row?.name || row?.id || "")
        .replace(/^models\//, "")
        .toLowerCase(),
    )
    .filter((id) => GEMINI_LIVE_MODEL.test(id) && !NOT_A_TALK.test(id))
    .filter((id) => {
      try {
        return isFree(id) === true;
      } catch {
        return false;
      }
    });
  // "gemini-live-1" and "gemini-4-live" carry the version in a different place than "gemini-3.8-live".
  const version = (id) =>
    Number(/^gemini-live-(\d+(?:\.\d+)?)/.exec(id)?.[1]) * 10 ||
    Number(/^gemini-(\d+(?:\.\d+)?)/.exec(id)?.[1]) ||
    0;
  ids.sort(
    (a, b) =>
      Number(/preview/.test(a)) - Number(/preview/.test(b)) ||
      version(b) - version(a) ||
      a.localeCompare(b),
  );
  return [...new Set(ids)];
}

/** The first of `pickLiveModels`, or null when the list names none (the owner then names one). */
const pickLiveModel = (rows, isFree) => pickLiveModels(rows, isFree)[0] || null;

/** The newest streaming ear the list names that is proven free (`gemini-transcribe-live-…`), or null. */
function pickLiveEar(rows, isFree = () => false) {
  const ids = (Array.isArray(rows) ? rows : [])
    .map((row) =>
      String(row?.name || row?.id || "")
        .replace(/^models\//, "")
        .toLowerCase(),
    )
    .filter((id) => /^gemini-[a-z0-9.-]+$/.test(id) && /transcribe/.test(id) && /live/.test(id))
    .filter((id) => {
      try {
        return isFree(id) === true;
      } catch {
        return false;
      }
    });
  // "gemini-transcribe-live-1" follows "gemini-3.5-transcribe-live": the family that is named first is the newer one.
  const rank = (id) =>
    Number(/^gemini-transcribe-live-(\d+(?:\.\d+)?)/.exec(id)?.[1]) * 10 ||
    Number(/^gemini-(\d+(?:\.\d+)?)/.exec(id)?.[1]) ||
    0;
  ids.sort(
    (a, b) =>
      Number(/preview/.test(a)) - Number(/preview/.test(b)) ||
      rank(b) - rank(a) ||
      a.localeCompare(b),
  );
  return ids[0] || null;
}

/**
 * What a provider's close (code and its own text) says about the model it was asked for: `quota` and `model` mean the
 * next model may still answer, anything else has nothing to do with the model. The renderer's fuller reading of the same
 * text is `classifyLiveFailure` (src/lib/friday/voice-engine/live-status.ts).
 * @returns {"quota" | "model" | ""}
 */
function closedForModel(info) {
  const text = String(info?.reason || "").toLowerCase();
  if (/api key|api_key|permission|unregistered/.test(text)) return "";
  if (/quota|rate.?limit|resource.?exhausted|too many requests|\b429\b/.test(text)) return "quota";
  if (/not found|not supported|unsupported|not available|no longer|invalid argument/.test(text))
    return "model";
  return "";
}

/**
 * Models that just refused for a used-up limit or because they are gone: skipped for a while (1, 2, 4 ... 60 min for a
 * limit, a day for a model that is gone), so the next start takes the next one at once instead of the same refusal.
 */
function createModelRest({ now = Date.now } = {}) {
  /** @type {Map<string, { until: number, fails: number }>} */
  const rows = new Map();
  return {
    note(model, kind) {
      if (kind !== "quota" && kind !== "model") return;
      const fails = (rows.get(model)?.fails || 0) + 1;
      const wait =
        kind === "model" ? 24 * 60 * 60_000 : Math.min(60 * 60_000, 60_000 * 2 ** (fails - 1));
      rows.set(model, { until: now() + wait, fails });
    },
    worked: (model) => void rows.delete(model),
    resting: (model) => (rows.get(model)?.until || 0) > now(),
    clear: () => rows.clear(),
  };
}

const scrub = (text, key) => {
  const raw = String(text ?? "");
  return key ? raw.split(key).join("[key]") : raw;
};

function createRealtimeSessions({
  WebSocketImpl = globalThis.WebSocket,
  providers = CLOUD_REALTIME,
  now = Date.now,
} = {}) {
  /** @type {Map<string, any>} */
  const open = new Map();
  /** @type {Map<string, any>} */
  const adapters = new Map();
  /** The last Gemini resumption handle per provider, kept briefly after a close (never a key, never logged). */
  const resume = new Map();
  /** Which provider each open session talks to, so its handle is kept when it closes. */
  const providerOf = new Map();
  /** Sessions FRIDAY closed itself: their close is never mistaken for a refused header and retried. */
  const closedByOwner = new Set();
  /** The model of each open cloud session: a resumption handle belongs to the model that gave it. */
  const modelOf = new Map();
  /**
   * What was sent while the socket was still connecting: the newest settings and the newest audio, sent in order the
   * moment it opens. Without it the first message of every session, its setup, would be lost.
   * @type {Map<string, { setup: any, rest: any[] }>}
   */
  const waiting = new Map();
  const keepHandle = (id) => {
    const adapter = adapters.get(id);
    const provider = providerOf.get(id);
    const handle = adapter?.resumeHandle?.();
    if (provider && handle)
      resume.set(provider, { handle, at: now(), model: modelOf.get(id) || "" });
  };
  const freshHandle = (provider, model) => {
    const row = resume.get(provider);
    if (!row || row.model !== model) return "";
    if (now() - row.at > resumeKeepMs(model)) {
      resume.delete(provider);
      return "";
    }
    return row.handle;
  };

  /** Binary frames carry JSON for some providers (Gemini). Text and binary are read the same way, in order. */
  async function frameText(data) {
    if (typeof data === "string") return data;
    if (data && typeof data.text === "function") return data.size > MAX_MESSAGE ? "" : data.text();
    if (data instanceof ArrayBuffer)
      return data.byteLength > MAX_MESSAGE ? "" : Buffer.from(data).toString("utf8");
    return "";
  }

  function attach(id, socket, handlers, adapter = null) {
    open.set(id, socket);
    if (adapter) adapters.set(id, adapter);
    let chain = Promise.resolve();
    socket.addEventListener("open", () => {
      if (open.get(id) !== socket) return;
      const held = waiting.get(id);
      waiting.delete(id);
      if (held?.setup) deliver(id, held.setup);
      for (const event of held?.rest || []) deliver(id, event);
      handlers.onOpen?.();
    });
    socket.addEventListener("message", (event) => {
      chain = chain
        .then(async () => {
          const text = await frameText(event.data);
          if (!text || text.length > MAX_MESSAGE) return;
          let parsed;
          try {
            parsed = JSON.parse(text);
          } catch {
            return; // a frame that is not JSON is ignored
          }
          if (!adapter) return handlers.onEvent?.(parsed);
          const { events, replies } = adapter.decode(parsed);
          for (const reply of replies) {
            if (socket.readyState === 1) socket.send(JSON.stringify(reply));
          }
          for (const next of events) handlers.onEvent?.(next);
        })
        .catch(() => undefined);
    });
    let ended = false;
    let failed = null;
    const end = (event) => {
      if (ended) return;
      ended = true;
      clearTimeout(failed);
      // A socket that was replaced (the header try that fell back to the query) says nothing more.
      if (open.has(id) && open.get(id) !== socket) return;
      if (open.get(id) === socket) keepHandle(id);
      open.delete(id);
      adapters.delete(id);
      providerOf.delete(id);
      const code = Number(event?.code) || 0;
      const reason = String(event?.reason || "").slice(0, 1000);
      handlers.onClose?.(failed ? "error" : "closed", { code, reason });
      if (!open.has(id)) {
        waiting.delete(id);
        modelOf.delete(id);
      }
    };
    socket.addEventListener("close", end);
    // An error is followed by the close that carries the provider's code and words; the timer is for one that is not.
    socket.addEventListener("error", () => {
      if (open.get(id) !== socket || failed) return;
      failed = setTimeout(() => end(null), ERROR_CLOSE_MS);
      failed.unref?.();
    });
  }

  /** Translate one event for the session's provider and write it to its open socket. */
  function deliver(id, event) {
    const socket = open.get(id);
    const adapter = adapters.get(id);
    const messages = adapter ? adapter.encode(event) : [event];
    for (const message of messages) {
      const text = JSON.stringify(message);
      if (text.length > MAX_MESSAGE) return { ok: false, error: "that message is too large" };
      socket.send(text);
    }
    return { ok: true };
  }

  function start(id, url, handlers) {
    if (typeof WebSocketImpl !== "function")
      return { ok: false, error: "this runtime has no WebSocket client" };
    if (!LOOPBACK.test(String(url || ""))) {
      return {
        ok: false,
        error: "only an engine on this PC (127.0.0.1 or localhost) can be connected here",
      };
    }
    if (open.size >= 1) return { ok: false, error: "a realtime session is already open" };
    let socket;
    try {
      socket = new WebSocketImpl(url);
    } catch (error) {
      return { ok: false, error: `could not open the connection (${error?.message || error})` };
    }
    attach(id, socket, handlers);
    return { ok: true };
  }

  /** A cloud provider named in CLOUD_REALTIME. `apiKey` comes from the main process, never from the renderer. */
  function startCloud(id, providerId, model, apiKey, handlers) {
    if (typeof WebSocketImpl !== "function")
      return { ok: false, error: "this runtime has no WebSocket client" };
    const provider = Object.hasOwn(providers, providerId) ? providers[providerId] : null;
    if (!provider) return { ok: false, error: "that provider has no realtime connection here" };
    if (!MODEL_ID.test(String(model || "")))
      return { ok: false, error: "name the realtime model to use (letters, digits, . _ : -)" };
    if (!apiKey || typeof apiKey !== "string")
      return { ok: false, error: "no provider key is saved" };
    if (open.size >= 1) return { ok: false, error: "a realtime session is already open" };
    closedByOwner.delete(id);
    // The provider's own close text can repeat what it was sent: the key is taken out before anyone sees it.
    const outer = handlers;
    handlers = {
      ...outer,
      onClose: (reason, info) =>
        outer.onClose?.(reason, {
          code: info?.code || 0,
          reason: scrub(info?.reason, apiKey).slice(0, CLOSE_TEXT_MAX),
        }),
    };
    const adapterFor = () =>
      provider.adapter ? provider.adapter(model, freshHandle(providerId, model)) : null;
    let socket;
    try {
      socket = new WebSocketImpl(provider.url(model, apiKey), {
        headers: provider.headers(apiKey, model),
      });
    } catch (error) {
      return {
        ok: false,
        error: `could not open the connection (${scrub(error?.message || error, apiKey)})`,
      };
    }
    modelOf.set(id, model);
    if (!provider.queryUrl) {
      attach(id, socket, handlers, adapterFor());
      providerOf.set(id, providerId);
      return {
        ok: true,
        provider: providerId,
        host: provider.host,
        model,
        renewAfterMs: renewalAfterMs(providerId, model),
      };
    }
    // Header first; a socket that closes before it ever opened is tried once more with the key in the query.
    let opened = false;
    let retried = false;
    const firstHandlers = {
      ...handlers,
      onOpen: () => {
        opened = true;
        handlers.onOpen?.();
      },
      onClose: (reason, info) => {
        // Only a socket that never opened, was not closed by FRIDAY and was not tried twice falls back once.
        if (opened || retried || closedByOwner.has(id)) return handlers.onClose?.(reason, info);
        retried = true;
        const first = socket;
        let again;
        try {
          again = new WebSocketImpl(provider.queryUrl(model, apiKey), { headers: {} });
        } catch (error) {
          return handlers.onClose?.("error", {
            code: 0,
            reason: String(error?.message || error),
          });
        }
        socket = again;
        attach(id, again, handlers, adapterFor());
        providerOf.set(id, providerId);
        try {
          first.close();
        } catch {
          /* already closed */
        }
      },
    };
    attach(id, socket, firstHandlers, adapterFor());
    providerOf.set(id, providerId);
    return {
      ok: true,
      provider: providerId,
      host: provider.host,
      model,
      renewAfterMs: renewalAfterMs(providerId, model),
    };
  }

  /** Send one event. While the socket is still connecting it is held (`queued: true`) and sent when it opens. */
  function send(id, event) {
    const socket = open.get(id);
    if (!socket) return { ok: false, error: "the session is not open" };
    if (socket.readyState === 0) {
      const held = waiting.get(id) || { setup: null, rest: [] };
      waiting.set(id, held);
      if (event?.type === "session.update") held.setup = event;
      else {
        held.rest.push(event);
        if (held.rest.length > MAX_QUEUED_AUDIO) held.rest.shift();
      }
      return { ok: true, queued: true };
    }
    if (socket.readyState !== 1) return { ok: false, error: "the session is not open" };
    return deliver(id, event);
  }

  /**
   * Close one session. `forget: true` (privacy mode turned on, Stop everything, leaving Auto) also drops the kept
   * resumption handle, so the next session starts a fresh talk.
   */
  function close(id, { forget = false } = {}) {
    const socket = open.get(id);
    const provider = providerOf.get(id);
    if (forget) {
      if (provider) resume.delete(provider);
      else resume.clear();
    }
    if (!socket) return { ok: true };
    closedByOwner.add(id);
    if (!forget) keepHandle(id);
    open.delete(id);
    adapters.delete(id);
    providerOf.delete(id);
    modelOf.delete(id);
    waiting.delete(id);
    try {
      socket.close();
    } catch {
      /* already closed */
    }
    return { ok: true };
  }

  /** Close every session (privacy mode turned on, Stop everything, leaving Auto): `forget` drops the resumption handles. */
  function closeAll({ forget = false } = {}) {
    for (const id of [...open.keys()]) close(id, { forget });
    if (forget) resume.clear();
    return { ok: true };
  }

  return {
    start,
    startCloud,
    send,
    close,
    closeAll,
    count: () => open.size,
    forgetResume: () => resume.clear(),
    LOOPBACK,
  };
}

/**
 * The main process's own gate for a cloud realtime session, checked again here whatever the renderer said: the owner's
 * yes for this session, Keep speech on this PC off, a model named, and the billing firewall per model. A model the
 * billing record proves free (`isFree(provider, model)`, electron/model-access.cjs modelFreeOnEvidence) passes without
 * the paid unlock; an unknown or paid model needs it. A renderer's own `freeProven` is never trusted.
 * @returns {{ ok: true, free: boolean } | { ok: false, error: string }}
 */
function cloudOpenGate({ consent, privacyOn, paid, provider, model, isFree = () => false } = {}) {
  if (consent !== true)
    return { ok: false, error: "you have not said yes to sending audio for this session" };
  if (privacyOn === true) return { ok: false, error: "Keep speech on this PC is on" };
  const named = String(model || "").trim();
  if (!named)
    return { ok: false, error: "no free realtime model is listed; name the model to use" };
  let free = false;
  try {
    free = isFree(String(provider || ""), named) === true;
  } catch {
    free = false;
  }
  if (free) return { ok: true, free: true };
  if (!paid || paid.allowed !== true)
    return { ok: false, error: String(paid?.reason || "paid models are switched off") };
  return { ok: true, free: false };
}

module.exports = {
  createRealtimeSessions,
  cloudOpenGate,
  LOOPBACK,
  CLOUD_REALTIME,
  GEMINI_EAR,
  pickLiveModel,
  pickLiveModels,
  pickLiveEar,
  closedForModel,
  createModelRest,
  renewalAfterMs,
  RESUME_KEEP_MS,
};
