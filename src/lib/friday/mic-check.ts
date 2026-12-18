import { desktopApi } from "./desktop";
import { preferences } from "./preferences";
import { runMicPreflight, type PreflightResult } from "./mic-preflight";
import { voiceGate } from "./voice-audio";
import { assistantMode } from "./assistant-mode";
import { autonomy } from "./self/autonomy";

/** Mute, the tray pause, Stop everything and any mode but Auto keep the microphone closed: a check never opens it. */
export function micClosedReason(): string | null {
  const state = assistantMode.getSnapshot();
  if (autonomy.getSnapshot().halted === true)
    return "Stop everything is on, so the microphone stays closed. Turn it off to check.";
  if (state.mode !== "auto")
    return "The microphone opens only in Auto mode. Switch to Auto to check it.";
  if (state.paused) return "Listening is paused. Resume it to check the microphone.";
  if (state.muted) return "The microphone is muted. Unmute it to check.";
  return null;
}

/**
 * "Check microphone": the preflight with the real devices behind it. It lists the inputs, asks Windows (an unknown
 * answer stays unknown), reports the live track when Auto already holds the microphone (no second capture), and
 * otherwise opens one short test capture that is stopped at once. Chat and Manual never reach it: the panel that
 * calls it only exists while Auto runs.
 */
export function checkMicrophone(): Promise<PreflightResult> {
  const media = typeof navigator !== "undefined" ? navigator.mediaDevices : undefined;
  const ask = desktopApi()?.micAccessStatus;
  return runMicPreflight({
    ...(ask ? { accessStatus: () => ask() } : {}),
    ...(media?.enumerateDevices ? { enumerate: () => media.enumerateDevices() } : {}),
    ...(media?.getUserMedia
      ? { getUserMedia: (constraints) => media.getUserMedia(constraints as MediaStreamConstraints) }
      : {}),
    closedReason: micClosedReason,
    liveTrack: () => voiceGate.micStream()?.getAudioTracks()[0] ?? null,
    liveSignal: () => voiceGate.signalState(),
    deviceId: preferences.getSnapshot().voice.inputDeviceId || null,
  });
}
