/**
 * FRIDAY · the microphone preflight: what is really wrong, in named states (pure rules, injected devices).
 *
 * Three questions in order, each answered on its own so one unknown never passes for a yes:
 *   1. What does Windows say about the privacy switch? "unknown" is never reported as granted.
 *   2. Which inputs exist? A list that could not be read is "unknown", not "no microphone".
 *   3. Does a short capture really deliver a live track? The test stops its tracks at once, and it never opens a
 *      second capture while the shared microphone already holds a live one.
 * The result names one state, says it in one plain sentence, and says whether the Windows microphone privacy page
 * (`ms-settings:privacy-microphone`) is the place to fix it. The error names Chromium raises for a privacy block and for
 * a device held by another app are not documented by MDN and are unverified on Windows until the owner runs them there.
 */
import { MIC_PRIVACY_LINK, type MicAccess } from "./mic-faults";

export type PreflightState =
  | "ready"
  | "permission-denied"
  | "permission-not-determined"
  | "refused"
  | "no-device"
  | "in-use"
  | "track-muted"
  | "no-signal"
  | "closed-by-owner"
  | "blocked-by-policy"
  | "constraints"
  | "unsupported"
  | "unknown";

export type PreflightInput = { id: string; label: string };

export type PreflightResult = {
  state: PreflightState;
  /** Windows' own privacy answer; "unknown" stays "unknown". */
  access: MicAccess;
  /** The inputs found; `enumerated` false means the list could not be read. */
  inputs: PreflightInput[];
  enumerated: boolean;
  /** One plain sentence. */
  line: string;
  /** True when the Windows microphone privacy page is where this is fixed. */
  opensPrivacyPage: boolean;
  privacyLink: string;
  /** A Retry control belongs with this state. */
  retry: boolean;
  /** The capture that worked, or null. Echo cancellation is `null` when the browser did not say (never assumed on). */
  capture: {
    label: string;
    deviceId: string | null;
    sampleRate: number | null;
    channelCount: number | null;
    echoCancellation: boolean | null;
    noiseSuppression: boolean | null;
    usedDefault: boolean;
  } | null;
};

type TrackLike = {
  readyState: string;
  muted?: boolean;
  label?: string;
  stop?: () => void;
  getSettings?: () => {
    deviceId?: unknown;
    sampleRate?: unknown;
    channelCount?: unknown;
    echoCancellation?: unknown;
    noiseSuppression?: unknown;
  };
};
type StreamLike = { getAudioTracks: () => TrackLike[]; getTracks?: () => TrackLike[] };

export type PreflightDeps = {
  /** Windows' privacy answer (`desktopApi().micAccessStatus`); absent or failing reads as "unknown". */
  accessStatus?: () => Promise<{ ok: boolean; status: string } | null | undefined>;
  enumerate?: () => Promise<Array<{ kind: string; deviceId: string; label: string }>>;
  getUserMedia?: (constraints: { audio: Record<string, unknown> }) => Promise<StreamLike>;
  /** The shared microphone's live track, when the Auto session already holds one (no second capture is opened). */
  liveTrack?: () => TrackLike | null;
  /**
   * What the shared microphone has really delivered: "heard" once sound arrived, "silent" while it is muted or sends
   * only zeros, "unknown" before either. A live track alone is not proof that audio arrives.
   */
  liveSignal?: () => "heard" | "silent" | "unknown";
  /**
   * A plain reason the microphone must stay closed (Mute, tray pause, Stop everything, or not in Auto). When it names
   * one and no live track exists, no capture is opened at all: the owner's switch wins over a check.
   */
  closedReason?: () => string | null;
  /** The saved input; a missing one is retried once on the system default. */
  deviceId?: string | null;
  /** How long the test capture is watched for a track that dies or mutes at once. */
  settleMs?: number;
  sleep?: (ms: number) => Promise<void>;
};

const MUTED_LINE =
  "Windows is muting the microphone. Check the mute switch on the headset or in Sound settings, then press Retry.";

const PRIVACY_LINE =
  "The microphone is switched off in Windows privacy settings. Turn it on, then press Retry.";

export function accessOf(reply: { ok: boolean; status: string } | null | undefined): MicAccess {
  const status = reply?.ok ? reply.status : "unknown";
  return status === "granted" ||
    status === "denied" ||
    status === "restricted" ||
    status === "not-determined"
    ? status
    : "unknown";
}

