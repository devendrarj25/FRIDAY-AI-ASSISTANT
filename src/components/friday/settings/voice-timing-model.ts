/**
 * FRIDAY · Settings, Voice: the timing, language and quiet rows (pure).
 *
 * Each row of the page that is a choice between a few words (reply language, wake sensitivity, follow-up window, the
 * spoken-yes window, the wait at the end of speech, idle auto-end, quiet hours, other audio while she speaks) reads and
 * writes keys the preferences store already keeps, through the functions here, so the page only draws them and a test
 * can run every rule without a window, a clock or a microphone:
 *
 *  - the words each option shows and the stored value it writes (and what a stored value reads back as),
 *  - the clamps (the spoken yes never lasts longer than the existing 60 s rule),
 *  - quiet hours: the schedule maths with an injected clock, in the owner's time zone,
 *  - idle auto-end: a small controller with an injected clock and port; it only ends Auto, it never opens a microphone,
 *  - the wake test: what the transcript matcher says for a typed line, and which gates the chosen sensitivity applies.
 *
 * Nothing here reads a store, a device or the real clock.
 */
import { matchWakeWord } from "@/lib/friday/wake-word";
import {
  normalizeWakeGuardConfig,
  WAKE_GUARD_DEFAULTS,
  type WakeGuardConfig,
} from "@/lib/friday/wake-guard";
import {
  FOLLOW_UP_OFF_SEC,
  sanitizeApprovalTtlSec,
  sanitizeIdleAutoEndSec,
  type VoiceEarsPrefs,
  type VoiceTurnPrefs,
} from "@/lib/friday/preferences";
import { normalizePttTailMs, PTT_TAIL_MAX_MS, PTT_TAIL_MIN_MS } from "@/lib/friday/push-to-talk";

/* ------------------------------------------------------------- reply language */

export const REPLY_LANGUAGES = [
  { id: "auto", label: "Auto (follow the language of the turn)" },
  { id: "hi", label: "Hindi" },
  { id: "en", label: "English" },
  { id: "hinglish", label: "Hinglish (Hindi and English mixed)" },
] as const;
export type ReplyLanguage = (typeof REPLY_LANGUAGES)[number]["id"];

/** The reply language the stored `speechLang` and `hinglish` mean. An empty or "auto" language is Auto. */
export function replyLanguageOf(voice: {
  speechLang?: unknown;
  hinglish?: unknown;
}): ReplyLanguage {
  const lang = typeof voice.speechLang === "string" ? voice.speechLang.trim().toLowerCase() : "";
  if (!lang || lang === "auto") return "auto";
  if (lang.startsWith("en")) return "en";
  if (lang.startsWith("hi") || lang.includes("hinglish"))
    return voice.hinglish === true ? "hinglish" : "hi";
  return "auto";
}

/** What picking a reply language writes: the stored language tag and the Hinglish switch it belongs with. */
export function replyLanguagePatch(
  pick: ReplyLanguage,
  current: { hinglish?: unknown },
): { speechLang: string; hinglish: boolean } {
  switch (pick) {
    case "hi":
      return { speechLang: "hi-IN", hinglish: false };
    case "en":
      return { speechLang: "en-IN", hinglish: false };
    case "hinglish":
      return { speechLang: "hi-IN", hinglish: true };
    default:
      // Auto keeps the Hinglish switch the owner already chose; the turn decides the voice.
      return { speechLang: "auto", hinglish: current.hinglish === true };
  }
}

/* ------------------------------------------------------------ wake sensitivity */

export const WAKE_SENSITIVITIES = [
  {
    id: "strict",
    label: "Strict",
    hint: "Longer speech first, slower to wake again: fewer false wakes.",
  },
  { id: "normal", label: "Normal", hint: "What FRIDAY ships." },
  {
    id: "sensitive",
    label: "Sensitive",
    hint: "Shorter speech, quicker to wake again: more false wakes.",
  },
] as const;
export type WakeSensitivity = (typeof WAKE_SENSITIVITIES)[number]["id"];

