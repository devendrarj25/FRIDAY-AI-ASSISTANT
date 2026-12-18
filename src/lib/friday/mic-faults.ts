/**
 * FRIDAY · Windows microphone states (pure).
 *
 * What the owner should see when the microphone is a Bluetooth headset in call mode, when another app holds it, when
 * the Windows privacy switch is off, or when the device vanished and is being reacquired. Nothing here opens a
 * device or reads the system: the capture gate (`voice-audio.ts`) passes in the track label and rate, the error it
 * got, or the status the main process read, and shows the answer. The device pickers live in
 * `voice-engine/audio-devices.ts`.
 */
import type { MicState } from "./voice-audio";

/** Windows Settings page that holds the microphone privacy switch. */
export const MIC_PRIVACY_LINK = "ms-settings:privacy-microphone";

export type MicAccess = "granted" | "denied" | "restricted" | "not-determined" | "unknown";

export type MicFaultView = {
  state: MicState;
  /** One short plain sentence. */
  line: string;
  /** A Retry control belongs with every fault the owner can fix. */
  retry: boolean;
  /** Where the owner fixes it, when Windows has a page for it. */
  settingsLink?: string;
};

const BLUETOOTH = /bluetooth|hands-?free|\bhfp\b|\bbt\b|airpods|buds\b/i;
const WIRED = /usb|built-?in|internal|array|realtek|line in/i;

/**
 * True for a Bluetooth input in its call profile. Opening the microphone on a Bluetooth headset drops Windows to
 * the 8 or 16 kHz call profile, so the music or voice playing through it turns thin. A label that names Bluetooth
 * or Hands-Free says so; a headset that is not wired and reports 16 kHz or less says so too.
 */
export function bluetoothHandsFree(label: string, rate: number | null = null): boolean {
  const text = String(label || "");
  if (BLUETOOTH.test(text)) return true;
  if (WIRED.test(text)) return false;
  return /headset|headphone/i.test(text) && typeof rate === "number" && rate > 0 && rate <= 16000;
}

/** The slice of an `enumerateDevices()` row the Bluetooth advice reads (`groupId` ties a headset's input and output together). */
export type DeviceListRow = {
  kind: string;
  deviceId: string;
  label?: string;
  groupId?: string;
};

const ALIAS_IDS = new Set(["default", "communications"]);
const cleanLabel = (label: string | undefined): string =>
  String(label || "").replace(/^(default|communications)\s*-\s*/i, "");

/**
 * When her voice plays through a Bluetooth headset and the microphone is that same headset (one `groupId`, or a label
 * that says Bluetooth), the headset drops to its thin call profile for as long as the microphone is open. The other
 * way round (a built-in or USB microphone with a Bluetooth output) keeps the stereo sound, so it is what to advise.
 * Pure: it reads a device list and names a better input when one is plugged in; it never opens or switches anything.
 */
export function bluetoothOutputAdvice(
  list: readonly DeviceListRow[],
  chosen: { inputId?: string | null; outputId?: string | null } = {},
): { advice: string; betterInput: { id: string; label: string } | null } {
  const none = { advice: "", betterInput: null };
  const inputs = list.filter((row) => row.kind === "audioinput");
  const outputs = list.filter((row) => row.kind === "audiooutput");
  const pick = (rows: readonly DeviceListRow[], id: string | null | undefined) =>
    (id ? rows.find((row) => row.deviceId === id) : undefined) ??
    rows.find((row) => row.deviceId === "default");
  const input = pick(inputs, chosen.inputId);
  const output = pick(outputs, chosen.outputId);
  if (!input || !output) return none;
  // The default rows carry the label of the device behind them but their own group; follow the label to the real row.
  const real = (rows: readonly DeviceListRow[], row: DeviceListRow): DeviceListRow =>
    ALIAS_IDS.has(row.deviceId)
      ? (rows.find(
          (other) =>
            !ALIAS_IDS.has(other.deviceId) && cleanLabel(other.label) === cleanLabel(row.label),
        ) ?? row)
      : row;
  const inRow = real(inputs, input);
  const outRow = real(outputs, output);
  const groupOf = (row: DeviceListRow) => String(row.groupId || "");
  const bluetoothRow = (row: DeviceListRow, others: readonly DeviceListRow[]) =>
    BLUETOOTH.test(cleanLabel(row.label)) ||
    (groupOf(row) !== "" &&
      others.some(
        (other) => groupOf(other) === groupOf(row) && BLUETOOTH.test(cleanLabel(other.label)),
      ));
  const outputIsBluetooth = bluetoothRow(outRow, inputs);
  const inputIsBluetooth = bluetoothRow(inRow, outputs);
  if (!outputIsBluetooth || !inputIsBluetooth) return none;
  const others = inputs.filter(
    (row) =>
      !ALIAS_IDS.has(row.deviceId) && cleanLabel(row.label) !== "" && !bluetoothRow(row, outputs),
  );
  // A built-in or USB microphone first, then any other input that is not the headset.
  const named = others.find((row) => WIRED.test(cleanLabel(row.label))) ?? others[0];
  return {
    advice: named
      ? `Her voice and your microphone both use ${cleanLabel(outRow.label) || "the Bluetooth headset"}, which falls to call quality while the microphone is open. Pick ${cleanLabel(named.label)} as the microphone and keep the headset for playback.`
      : `Her voice and your microphone both use ${cleanLabel(outRow.label) || "the Bluetooth headset"}, which falls to call quality while the microphone is open. A built-in or USB microphone with the headset for playback keeps the sound clear.`,
    betterInput: named ? { id: named.deviceId, label: cleanLabel(named.label) } : null,
  };
}

