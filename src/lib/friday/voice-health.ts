/**
 * FRIDAY · voice health for the self-check and for chat.
 *
 * Auto mode registers a provider of its live state (microphone, speech model,
 * heard and dropped counts, the last turn trace). The self-check and a chat
 * question about her own voice read that state, so the answer comes from the
 * running pipeline and not from a model's guess. Pure helpers, no I/O.
 */

import type { SelfProblem } from "./brain/self-diagnosis";
import { earLine, type EarLang } from "./ear-lines";
import { isEarIdleReason, isEarLoadingReason } from "./voice-heal";
import { earCanHear, earIsComing, type EarView } from "./voice-state";

/** Live facts from the Auto voice session. Registered by assistant-mode. */
export type VoiceHealth = {
  mode: string;
  listening: boolean;
  paused: boolean;
  micReady: boolean;
  micDetail: string;
  sttReady: boolean;
  sttModel: string;
  sttError: string;
  heard: number;
  dropped: Record<string, number>;
  droppedTotal: number;
  ttsEngine: string;
  ttsError: string;
  /** "heard ✓ … → routed –" from the turn trace. */
  turnLine: string;
  stoppedAt: { stage: string; reason: string } | null;
  /** Which wake detector is really listening, and whether the wake word is required. */
  wakeEngine?: string;
  /** What the voice state machine says now ("LISTENING", "SPEAKING", …). */
  voiceState?: string;
  /** A speech model or the speech engine being fetched, as the bar shows it ("" when nothing is). */
  download?: string;
  /** Times she pulled herself out of a stuck state this session, and the last one. */
  interventions?: number;
  lastIntervention?: string;
  /** Her own last check of her voice: when, and what was wrong (empty when all was fine). */
  lastCheck?: { at: number; ok: boolean; faults: string[] } | null;
  /** The ear as one typed fact (see `voice-state.ts`). Unset: the older sttReady reading applies. */
  ear?: EarView;
};

/** Auto mode registers how to repair the voice; a spoken "fix your voice" runs it. */
let voiceRepair: (() => Promise<string>) | null = null;

export function registerVoiceRepair(repair: () => Promise<string>): () => void {
  voiceRepair = repair;
  return () => {
    if (voiceRepair === repair) voiceRepair = null;
  };
}

/** Run the voice check-and-mend and say what happened. Without a live session, say that instead. */
export async function repairVoice(): Promise<string> {
  if (!voiceRepair) {
    return "My voice repair runs in the installed app, in Auto mode. Switch to Auto and ask again.";
  }
  try {
    return await voiceRepair();
  } catch (error) {
    return `The voice check itself failed: ${String((error as Error)?.message || error).slice(0, 160)}`;
  }
}

let voiceHealthProvider: (() => VoiceHealth | null) | null = null;

/** Auto mode registers its live state here. Returns the unregister call. */
export function registerVoiceHealth(provider: () => VoiceHealth | null): () => void {
  voiceHealthProvider = provider;
  return () => {
    if (voiceHealthProvider === provider) voiceHealthProvider = null;
  };
}

export function currentVoiceHealth(): VoiceHealth | null {
  try {
    return voiceHealthProvider ? voiceHealthProvider() : null;
  } catch {
    return null;
  }
}

const EMPTY_FIX =
  "Whisper returned nothing for those clips. Run mic test; if it hears you, press fix voice in Voice diagnostics to reload the speech model.";

const DROP_FIX: Record<string, string> = {
  "no-speech":
    "The microphone sent audio with no speech in it. Run mic test in Voice diagnostics, raise the input level in Windows Sound settings, and speak closer to the mic.",
  empty: EMPTY_FIX,
  "too-short": "Clips were shorter than a word. Speak a full sentence after the wake word.",
  "denoise-skipped":
    "Noise removal was taking the voice out, so I used the original audio. Run mic test if this keeps happening.",
  "low-confidence":
    "Whisper was unsure of those clips. A larger Speech model size in Voice settings hears Hindi and Hinglish better.",
};

