/**
 * The voice session as the first screen sees it.
 *
 * The session itself (assistant-mode.ts with the ear, the voices and the turn engine, about 1 MB of source) starts
 * right after the first frame, so the window is there first and the microphone is ready at the same moment as before:
 * it only ever opens once the boot screen has gone. Until the session has registered itself here, readers get its
 * resting state with the mode the owner left. Whoever needs to press something on it asks `engine()` or waits for
 * `ready()`.
 */
import type { AssistantModeState, assistantMode } from "./assistant-mode";
import { afterFirstPaint } from "./defer-effect";
import { readLocalState } from "./persist";
import { LIVE_OFF } from "./voice-engine/live-status";
import { EAR_PREPARING } from "./voice-state";

type Engine = typeof assistantMode;

/** The state a new session has before anything was read; assistant-live.test.ts holds it to the real one. */
export const ASSISTANT_AT_REST: AssistantModeState = {
  mode: "auto",
  listening: false,
  speaking: false,
  awake: false,
  heard: "",
  interim: "",
  status: "Auto mode",
  captions: [],
  pending: null,
  error: null,
  supported: false,
  micReady: false,
  mic: {
    state: "no-microphone",
    available: false,
    deviceId: null,
    deviceLabel: null,
    channels: null,
    sampleRate: null,
    inputs: [],
    outputs: [],
    reason: null,
  },
  expanded: false,
  display: null,
  muted: false,
  paused: false,
  stopped: false,
  handsFree: false,
  download: null,
  repair: { running: false, fixable: false, clean: null, defects: [], step: "" },
  live: LIVE_OFF,
  readAloud: { id: "", phase: "off", error: "" },
  voiceLog: [],
  voiceState: "OFF",
  phase: "off",
  dictating: false,
  ear: EAR_PREPARING,
  wakeEngine: {
    engine: "transcript",
    installed: false,
    ready: false,
    model: null,
    modelDir: null,
    wakeWord: "friday",
    reason: "native wake model is not ready — matching the transcript instead.",
  },
  lastWake: null,
  stt: {
    engine: "faster-whisper",
    model: null,
    ready: false,
    lastTranscript: "",
    lastError: null,
    lastLatencyMs: null,
  },
  tts: { engine: null, voice: "", lastSpokenAt: null, lastError: null },
};

/** A load that failed (a file held by a scanner) is tried again this much later. */
const RETRY_MS = 2_000;

const listeners = new Set<() => void>();
let engine: Engine | null = null;
let off: (() => void) | null = null;
let atRest: AssistantModeState | null = null;
let loading = false;

const notify = () => {
  for (const listener of [...listeners]) listener();
};

function load(): void {
  if (engine || loading || typeof window === "undefined") return;
  loading = true;
  import("./assistant-mode")
    .catch(() => {
      if (listeners.size || waiting.length) setTimeout(load, RETRY_MS);
    })
    .finally(() => {
      loading = false;
    });
}
let waiting: ((session: Engine) => void)[] = [];

/** The session registers itself with the last line of its module. */
export function bindAssistant(session: Engine): void {
  off?.();
  off = null;
  engine = session;
  if (listeners.size) {
    off = session.subscribe(notify);
    notify();
  }
  const first = waiting;
  waiting = [];
  for (const go of first) go(session);
}

export const assistantLive = {
  /** The running session, or null in the moment before it is there. */
  engine: (): Engine | null => engine,
  /** The running session, started now when it is not there yet: a press on it is never lost. */
  ready(): Promise<Engine> {
    if (engine) return Promise.resolve(engine);
    return new Promise((resolve) => {
      waiting.push(resolve);
      load();
    });
  },
  getSnapshot(): AssistantModeState {
    if (engine) return engine.getSnapshot();
    // The side of the switch the owner left it on, so the window does not open in one mode and jump to the other.
    atRest ??= {
      ...ASSISTANT_AT_REST,
      mode: readLocalState<string>("friday.assistant.mode") === "manual" ? "manual" : "auto",
    };
    return atRest;
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    if (engine) off ??= engine.subscribe(notify);
    else afterFirstPaint(load);
    return () => {
      if (!listeners.delete(listener) || listeners.size) return;
      off?.();
      off = null;
    };
  },
};
