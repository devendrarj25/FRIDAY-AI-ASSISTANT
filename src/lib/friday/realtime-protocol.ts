/**
 * FRIDAY · realtime speech session protocol (no network in this file)
 *
 * The event shapes of a Realtime-style speech-to-speech session (the OpenAI Realtime wire format, which local
 * servers also copy): what FRIDAY sends (session settings, microphone audio, barge-in) and how what comes back
 * (audio, transcripts, errors) changes the session's state. It is a pure state machine so it can be tested with
 * scripted events, and a transport (a WebSocket in the main process, started only by the owner) can drive it
 * later. Nothing here opens a socket or a microphone.
 *
 * The gate decides whether a session may start at all. A cloud engine sends microphone audio off this PC, so
 * it needs paid access (or a model free on official evidence), a saved key, privacy mode off, Auto mode, and the
 * owner's yes for this session.
 * A local engine must be on loopback. Neither is ever on by default.
 */

export type RealtimeServerEvent = { type: string; [key: string]: unknown };

export type SessionState = "idle" | "listening" | "thinking" | "speaking" | "failed" | "closed";

export type RealtimeSession = {
  state: SessionState;
  /** Assistant audio received for the current response, as base64 PCM16 chunks, oldest first. */
  audio: string[];
  assistantText: string;
  heardText: string;
  itemId: string | null;
  /** Milliseconds of assistant audio played so far, set by the player; used to truncate on barge-in. */
  playedMs: number;
  error: string | null;
};

export const newSession = (): RealtimeSession => ({
  state: "idle",
  audio: [],
  assistantText: "",
  heardText: "",
  itemId: null,
  playedMs: 0,
  error: null,
});

