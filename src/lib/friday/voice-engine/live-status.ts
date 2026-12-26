/**
 * FRIDAY · what the Live conversation is doing, and why it is not running, as one object (pure).
 *
 * The Live lane can be kept from starting by a dozen things (no key, a refused key, a limit, privacy mode, no network)
 * and every one of them used to end in a private log line. Here each has a code, one short line for the screen and the
 * one action that repairs it. The store publishes it as `state.live`; the voice window, the settings page, the test
 * and the Doctor all read the same object, so they cannot say different things.
 */
import type { RealtimeFailure } from "../realtime-client";

export type LivePhase =
  /** Not wanted now (the switch is off, not in Auto). */
  | "off"
  /** Connecting: the engine has not said yet that the session began. */
  | "starting"
  /** The engine answers. The only phase in which a turn is left to it. */
  | "live"
  /** It ended or could not start; this PC (or the cloud chain) answers and it is tried again later. */
  | "fallback"
  /** Something he can change keeps it from starting. */
  | "blocked";

export type LiveCode =
  | "ok"
  | "off"
  | "mode"
  | "no-key"
  | "key-refused"
  | "cloud-off"
  | "not-allowed"
  | "quota-local"
  | "quota-provider"
  | "no-free-model"
  | "paid-off"
  | "privacy"
  | "sensitive"
  | "offline"
  | "timeout"
  | "model-gone"
  | "dropped"
  | "no-desktop"
  | "muted"
  | "paused"
  | "halted";

/** What the button beside the line does; the page binds each to the control that already exists. */
export type LiveRepair =
  | "test"
  | "add-key"
  | "replace-key"
  | "turn-on"
  | "use-chain"
  | "privacy-off"
  | "try-again"
  | "unmute"
  | "resume"
  | "";

export type LiveStatus = {
  phase: LivePhase;
  code: LiveCode;
  /** "Gemini Live"; the model id when one is connected. */
  engine: string;
  model: string;
  voice: string;
  /** One short line for the screen. */
  line: string;
  repair: { action: LiveRepair; label: string };
  /** When it is tried again by itself (ms since epoch), or null. */
  retryAt: number | null;
  /** Connected before and resting without a connection: the next words for her open it again. */
  resting: boolean;
};

const HERE = "I am speaking from this PC";

/** The line and the repair of each reason. */
const ROWS: Record<LiveCode, { line: string; action: LiveRepair; label: string }> = {
  ok: { line: "Cloud live", action: "test", label: "Test" },
  off: { line: "Live talk is off", action: "turn-on", label: "Turn on" },
  mode: {
    line: "Live talk needs hearing, brain and speaking in the cloud",
    action: "turn-on",
    label: "Use Cloud",
  },
  "no-key": { line: "Cloud needs a free Gemini key", action: "add-key", label: "Add key" },
  "key-refused": {
    line: "Google refused this key",
    action: "replace-key",
    label: "Replace key",
  },
  "cloud-off": {
    line: "Cloud voice is not switched on fully",
    action: "turn-on",
    label: "Turn on",
  },
  "not-allowed": {
    line: "Cloud voice is not switched on fully",
    action: "turn-on",
    label: "Turn on",
  },
  "quota-local": {
    line: "Your own limit for cloud voice is used up or not set",
    action: "turn-on",
    label: "Turn on",
  },
  "quota-provider": {
    line: `Google's free limit is used up for now. ${HERE}`,
    action: "use-chain",
    label: "Use cloud chain",
  },
  "no-free-model": {
    line: "No free live model for this key",
    action: "use-chain",
    label: "Use cloud chain",
  },
  "paid-off": {
    line: "This live model costs money and paid access is off",
    action: "use-chain",
    label: "Use cloud chain",
  },
  privacy: {
    line: "Keep speech on this PC is on",
    action: "privacy-off",
    label: "Turn it off",
  },
  sensitive: { line: "That was private, so it stays on this PC", action: "", label: "" },
  offline: { line: `No internet. ${HERE}`, action: "try-again", label: "Try again" },
  timeout: { line: `No answer from Google. ${HERE}`, action: "try-again", label: "Try again" },
  "model-gone": {
    line: "Google no longer offers this live model",
    action: "try-again",
    label: "Try again",
  },
  dropped: { line: `The live line dropped. ${HERE}`, action: "try-again", label: "Try again" },
  "no-desktop": {
    line: "Live talk runs in the installed FRIDAY app",
    action: "",
    label: "",
  },
  muted: { line: "The microphone is muted", action: "unmute", label: "Unmute" },
  paused: { line: "Listening is paused", action: "resume", label: "Resume" },
  halted: { line: "Stop everything is on", action: "resume", label: "Resume" },
};

