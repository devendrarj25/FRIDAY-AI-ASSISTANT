/**
 * FRIDAY · realtime session client (renderer side)
 *
 * Joins the session protocol (`realtime-protocol.ts`) to the pipe in the main process (`window.friday.realtime*`).
 * `start` asks the gate first: nothing is opened unless every condition holds, and the reasons are returned
 * when it does not. Once open, the engine's events move the session state, assistant audio and text are handed to
 * the caller, and a barge-in sends the cancel and truncate events. This file attaches no microphone and no speaker:
 * the caller feeds PCM16 chunks in with `sendAudio` and plays what `onAudio` hands back.
 * `start` answers `ok` only when the engine said the session has begun (`session.created`): until then nothing is
 * counted as running, and an early close, a refusal or 8 seconds without an answer is a failed start with its reason.
 * A cloud session goes through `realtimeOpenCloud`: the main process builds the address from a fixed provider
 * table, reads the key itself and re-checks paid access, privacy mode and consent. The renderer never holds a key.
 */
import {
  applyServerEvent,
  clientEvents,
  currentRealtimeModel,
  openaiDialect,
  type SessionDialect,
  newSession,
  realtimeGate,
  shouldBargeIn,
  type GateInput,
  type RealtimeServerEvent,
  type RealtimeSession,
  type RealtimeToolAnswer,
  type SessionSettings,
} from "./realtime-protocol";

type Sent = { ok: boolean; error?: string; queued?: boolean };
type Opened = Sent & {
  /** Why it was refused, when the main process knows (`no-key`, `key-refused`, `quota-provider`, ...). */
  code?: string;
  /** The model the main process chose, and how long its connection may be kept. */
  model?: string;
  renewAfterMs?: number;
};

type Bridge = {
  realtimeOpen?: (id: string, url: string) => Promise<Opened>;
  /** Cloud: the main process builds the address from the provider id and reads the key itself. */
  realtimeOpenCloud?: (
    id: string,
    provider: string,
    model: string,
    consent: boolean,
  ) => Promise<Opened>;
  realtimeSend?: (id: string, event: unknown) => Promise<Sent>;
  realtimeClose?: (id: string) => Promise<{ ok: boolean }>;
  onRealtimeOpened?: (cb: (payload: { id: string }) => void) => () => void;
  onRealtimeEvent?: (cb: (payload: { id: string; event: { type: string } }) => void) => () => void;
  onRealtimeClosed?: (
    cb: (payload: { id: string; reason: string; code?: number; detail?: string }) => void,
  ) => () => void;
};

/** What the provider said when it ended or refused a session: its close code (0 for none) and its own words. */
export type RealtimeFailure = {
  code: number;
  text: string;
  /** A reason the main process already named (live-status.ts `LiveCode`). */
  why?: string;
};

export type RealtimeHandle = {
  session: () => RealtimeSession;
  sendAudio: (base64: string) => Promise<void>;
  /** The microphone stream pauses: what was heard is settled now (only an engine that wants to be told). */
  pauseAudio?: () => Promise<void>;
  /** A turn in words instead of sound. False when it could not be handed over. */
  sendText?: (text: string) => Promise<boolean>;
  /** FRIDAY's answers to function calls, sent only after its own tool gate and approvals (cloud engines that take them). */
  sendToolResponse?: (responses: RealtimeToolAnswer[]) => Promise<void>;
  bargeIn: (playedMs: number) => Promise<void>;
  /** The speaker was cut here before the engine noticed: nothing more of this answer is handed on. */
  dropAnswer?: () => void;
  stop: () => Promise<void>;
};

export type StartResult =
  | { ok: true; handle: RealtimeHandle; model?: string; renewAfterMs?: number }
  | { ok: false; reasons: string[]; failure?: RealtimeFailure };

export type CloudTarget = { provider: string; model: string };

/** How long an engine may take from the open request to its first word that the session has begun. */
export const START_LIMIT_MS = 8_000;