/** Problems and facts from the voice session. Pure, so it is testable. */
export function problemsFromVoiceHealth(health: VoiceHealth | null): {
  problems: SelfProblem[];
  facts: string[];
} {
  if (!health) return { problems: [], facts: [] };
  const problems: SelfProblem[] = [];
  const facts: string[] = [
    `Voice: ${health.mode} mode${health.listening ? ", listening" : ""}${health.paused ? ", paused" : ""}; speech model ${health.sttModel || "unknown"}; heard ${health.heard}, dropped ${health.droppedTotal}; spoken with ${health.ttsEngine || "no engine yet"}.`,
  ];
  if (health.mode !== "auto") {
    problems.push({
      id: "voice:not-auto",
      severity: "info",
      area: "voice",
      title: "Voice is off",
      detail: "Only Auto mode opens the microphone and speaks. Chat and Manual stay quiet.",
      fix: "Switch to Auto mode.",
    });
  }
  if (health.paused) {
    problems.push({
      id: "voice:paused",
      severity: "warning",
      area: "voice",
      title: "Listening is paused",
      detail: "The tray pause or Pause listening is on.",
      fix: "Press Pause listening again, or Resume from the tray.",
    });
  }
  if (!health.micReady) {
    problems.push({
      id: "voice:mic",
      severity: "critical",
      area: "voice",
      title: "No usable microphone",
      detail: health.micDetail || "The microphone did not open.",
      fix: "Check Windows Settings → Privacy → Microphone, then press reset microphone.",
    });
  }
  if (!health.sttReady && health.ear && earIsComing(health.ear.state)) {
    // The speech model is on its way: that is progress and not a problem, so nothing critical is raised for it.
    problems.push({
      id: "voice:ear-preparing",
      severity: "info",
      area: "voice",
      title: "My ears are getting ready",
      detail: health.ear.reason || "The speech model is being prepared.",
      fix: "Nothing to do: listening starts by itself when it is ready.",
    });
  } else if (!health.sttReady) {
    problems.push({
      id: "voice:stt",
      severity: "critical",
      area: "voice",
      title: "Speech recognition is not ready",
      detail: health.sttError || "The speech model has not loaded.",
      fix: "Open Voice diagnostics and press fix voice.",
    });
  }
  if (health.droppedTotal >= 5 && health.droppedTotal > health.heard * 3) {
    const top = Object.entries(health.dropped).sort((a, b) => b[1] - a[1])[0];
    const code = top && top[1] > 0 ? top[0] : "empty";
    problems.push({
      id: "voice:drops",
      severity: "warning",
      area: "voice",
      title: "Most of what I heard was dropped",
      detail: `heard ${health.heard}, dropped ${health.droppedTotal}, mostly ${code}`,
      fix: DROP_FIX[code] ?? EMPTY_FIX,
    });
  }
  if (health.ttsError) {
    problems.push({
      id: "voice:tts",
      severity: "warning",
      area: "voice",
      title: "Speaking failed",
      detail: health.ttsError,
      fix: "Run speak test in Voice diagnostics; install a voice in Install Manager if none speaks.",
    });
  }
  facts.push(
    `Hearing with ${health.sttModel || "no speech model yet"}; wake ${health.wakeEngine || "unknown"}; state ${health.voiceState || "unknown"}.`,
  );
  if (health.download) facts.push(`Fetching now: ${health.download}.`);
  if (health.interventions) {
    facts.push(
      `I pulled myself out of a stuck state ${health.interventions} time${health.interventions === 1 ? "" : "s"} this session (last: ${health.lastIntervention || "unknown"}).`,
    );
  }
  if (health.lastCheck) {
    facts.push(
      health.lastCheck.ok
        ? "My last check of my own voice found nothing wrong."
        : `My last check of my own voice found: ${health.lastCheck.faults.join(", ") || "a fault"}.`,
    );
  }
  if (health.stoppedAt) {
    facts.push(
      `Last spoken turn stopped at ${health.stoppedAt.stage}: ${health.stoppedAt.reason}.`,
    );
  }
  return { problems, facts };
}

/** How FRIDAY answers "why can't you talk in voice?" — from live state only. */
export function describeVoiceHealth(health: VoiceHealth | null): string {
  if (!health) {
    return "My voice session has not started on this screen yet. Switch to Auto mode, say something, then ask me again and I'll read the live pipeline.";
  }
  const { problems, facts } = problemsFromVoiceHealth(health);
  const lines: string[] = [];
  if (!problems.length) {
    lines.push("My voice pipeline looks healthy right now.");
  } else {
    lines.push("Here's what I see in my voice pipeline:");
    for (const problem of problems) {
      lines.push(`• [${problem.severity}] ${problem.title} — ${problem.detail}`);
      if (problem.fix) lines.push(`  Fix: ${problem.fix}`);
    }
  }
  lines.push("", ...facts);
  if (health.turnLine && health.turnLine !== "no turn yet") {
    lines.push(`Last turn: ${health.turnLine}`);
  }
  return lines.join("\n");
}

/* ------------------------------------------------- one status for every surface */