/** Codes that a wait does not repair: the lane is not tried again until something was changed. */
const HIS_TO_CHANGE: ReadonlySet<LiveCode> = new Set([
  "off",
  "mode",
  "no-key",
  "key-refused",
  "cloud-off",
  "not-allowed",
  "quota-local",
  "no-free-model",
  "paid-off",
  "privacy",
  "no-desktop",
  "muted",
  "paused",
  "halted",
]);
export const liveCanRetryAlone = (code: LiveCode): boolean => !HIS_TO_CHANGE.has(code);

export const liveLineFor = (code: LiveCode): string => ROWS[code].line;
export const liveRepairFor = (code: LiveCode): { action: LiveRepair; label: string } => ({
  action: ROWS[code].action,
  label: ROWS[code].label,
});

export const LIVE_OFF: LiveStatus = {
  phase: "off",
  code: "off",
  engine: "Gemini Live",
  model: "",
  voice: "",
  line: ROWS.off.line,
  repair: liveRepairFor("off"),
  retryAt: null,
  resting: false,
};

/** One status from what is known; the line names the engine and the voice while it runs. */
export function liveStatus(
  phase: LivePhase,
  code: LiveCode,
  facts: { model?: string; voice?: string; retryAt?: number | null; resting?: boolean } = {},
): LiveStatus {
  const voice = facts.voice ?? "";
  const row = ROWS[code];
  const line =
    phase === "live"
      ? `Cloud live: Gemini Live${voice ? `, ${voice}` : ""}`
      : phase === "starting"
        ? "Connecting to Gemini Live"
        : row.line;
  return {
    phase,
    code: phase === "live" ? "ok" : code,
    engine: "Gemini Live",
    model: facts.model ?? "",
    voice,
    line,
    repair: phase === "starting" ? { action: "", label: "" } : liveRepairFor(code),
    retryAt: facts.retryAt ?? null,
    resting: facts.resting === true,
  };
}

const KNOWN = new Set<string>(Object.keys(ROWS));

/**
 * Why a session ended or never began, from the close code and the words of the provider, of the main process or of the
 * voice router. Google closes a refused key with 1007 "API key not valid" and a missing one with 1008 "Permission
 * denied" (measured 2026-12-26); the words decide, because one code is used for several things.
 */
export function classifyLiveFailure(failure: RealtimeFailure | { text: string }): LiveCode {
  const why = "why" in failure ? failure.why : undefined;
  if (why && KNOWN.has(why)) return why as LiveCode;
  const code = "code" in failure ? failure.code : 0;
  const text = failure.text.toLowerCase();
  if (/stop everything/.test(text)) return "halted";
  if (/muted/.test(text)) return "muted";
  if (/listening (is )?paused/.test(text)) return "paused";
  if (/keep speech on this pc|privacy mode/.test(text)) return "privacy";
  if (/no provider key|no key/.test(text)) return "no-key";
  if (
    /api key|api_key|permission denied|unregistered caller|key was refused|refused the saved key/.test(
      text,
    )
  )
    return "key-refused";
  // The voice router's own words (voice-provider-router.ts).
  if (/cloud ai is switched off|cloud voice is switched off/.test(text)) return "cloud-off";
  if (/not on the allowed list/.test(text)) return "not-allowed";
  if (/(quota|minutes) used up or not set/.test(text)) return "quota-local";
  if (/no free|name the (realtime )?model/.test(text)) return "no-free-model";
  if (/paid|cost proof|trial credit/.test(text)) return "paid-off";
  if (/voice mode is (local|not cloud)/.test(text)) return "mode";
  if (/quota|rate.?limit|resource.?exhausted|too many requests|limit .*used up|\b429\b/.test(text))
    return "quota-provider";
  if (/no network|could not be reached|network|econn|enotfound|offline/.test(text))
    return "offline";
  if (/in time|timed? ?out|deadline/.test(text)) return "timeout";
  if (/not found|not supported|unsupported|no longer|invalid argument/.test(text))
    return "model-gone";
  if (/installed desktop app/.test(text)) return "no-desktop";
  if (/not said yes|conversation is off/.test(text)) return "off";
  if (code === 1008) return "key-refused";
  return "dropped";
}

/** How long a lane that failed `fails` times in a row rests: 1, 2, 4, 8, then 10 minutes. */
export const liveCooldownMs = (fails: number): number =>
  Math.min(600_000, 60_000 * 2 ** Math.max(0, fails - 1));
