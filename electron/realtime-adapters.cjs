/**
 * Wire translators for realtime providers whose messages are not the OpenAI style.
 *
 * FRIDAY's session code (`realtime-protocol.ts`) speaks one vocabulary. An adapter turns those client events into the
 * provider's own messages and the provider's messages back into that vocabulary, so the session code never learns
 * a second protocol. `encode` returns the wire messages to send now; `decode` returns the events to hand on and any
 * wire messages to send in reply (queued audio is released the moment the provider says it is ready).
 *
 * Gemini Live, from Google's own SDK source (googleapis/js-genai, read 2026-11-07) and the Live API reference:
 *   address  wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=<key>
 *   first    { setup: { model: "models/<model>", generationConfig: { responseModalities, speechConfig? }, systemInstruction } }
 *   audio in { realtimeInput: { audio: { data, mimeType } } }, PCM16 little-endian at 16 kHz
 *   server   { setupComplete } and { serverContent: { modelTurn.parts[].inlineData, interrupted, turnComplete,
 *            inputTranscription, outputTranscription } }, audio out PCM16 at 24 kHz
 * Confirmed: the SDK accepts any audio mimeType that starts with `audio/` (`tAudioBlob`), and a Blob is { data, mimeType }.
 * Not confirmed: that the `;rate=16000` parameter is what the service wants (it is the documented convention) and the
 * shape of speechConfig, which is only sent when the owner sets a voice and is not set by the app. Neither has been
 * run against a live account.
 *
 * Session management and capabilities, from aistudio.google.com/docs/live-api/capabilities, /session-management and
 * /tools (read 2026-12-20):
 *   · `speechConfig.languageCode` is accepted only by gemini-live-1, gemini-4-live and gemini-3.8-live(-extended-thinking);
 *     Hindi is `hi` (no `hi-IN`). English is left to the model (a regional English code is not confirmed).
 *   · `contextWindowCompression: { slidingWindow: {} }` lifts the 15 min audio cap; `sessionResumption: { handle }`
 *     resumes after a renewal, with `sessionResumptionUpdate.newHandle` from the server; `goAway.timeLeft` warns
 *     before the server closes the connection (about 60 min on gemini-live-1 / gemini-4-live, about 10 min on older
 *     Live models).
 *   · `realtimeInputConfig.automaticActivityDetection` with `silenceDurationMs` (500-800 recommended) and
 *     `prefixPaddingMs`; `inputAudioTranscription.customVocabulary` takes a list of words (best at 100 or fewer).
 *   · tools: `tools: [{ functionDeclarations }]` in the setup; the server sends `toolCall.functionCalls[{ id, name,
 *     args }]` and `toolCallCancellation.ids`; the client answers `toolResponse.functionResponses[{ id, name, response }]`.
 *   · `proactivity`/`enableAffectiveDialog` are rejected by gemini-live-1 and the newer Live models, so they are never sent.
 */
const MAX_QUEUED_AUDIO = 64;
/** Voice activity detection for a spoken turn: the page recommends 500-800 ms of silence. */
const GEMINI_VAD = Object.freeze({ silenceDurationMs: 600, prefixPaddingMs: 300 });
/** At most this many vocabulary words are sent (the page: results are best with 100 or fewer). */
const MAX_VOCABULARY = 100;
/** Models whose setup accepts `speechConfig.languageCode` (capabilities page, 2026-12-20). */
const LANGUAGE_CODE_MODEL = /^(gemini-live-1|gemini-4-live|gemini-3\.8-live)(\b|-|$)/i;

/**
 * The Gemini language code for a turn language: Hindi is `hi`; anything else is left to the model (null), because
 * only `hi` is confirmed and a code the service does not know would fail the whole setup.
 */
function geminiLanguageCode(language) {
  return /^hi(-|$)/i.test(String(language || "")) ? "hi" : null;
}

/**
 * How long a realtime connection is kept before FRIDAY renews it itself, by provider and model (milliseconds):
 * Gemini Live connections last about 60 min on gemini-live-1 and gemini-4-live and about 10 min on older Live models
 * (session-management page, 2026-12-20); OpenAI Realtime ends a session at 60 min (official guide, 2026-11-08). A
 * renewal comes a few minutes early. xAI states no limit on the pages read: the OpenAI number is used. The renderer
 * twin is `renewalAfterMs` in src/lib/friday/realtime-protocol.ts.
 */
function renewalAfterMs(provider, model = "") {
  if (provider === "gemini")
    return /^(gemini-live-1|gemini-4-live)(-|$)/i.test(String(model || ""))
      ? 55 * 60_000
      : 9 * 60_000;
  return 55 * 60_000;
}

/** One function declaration as the Live setup takes it; anything without a plain name is dropped. */
function functionDeclaration(tool) {
  const name = String(tool?.name || "");
  if (!/^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/.test(name)) return null;
  return {
    name,
    ...(tool.description ? { description: String(tool.description).slice(0, 1000) } : {}),
    ...(tool.parameters && typeof tool.parameters === "object"
      ? { parameters: tool.parameters }
      : {}),
  };
}