type Mapped = Pick<PreflightResult, "state" | "line" | "opensPrivacyPage" | "retry">;

/** Which named state a getUserMedia error, with Windows' own answer beside it, stands for. */
export function mapMicError(name: string, access: MicAccess, inputCount: number | null): Mapped {
  switch (name) {
    case "NotAllowedError":
    case "PermissionDeniedError":
      if (access === "denied" || access === "restricted")
        return {
          state: "permission-denied",
          line: PRIVACY_LINE,
          opensPrivacyPage: true,
          retry: true,
        };
      if (access === "not-determined")
        return {
          state: "permission-not-determined",
          line: "Windows has not allowed the microphone yet. Allow it, then press Retry.",
          opensPrivacyPage: true,
          retry: true,
        };
      if (access === "granted")
        // Windows allows it, yet the request was refused: the window's own permission or a policy said no.
        return {
          state: "refused",
          line: "The microphone request was refused although Windows allows it. Close and reopen FRIDAY, then press Retry.",
          opensPrivacyPage: false,
          retry: true,
        };
      return {
        state: "permission-denied",
        line: "The microphone was refused and Windows did not say why. Check Settings, Privacy, Microphone, then press Retry.",
        opensPrivacyPage: true,
        retry: true,
      };
    case "SecurityError":
      return {
        state: "blocked-by-policy",
        line: "The microphone is blocked by a security rule of this PC or this window.",
        opensPrivacyPage: false,
        retry: true,
      };
    case "NotFoundError":
    case "DevicesNotFoundError":
      return {
        state: "no-device",
        line:
          inputCount === 0
            ? "No microphone found. Plug one in, then press Retry."
            : "The chosen microphone was not found. Pick another input, then press Retry.",
        opensPrivacyPage: false,
        retry: true,
      };
    case "NotReadableError":
    case "TrackStartError":
    case "AbortError":
      return {
        state: "in-use",
        line: "The microphone is busy or held by another app. Close it or pick another input, then press Retry.",
        opensPrivacyPage: false,
        retry: true,
      };
    case "OverconstrainedError":
    case "ConstraintNotSatisfiedError":
      return {
        state: "constraints",
        line: "The chosen microphone cannot be opened with these settings. Using the system default may work.",
        opensPrivacyPage: false,
        retry: true,
      };
    case "TypeError":
      return {
        state: "unsupported",
        line: "This window cannot capture audio.",
        opensPrivacyPage: false,
        retry: false,
      };
    default:
      return {
        state: "unknown",
        line: "The microphone did not open for a reason Windows did not name. Press Retry.",
        opensPrivacyPage: false,
        retry: true,
      };
  }
}

function captureOf(
  track: TrackLike,
  usedDefault: boolean,
): NonNullable<PreflightResult["capture"]> {
  const settings = track.getSettings?.() ?? {};
  const flag = (value: unknown): boolean | null => (typeof value === "boolean" ? value : null);
  // Chromium 141 and later report the echo mode as a word ("all", "remote-only"): echo cancellation is on.
  const echo = (value: unknown): boolean | null =>
    value === "all" || value === "remote-only" ? true : flag(value);
  const num = (value: unknown): number | null =>
    typeof value === "number" && Number.isFinite(value) ? value : null;
  return {
    label: String(track.label || "Default microphone"),
    deviceId: typeof settings.deviceId === "string" ? settings.deviceId : null,
    sampleRate: num(settings.sampleRate),
    channelCount: num(settings.channelCount),
    echoCancellation: echo(settings.echoCancellation),
    noiseSuppression: flag(settings.noiseSuppression),
    usedDefault,
  };
}

/** The one-line, honest report of what the live track granted for echo cancellation. */
export function echoGrantLine(
  asked: boolean,
  granted: boolean | null,
): { line: string; honest: boolean } {
  if (granted === null)
    return {
      line: "This microphone did not say whether echo cancellation is on, so I do not count on it.",
      honest: false,
    };
  if (asked && !granted)
    return {
      line: "Echo cancellation was asked for but this microphone did not grant it, so I rely on my own echo reference.",
      honest: true,
    };
  return {
    line: granted ? "Echo cancellation is on for this microphone." : "Echo cancellation is off.",
    honest: true,
  };
}

