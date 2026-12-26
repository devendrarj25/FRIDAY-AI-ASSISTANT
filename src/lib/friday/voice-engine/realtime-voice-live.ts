/**
 * FRIDAY · the live realtime voice session (glue to the real microphone tap, speaker and stores).
 *
 * `createRealtimeVoice` is tested with stand-ins; this file only supplies the real parts: the shared microphone
 * tap, a 24 kHz audio context for the speaker, the usage store and the bridge to the main process. The audio
 * context is made on a click (a browser rule) and closed when the session ends. Only Auto mode may start one.
 */
import { subscribeCaptureFrames } from "../pcm-capture";
import { startRealtime } from "../realtime-client";
import { renewalAfterMs } from "../realtime-protocol";
import { preferences } from "../preferences";
import { cachedOutputSinkId } from "../tts-ladder";
import { REALTIME_RATE } from "./audio-format";
import { routeToSpeaker, type SinkTarget } from "./audio-devices";
import { PcmPlayback, type ContextLike } from "./playback-scheduler";
import { classifyLiveFailure } from "./live-status";
import { createRealtimeVoice, type RealtimeVoice } from "./realtime-voice";
import { loadLedger, saveLedger } from "./voice-cloud-settings";

/**
 * An answer of a provider arrives faster than it is spoken, so the queue holds two minutes: the four seconds that are
 * right for a local clause would cut holes into it. The pieces of one stream already fit: no crossfade between them.
 */
const LIVE_QUEUE = { rate: REALTIME_RATE, maxQueuedMs: 120_000, joinMs: 0, edgeFadeMs: 4 } as const;

/** A speaker for one session: her audio context, woken before the first sound and sent to the speaker he chose. */
function liveSpeaker() {
  const context = new AudioContext({ sampleRate: REALTIME_RATE });
  let routed = "";
  return {
    context,
    playback: new PcmPlayback(context as unknown as ContextLike, LIVE_QUEUE),
    // Audio-clock seconds to the millisecond clock the microphone frames carry (performance.now), read each time: the
    // audio clock stands still while the context sleeps.
    contextToMono: (seconds: number) => performance.now() + (seconds - context.currentTime) * 1000,
    beforeSound: () => {
      if (context.state === "suspended") void context.resume().catch(() => undefined);
      const wanted = cachedOutputSinkId(preferences.getSnapshot().voice.outputDeviceId);
      const id = wanted === "default" ? "" : wanted;
      if (id === routed) return;
      routed = id;
      void routeToSpeaker(context as unknown as SinkTarget, id, [{ id, label: "" }]);
    },
    /** No sound is coming: the audio device is let go until the next one. */
    sleep: () => {
      if (context.state === "running") void context.suspend().catch(() => undefined);
    },
    close: () => void context.close().catch(() => undefined),
  };
}

let live: { voice: RealtimeVoice; close: () => void; renewMs: number } | null = null;

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/**
 * The current session controller, made on first use. Call from a click handler. `target` names the provider and model
 * the session is for, so the connection is renewed before that provider's own limit (`renewalAfterMs`, Gemini Live
 * 10 or 60 min by model, OpenAI 60 min); with none it is the OpenAI limit. A controller made for another limit is
 * replaced while it is not running.
 */
export function realtimeVoiceSession(target?: { provider: string; model?: string }): {
  voice: RealtimeVoice;
  ledgerOf: () => ReturnType<typeof loadLedger>;
} {
  const renewMs = renewalAfterMs(target?.provider ?? "openai", target?.model ?? "");
  if (live && live.renewMs !== renewMs && !live.voice.stats().running) closeRealtimeVoice();
  if (!live) {
    const speaker = liveSpeaker();
    const ledger = loadLedger(storage());
    const voice = createRealtimeVoice({
      start: startRealtime,
      subscribe: subscribeCaptureFrames,
      playback: speaker.playback,
      beforeSound: speaker.beforeSound,
      ledger,
      persistLedger: () => saveLedger(storage(), ledger),
      recovery: { max: 3, baseMs: 1000 },
      // Renewed before the provider's own limit (realtime-protocol.ts renewalAfterMs).
      renewal: { afterMs: renewMs },
      echo: { contextToMono: speaker.contextToMono },
    });
    live = { voice, close: speaker.close, renewMs };
    sessionLedger = ledger;
  }
  return { voice: live.voice, ledgerOf: () => sessionLedger! };
}

let sessionLedger: ReturnType<typeof loadLedger> | null = null;

/** A connection nobody talked to for this long is closed; the next words for her open it again. */
const REST_AFTER_MS = 90_000;

/**
 * A realtime voice for the Live conversation (voice-engine/live-conversation.ts): the same real parts (the shared
 * microphone tap, a 24 kHz speaker, the usage ledger) with the caller's own `start`, so every connection it opens
 * carries the Live conversation's event handler. `streamAllowed` is asked for every frame of the microphone: nothing
 * leaves this PC until FRIDAY is being spoken to. Made on first use; the audio context closes with `closeLiveVoice`.
 */
let liveVoice: { voice: RealtimeVoice; close: () => void; sleep: () => void } | null = null;
export function liveConversationVoice(
  start: Parameters<typeof createRealtimeVoice>[0]["start"],
  streamAllowed: () => boolean,
  target: { provider: string; model?: string } = { provider: "gemini" },
): RealtimeVoice {
  closeLiveVoice();
  const speaker = liveSpeaker();
  const ledger = loadLedger(storage());
  const voice = createRealtimeVoice({
    start,
    subscribe: subscribeCaptureFrames,
    streamAllowed,
    restAfterMs: REST_AFTER_MS,
    playback: speaker.playback,
    beforeSound: speaker.beforeSound,
    ledger,
    persistLedger: () => saveLedger(storage(), ledger),
    // One quick second try: a lost line, or the next free model when the limit of this one is used up. More tries would
    // only keep him waiting while this PC could answer; the lane then rests and is asked again later.
    recovery: {
      max: 1,
      baseMs: 250,
      worthIt: (failure) =>
        ["dropped", "timeout", "quota-provider", "model-gone"].includes(
          classifyLiveFailure(failure),
        ),
    },
    renewal: { afterMs: renewalAfterMs(target.provider, target.model ?? "") },
    echo: { contextToMono: speaker.contextToMono },
  });
  liveVoice = { voice, close: speaker.close, sleep: speaker.sleep };
  return voice;
}

/** Auto ended or the talk was closed: her audio context sleeps; the next Live answer wakes it. */
export function restLiveVoice(): void {
  liveVoice?.sleep();
}

/** Release the Live conversation's audio context; the next Live conversation makes a fresh one. */
export function closeLiveVoice(): void {
  liveVoice?.close();
  liveVoice = null;
}

/** Release the audio context after a session. The next start makes a fresh one. */
export function closeRealtimeVoice(): void {
  live?.close();
  live = null;
  sessionLedger = null;
}