/** The wake gates each sensitivity sets (the other gates stay as the owner left them). */
export const WAKE_SENSITIVITY_GATES: Record<
  WakeSensitivity,
  Pick<WakeGuardConfig, "minSpeechMs" | "patienceFrames" | "cooldownMs">
> = {
  strict: { minSpeechMs: 320, patienceFrames: 4, cooldownMs: 8000 },
  normal: {
    minSpeechMs: WAKE_GUARD_DEFAULTS.minSpeechMs,
    patienceFrames: WAKE_GUARD_DEFAULTS.patienceFrames,
    cooldownMs: WAKE_GUARD_DEFAULTS.cooldownMs,
  },
  sensitive: { minSpeechMs: 160, patienceFrames: 2, cooldownMs: 3000 },
};

/** The sensitivity the stored wake gates match, or "custom" when they were tuned by hand. */
export function wakeSensitivityOf(
  wake: Partial<WakeGuardConfig> | undefined,
): WakeSensitivity | "custom" {
  const now = normalizeWakeGuardConfig(wake as Partial<Record<string, unknown>> | undefined);
  for (const [id, gates] of Object.entries(WAKE_SENSITIVITY_GATES) as Array<
    [WakeSensitivity, (typeof WAKE_SENSITIVITY_GATES)[WakeSensitivity]]
  >) {
    if (
      now.minSpeechMs === gates.minSpeechMs &&
      now.patienceFrames === gates.patienceFrames &&
      now.cooldownMs === gates.cooldownMs
    )
      return id;
  }
  return "custom";
}

/** The whole wake config after picking a sensitivity (the other gates are kept). */
export function wakeSensitivityPatch(
  pick: WakeSensitivity,
  wake: Partial<WakeGuardConfig> | undefined,
): WakeGuardConfig {
  return normalizeWakeGuardConfig({
    ...normalizeWakeGuardConfig(wake as Partial<Record<string, unknown>> | undefined),
    ...WAKE_SENSITIVITY_GATES[pick],
  });
}

export type WakeTestResult = {
  /** The transcript matcher found the wake word in the line. */
  matched: boolean;
  /** One plain sentence: what the matcher says and which gates apply on a real wake. */
  line: string;
};

/**
 * The wake test. It answers for the TRANSCRIPT matcher only (the words the ear wrote), the one FRIDAY ships; no wake
 * model ships, and no microphone is opened. The gates line says what a live wake must also pass at this sensitivity.
 */
export function testWakeLine(
  text: string,
  wakeWord: string,
  sensitivity: WakeSensitivity,
): WakeTestResult {
  const line = String(text || "").trim();
  if (!line) return { matched: false, line: "Type what the ear might write, then test it." };
  const match = matchWakeWord(line, wakeWord || "friday");
  const gates = WAKE_SENSITIVITY_GATES[sensitivity];
  const gateLine = `A live wake must also pass ${Math.round(gates.minSpeechMs)} ms of speech, ${gates.patienceFrames} frames in a row and a ${Math.round(gates.cooldownMs / 1000)} s cooldown after a false wake.`;
  return match.matched
    ? {
        matched: true,
        line: `The transcript matcher hears the wake word${match.leading ? " at the start" : ""}. ${gateLine}`,
      }
    : { matched: false, line: `The transcript matcher does not hear the wake word. ${gateLine}` };
}

/* -------------------------------------------------------------- follow-up window */

export const FOLLOW_UP_OPTIONS = [
  { id: "off", label: "Off", sec: FOLLOW_UP_OFF_SEC },
  { id: "8", label: "8 seconds (default)", sec: 8 },
  { id: "15", label: "15 seconds", sec: 15 },
  { id: "30", label: "30 seconds", sec: 30 },
] as const;
export type FollowUpOption = (typeof FOLLOW_UP_OPTIONS)[number]["id"];

