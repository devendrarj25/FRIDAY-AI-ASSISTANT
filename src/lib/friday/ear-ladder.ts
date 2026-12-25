/**
 * FRIDAY · the listening ladder: what hears the owner when the best ear is not ready (pure).
 *
 * Order, local first, and every rung says what it is:
 *   1. the local ear on the size this PC chose, installed and checked
 *   2. another installed local ear (a smaller size that fits, or the other on-device engine)
 *   3. Windows speech, one-shot: only where it exists, labelled online-backed unless proven on this device, and
 *      never for a sensitive turn or while privacy or Local mode is on (the privacy firewall)
 *   4. wake-only: it spots the wake word where a wake model exists and otherwise only notices that someone spoke;
 *      it never writes a transcript and says so
 * A cloud ear is not on this ladder: it is shown only by its own switches and is never a probe target.
 * The owner's manual ear pick (Settings, Voice, Engines (manual)) is read below (`earPickForTurn`): it asks the speech
 * worker to put one local ear first for a declared language, and never reaches past either firewall.
 * Nothing here reads a device, a store or the clock.
 */
import { STT_SIZE_MODEL } from "./model-catalog";
import type { EarEnginePicks } from "./preferences";
import {
  isUsable,
  speechSizeOf,
  unusableReason,
  voiceEngineById,
} from "./voice-engine/voice-engine-registry";
import type { EarRung } from "./voice-state";

/** Smallest to largest, the order of the speech sizes FRIDAY downloads. */
export const EAR_SIZE_ORDER = [
  "tiny",
  "base",
  "small",
  "medium",
  "large-v3-turbo",
  "large-v3",
] as const;

/** What the owner reads wherever the Windows-speech rung is shown while it is not proven to run on this device. */
export const WINDOWS_SPEECH_ONLINE_LABEL = "Windows speech (may use the online service)";

export type LadderInput = {
  /** The size the owner chose, or "auto". */
  chosenSize: string;
  /** The size Auto plans for this PC (the budget answer). */
  plannedSize: string;
  /** Sizes whose files are on disk (verified or not). */
  installedSizes: readonly string[];
  /** Sizes that failed their check twice and are not tried again until something changes. */
  failedSizes?: readonly string[];
  /** The most memory this PC gives speech (GB) and what each size needs; absent = every size is allowed. */
  fits?: (size: string) => boolean;
  /** Windows speech was seen ready (a language pack is installed) and whether it was proven to run on this device. */
  windowsSpeech: { available: boolean; onDevice: boolean | null };
  /** The turn or the session is SENSITIVE: nothing leaves this PC. */
  sensitive?: boolean;
  /** Privacy mode, or Local mode: no online-backed recogniser. */
  privacyMode?: boolean;
  /** A native wake model is ready (otherwise wake-only can only notice speech). */
  wakeReady: boolean;
};

export type LadderState = "ready" | "degraded" | "blocked" | "unusable";

export type LadderRung = {
  rung: EarRung;
  state: LadderState;
  /** The size to open, for the local rungs. */
  size?: string;
  /** The words for this rung (what it is, and what it cannot do). */
  label: string;
  /** Why it is blocked or unusable; empty otherwise. */
  reason: string;
  /** True when the rung may send audio off this PC (it is online-backed). */
  onlineBacked: boolean;
};

const rank = (size: string): number => {
  const at = (EAR_SIZE_ORDER as readonly string[]).indexOf(size);
  return at < 0 ? EAR_SIZE_ORDER.length : at;
};

/** The size the local ear should open: the chosen size when it is there, else the planned one. */
export function wantedSize(input: Pick<LadderInput, "chosenSize" | "plannedSize">): string {
  const chosen = String(input.chosenSize || "auto").toLowerCase();
  return chosen && chosen !== "auto" ? chosen : String(input.plannedSize || "base").toLowerCase();
}

/**
 * The installed size nearest the wanted one: a smaller size that fits first (it loads and answers faster), then a
 * larger one that still fits. Sizes that failed their check are skipped. Null when none is usable.
 */