function createGeminiAdapter({ model, inputRate = 16000, resumeHandle = "" }) {
  let setupSent = false;
  /** The newest resumption handle the server gave; a renewal passes it to the next adapter. */
  let handle = typeof resumeHandle === "string" ? resumeHandle : "";
  let ready = false;
  let turnOpen = false;
  let heard = "";
  /** Audio that arrived before the provider said it was ready; bounded, newest kept. */
  const queued = [];

  const audioMessage = (data) => ({
    realtimeInput: { audio: { data, mimeType: `audio/pcm;rate=${inputRate}` } },
  });

  function encode(event) {
    switch (event?.type) {
      case "session.update": {
        if (setupSent) return [];
        setupSent = true;
        const session = event.session || {};
        const generationConfig = { responseModalities: ["AUDIO"] };
        const languageCode = LANGUAGE_CODE_MODEL.test(String(model || ""))
          ? geminiLanguageCode(session.language)
          : null;
        if (session.voice || languageCode) {
          generationConfig.speechConfig = {
            ...(session.voice
              ? { voiceConfig: { prebuiltVoiceConfig: { voiceName: String(session.voice) } } }
              : {}),
            ...(languageCode ? { languageCode } : {}),
          };
        }
        const vocabulary = (Array.isArray(session.vocabulary) ? session.vocabulary : [])
          .map((word) =>
            String(word || "")
              .trim()
              .slice(0, 60),
          )
          .filter(Boolean)
          .slice(0, MAX_VOCABULARY);
        const setup = {
          model: `models/${model}`,
          generationConfig,
          inputAudioTranscription: vocabulary.length ? { customVocabulary: vocabulary } : {},
          outputAudioTranscription: {},
          realtimeInputConfig: { automaticActivityDetection: { ...GEMINI_VAD } },
          contextWindowCompression: { slidingWindow: {} },
          sessionResumption: handle ? { handle } : {},
        };
        if (session.instructions)
          setup.systemInstruction = { parts: [{ text: String(session.instructions) }] };
        const declarations = (Array.isArray(session.tools) ? session.tools : [])
          .map(functionDeclaration)
          .filter(Boolean);
        if (declarations.length) setup.tools = [{ functionDeclarations: declarations }];
        return [{ setup }];
      }
      case "input_audio_buffer.append": {
        const message = audioMessage(String(event.audio || ""));
        if (ready) return [message];
        queued.push(message);
        if (queued.length > MAX_QUEUED_AUDIO) queued.shift();
        return [];
      }
      // FRIDAY's answer to a function call, after its own tool gate and approvals ran in the main process.
      case "tool.response": {
        const responses = (Array.isArray(event.responses) ? event.responses : [])
          .filter((r) => r && typeof r.id === "string" && typeof r.name === "string")
          .map((r) => ({
            id: r.id,
            name: r.name,
            response:
              r.response && typeof r.response === "object"
                ? r.response
                : { result: String(r.response ?? "") },
          }));
        return responses.length ? [{ toolResponse: { functionResponses: responses } }] : [];
      }
      // Gemini ends a turn on its own voice detection and stops itself when new audio arrives; there is no
      // commit, response request, cancel or truncate message to send.
      default:
        return [];
    }
  }

  function decode(message) {
    const events = [];
    const replies = [];
    if (!message || typeof message !== "object") return { events, replies };
    if (message.setupComplete !== undefined && !ready) {
      ready = true;
      events.push({ type: "session.created" });
      replies.push(...queued.splice(0));
    }
    const content = message.serverContent;
    if (content && typeof content === "object") {
      if (content.interrupted === true) {
        turnOpen = false;
        events.push({ type: "input_audio_buffer.speech_started" });
      }
      const parts = Array.isArray(content.modelTurn?.parts) ? content.modelTurn.parts : [];
      for (const part of parts) {
        const data = part?.inlineData?.data;
        if (typeof data !== "string" || !data) continue;
        if (!turnOpen) {
          turnOpen = true;
          events.push({ type: "response.created" });
        }
        events.push({ type: "response.audio.delta", delta: data });
      }
      const said = content.outputTranscription?.text;
      if (typeof said === "string" && said)
        events.push({ type: "response.audio_transcript.delta", delta: said });
      const heardNow = content.inputTranscription?.text;
      if (typeof heardNow === "string" && heardNow) {
        heard = `${heard}${heardNow}`.slice(-2000);
        events.push({
          type: "conversation.item.input_audio_transcription.completed",
          transcript: heard,
        });
      }
      if (content.turnComplete === true) {
        turnOpen = false;
        heard = "";
        events.push({ type: "response.done" });
      }
    }
    const update = message.sessionResumptionUpdate;
    if (update && typeof update === "object" && update.resumable !== false) {
      if (typeof update.newHandle === "string" && update.newHandle) handle = update.newHandle;
    }
    if (message.goAway && typeof message.goAway === "object") {
      const left = /^(\d+(?:\.\d+)?)s$/.exec(String(message.goAway.timeLeft || ""));
      events.push({
        type: "session.go_away",
        timeLeftMs: left ? Math.round(Number(left[1]) * 1000) : 0,
      });
    }
    const calls = message.toolCall?.functionCalls;
    if (Array.isArray(calls)) {
      const list = calls
        .filter((call) => call && typeof call.name === "string")
        .map((call) => ({
          id: String(call.id || ""),
          name: call.name,
          args: call.args && typeof call.args === "object" ? call.args : {},
        }));
      if (list.length) events.push({ type: "response.function_call", calls: list });
    }
    const cancelled = message.toolCallCancellation?.ids;
    if (Array.isArray(cancelled) && cancelled.length)
      events.push({ type: "response.function_call_cancelled", ids: cancelled.map(String) });
    if (message.error && typeof message.error === "object") {
      events.push({
        type: "error",
        error: { message: String(message.error.message || "the provider reported an error") },
      });
    }
    return { events, replies };
  }

  return { encode, decode, inputRate, resumeHandle: () => handle };
}

module.exports = {
  createGeminiAdapter,
  MAX_QUEUED_AUDIO,
  GEMINI_VAD,
  MAX_VOCABULARY,
  geminiLanguageCode,
  renewalAfterMs,
};
