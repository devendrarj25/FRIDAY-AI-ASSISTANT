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
const { createGeminiAdapter, renewalAfterMs } = require("./realtime-adapters.cjs");

/** A Gemini resumption handle is kept this long after a connection closes, so a renewal resumes the same talk. */
const RESUME_KEEP_MS = 10 * 60_000;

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

/** Live models this pipe can open (a plain Live session, not the duplex, translate or transcribe-only ones). */
const GEMINI_LIVE_MODEL = /^gemini-[a-z0-9.-]*(live|native-audio)[a-z0-9.-]*$/;
const NOT_A_TALK = /(duplex|translate|transcribe)/;

/**
 * The default Gemini Live model: the newest one the provider's own list names that the billing firewall calls free
 * (`isFree`, electron/model-access.cjs per model), a released one before a preview, the highest version first. Read at
 * run time, never pinned; null when the list names none (the owner then names one).
 * @param {Array<{ name?: unknown, id?: unknown, supportedGenerationMethods?: unknown }>} rows
 * @param {(model: string) => boolean} isFree
 */
function pickLiveModel(rows, isFree = () => false) {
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
  if (!ids.length) return null;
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
  return ids[0];
}

const scrub = (text, key) => {
  const raw = String(text ?? "");
  return key ? raw.split(key).join("[key]") : raw;
};

function createRealtimeSessions({ WebSocketImpl = globalThis.WebSocket } = {}) {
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
  const now = () => Date.now();
  const keepHandle = (id) => {
    const adapter = adapters.get(id);
    const provider = providerOf.get(id);
    const handle = adapter?.resumeHandle?.();
    if (provider && handle) resume.set(provider, { handle, at: now() });
  };
  const freshHandle = (provider) => {
    const row = resume.get(provider);
    if (!row) return "";
    if (now() - row.at > RESUME_KEEP_MS) {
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
    socket.addEventListener("open", () => handlers.onOpen?.());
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
    socket.addEventListener("close", () => {
      // A socket that was replaced (the header try that fell back to the query) says nothing more.
      if (open.has(id) && open.get(id) !== socket) return;
      if (open.get(id) === socket) keepHandle(id);
      open.delete(id);
      adapters.delete(id);
      providerOf.delete(id);
      handlers.onClose?.("closed");
    });
    socket.addEventListener("error", () => {
      if (open.get(id) === socket) handlers.onClose?.("error");
    });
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
    const provider = Object.hasOwn(CLOUD_REALTIME, providerId) ? CLOUD_REALTIME[providerId] : null;
    if (!provider) return { ok: false, error: "that provider has no realtime connection here" };
    if (!MODEL_ID.test(String(model || "")))
      return { ok: false, error: "name the realtime model to use (letters, digits, . _ : -)" };
    if (!apiKey || typeof apiKey !== "string")
      return { ok: false, error: "no provider key is saved" };
    if (open.size >= 1) return { ok: false, error: "a realtime session is already open" };
    closedByOwner.delete(id);
    const adapterFor = () =>
      provider.adapter ? provider.adapter(model, freshHandle(providerId)) : null;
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
    if (!provider.queryUrl) {
      attach(id, socket, handlers, adapterFor());
      providerOf.set(id, providerId);
      return {
        ok: true,
        provider: providerId,
        host: provider.host,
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
      onClose: (reason) => {
        // Only a socket that never opened, was not closed by FRIDAY and was not tried twice falls back once.
        if (opened || retried || closedByOwner.has(id)) return handlers.onClose?.(reason);
        retried = true;
        const first = socket;
        let again;
        try {
          again = new WebSocketImpl(provider.queryUrl(model, apiKey), { headers: {} });
        } catch (error) {
          return handlers.onClose?.(`error: ${scrub(error?.message || error, apiKey)}`);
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
      renewAfterMs: renewalAfterMs(providerId, model),
    };
  }

  function send(id, event) {
    const socket = open.get(id);
    if (!socket || socket.readyState !== 1) return { ok: false, error: "the session is not open" };
    const adapter = adapters.get(id);
    const messages = adapter ? adapter.encode(event) : [event];
    for (const message of messages) {
      const text = JSON.stringify(message);
      if (text.length > MAX_MESSAGE) return { ok: false, error: "that message is too large" };
      socket.send(text);
    }
    return { ok: true };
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
  pickLiveModel,
  renewalAfterMs,
  RESUME_KEEP_MS,
};