export function nearestInstalled(input: LadderInput): string | null {
  const wanted = wantedSize(input);
  const failed = new Set((input.failedSizes ?? []).map((size) => size.toLowerCase()));
  const usable = input.installedSizes
    .map((size) => size.toLowerCase())
    .filter(
      (size) => size !== wanted && !failed.has(size) && (input.fits ? input.fits(size) : true),
    );
  const smaller = usable
    .filter((size) => rank(size) < rank(wanted))
    .sort((a, b) => rank(b) - rank(a));
  if (smaller[0]) return smaller[0];
  const larger = usable
    .filter((size) => rank(size) > rank(wanted))
    .sort((a, b) => rank(a) - rank(b));
  return larger[0] ?? null;
}

/** What wake-only can and cannot do, said plainly so the screen never promises a transcript. */
export function wakeOnlyCapability(wakeReady: boolean): {
  canSpotWake: boolean;
  canTranscribe: false;
  line: string;
} {
  return wakeReady
    ? {
        canSpotWake: true,
        canTranscribe: false,
        line: "Wake word only: I can hear my name, but I can't understand what you say until the speech model is ready.",
      }
    : {
        canSpotWake: false,
        canTranscribe: false,
        line: "I can tell that someone spoke, but I can't understand it until the speech model is ready.",
      };
}

/** Every rung with its state, best first. The first rung that is ready or degraded is the one in use. */
export function earLadder(input: LadderInput): LadderRung[] {
  const wanted = wantedSize(input);
  const installed = new Set(input.installedSizes.map((size) => size.toLowerCase()));
  const failed = new Set((input.failedSizes ?? []).map((size) => size.toLowerCase()));
  const rungs: LadderRung[] = [];

  const localOk = installed.has(wanted) && !failed.has(wanted);
  rungs.push({
    rung: "local",
    state: localOk ? "ready" : "unusable",
    size: wanted,
    label: `FRIDAY's own ear (${wanted})`,
    reason: localOk
      ? ""
      : failed.has(wanted)
        ? `The ${wanted} speech model failed its check.`
        : `The ${wanted} speech model is not on this PC.`,
    onlineBacked: false,
  });

  const other = nearestInstalled(input);
  rungs.push({
    rung: "other-local",
    state: other ? "degraded" : "unusable",
    ...(other ? { size: other } : {}),
    label: other
      ? `FRIDAY's own ear, ${other} size (already on this PC)`
      : "No other speech model on this PC",
    reason: other ? "" : "No other installed speech size fits this PC.",
    onlineBacked: false,
  });

  const win = input.windowsSpeech;
  const proven = win.onDevice === true;
  let windowsState: LadderState = "degraded";
  let windowsReason = "";
  if (!win.available) {
    windowsState = "unusable";
    windowsReason = "Windows speech has no installed language pack here.";
  } else if (input.sensitive) {
    windowsState = "blocked";
    windowsReason = "A sensitive turn never goes to an online-backed recogniser.";
  } else if (input.privacyMode && !proven) {
    windowsState = "blocked";
    windowsReason = "Privacy mode is on and Windows speech is not proven to run on this device.";
  }
  rungs.push({
    rung: "windows-speech",
    state: windowsState,
    label: proven ? "Windows speech (on this device)" : WINDOWS_SPEECH_ONLINE_LABEL,
    reason: windowsReason,
    onlineBacked: !proven,
  });

  rungs.push({
    rung: "wake-only",
    state: "degraded",
    label: wakeOnlyCapability(input.wakeReady).line,
    reason: "",
    onlineBacked: false,
  });
  return rungs;
}

/** The rung in use: the first that is ready or degraded. Wake-only is always there, so this never fails. */
export function pickEarRung(input: LadderInput): LadderRung {
  const rungs = earLadder(input);
  return (
    rungs.find((row) => row.state === "ready" || row.state === "degraded") ??
    (rungs[rungs.length - 1] as LadderRung)
  );
}

/** The speech sizes whose model is on this PC, from the model store's `installed` map. Smallest first. */
export function installedEarSizes(
  installed: Readonly<Record<string, string | null | undefined>> | null | undefined,
): string[] {
  if (!installed) return [];
  const out: string[] = [];
  for (const size of EAR_SIZE_ORDER) {
    const id = (STT_SIZE_MODEL as Record<string, string | undefined>)[size];
    if (id && installed[id]) out.push(size);
  }
  return out;
}

/* ----------------------------------------------------------------- the owner's manual ear pick */

export type EarPickLang = "hi" | "en" | "hinglish";

