/**
 * FRIDAY · when the microphone changes under a running session (pure).
 *
 * A device plugged in or out, a track that ended, the PC waking from sleep: each one asks "should the microphone be
 * opened again, and with which input?". The answer is yes only when Auto was running and the owner had not closed the
 * microphone on purpose: Mute, the tray pause and Stop everything always win over any recovery. The list of inputs is
 * read again each time (never remembered), and the saved choice is kept, not cleared, when it is only unplugged.
 */
import { reacquireDelay } from "./mic-faults";
import { savedInputPlan, type InputListState } from "./mic-session";

/** A burst of device-change events is one change: wait this long after the last one. */
export const DEVICE_DEBOUNCE_MS = 400;
/** A track that ended is reopened a little sooner; a resume waits for the audio stack to settle. */
const EVENT_DEBOUNCE_MS: Record<DeviceEvent, number> = {
  devicechange: DEVICE_DEBOUNCE_MS,
  "track-ended": 300,
  resume: 1000,
  settings: 0,
};
/** Reacquire attempts after a failed reopen; then the owner's Retry (or the next event) is the way on. */
export const DEVICE_MAX_ATTEMPTS = 4;

export type DeviceEvent = "devicechange" | "track-ended" | "resume" | "settings";

export type DeviceRecoveryInput = {
  event: DeviceEvent;
  mode: string;
  paused: boolean;
  muted: boolean;
  stopped: boolean;
  savedId: string;
  inputs: ReadonlyArray<{ id: string }>;
  list?: InputListState;
  /** Failed reacquire tries so far for this change (0 for the first). */
  attempt?: number;
};

export type DeviceRecoveryPlan =
  | {
      act: false;
      why: "not-auto" | "paused" | "muted" | "stopped" | "gave-up";
      delayMs: 0;
    }
  | {
      act: true;
      why: DeviceEvent;
      /** The debounce plus, after a failed try, the back-off before this one. */
      delayMs: number;
      /** The device to open: the saved one when it is there, otherwise null (the system default). */
      deviceId: string | null;
      /** True only when the owner explicitly removed the saved choice. */
      clearSaved: boolean;
      /** The saved id to select again once it returns. */
      restore: string | null;
      message: string;
    };

export function planDeviceRecovery(input: DeviceRecoveryInput): DeviceRecoveryPlan {
  if (input.mode !== "auto") return { act: false, why: "not-auto", delayMs: 0 };
  if (input.stopped) return { act: false, why: "stopped", delayMs: 0 };
  if (input.paused) return { act: false, why: "paused", delayMs: 0 };
  if (input.muted) return { act: false, why: "muted", delayMs: 0 };
  const attempt = Math.max(0, Math.floor(input.attempt ?? 0));
  if (attempt >= DEVICE_MAX_ATTEMPTS) return { act: false, why: "gave-up", delayMs: 0 };
  const plan = savedInputPlan(input.savedId, input.inputs, input.list ?? {});
  return {
    act: true,
    why: input.event,
    delayMs: EVENT_DEBOUNCE_MS[input.event] + (attempt > 0 ? reacquireDelay(attempt - 1) : 0),
    deviceId: plan.deviceId,
    clearSaved: plan.cleared,
    restore: plan.restore,
    message: plan.message,
  };
}
