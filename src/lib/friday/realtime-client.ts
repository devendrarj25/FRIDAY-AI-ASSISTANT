/**
 * FRIDAY · realtime session client (renderer side)
 *
 * Joins the session protocol (`realtime-protocol.ts`) to the pipe in the main process (`window.friday.realtime*`).
 * `start` asks the gate first: nothing is opened unless every condition holds, and the reasons are returned
 * when it does not. Once open, the engine's events move the session state, assistant audio and text are handed to
 * the caller, and a barge-in sends the cancel and truncate events. This file attaches no microphone and no speaker:
 * the caller feeds PCM16 chunks in with `sendAudio` and plays what `onAudio` hands back.
 * A cloud session goes through `realtimeOpenCloud`: the main process builds the address from a fixed provider
 * table, reads the key itself and re-checks paid access, privacy mode and consent. The renderer never holds a key.
 */
import {
  applyServerEvent,
  clientEvents,
  openaiDialect,
  type SessionDialect,
  newSession,
  realtimeGate,
  shouldBargeIn,
  type GateInput,
  type RealtimeServerEvent,
  type RealtimeSession,
  type SessionSettings,
} from "./realtime-protocol";

type Bridge = {
  realtimeOpen?: (id: string, url: string) => Promise<{ ok: boolean; error?: string }>;
  /** Cloud: the main process builds the address from the provider id and reads the key itself. */
  realtimeOpenCloud?: (
    id: string,
    provider: string,
    model: string,
    consent: boolean,
  ) => Promise<{ ok: boolean; error?: string }>;
  realtimeSend?: (id: string, event: unknown) => Promise<{ ok: boolean; error?: string }>;
  realtimeClose?: (id: string) => Promise<{ ok: boolean }>;
  onRealtimeOpened?: (cb: (payload: { id: string }) => void) => () => void;
  onRealtimeEvent?: (cb: (payload: { id: string; event: { type: string } }) => void) => () => void;
  onRealtimeClosed?: (cb: (payload: { id: string; reason: string }) => void) => () => void;
};

export type RealtimeHandle = {
  session: () => RealtimeSession;
  sendAudio: (base64: string) => Promise<void>;
  /** FRIDAY's answers to function calls, sent only after its own tool gate and approvals (cloud engines that take them). */
  sendToolResponse?: (
    responses: { id: string; name: string; response: Record<string, unknown> }[],
  ) => Promise<void>;
  bargeIn: (playedMs: number) => Promise<void>;
  stop: () => Promise<void>;
};

export type StartResult = { ok: true; handle: RealtimeHandle } | { ok: false; reasons: string[] };

export type CloudTarget = { provider: string; model: string };

export async function startRealtime(input: {
  gate: GateInput;
  /** Required for the cloud engine: which provider and which (owner-named) model. */
  cloud?: CloudTarget;
  settings: SessionSettings;
  onAudio?: (base64: string) => void;
  onText?: (assistant: string, heard: string) => void;
  onStop?: (reason: string) => void;
  /** Called the moment the owner speaks over the answer: stop the speaker and return the milliseconds played. */
  onBargeIn?: () => number | void;
  /** Every engine event, after the session state moved (function calls, go-away notices). */
  onEvent?: (event: RealtimeServerEvent) => void;
  bridge?: Bridge | undefined;
  id?: string;
}): Promise<StartResult> {
  const verdict = realtimeGate(input.gate);
  if (!verdict.allowed) return { ok: false, reasons: verdict.reasons };
  const isCloud = input.gate.engine === "cloud-realtime";
  if (isCloud && !input.cloud?.provider.trim())
    return { ok: false, reasons: ["name the cloud provider for a cloud realtime session"] };
  // A paid model is never chosen for the owner. A free-proven Gemini Live session may leave it empty: the main
  // process then takes the newest free-proven Live model the provider lists (model-access, per model, at run time).
  const freeDefault = input.cloud?.provider === "gemini" && input.gate.freeProven === true;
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
  let session = newSession();
  let seenAudio = 0;
  const offs: (() => void)[] = [];
  const cleanup = () => offs.splice(0).forEach((off) => off());

  offs.push(
    bridge.onRealtimeEvent((payload) => {
      if (payload.id !== id) return;
      const event = payload.event as RealtimeServerEvent;
      const over = shouldBargeIn(session, event);
      session = applyServerEvent(session, event);
      if (session.audio.length > seenAudio) {
        for (const chunk of session.audio.slice(seenAudio)) input.onAudio?.(chunk);
        seenAudio = session.audio.length;
      } else if (session.audio.length === 0) seenAudio = 0;
      input.onText?.(session.assistantText, session.heardText);
      input.onEvent?.(event);
      if (over) {
        const played = input.onBargeIn?.();
        void handle.bargeIn(typeof played === "number" ? played : session.playedMs);
      }
      if (session.state === "failed") {
        void handle.stop();
        input.onStop?.(session.error ?? "the session failed");
      }
    }),
  );
  if (bridge.onRealtimeClosed) {
    offs.push(
      bridge.onRealtimeClosed((payload) => {
        if (payload.id !== id) return;
        session = { ...session, state: "closed" };
        cleanup();
        input.onStop?.(payload.reason);
      }),
    );
  }

  const opened =
    isCloud && input.cloud
      ? await bridge.realtimeOpenCloud!(
          id,
          input.cloud.provider,
          input.cloud.model,
          input.gate.sessionConsent,
        )
      : await bridge.realtimeOpen!(id, input.gate.url);
  if (!opened.ok) {
    cleanup();
    return { ok: false, reasons: [opened.error ?? "the engine could not be reached"] };
  }
  const dialect: SessionDialect =
    isCloud && input.cloud?.provider === "openai" ? openaiDialect(input.cloud.model) : "beta";
  const gemini = isCloud && input.cloud?.provider === "gemini";
  await bridge.realtimeSend(
    id,
    dialect === "ga"
      ? clientEvents.startGa(input.settings)
      : gemini
        ? clientEvents.startGemini(input.settings)
        : clientEvents.start(input.settings),
  );

  const handle: RealtimeHandle = {
    session: () => session,
    sendAudio: async (base64) => {
      if (session.state === "closed" || session.state === "failed") return;
      await bridge.realtimeSend!(id, clientEvents.audio(base64));
    },
    sendToolResponse: async (responses) => {
      if (session.state === "closed" || session.state === "failed" || !responses.length) return;
      await bridge.realtimeSend!(id, clientEvents.toolResponse(responses));
    },
    bargeIn: async (playedMs) => {
      session = { ...session, playedMs };
      for (const event of clientEvents.bargeIn(session)) await bridge.realtimeSend!(id, event);
    },
    stop: async () => {
      cleanup();
      session = { ...session, state: "closed" };
      await bridge.realtimeClose?.(id);
    },
  };
  return { ok: true, handle };
}