/**
 * The language of a turn as the manual picks know it, read the way the speech worker reads its listen mode
 * (`kernel/hindi_ear.py listen_mode`): Hindi, English, or Roman Hinglish (`hi-Latn`). Auto and every other language
 * have no pick, so Auto listening keeps its own order.
 */
export function earPickLang(preference: string | null | undefined): EarPickLang | null {
  const raw = String(preference || "")
    .trim()
    .toLowerCase()
    .replace(/_/g, "-");
  if (!raw) return null;
  if (raw === "hi-latn" || raw.startsWith("hi-latn-") || raw === "hinglish-roman")
    return "hinglish";
  if (raw === "hi" || raw.startsWith("hi-")) return "hi";
  if (raw === "en" || raw.startsWith("en-")) return "en";
  return null;
}

export type EarPickTurn = {
  lang: EarPickLang | null;
  /** The ear id sent to the speech worker; "" when the turn is on Auto or the pick cannot be asked for. */
  asked: string;
  /** The speech size a picked Whisper row stands for ("" for any other ear). */
  size: string;
  /** The registry label of the picked ear ("" without a pick). */
  label: string;
  /** Why the usual order is used for this turn ("" when the pick is asked for or there is none). */
  note: string;
};

const NO_PICK: EarPickTurn = { lang: null, asked: "", size: "", label: "", note: "" };

const firstSentence = (text: string): string => {
  const line = String(text || "")
    .replace(/\s+/g, " ")
    .trim();
  return (line.split(/(?<=[.;:])\s/)[0] ?? line).slice(0, 140);
};

/**
 * What one turn asks of the speech worker for the owner's manual ear. Only a local ear that exists in this build, speaks
 * the turn's language and is usable is asked for: an online ear is never asked for here (it is switched on under Cloud
 * voice, behind both firewalls, and a sensitive turn or Local mode never reaches it), an unknown or unusable one
 * leaves the usual order with a reason. The worker then says whether the picked ear could really listen.
 */
export function earPickForTurn(input: {
  speechPref?: string | null | undefined;
  picks?: EarEnginePicks | null | undefined;
  privacyMode?: boolean | undefined;
  localMode?: boolean | undefined;
}): EarPickTurn {
  const lang = earPickLang(input.speechPref);
  if (!lang) return NO_PICK;
  const pick = String(input.picks?.[lang] || "").trim();
  if (!pick || pick === "auto") return { ...NO_PICK, lang };
  const engine = voiceEngineById.get(pick);
  if (!engine || engine.role !== "stt")
    return {
      ...NO_PICK,
      lang,
      note: `The ear you picked (${pick}) is not in this build, so the usual order listens.`,
    };
  const label = engine.label;
  const refuse = (why: string): EarPickTurn => ({
    ...NO_PICK,
    lang,
    label,
    note: `${label}: ${why} The usual order listens.`,
  });
  if (engine.runtime === "cloud") {
    return refuse(
      input.privacyMode || input.localMode
        ? "Privacy mode and Local mode keep listening on this PC."
        : "An online ear is switched on under Cloud voice, never by a manual pick.",
    );
  }
  if (engine.languages[lang] === "no") return refuse("It does not speak this language.");
  if (engine.pickLangs && !engine.pickLangs.includes(lang))
    return refuse("The speech worker reads it for another language only.");
  if (!isUsable(engine)) {
    const why = firstSentence(unusableReason(engine)) || "It is not built into FRIDAY yet";
    return refuse(/[.;:]$/.test(why) ? why : `${why}.`);
  }
  return { lang, asked: pick, size: speechSizeOf(engine), label, note: "" };
}

/**
 * The one diagnostics line about the pick for a finished turn: the worker's account when it sent one, else the reason
 * the pick was not asked for; "" when the turn is on Auto (nothing to say).
 */
export function earPickLine(
  turn: EarPickTurn,
  reply?: { earPick?: { honoured?: boolean; heardBy?: string; note?: string } | null } | null,
): string {
  const account = reply?.earPick;
  if (account && turn.asked) {
    if (account.honoured) return `ear pick: ${turn.label} heard this turn`;
    const heard = account.heardBy ? `${account.heardBy} heard it` : "the usual order heard it";
    return `ear pick: ${turn.label} could not listen (${account.note || "no reason given"}); ${heard} instead`;
  }
  return turn.note ? `ear pick: ${turn.note}` : "";
}
