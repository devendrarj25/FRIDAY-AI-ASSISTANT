/**
 * FRIDAY · the capture watchdog's decisions (pure).
 *
 * The microphone can be open and the track live while no audio arrives: the capture worklet raised `processorerror`,
 * the audio thread stalled, or a driver stopped delivering. The rule is short and bounded:
 *   1. the first time, rebuild the capture graph once (a new context, a new node);
 *   2. if it fails again on the worklet path, stop using the worklet and read the analyser path instead;
 *   3. if even that delivers nothing, stop trying and say the ear is not ready, with the reason.
 * Nothing here reads a device or a clock: the capture gate passes the counts and the time since the last frame.
 */

export type CapturePath = "worklet" | "analyser";

export type WatchdogInput = {
  /** A live capture track is held and the graph is meant to be running. */
  live: boolean;
  /** Which path feeds the capture ring now. */
  path: CapturePath;
  /** Milliseconds since a frame last arrived (or since the graph opened when none did). */
  silentMs: number;
  /** `processorerror` events seen on the current graph. */
  processorErrors: number;
  /** Graph rebuilds already done for this stall. */
  rebuilds: number;
  /** The analyser path was already tried after a rebuild. */
  fellBack: boolean;
  /** No frame for this long while the track is live is a stall. */
  limitMs?: number;
};

export type WatchdogAction = "ok" | "rebuild" | "fallback" | "report";

export type WatchdogDecision = {
  action: WatchdogAction;
  /** One plain sentence for the status and the trace; empty for "ok". */
  line: string;
};

export const WATCHDOG_LIMIT_MS = 3000;

export function watchdogDecision(input: WatchdogInput): WatchdogDecision {
  if (!input.live) return { action: "ok", line: "" };
  const limit = input.limitMs ?? WATCHDOG_LIMIT_MS;
  const stalled = input.silentMs >= limit || input.processorErrors > 0;
  if (!stalled) return { action: "ok", line: "" };
  const why =
    input.processorErrors > 0 ? "The audio capture node failed" : "No audio frames are arriving";
  if (input.rebuilds < 1)
    return { action: "rebuild", line: `${why}. Rebuilding the microphone once.` };
  if (input.path === "worklet" && !input.fellBack)
    return {
      action: "fallback",
      line: `${why} again. Switching to the simpler capture path.`,
    };
  return {
    action: "report",
    line: `${why} after one rebuild and the simpler capture path. The ear is not ready: no audio frames arrived, so I cannot hear. Press Reset microphone, or pick another input.`,
  };
}

export type RateReport = {
  /** The rate the frames really have: the audio context's. The browser resamples the track to it. */
  frameRate: number | null;
  /** What the track reports for itself (the device's own rate), when it says. */
  trackRate: number | null;
  /** True when the device's rate is lower or different, so the frames are already converted. */
  converted: boolean;
  /** The rate FRIDAY's models read (the frames are resampled to it). */
  target: number;
  line: string;
};

/**
 * What rate the audio really has. The frames a capture node delivers run at the context's rate, whatever the device
 * runs at, so that is the rate used to resample to the models' 16 kHz; the track's own rate is only reported (a
 * Bluetooth headset in its call profile reports 8 or 16 kHz and sounds thin). An unknown rate is never guessed.
 */
export function captureRateReport(input: {
  ctx: number | null;
  track: number | null;
  target?: number;
}): RateReport {
  const target = input.target ?? 16_000;
  const frameRate =
    input.ctx && input.ctx > 0 ? input.ctx : input.track && input.track > 0 ? input.track : null;
  const trackRate = input.track && input.track > 0 ? input.track : null;
  const converted = trackRate !== null && frameRate !== null && Math.abs(trackRate - frameRate) > 1;
  const line =
    frameRate === null
      ? "The microphone's sample rate is not known yet."
      : converted
        ? `The device runs at ${trackRate} Hz and the audio is converted to ${frameRate} Hz, then to ${target} Hz for speech.`
        : frameRate === target
          ? `The audio runs at ${frameRate} Hz, the rate speech needs.`
          : `The audio runs at ${frameRate} Hz and is converted to ${target} Hz for speech.`;
  return { frameRate, trackRate, converted, target, line };
}