/**
 * Run the preflight. It never throws: every failure is a named state. It opens at most one short capture and stops it
 * at once, and none while the shared microphone already holds a live track (then it reports that track).
 */
export async function runMicPreflight(deps: PreflightDeps = {}): Promise<PreflightResult> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const access: MicAccess = await (async () => deps.accessStatus?.())().then(
    (reply) => accessOf(reply),
    () => "unknown" as const,
  );
  let inputs: PreflightInput[] = [];
  let enumerated = false;
  try {
    const list = (await deps.enumerate?.()) ?? null;
    if (list) {
      enumerated = true;
      inputs = list
        .filter((row) => row.kind === "audioinput")
        .map((row, index) => ({
          id: row.deviceId,
          label: row.label || `Microphone ${index + 1}`,
        }));
    }
  } catch {
    enumerated = false;
  }
  const base = { access, inputs, enumerated, privacyLink: MIC_PRIVACY_LINK };
  const fail = (mapped: Mapped): PreflightResult => ({ ...base, ...mapped, capture: null });

  const live = deps.liveTrack?.() ?? null;
  if (live && live.readyState === "live") {
    const signal = deps.liveSignal?.() ?? "unknown";
    if (live.muted === true)
      return fail({
        state: "track-muted",
        line: MUTED_LINE,
        opensPrivacyPage: false,
        retry: true,
      });
    if (signal === "silent")
      return fail({
        state: "no-signal",
        line: "The microphone is open but sends no sound. Check the mute switch on the headset or keyboard and the Windows microphone privacy setting, then press Retry.",
        opensPrivacyPage: true,
        retry: true,
      });
    return {
      ...base,
      state: "ready",
      line:
        signal === "heard"
          ? "The microphone is open and delivering audio."
          : "The microphone is open. No sound has been heard from it yet.",
      opensPrivacyPage: false,
      retry: false,
      capture: captureOf(live, false),
    };
  }
  const closed = deps.closedReason?.() ?? null;
  if (closed)
    return fail({ state: "closed-by-owner", line: closed, opensPrivacyPage: false, retry: false });
  // Windows says the switch is off: a capture would only be refused, so the answer is the switch.
  if (access === "denied" || access === "restricted")
    return fail(mapMicError("NotAllowedError", access, null));
  if (!deps.getUserMedia) return fail(mapMicError("TypeError", access, null));

  const wanted = deps.deviceId && deps.deviceId !== "default" ? deps.deviceId : null;
  const open = async (id: string | null) =>
    deps.getUserMedia!({
      audio: {
        ...(id ? { deviceId: { exact: id } } : {}),
        echoCancellation: true,
        channelCount: 1,
      },
    });
  let stream: StreamLike | null = null;
  let usedDefault = wanted === null;
  try {
    stream = await open(wanted);
  } catch (error) {
    const name = String((error as { name?: string } | null)?.name ?? "");
    const retryable =
      wanted !== null && (name === "OverconstrainedError" || name === "NotFoundError");
    if (!retryable) return fail(mapMicError(name, access, enumerated ? inputs.length : null));
    try {
      stream = await open(null);
      usedDefault = true;
    } catch (second) {
      const again = String((second as { name?: string } | null)?.name ?? "");
      return fail(mapMicError(again, access, enumerated ? inputs.length : null));
    }
  }
  const track = stream.getAudioTracks()[0];
  const stop = () =>
    (stream?.getTracks?.() ?? stream?.getAudioTracks() ?? []).forEach((t) => t.stop?.());
  if (!track) {
    stop();
    return fail(mapMicError("NotFoundError", access, enumerated ? inputs.length : null));
  }
  // A track that dies or mutes within a moment of opening (another app took the device, or the system muted it).
  await sleep(deps.settleMs ?? 250);
  if (track.readyState !== "live") {
    stop();
    return fail(mapMicError("NotReadableError", access, enumerated ? inputs.length : null));
  }
  if (track.muted === true) {
    stop();
    return fail({
      state: "track-muted",
      line: MUTED_LINE,
      opensPrivacyPage: false,
      retry: true,
    });
  }
  const capture = captureOf(track, usedDefault);
  stop();
  return {
    ...base,
    state: "ready",
    line:
      usedDefault && wanted !== null
        ? "The saved microphone was not available, so the system default opened."
        : "The microphone opened and delivered a live track.",
    opensPrivacyPage: false,
    retry: false,
    capture,
  };
}