/** The option a stored window reads as: Off for a window too short to catch a line, else the nearest listed one. */
export function followUpOptionOf(sec: unknown): FollowUpOption {
  if (typeof sec !== "number" || !Number.isFinite(sec)) return "8";
  if (sec <= 0.5) return "off";
  let best: FollowUpOption = "8";
  let gap = Number.POSITIVE_INFINITY;
  for (const option of FOLLOW_UP_OPTIONS) {
    if (option.id === "off") continue;
    const distance = Math.abs(option.sec - sec);
    if (distance < gap) {
      gap = distance;
      best = option.id;
    }
  }
  return best;
}

export const followUpSecOf = (option: FollowUpOption): number =>
  FOLLOW_UP_OPTIONS.find((row) => row.id === option)?.sec ?? 8;

/* --------------------------------------------------------------- spoken-yes window */

export const SPOKEN_YES_MIN_SEC = 10;
/** The existing expiry rule's ceiling (`sanitizeApprovalTtlSec`): the row can never ask for longer. */
export const SPOKEN_YES_MAX_SEC = 60;

/** A spoken-yes window the row may store: a whole number of seconds inside the existing rule. */
export const clampSpokenYesSec = (value: unknown): number => sanitizeApprovalTtlSec(value);

/* ------------------------------------------------------------ end-of-speech wait */

export const END_OF_SPEECH_OPTIONS = [
  { id: "quick", label: "Quick", eagerness: "eager", maxWaitMs: 1800 },
  { id: "balanced", label: "Balanced (default)", eagerness: "normal", maxWaitMs: 2400 },
  { id: "patient", label: "Patient", eagerness: "patient", maxWaitMs: 3200 },
] as const;
export type EndOfSpeech = (typeof END_OF_SPEECH_OPTIONS)[number]["id"];

/** The end-of-speech wait the stored endpoint calibration reads as (the eagerness decides; the longest wait follows it). */
export function endOfSpeechOf(ears: Pick<VoiceEarsPrefs, "eagerness"> | undefined): EndOfSpeech {
  return END_OF_SPEECH_OPTIONS.find((row) => row.eagerness === ears?.eagerness)?.id ?? "balanced";
}

/** The two stored values a pick writes: the ears' eagerness and the turn's longest wait. */
export function endOfSpeechPatch(pick: EndOfSpeech): {
  eagerness: VoiceEarsPrefs["eagerness"];
  maxWaitMs: VoiceTurnPrefs["maxWaitMs"];
} {
  const row =
    END_OF_SPEECH_OPTIONS.find((option) => option.id === pick) ?? END_OF_SPEECH_OPTIONS[1];
  return { eagerness: row.eagerness, maxWaitMs: row.maxWaitMs };
}

/* ----------------------------------------------------------------- idle auto-end */

export const IDLE_AUTO_END_OPTIONS = [
  { sec: 0, label: "Off (default)" },
  { sec: 300, label: "After 5 minutes" },
  { sec: 900, label: "After 15 minutes" },
  { sec: 1800, label: "After 30 minutes" },
  { sec: 3600, label: "After 1 hour" },
] as const;

/** The default warning before Auto ends by itself. */
export const IDLE_WARN_SEC = 30;

export type IdleState = "off" | "active" | "warn" | "end";

/** Where an idle Auto session stands: nothing while off, a warning in the last stretch, the end at the limit. */
export function idleStateOf(input: {
  idleSec: number;
  limitSec: number;
  warnSec?: number;
}): IdleState {
  const limit = sanitizeIdleAutoEndSec(input.limitSec);
  if (limit === 0) return "off";
  const warn = Math.min(Math.max(1, input.warnSec ?? IDLE_WARN_SEC), limit - 1);
  if (input.idleSec >= limit) return "end";
  if (input.idleSec >= limit - warn) return "warn";
  return "active";
}

export type IdlePort = {
  /** Milliseconds since the epoch. */
  now: () => number;
  /** The last time the owner spoke, acted or was spoken to (ms since the epoch); 0 when unknown. */
  lastActivityAt: () => number;
  /** Auto is on and the session is running (the only time anything here may act). */
  active: () => boolean;
  /** The limit in seconds the owner chose (0 = off). */
  limitSec: () => number;
  /** Tell the owner the session is about to end (a caption; it may speak only where Auto may). */
  warn: (secondsLeft: number) => void;
  /** End the Auto session. It closes the microphone; nothing here ever opens one. */
  end: () => void;
};