/** The PCM16 mono audio the session expects, as base64. `samples` are floats in -1..1. */
export function pcm16Base64(samples: Float32Array): string {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  samples.forEach((sample, i) => {
    const clamped = Math.max(-1, Math.min(1, sample));
    view.setInt16(i * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
  });
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export type SessionSettings = {
  instructions: string;
  voice?: string;
  /**
   * Who ends the owner's turn: the server (the default; it hears the pause and answers by itself) or, with `false`, the
   * caller, who then sends `commit` and `respond`. With neither the engine would listen and never answer.
   */
  serverVad?: boolean;
  /** Write down what the owner said. Off after an engine refused the field: the talk itself works without it. */
  transcribe?: boolean;
  /** The turn's speaking language (hi-IN, en-IN); only the Gemini shape sends it, and only where the model takes it. */
  language?: string;
  /** Words the ear should expect (the owner's name, the wake word, FRIDAY); Gemini shape only. */
  vocabulary?: string[];
  /** Functions the provider may ask FRIDAY to run; every call goes through FRIDAY's own tool gate and approvals. */
  tools?: { name: string; description?: string; parameters?: Record<string, unknown> }[];
};

/** FRIDAY's answer to one function call. `WHEN_IDLE`: she finishes her sentence before she uses it. */
export type RealtimeToolAnswer = {
  id: string;
  name: string;
  response: Record<string, unknown>;
  scheduling?: "WHEN_IDLE";
};

/** One function call a realtime provider asked for (Gemini `toolCall.functionCalls`). */
export type RealtimeFunctionCall = { id: string; name: string; args: Record<string, unknown> };

/**
 * How long a realtime connection is kept before FRIDAY renews it, by provider and model (electron/realtime-adapters.cjs
 * `renewalAfterMs` has the same numbers): Gemini Live about 60 min on gemini-live-1 / gemini-4-live and about 10 min on
 * older Live models (session-management page, 2026-12-20), OpenAI 60 min (official guide, 2026-11-08); renewed early.
 */
export function renewalAfterMs(provider: string, model = ""): number {
  if (provider === "gemini")
    return /^(gemini-live-1|gemini-4-live)(-|$)/i.test(model) ? 55 * 60_000 : 9 * 60_000;
  return 55 * 60_000;
}

/**
 * Which `session.update` shape a server takes. `ga` is the current OpenAI Realtime interface (a `type: "realtime"`
 * session with nested `audio.input` and `audio.output`, from the official openai-node source read 2026-11-08);
 * `beta` is the older flat shape that preview models and the other providers here still use.
 */
export type SessionDialect = "beta" | "ga";

/** A preview model is on the older interface; any other OpenAI realtime model is on the current one. */
export const openaiDialect = (model: string): SessionDialect =>
  /preview/i.test(model) ? "beta" : "ga";

/**
 * OpenAI's realtime models that end on 2027-01-20 (its deprecations page, read 2026-12-26) and what it names in their
 * place. A name the owner typed before is asked for by its successor, so the session does not end with the old one.
 */
const RETIRED_REALTIME: readonly (readonly [RegExp, string])[] = [
  [/^gpt-realtime-mini(-\d{4}.*)?$/, "gpt-realtime-2.1-mini"],
  [/^gpt-4o-mini-realtime-preview/, "gpt-realtime-2.1-mini"],
  [/^gpt-realtime(-\d{4}.*)?$/, "gpt-realtime-2.1"],
  [/^gpt-4o-realtime-preview/, "gpt-realtime-2.1"],
];
export function currentRealtimeModel(provider: string, model: string): string {
  if (provider !== "openai") return model;
  return RETIRED_REALTIME.find(([old]) => old.test(model.trim()))?.[1] ?? model;
}

/** The words of the owner's turn, written by OpenAI beside the talk (whisper-1 ends on 2027-02-26). */
const OPENAI_LISTENER = "gpt-live-transcribe";
/** How long an instruction may be: Gemini takes more, so the memory digest fits behind the persona. */
const INSTRUCTIONS_MAX = 4000;
export const GEMINI_INSTRUCTIONS_MAX = 8000;
const turnDetection = (settings: SessionSettings) =>
  settings.serverVad === false ? null : { type: "server_vad" };

export const clientEvents = {
  /** The older flat shape (preview models, xAI, Gemini through its adapter, a local engine). */
  start: (settings: SessionSettings) => ({
    type: "session.update",
    session: {
      modalities: ["audio", "text"],
      instructions: settings.instructions.slice(0, INSTRUCTIONS_MAX),
      ...(settings.voice ? { voice: settings.voice } : {}),
      input_audio_format: "pcm16",
      output_audio_format: "pcm16",
      ...(settings.transcribe === false
        ? {}
        : { input_audio_transcription: { model: OPENAI_LISTENER } }),
      turn_detection: turnDetection(settings),
    },
  }),
  /** The current OpenAI shape: a `realtime` session with nested audio input and output (24 kHz PCM). */
  startGa: (settings: SessionSettings) => ({
    type: "session.update",
    session: {
      type: "realtime",
      output_modalities: ["audio"],
      instructions: settings.instructions.slice(0, INSTRUCTIONS_MAX),
      audio: {
        input: {
          format: { type: "audio/pcm", rate: 24000 },
          ...(settings.transcribe === false ? {} : { transcription: { model: OPENAI_LISTENER } }),
          turn_detection: turnDetection(settings),
        },
        output: {
          format: { type: "audio/pcm", rate: 24000 },
          ...(settings.voice ? { voice: settings.voice } : {}),
        },
      },
    },
  }),
  /**
   * The Gemini Live shape (translated by electron/realtime-adapters.cjs): the flat start plus the turn language, the
   * vocabulary and the function declarations, which only the Gemini adapter reads (OpenAI would refuse the keys).
   */
  startGemini: (settings: SessionSettings) => {
    const base = clientEvents.start(settings);
    return {
      ...base,
      session: {
        ...base.session,
        instructions: settings.instructions.slice(0, GEMINI_INSTRUCTIONS_MAX),
        ...(settings.language ? { language: settings.language } : {}),
        ...(settings.vocabulary?.length ? { vocabulary: settings.vocabulary.slice(0, 100) } : {}),
        ...(settings.tools?.length ? { tools: settings.tools.slice(0, 64) } : {}),
      },
    };
  },
  /** FRIDAY's answers to function calls, after its own tool gate and approvals. */
  toolResponse: (responses: RealtimeToolAnswer[]) => ({ type: "tool.response", responses }),
  audio: (base64: string) => ({ type: "input_audio_buffer.append", audio: base64 }),
  /** The microphone stream pauses: what was heard so far is settled now (Gemini; other engines hear the silence). */
  pause: () => ({ type: "input_audio_buffer.pause" }),
  /** A turn in words instead of sound: a line this PC's ear heard, or the test of the connection (Gemini). */
  text: (text: string) => ({ type: "input_text", text }),
  /** The same for the OpenAI style: the words are an item, and the answer is asked for. */
  textItem: (text: string) => [
    {
      type: "conversation.item.create",
      item: { type: "message", role: "user", content: [{ type: "input_text", text }] },
    },
    { type: "response.create" },
  ],
  commit: () => ({ type: "input_audio_buffer.commit" }),
  respond: () => ({ type: "response.create" }),
  /** The owner spoke over the answer: stop it and cut the item at what was actually heard. */
  bargeIn: (session: RealtimeSession) => [
    // An answer the server already finished has nothing to cancel (it would answer with an error).
    ...(session.state === "listening" ? [] : [{ type: "response.cancel" }]),
    ...(session.itemId
      ? [
          {
            type: "conversation.item.truncate",
            item_id: session.itemId,
            content_index: 0,
            audio_end_ms: Math.max(0, Math.round(session.playedMs)),
          },
        ]
      : []),
  ],
};

/** Errors that say a request came too late or had nothing to do; the session itself goes on. */
const harmlessError = (detail: { message?: string; code?: string } | undefined): boolean =>
  /cancel_not_active|already_has_active_response|commit_empty|item_truncate|no active response/i.test(
    `${detail?.code ?? ""} ${detail?.message ?? ""}`,
  );

/** Apply one server event. Unknown events change nothing, so a newer server cannot break an older client. */
export function applyServerEvent(
  session: RealtimeSession,
  event: RealtimeServerEvent,
): RealtimeSession {
  if (session.state === "closed" || session.state === "failed") return session;
  switch (event.type) {
    case "session.created":
    case "session.updated":
      return { ...session, state: "listening" };
    case "input_audio_buffer.speech_started":
      // Speech over the assistant is a barge-in the caller must act on (see `shouldBargeIn`).
      return { ...session, state: session.state === "speaking" ? "speaking" : "listening" };
    case "input_audio_buffer.speech_stopped":
      return { ...session, state: "thinking" };
    case "conversation.item.input_audio_transcription.completed":
      return { ...session, heardText: String(event["transcript"] ?? "").slice(0, 2000) };
    case "response.created":
      return { ...session, state: "thinking", audio: [], assistantText: "", playedMs: 0 };
    case "response.output_item.added": {
      const item = event["item"] as { id?: string } | undefined;
      return item?.id ? { ...session, itemId: item.id } : session;
    }
    case "response.audio.delta":
    case "response.output_audio.delta":
      return {
        ...session,
        state: "speaking",
        audio: [...session.audio, String(event["delta"] ?? "")],
      };
    case "response.audio_transcript.delta":
    case "response.output_audio_transcript.delta":
      return { ...session, assistantText: session.assistantText + String(event["delta"] ?? "") };
    case "response.done":
      return { ...session, state: "listening" };
    case "error": {
      const detail = event["error"] as { message?: string; code?: string } | undefined;
      if (harmlessError(detail)) return session;
      return {
        ...session,
        state: "failed",
        error: String(detail?.message ?? "the session reported an error").slice(0, 300),
      };
    }
    default:
      return session;
  }
}

/** Speech that starts while the assistant is speaking is a barge-in. Playback must stop within the budget. */
export function shouldBargeIn(session: RealtimeSession, event: RealtimeServerEvent): boolean {
  return session.state === "speaking" && event.type === "input_audio_buffer.speech_started";
}

export type EngineKind = "local-speech-to-speech" | "cloud-realtime";

export type GateInput = {
  engine: EngineKind;
  /** The address the transport would connect to. */
  url: string;
  surface: "auto" | "manual";
  paused: boolean;
  paidAccess: boolean;
  /**
   * The model is free on official evidence (electron/model-access.cjs, per model): a free-proven model needs no paid
   * unlock. Consent, privacy mode off and a saved key are still required, and main re-checks all of it.
   */
  freeProven?: boolean;
  cloudKey: boolean;
  privacyMode: boolean;
  /** The owner said yes to sending microphone audio to this provider for this session. */
  sessionConsent: boolean;
  /** Stop everything is on. */
  halted: boolean;
};

export type GateResult = { allowed: boolean; reasons: string[] };

const LOOPBACK = /^wss?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/i;

export function realtimeGate(input: GateInput): GateResult {
  const reasons: string[] = [];
  if (input.halted) reasons.push("Stop everything is on");
  if (input.surface !== "auto") reasons.push("only Auto mode opens the microphone");
  if (input.paused) reasons.push("listening is paused");
  if (input.engine === "local-speech-to-speech") {
    if (!LOOPBACK.test(input.url))
      reasons.push("a local engine must be on this PC (127.0.0.1 or localhost)");
  } else {
    if (!/^wss:\/\//i.test(input.url))
      reasons.push("a cloud session must use an encrypted wss:// address");
    if (LOOPBACK.test(input.url))
      reasons.push("that address is on this PC, so it is a local engine");
    if (!input.paidAccess && input.freeProven !== true) reasons.push("paid access is off");
    if (!input.cloudKey) reasons.push("no provider key is saved");
    if (input.privacyMode)
      reasons.push("Keep speech on this PC is on, so microphone audio stays here");
    if (!input.sessionConsent)
      reasons.push(
        "microphone audio would leave this PC and you have not said yes for this session",
      );
  }
  return { allowed: reasons.length === 0, reasons };
}
