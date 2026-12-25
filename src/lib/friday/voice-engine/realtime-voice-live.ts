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
import { REALTIME_RATE } from "./audio-format";
import { PcmPlayback, type ContextLike } from "./playback-scheduler";
import { createRealtimeVoice, type RealtimeVoice } from "./realtime-voice";
import { loadLedger, saveLedger } from "./voice-cloud-settings";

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
    const context = new AudioContext({ sampleRate: REALTIME_RATE });
    // Audio-clock seconds to the millisecond clock the microphone frames carry (performance.now).
    const offsetMs = performance.now() - context.currentTime * 1000;
    const contextToMono = (seconds: number) => seconds * 1000 + offsetMs;
    const ledger = loadLedger(storage());
    const voice = createRealtimeVoice({
      start: startRealtime,
      subscribe: subscribeCaptureFrames,
      playback: new PcmPlayback(context as unknown as ContextLike, { rate: REALTIME_RATE }),
      ledger,
      persistLedger: () => saveLedger(storage(), ledger),
      recovery: { max: 3, baseMs: 1000 },
      // Renewed before the provider's own limit (realtime-protocol.ts renewalAfterMs).
      renewal: { afterMs: renewMs },
      echo: { contextToMono },
    });
    live = { voice, close: () => void context.close().catch(() => undefined), renewMs };
    sessionLedger = ledger;
  }
  return { voice: live.voice, ledgerOf: () => sessionLedger! };
}

let sessionLedger: ReturnType<typeof loadLedger> | null = null;

/**
 * A realtime voice for the Live conversation (voice-engine/live-conversation.ts): the same real parts (the shared
 * microphone tap, a 24 kHz speaker, the usage ledger) with the caller's own `start`, so every connection it opens
 * carries the Live conversation's event handler. Made on first use; the audio context closes with `closeLiveVoice`.
 */
let liveVoice: { voice: RealtimeVoice; close: () => void } | null = null;
export function liveConversationVoice(
  start: Parameters<typeof createRealtimeVoice>[0]["start"],
  target: { provider: string; model?: string } = { provider: "gemini" },
): RealtimeVoice {
  if (liveVoice) return liveVoice.voice;
  const context = new AudioContext({ sampleRate: REALTIME_RATE });
  const offsetMs = performance.now() - context.currentTime * 1000;
  const ledger = loadLedger(storage());
  const voice = createRealtimeVoice({
    start,
    subscribe: subscribeCaptureFrames,
    playback: new PcmPlayback(context as unknown as ContextLike, { rate: REALTIME_RATE }),
    ledger,
    persistLedger: () => saveLedger(storage(), ledger),
    recovery: { max: 3, baseMs: 1000 },
    renewal: { afterMs: renewalAfterMs(target.provider, target.model ?? "") },
    echo: { contextToMono: (seconds: number) => seconds * 1000 + offsetMs },
  });
  liveVoice = { voice, close: () => void context.close().catch(() => undefined) };
  return voice;
}

/** Release the Live conversation's audio context; the next Live start makes a fresh one. */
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