/**
 * The idle auto-end controller. `tick` is called by whatever already ticks (no timer of its own): it warns once per idle
 * stretch, ends the session at the limit, and starts over when the owner is active again. Off, or no session, does nothing.
 */
export function createIdleAutoEnd(port: IdlePort): { tick: () => IdleState; reset: () => void } {
  let warned = false;
  let ended = false;
  return {
    tick() {
      if (!port.active()) {
        warned = false;
        ended = false;
        return "off";
      }
      const last = port.lastActivityAt();
      const idleSec = last > 0 ? Math.max(0, (port.now() - last) / 1000) : 0;
      const limitSec = port.limitSec();
      const state = idleStateOf({ idleSec, limitSec });
      if (state === "active" || state === "off") {
        warned = false;
        ended = false;
      } else if (state === "warn" && !warned) {
        warned = true;
        port.warn(Math.max(1, Math.ceil(sanitizeIdleAutoEndSec(limitSec) - idleSec)));
      } else if (state === "end" && !ended) {
        ended = true;
        port.end();
      }
      return state;
    },
    reset() {
      warned = false;
      ended = false;
    },
  };
}

/** What counts as the last moment something happened in an Auto session (all times in ms since the epoch). */
export type IdleActivity = {
  now: number;
  /** When Auto started, was unmuted, resumed or came back from a pause: the clock never runs from before it. */
  floorAt: number;
  /** The last full line the owner said. */
  lastOwnerAt: number;
  /** The last time the microphone gate heard speech. */
  lastHeardAt: number;
  /** The last time she finished or started saying something (null when never). */
  lastSpokenAt: number | null;
  /** She is speaking, a task or reply is running, an answer is awaited, a note or a call is open: that is activity now. */
  busy: boolean;
};

/** The one "last activity" time the idle controller reads: now while busy, else the newest of the signals. */
export function idleActivityAt(input: IdleActivity): number {
  if (input.busy) return input.now;
  return Math.max(input.floorAt, input.lastOwnerAt, input.lastHeardAt, input.lastSpokenAt ?? 0);
}

export type IdleLang = "en" | "hi" | "hinglish";

/** The one short line said before Auto ends by itself. */
export function idleWarnLine(secondsLeft: number, lang: IdleLang): string {
  const secs = Math.max(1, Math.round(secondsLeft));
  return lang === "en"
    ? `Nothing has happened for a while, so I will stop listening in ${secs} seconds. Say something to keep me on.`
    : `Kuch der se kuch nahi hua, main ${secs} second mein sunna band kar dungi. Kuch bolo to main sunti rahungi.`;
}

/** The caption shown when Auto has ended by itself (shown only: the microphone is already closed). */
export function idleEndLine(lang: IdleLang): string {
  return lang === "en"
    ? "Auto mode ended because nothing happened. Turn it on again when you need me."
    : "Kuch na hone se Auto mode band ho gaya. Zaroorat ho to phir se chalu kar lena.";
}

/** A wake-path line: the caption always shows, the voice says it only while alerts are audible (not quiet hours or DND). */
export function wakeLinePlan(
  line: string,
  audible: boolean,
): { caption: string; say: string | null } {
  return { caption: line, say: audible ? line : null };
}

/* ------------------------------------------------------------------ quiet hours */

export type QuietSchedule = {
  enabled: boolean;
  /** "HH:MM" 24-hour, the owner's time zone. */
  start: string;
  end: string;
};

/** "HH:MM" as minutes since midnight; a bad value reads the fallback. */
export function parseClock(value: unknown, fallback: number): number {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(value ?? "").trim());
  if (!match) return fallback;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return fallback;
  return hours * 60 + minutes;
}