export async function startRealtime(input: {
  gate: GateInput;
  /** Required for the cloud engine: which provider and which (owner-named) model. */
  cloud?: CloudTarget;
  settings: SessionSettings;
  onAudio?: (base64: string) => void;
  onText?: (assistant: string, heard: string) => void;
  onStop?: (reason: string, failure?: RealtimeFailure) => void;
  /** Called the moment the owner speaks over the answer: stop the speaker and return the milliseconds played. */
  onBargeIn?: () => number | void;
  /** True while the speaker still holds sound: an answer the engine finished can still be talked over. */
  isAudible?: () => boolean;
  /** Every engine event, after the session state moved (function calls, go-away notices). */
  onEvent?: (event: RealtimeServerEvent) => void;
  bridge?: Bridge | undefined;
  id?: string;
  startLimitMs?: number;
  /** Ends a start that is still waiting for the engine (Stop everything, a mute while it connects). */
  signal?: AbortSignal;
}): Promise<StartResult> {
  const verdict = realtimeGate(input.gate);
  if (!verdict.allowed) return { ok: false, reasons: verdict.reasons };
  const isCloud = input.gate.engine === "cloud-realtime";
  if (isCloud && !input.cloud?.provider.trim())
    return { ok: false, reasons: ["name the cloud provider for a cloud realtime session"] };
  // A paid model is never chosen for the owner. A free-proven Gemini Live session may leave it empty: the main
  // process then takes the newest free-proven Live model the provider lists (model-access, per model, at run time).
  const provider = isCloud ? (input.cloud?.provider ?? "") : "";
  const freeDefault = provider === "gemini" && input.gate.freeProven === true;
  if (isCloud && !input.cloud?.model.trim() && !freeDefault)
    return {
      ok: false,
      reasons: ["name the realtime model; none is chosen for you because it costs money"],
    };
  const bridge =
    input.bridge ??
    (typeof window === "undefined" ? undefined : (window.friday as unknown as Bridge));
  if (
    !bridge?.realtimeSend ||
    !bridge.onRealtimeEvent ||
    !(isCloud ? bridge.realtimeOpenCloud : bridge.realtimeOpen)
  ) {
    return { ok: false, reasons: ["realtime speech runs in the installed desktop app"] };
  }
  const id = input.id ?? `rt-${Date.now().toString(36)}`;
  const model = currentRealtimeModel(provider, input.cloud?.model ?? "");
  const gemini = provider === "gemini";
  const dialect: SessionDialect = provider === "openai" ? openaiDialect(model) : "beta";
  let settings = input.settings;
  const settingsEvent = () =>
    dialect === "ga"
      ? clientEvents.startGa(settings)
      : gemini
        ? clientEvents.startGemini(settings)
        : clientEvents.start(settings);

  let session = newSession();
  let seenAudio = 0;
  /** The rest of an answer that was cut here is not played, shown or counted; the next answer opens the way again. */
  let dropping = false;
  const offs: (() => void)[] = [];
  const cleanup = () => offs.splice(0).forEach((off) => off());

  // The start is decided by the engine's own words: `begun` settles once, on the first of its answers or its end.
  let settle: ((failure: RealtimeFailure | null) => void) | null = null;
  const begun = new Promise<RealtimeFailure | null>((resolve) => {
    settle = (failure) => {
      settle = null;
      resolve(failure);
    };
  });

  const alive = () => session.state !== "closed" && session.state !== "failed";
  const send = async (event: unknown): Promise<boolean> => {
    if (!alive()) return false;
    const out = await bridge.realtimeSend!(id, event).catch(() => ({ ok: false }));
    return out.ok;
  };
  const handle: RealtimeHandle = {
    session: () => session,
    sendAudio: async (base64) => void (await send(clientEvents.audio(base64))),
    pauseAudio: async () => {
      if (gemini) await send(clientEvents.pause());
    },
    sendText: async (text) => {
      if (gemini) return send(clientEvents.text(text));
      for (const event of clientEvents.textItem(text)) if (!(await send(event))) return false;
      return true;
    },
    sendToolResponse: async (responses) => {
      if (responses.length) await send(clientEvents.toolResponse(responses));
    },
    bargeIn: async (playedMs) => {
      session = { ...session, playedMs };
      for (const event of clientEvents.bargeIn(session)) await send(event);
    },
    dropAnswer: () => {
      dropping = true;
    },
    stop: async () => {
      cleanup();
      session = { ...session, state: "closed" };
      settle?.({ code: 0, text: "stopped" });
      await bridge.realtimeClose?.(id);
    },
  };

  offs.push(
    bridge.onRealtimeEvent((payload) => {
      if (payload.id !== id) return;
      const event = payload.event as RealtimeServerEvent;
      const detail = event["error"] as { message?: string; param?: string } | undefined;
      // An engine that does not take the listener's model still talks: the settings go once more without it.
      if (
        event.type === "error" &&
        settings.transcribe !== false &&
        !gemini &&
        /transcription/i.test(`${detail?.param ?? ""} ${detail?.message ?? ""}`)
      ) {
        settings = { ...settings, transcribe: false };
        void send(settingsEvent());
        return;
      }
      const over =
        shouldBargeIn(session, event) ||
        (event.type === "input_audio_buffer.speech_started" && input.isAudible?.() === true);
      session = applyServerEvent(session, event);
      if (event.type === "session.created" || event.type === "session.updated") settle?.(null);
      if (event.type === "response.created") dropping = false;
      if (session.audio.length > seenAudio) {
        for (const chunk of session.audio.slice(seenAudio)) if (!dropping) input.onAudio?.(chunk);
        seenAudio = session.audio.length;
      } else if (session.audio.length === 0) seenAudio = 0;
      if (!dropping) input.onText?.(session.assistantText, session.heardText);
      input.onEvent?.(event);
      if (over) {
        dropping = true; // what is still on its way belongs to the answer he just cut
        const played = input.onBargeIn?.();
        void handle.bargeIn(typeof played === "number" ? played : session.playedMs);
      }
      if (session.state === "failed") {
        const why = session.error ?? "the session failed";
        const starting = settle;
        cleanup();
        void bridge.realtimeClose?.(id);
        if (starting) starting({ code: 0, text: why });
        else input.onStop?.(why, { code: 0, text: why });
      }
    }),
  );
  if (bridge.onRealtimeClosed) {
    offs.push(
      bridge.onRealtimeClosed((payload) => {
        if (payload.id !== id) return;
        session = { ...session, state: "closed" };
        cleanup();
        const failure = { code: payload.code ?? 0, text: payload.detail ?? "" };
        if (settle) settle({ ...failure, text: failure.text || payload.reason });
        else input.onStop?.(payload.reason, failure);
      }),
    );
  }

  const opened: Opened = await (
    isCloud
      ? bridge.realtimeOpenCloud!(id, provider, model, input.gate.sessionConsent)
      : bridge.realtimeOpen!(id, input.gate.url)
  ).catch((error: unknown) => ({ ok: false, error: String((error as Error)?.message ?? error) }));
  const refuse = (text: string, code = 0, why?: string): StartResult => {
    cleanup();
    session = { ...session, state: "closed" };
    return { ok: false, reasons: [text], failure: { code, text, ...(why ? { why } : {}) } };
  };
  if (!opened.ok) return refuse(opened.error ?? "the engine could not be reached", 0, opened.code);
  // Closed while the connection was asked for (Stop everything, a mute): what opened after it is closed again.
  if (session.state === "closed") {
    await bridge.realtimeClose?.(id);
    return refuse("stopped");
  }
  if (!(await send(settingsEvent()))) {
    await bridge.realtimeClose?.(id);
    return refuse("the engine did not take the settings of the session");
  }
  const stopped = () => settle?.({ code: 0, text: "stopped" });
  if (input.signal?.aborted) stopped();
  input.signal?.addEventListener("abort", stopped, { once: true });
  const limit = input.startLimitMs ?? START_LIMIT_MS;
  const timer = setTimeout(
    () => settle?.({ code: 0, text: "the engine did not answer in time", why: "timeout" }),
    limit,
  );
  const failure = await begun;
  clearTimeout(timer);
  input.signal?.removeEventListener("abort", stopped);
  if (failure) {
    await bridge.realtimeClose?.(id);
    return refuse(failure.text || "the engine closed the session", failure.code, failure.why);
  }
  return {
    ok: true,
    handle,
    ...(opened.model ? { model: opened.model } : {}),
    ...(opened.renewAfterMs ? { renewAfterMs: opened.renewAfterMs } : {}),
  };
}