export type ListeningKey =
  | "off"
  | "stopped"
  | "paused"
  | "muted"
  | "mic-unavailable"
  | "ear-preparing"
  | "ear-downloading"
  | "ear-verifying"
  | "ear-unavailable"
  | "ear-degraded"
  | "listening";

export type ListeningInput = {
  /** A voice session is on: Auto, with the session started. Anything else says nothing about listening. */
  active: boolean;
  paused: boolean;
  muted: boolean;
  /** Stop everything (the kill switch) is on. */
  stopped?: boolean;
  micAvailable: boolean;
  ear: EarView;
  /** The raw reason the speech engine gave; shortened into the Intent line only. */
  sttReason?: string;
  language?: EarLang;
};

export type ListeningChip = {
  key: "paused" | "muted" | "preparing" | "stopped";
  label: string;
  tone: "idle" | "stopped";
};

export type ListeningStatus = {
  key: ListeningKey;
  /** The centre card's ACTION line while Auto cannot listen (or "Listening"). */
  action: string;
  /** The Intent line: the same facts in the same order, in lower case. */
  intent: string;
  /** The line the Auto bar shows (percent included while a model is fetched). */
  bar: string;
  /** The phase chip when this status overrides it; null leaves the chip as the voice state gives it. */
  chip: ListeningChip | null;
  /** The tray tooltip. */
  tray: string;
  /** The transcript's empty line for this state; null when the usual "Nothing heard yet" line applies. */
  empty: string | null;
  /** FRIDAY can turn speech into words right now (the local ear or a labelled fallback). */
  hearing: boolean;
  /** The ear is on its way: no error, no Fix chip, nothing critical. */
  coming: boolean;
  /** A Fix control belongs with this state (a real fault that her own retry will not mend). */
  fix: boolean;
  /** The heal budget is spent and the owner has to act (no automatic try is scheduled). */
  needsYou: boolean;
  /** What the polite live region announces. It is empty for a percent that is not a 25/50/75/100 step. */
  announce: string;
};

/** The 25, 50, 75 and 100 per cent steps a screen reader hears; every other percent is silent. */
export function announceStep(percent: number | null | undefined): 0 | 25 | 50 | 75 | 100 {
  if (typeof percent !== "number" || !Number.isFinite(percent)) return 0;
  if (percent >= 100) return 100;
  if (percent >= 75) return 75;
  if (percent >= 50) return 50;
  if (percent >= 25) return 25;
  return 0;
}

/** Why the ear cannot hear, as the one plain sentence its cause names (the Needs-you wording). */
export function earProblemLine(ear: EarView, lang: EarLang = "en"): string {
  switch (ear.cause) {
    case "ear-pin-mismatch":
      return earLine("pin-mismatch", lang);
    case "ear-checksum":
      return earLine("checksum", lang);
    case "ear-engine-incompatible":
      return earLine("engine-fix", lang);
    case "ear-worker-crash":
      return earLine("crash-hold", lang, { n: ear.nextTryS ?? 30 });
    case "ear-offline":
      return earLine("offline", lang);
    case "ear-blocked":
      return earLine("blocked", lang);
    default:
      return earLine("missing-needs", lang);
  }
}

/** The Intent card's ear line: never the worker's raw words; an idle worker is warming up. */
export function earIntentLine(sttReason?: string | null): string {
  return isEarIdleReason(sttReason)
    ? "speech recognition warming up"
    : "speech recognition not ready";
}

/**
 * The ONE answer to "is she listening, and if not, why". The centre card's ACTION line, the Intent line, the Auto bar,
 * the phase chip, the transcript's empty line and the tray tooltip all read this, so no surface can say "Microphone
 * unavailable" while only the ear is missing, or "Listening" while muted. Order of cause: Stop everything, pause, mute,
 * the microphone, then the ear. Pure: the same input gives the same words.
 */