/** Minutes since midnight at `nowMs` in `zone` (an IANA name; the machine's zone when omitted or unknown). */
export function minutesInZone(nowMs: number, zone?: string): number {
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      ...(zone ? { timeZone: zone } : {}),
    }).formatToParts(new Date(nowMs));
    const hour = Number(parts.find((part) => part.type === "hour")?.value ?? "0") % 24;
    const minute = Number(parts.find((part) => part.type === "minute")?.value ?? "0");
    return hour * 60 + minute;
  } catch {
    const date = new Date(nowMs);
    return date.getHours() * 60 + date.getMinutes();
  }
}

export type QuietState = {
  /** Quiet hours are in force now: spoken replies stay silent. Text and captions are not touched. */
  active: boolean;
  /** Minutes until the state changes (null when the schedule is off or empty). */
  changesInMin: number | null;
  /** One plain sentence for the row. */
  line: string;
};

/** The quiet-hours state at an injected time. An overnight window (22:00 to 07:00) wraps midnight. */
export function quietHoursAt(schedule: QuietSchedule, nowMs: number, zone?: string): QuietState {
  if (!schedule.enabled) return { active: false, changesInMin: null, line: "Quiet hours are off." };
  const start = parseClock(schedule.start, 22 * 60);
  const end = parseClock(schedule.end, 7 * 60);
  if (start === end)
    return {
      active: false,
      changesInMin: null,
      line: "Start and end are the same, so nothing is quiet.",
    };
  const now = minutesInZone(nowMs, zone);
  const active = start < end ? now >= start && now < end : now >= start || now < end;
  const target = active ? end : start;
  const changesInMin = (target - now + 1440) % 1440 || 1440;
  const hours = Math.floor(changesInMin / 60);
  const minutes = changesInMin % 60;
  const span = hours > 0 ? `${hours} h ${minutes} min` : `${minutes} min`;
  return {
    active,
    changesInMin,
    line: active
      ? `Quiet now: spoken replies stay silent, text and captions still show. Quiet ends in ${span}.`
      : `Not quiet now. Quiet hours begin in ${span}.`,
  };
}

/* ------------------------------------------------------------ other audio (duck) */

export const OTHER_AUDIO_OPTIONS = [
  { id: "off", label: "Off" },
  { id: "duck", label: "Lower it" },
  { id: "pause", label: "Pause media" },
] as const;
export type OtherAudio = (typeof OTHER_AUDIO_OPTIONS)[number]["id"];

/** The pick the stored switches read as: Pause wins when it is on, else Lower it or Off. */
export function otherAudioOf(voice: {
  duckOthers?: unknown;
  pauseMediaWhileSpeaking?: unknown;
}): OtherAudio {
  if (voice.pauseMediaWhileSpeaking === true) return "pause";
  return voice.duckOthers === false ? "off" : "duck";
}

export type OtherAudioCapability = {
  /** The desktop app can lower other apps (`duckAudio` is bridged). */
  duck: boolean;
  /** The desktop app can pause the media another app plays. */
  pause: boolean;
};

/** Why an option cannot be used on this PC ("" when it can). Pause media is unverified on Windows either way. */
export function otherAudioBlocked(id: OtherAudio, capability: OtherAudioCapability): string {
  if (id === "duck" && !capability.duck)
    return "Lowering other apps needs the FRIDAY desktop app on Windows.";
  if (id === "pause" && !capability.pause)
    return "Pausing media is not available in this build of FRIDAY yet.";
  return "";
}

/** What picking an option writes. Pause media also keeps Lower it on, the fallback when it cannot pause. */
export function otherAudioPatch(id: OtherAudio): {
  duckOthers: boolean;
  pauseMediaWhileSpeaking: boolean;
} {
  return {
    duckOthers: id !== "off",
    pauseMediaWhileSpeaking: id === "pause",
  };
}

/* ---------------------------------------------------------------- push-to-talk tail */

export const PTT_TAIL_RANGE = { min: PTT_TAIL_MIN_MS, max: PTT_TAIL_MAX_MS, step: 50 } as const;

/** A tail the slider may store. */
export const clampPttTail = (value: unknown): number => normalizePttTailMs(value);