/** The one-time warning for a Bluetooth microphone, or "" when there is nothing to say. */
export function bluetoothNotice(label: string, rate: number | null = null): string {
  return bluetoothHandsFree(label, rate)
    ? "This Bluetooth headset switches to call quality while the microphone is open, so sound gets thinner. A wired or built-in microphone keeps it clear."
    : "";
}

/** Windows' own privacy answer for the microphone (read in the main process), as a fault the owner can act on. */
export function accessFault(status: MicAccess | string | null | undefined): MicFaultView | null {
  if (status === "denied" || status === "restricted") {
    return {
      state: "permission-denied",
      line: "The microphone is switched off in Windows privacy settings. Turn it on, then press Retry.",
      retry: true,
      settingsLink: MIC_PRIVACY_LINK,
    };
  }
  if (status === "not-determined") {
    return {
      state: "permission-required",
      line: "Windows has not allowed the microphone yet. Allow it, then press Retry.",
      retry: true,
      settingsLink: MIC_PRIVACY_LINK,
    };
  }
  return null;
}

/** A fault from the gate (`lastCaptureFailure`) as a view with its Retry and, for permission, the Settings link. */
export function faultView(
  failure: { state: MicState; reason: string } | null,
): MicFaultView | null {
  if (!failure || failure.state === "available") return null;
  const denied = failure.state === "permission-denied" || failure.state === "permission-required";
  return {
    state: failure.state,
    line: failure.reason,
    retry: true,
    ...(denied ? { settingsLink: MIC_PRIVACY_LINK } : {}),
  };
}

/** What a live microphone that stopped delivering sound is called: the track says muted, or only zeros arrive. */
export type SilentStreamKind = "muted" | "silent";

/**
 * A microphone that opened but delivers no sound, as a fault the owner can act on. Windows' own privacy answer wins
 * when it says the switch is off; an unknown or granted answer leaves the plain reason. This only describes: it never
 * reopens anything, and it clears the moment sound returns.
 */
export function silentStreamFault(
  kind: SilentStreamKind,
  access: MicAccess | string | null | undefined = null,
): MicFaultView {
  const fromAccess = accessFault(access);
  if (fromAccess) return fromAccess;
  if (kind === "muted") {
    return {
      state: "device-error",
      line: "Windows or the headset is muting the microphone. Check the mute key or switch, then press Retry.",
      retry: true,
    };
  }
  return {
    state: "device-error",
    line: "The microphone is open but sends no sound. Check the mute switch on the headset or keyboard and the Windows microphone privacy setting, then press Retry.",
    retry: true,
    settingsLink: MIC_PRIVACY_LINK,
  };
}

/** The saved microphone could not open and the system default carries the capture; the saved choice is kept. */
export const MIC_FALLBACK_LINE = "Using the default microphone until the one you chose returns.";

/** The microphone could not be reopened after the bounded tries; the owner's Retry (or the next device change) is the way on. */
export const MIC_GAVE_UP_LINE =
  "The microphone could not be reopened. Plug it in or pick another input, then press Retry.";

/** Another app (or exclusive mode) holds the microphone. Retry waits for it; picking another input also works. */
export function busyFault(holder = ""): MicFaultView {
  const who = holder.trim();
  return {
    state: "device-offline",
    line: who
      ? `${who} is using the microphone. Close it or pick another input, then press Retry.`
      : "Another app is using the microphone. Close it or pick another input, then press Retry.",
    retry: true,
  };
}

/** Wait before the next reacquire after a track ended or a device changed: 1 s, 2 s, 4 s, then 8 s at most. */
export function reacquireDelay(attempt: number): number {
  const n = Number.isFinite(attempt) && attempt > 0 ? Math.floor(attempt) : 0;
  return Math.min(1000 * 2 ** n, 8000);
}