export function listeningStatus(input: ListeningInput): ListeningStatus {
  const lang = input.language ?? "en";
  const ear = input.ear;
  const base: ListeningStatus = {
    key: "off",
    action: "",
    intent: "awaiting input",
    bar: "",
    chip: null,
    tray: "FRIDAY — running in background · manual mode",
    empty: null,
    hearing: false,
    coming: false,
    fix: false,
    needsYou: false,
    announce: "",
  };
  if (!input.active) return base;
  if (input.stopped) {
    const line = earLine("stopped", lang);
    return {
      ...base,
      key: "stopped",
      action: line,
      intent: "stopped (kill switch)",
      bar: line,
      chip: { key: "stopped", label: "Stopped", tone: "stopped" },
      tray: "FRIDAY — stopped (Stop everything is on)",
      empty: earLine("stopped-resume", lang),
    };
  }
  if (input.paused) {
    const line = earLine("mic-paused", lang);
    return {
      ...base,
      key: "paused",
      action: line,
      intent: "microphone paused",
      bar: line,
      chip: { key: "paused", label: "Paused", tone: "stopped" },
      tray: "FRIDAY — running in background · microphone paused",
      empty: earLine("paused-resume", lang),
    };
  }
  if (input.muted) {
    const line = earLine("muted", lang);
    return {
      ...base,
      key: "muted",
      action: line,
      intent: "microphone muted",
      bar: line,
      chip: { key: "muted", label: "Muted", tone: "stopped" },
      tray: "FRIDAY — voice muted",
      empty: earLine("muted-unmute", lang),
    };
  }
  if (!input.micAvailable) {
    const line = earLine("mic-unavailable", lang);
    return {
      ...base,
      key: "mic-unavailable",
      action: line,
      intent: "microphone unavailable",
      bar: line,
      tray: "FRIDAY — microphone unavailable",
      fix: true,
    };
  }
  if (earIsComing(ear.state)) {
    const verifying = ear.state === "verifying";
    const percent = ear.state === "downloading" ? ear.percent : null;
    const bar = verifying
      ? earLine("checking-model", lang)
      : percent !== null
        ? earLine("getting-ready-pct", lang, { pct: percent })
        : earLine("getting-ready", lang);
    const step = announceStep(percent);
    return {
      ...base,
      key: verifying
        ? "ear-verifying"
        : ear.state === "downloading"
          ? "ear-downloading"
          : "ear-preparing",
      action: earLine("getting-ready", lang),
      intent: "getting the speech model ready",
      bar,
      chip: { key: "preparing", label: "Getting ready", tone: "idle" },
      tray: `FRIDAY — ${earLine("getting-ready", "en").toLowerCase()}${percent !== null ? `, ${percent}%` : ""}`,
      empty: bar,
      coming: true,
      announce: ear.state === "downloading" ? (step ? bar : "") : bar,
    };
  }
  if (ear.state === "unavailable") {
    const automatic = ear.nextTryS !== null || ear.cause === "ear-offline";
    // An idle worker with no fault named is warming up only while a load is really in flight. A worker that is not
    // started yet or unloaded while idle is resting: the microphone listens and the ear loads on the next utterance,
    // so no "getting ready" spinner stays on screen while nothing is loading (seen after a voice repair).
    if (
      isEarIdleReason(input.sttReason) &&
      !isEarLoadingReason(input.sttReason) &&
      (ear.cause === "ear-missing" || ear.cause === "none")
    ) {
      return {
        ...base,
        key: "listening",
        action: earLine("listening", lang),
        intent: "wake word armed",
        bar: earLine("listening", lang),
        tray: "FRIDAY — listening for the wake word",
        hearing: false,
      };
    }
    if (isEarIdleReason(input.sttReason) && (ear.cause === "ear-missing" || ear.cause === "none")) {
      const bar = earLine("getting-ready", lang);
      return {
        ...base,
        key: "ear-preparing",
        action: bar,
        intent: earIntentLine(input.sttReason),
        bar,
        chip: { key: "preparing", label: "Getting ready", tone: "idle" },
        tray: "FRIDAY — speech recognition warming up",
        empty: bar,
        coming: true,
        announce: bar,
      };
    }
    const line = earProblemLine(ear, lang);
    return {
      ...base,
      key: "ear-unavailable",
      action: earLine("not-ready", lang),
      intent: earIntentLine(""),
      bar: line,
      tray: "FRIDAY — speech recognition not ready",
      empty: line,
      fix: !automatic,
      needsYou: ear.nextTryS === null && ear.cause !== "ear-offline",
      announce: line,
    };
  }
  if (ear.state === "degraded") {
    const line =
      ear.rung === "windows-speech"
        ? earLine("degraded-windows", lang)
        : earLine("degraded-local", lang);
    const kept = ear.cause === "ear-pin-mismatch" ? earLine("pin-kept", lang) : line;
    return {
      ...base,
      key: "ear-degraded",
      action: earLine("listening", lang),
      intent: "wake word armed",
      bar: kept,
      tray: "FRIDAY — listening (reduced: a fallback ear is in use)",
      hearing: true,
      announce: kept,
    };
  }
  return {
    ...base,
    key: "listening",
    action: earLine("listening", lang),
    intent: "wake word armed",
    bar: earLine("listening", lang),
    tray: "FRIDAY — listening for the wake word",
    hearing: earCanHear(ear.state),
  };
}
