/**
 * FRIDAY · the listening front end, planned for this PC (pure).
 *
 * FRIDAY reads what she can about the machine (a capability probe, `audio-plan-live.ts`) and chooses, with a reason
 * for each, how her own voice is kept out of the microphone (echo), whether and how the sound is cleaned (noise),
 * and how turns are told apart and closed (turn-taking, ear size). Nothing is pinned and no model or size is named
 * by version: the plan is a function of what the probe saw, and it is computed again whenever the facts change.
 *
 *   PC class      weak (a low-class or 4-thread CPU, or under 8 GB), standard, strong (a high-class CPU or a GPU, 8 or
 *                 more threads, 16 GB; both memory lines are nominal sizes times the `ramSlack` of
 *                 config/setup-thresholds.json, the rule the speech plan uses, so a 15.8 GB PC is a 16 GB PC and a 7.8 GB
 *                 laptop is an 8 GB one), unknown (nothing could be read: plan as standard, keep heavy options off).
 *   Route         headset, bluetooth-call (a headset in its 16 kHz call profile), speakers, unknown.
 *   Echo          browser (the browser's own cancellation), own (her playback is subtracted from the microphone),
 *                 pc (the browser's whole-PC mode, `echoCancellation: "all"`, as the reference), both, off. Own is chosen on speakers on a PC that can spare
 *                 it and has raw-sample playback; a headset needs none.
 *   Posture       the fallback policy. With no trusted cancellation the gate while she speaks is stricter (a close,
 *                 loud voice only), the owner is told what to do, and the non-voice interrupts (Stop, the tray,
 *                 push-to-talk) are named. She never takes her own voice for the owner's.
 *   Noise         the browser's filter; a FRIDAY clean-up copy only in a loud room, from what is installed and fits;
 *                 nothing stacked on a microphone a third-party suppressor already cleans.
 *   Turn          the speech detector and the turn model (the turn model is not run on a weak PC), the end-of-speech
 *                 wait and the ear size, moved by the measured-latency loop (`latency-tuner.ts`) unless pinned.
 *
 * An owner pick (a stored legacy key or a pin, `audio-pins.ts`) always wins and is labelled so; a pick that cannot
 * work here stays chosen with a note saying what is done instead. The choices are recorded with their reasons.
 * Tested on facts only; a real room, a real device list and a real CPU are not measured here.
 */
import thresholds from "../../../../config/setup-thresholds.json";
import tuning from "../../../../config/voice-audio-tuning.json";
import { bluetoothHandsFree } from "../mic-faults";
import {
  CLEANUP_ENGINES,
  type CleanupEngine,
  type EchoPick,
  type NoisePick,
  type TuningPin,
} from "./audio-pins";
import { EAGERNESS_ORDER, steppedEagerness, steppedSize, type AudioTuning } from "./latency-tuner";

/* ------------------------------------------------------------------ facts */

export type HardwareView = {
  cpuClass: "low" | "mid" | "high" | null;
  threads: number | null;
  ramGb: number | null;
  gpu: boolean | null;
};

export type AudioFacts = {
  /** False until the capability probe has answered once. Until then every Auto choice is what FRIDAY did before the plan. */
  probed: boolean;
  /** Null when no hardware reading was available. */
  hardware: HardwareView | null;
  /** The labels of the microphone and the speaker in use ("" when the browser gave none), and the track's real rate. */
  inputLabel: string;
  outputLabel: string;
  trackRate: number | null;
  /** What the live track says about echo cancellation; null is "not reported" (never read as on). */
  trackEcho: boolean | null;
  /** The labels of every microphone that looks like a third-party suppressor (a virtual microphone). */
  thirdPartyInputs: string[];
  /** One sentence for the owner when her voice and the microphone share one Bluetooth headset (`mic-faults.ts bluetoothOutputAdvice`); "" otherwise. */
  bluetoothAdvice?: string;
  /**
   * Clean-up engines that were chosen and then measured too slow or failed to start on this PC this run, with the
   * reason; Auto does not choose them again until the PC is read again.
   */
  cleanupProblems: Partial<Record<CleanupEngine, string>>;
  /** The FRIDAY desktop app (not the browser preview). */
  desktop: boolean;
  /** Her voice plays through the raw-sample player, the only path with a tap for the echo reference. */
  pcmPlayback: boolean;
  /** Model ids on disk (the model store's map); null when it has not been read. */
  installed: Readonly<Record<string, string | null | undefined>> | null;
  /** The size Auto plans for this PC (the speech budget), and the sizes on disk that fit. */
  plannedSize: string;
  usableSizes: readonly string[];
};

export const NO_FACTS: Readonly<AudioFacts> = Object.freeze({
  probed: false,
  hardware: null,
  inputLabel: "",
  outputLabel: "",
  trackRate: null,
  trackEcho: null,
  thirdPartyInputs: [],
  cleanupProblems: {},
  desktop: false,
  pcmPlayback: true,
  installed: null,
  plannedSize: "base",
  usableSizes: [],
});

/** What the owner has picked (stored keys read as picks) and what the tuning record holds. */
export type OwnerAudio = {
  echo: EchoPick;
  noise: NoisePick;
  vad: "auto" | "silero" | "energy";
  classifier: "off" | "shadow" | "live";
  eagerness: (typeof EAGERNESS_ORDER)[number];
  /** "auto" or a size name. */
  sttSize: string;
  tuningPin: TuningPin;
  tuning: AudioTuning;
  /** Who levels the microphone (`voice.ears.agc`); recorded in the plan line while her own voice is subtracted. */
  agc?: "browser" | "own" | "off";
};

/** The live state the posture reads: whether her own reference is cancelling, and whether the canceller fell back. */
export type EchoLiveState = {
  referenceTrusted: boolean;
  fellBack: boolean;
};

/* ------------------------------------------------------------------ PC class and route */

export type PcClass = "weak" | "standard" | "strong" | "unknown";

/** Windows reports a little under the nominal memory (a 16 GB PC 15.8 GB, an 8 GB one 7.7 GB): the same `ramSlack` the speech plan draws every line with. */
const nominalRamGb = (gb: number): number => gb * thresholds.ramSlack;

export function classifyPc(hardware: HardwareView | null): { pcClass: PcClass; reason: string } {
  if (
    !hardware ||
    (hardware.cpuClass === null && hardware.threads === null && hardware.ramGb === null)
  ) {
    return {
      pcClass: "unknown",
      reason:
        "This PC could not be read, so it is planned as a standard PC and heavy options stay off.",
    };
  }
  const { cpuClass, threads, ramGb, gpu } = hardware;
  const weak: string[] = [];
  if (cpuClass === "low") weak.push("a low-class processor");
  if (threads !== null && threads <= 4) weak.push(`${threads} processor threads`);
  if (ramGb !== null && ramGb < nominalRamGb(8))
    weak.push(`${Math.round(ramGb * 10) / 10} GB of memory`);
  if (weak.length)
    return {
      pcClass: "weak",
      reason: `A light PC (${weak.join(", ")}): the cheapest options are used.`,
    };
  const strong =
    (cpuClass === "high" || gpu === true) &&
    (threads === null || threads >= 8) &&
    (ramGb === null || ramGb >= nominalRamGb(16));
  if (strong)
    return {
      pcClass: "strong",
      reason:
        "A strong PC (a high-class processor or a GPU, with room to spare): the fuller options are allowed.",
    };
  return { pcClass: "standard", reason: "A standard PC: the balanced options are used." };
}

export type AudioRoute = "headset" | "bluetooth-call" | "speakers" | "unknown";

const HEADPHONE = /headphone|earphone|earbud|ear ?bud|airpods|\bbuds\b|in-ear|headset/i;
const SPEAKER = /speaker|monitor|display|tv|hdmi|soundbar|line out|laptop/i;

export function classifyRoute(input: {
  inputLabel: string;
  outputLabel: string;
  trackRate: number | null;
}): { route: AudioRoute; reason: string } {
  const mic = String(input.inputLabel || "");
  const out = String(input.outputLabel || "");
  if (bluetoothHandsFree(mic, input.trackRate))
    return {
      route: "bluetooth-call",
      reason: "The microphone is a Bluetooth headset in its call profile (16 kHz or less).",
    };
  if (HEADPHONE.test(out))
    return { route: "headset", reason: `Her voice plays through headphones (${out}).` };
  if (SPEAKER.test(out) && !HEADPHONE.test(out))
    return { route: "speakers", reason: `Her voice plays through speakers (${out}).` };
  if (HEADPHONE.test(mic) && !out)
    return {
      route: "headset",
      reason: `The microphone is a headset (${mic}) and the speaker follows it.`,
    };
  if (!mic && !out)
    return {
      route: "unknown",
      reason: "The device names are not available yet, so the route is not known.",
    };
  return {
    route: "speakers",
    reason: out
      ? `The speaker (${out}) does not look like headphones, so her voice can reach the microphone.`
      : "The speaker is the system default, so her voice can reach the microphone.",
  };
}

const THIRD_PARTY =
  /nvidia broadcast|krisp|rtx voice|voicemeeter|noise ?(cancel|suppress|remov|gate)|ai noise|studio ?voice|sonar|voicemod|elgato wave|clear ?voice|wave link|razer ai/i;

/** The microphones in a list whose names say a third-party suppressor already works on them. */
export function thirdPartySuppressors(labels: readonly string[]): string[] {
  return labels.filter((label) => THIRD_PARTY.test(label));
}

export const isThirdPartyMic = (label: string): boolean => THIRD_PARTY.test(String(label || ""));

/* ------------------------------------------------------------------ decisions */

export type Source = "owner" | "auto";

export type Decision<T> = {
  value: T;
  source: Source;
  /** Why FRIDAY (or the owner's pick) ended on this. */
  reason: string;
  /** What is done instead when a pick cannot work here; empty when nothing needs saying. */
  note: string;
};

export type EchoChoice = "off" | "browser" | "own" | "pc" | "both";
export type NoiseChoice = "off" | "browser" | CleanupEngine;

const owner = <T>(value: T, reason: string, note = ""): Decision<T> => ({
  value,
  source: "owner",
  reason,
  note,
});
const auto = <T>(value: T, reason: string, note = ""): Decision<T> => ({
  value,
  source: "auto",
  reason,
  note,
});

const MODEL_OF: Record<CleanupEngine, string> = {
  gtcrn: "denoise-gtcrn",
  dpdfnet2: "denoise-dpdfnet",
};

export const CLEANUP_LABEL: Record<CleanupEngine, string> = {
  gtcrn: "FRIDAY Denoise Lite",
  dpdfnet2: "FRIDAY Denoise",
};

/** Is the clean-up engine usable here: its model on disk and the desktop app. */
export function cleanupAvailable(
  engine: CleanupEngine,
  facts: Pick<AudioFacts, "desktop" | "installed">,
): boolean | null {
  if (!facts.desktop) return false;
  if (!facts.installed) return null;
  return Boolean(facts.installed[MODEL_OF[engine]]);
}

const echoAvailable = (
  choice: EchoChoice,
  facts: Pick<AudioFacts, "desktop" | "pcmPlayback">,
): string => {
  if ((choice === "own" || choice === "both") && !facts.pcmPlayback)
    return "Her voice is not playing through the raw-sample player, which has the tap the subtractor needs.";
  if ((choice === "pc" || choice === "both") && !facts.desktop)
    return "The PC's own playback reference is the browser's whole-PC echo mode (asked on the microphone), which needs the FRIDAY desktop app.";
  return "";
};

export function planEcho(
  facts: AudioFacts,
  route: AudioRoute,
  pcClass: PcClass,
  pick: EchoPick,
): Decision<EchoChoice> {
  if (pick !== "auto") {
    const choice: EchoChoice = pick;
    const why = facts.probed ? echoAvailable(choice, facts) : "";
    if (why)
      return owner(choice, "You picked this.", `${why} The browser's own control is used instead.`);
    return owner(
      choice,
      choice === "off"
        ? "You switched echo control off."
        : choice === "browser"
          ? "You kept the browser's own echo control as it is."
          : "You picked this.",
    );
  }
  if (!facts.probed)
    return auto(
      "browser",
      "This PC has not been read yet, so the browser's own control is used, as before.",
    );
  if (route === "headset" || route === "bluetooth-call")
    return auto(
      "browser",
      "A headset: the microphone does not hear the speaker, so the browser's own control is enough and the subtractor stays off.",
    );
  if (!facts.pcmPlayback)
    return auto(
      "browser",
      "Her voice plays through the page, which has no tap, so only the browser's own control can help.",
    );
  if (pcClass === "weak")
    return auto(
      "browser",
      "A light PC: the subtractor is not worth the processing, so the browser's own control and a stricter gate while she speaks are used.",
    );
  return auto(
    "own",
    route === "unknown"
      ? "The route is not known, so her own voice is subtracted from the microphone as on speakers (kept in memory only, passed through unchanged until it works)."
      : "Speakers: her own voice is subtracted from the microphone using what she plays (kept in memory only, passed through unchanged until it works), on top of the browser's control.",
  );
}

/* ------------------------------------------------------------------ the fallback policy */

export type PostureLevel = "normal" | "careful" | "strict";

export type EchoPosture = {
  level: PostureLevel;
  /** Multiplies the bar a voice must clear while she speaks (1, 1.35 or 1.8). */
  guardBoost: number;
  /** Only a close, loud voice can cut in while she speaks. */
  closeTalkerOnly: boolean;
  /** One plain sentence for the owner, or "" when nothing needs saying. */
  advice: string;
  /** The ways to interrupt that never depend on hearing the microphone. */
  nonVoiceInterrupts: readonly string[];
  reason: string;
};

export const NON_VOICE_INTERRUPTS: readonly string[] = Object.freeze([
  "the Stop button",
  "the tray menu",
  "push-to-talk",
]);

export const POSTURE_BOOST: Readonly<Record<PostureLevel, number>> = Object.freeze({
  normal: 1,
  careful: 1.35,
  strict: 1.8,
});

/**
 * The policy for the gate while she speaks. A trusted canceller, or a headset, leaves it normal. A browser that does
 * not say whether it cancels echo makes it careful. No cancellation at all (echo off, or the browser says it is off, with
 * no trusted subtractor) makes it strict with advice. It only ever raises the bar for a voice to cut in: a
 * higher bar never lets her own voice be taken for the owner, and the non-voice interrupts always work.
 */
export function echoPosture(input: {
  route: AudioRoute;
  choice: EchoChoice;
  trackEcho: boolean | null;
  live: EchoLiveState;
  /** False until the probe answered: the gate stays as it was. */
  probed?: boolean;
}): EchoPosture {
  const { route, choice, trackEcho, live } = input;
  const probed = input.probed !== false;
  const make = (level: PostureLevel, advice: string, reason: string): EchoPosture => ({
    level,
    guardBoost: POSTURE_BOOST[level],
    closeTalkerOnly: level === "strict",
    advice,
    nonVoiceInterrupts: NON_VOICE_INTERRUPTS,
    reason,
  });
  if (!probed)
    return make("normal", "", "This PC has not been read yet, so the gate is as it was.");
  if (route === "headset" || route === "bluetooth-call")
    return make("normal", "", "A headset: her voice does not reach the microphone.");
  const subtractor =
    (choice === "own" || choice === "both" || choice === "pc") &&
    live.referenceTrusted &&
    !live.fellBack;
  if (subtractor)
    return make("normal", "", "Her own voice is being subtracted from the microphone.");
  const browserCancels = choice !== "off" && trackEcho === true;
  if (browserCancels)
    return make("normal", "", "The browser reports echo cancellation on this microphone.");
  if (choice !== "off" && trackEcho === null)
    return make(
      "careful",
      "",
      "The browser did not say whether it cancels echo, so the bar to cut in while she speaks is a little higher.",
    );
  return make(
    "strict",
    "No echo cancellation is working on this microphone. A headset keeps her from hearing herself; until then only a close, loud voice cuts in while she speaks, and the Stop button, the tray or push-to-talk always work.",
    choice === "off"
      ? "Echo control is off, so only a close, loud voice cuts in while she speaks."
      : live.fellBack
        ? "The subtractor stopped itself and the browser reports no echo cancellation, so only a close, loud voice cuts in while she speaks."
        : "The browser reports echo cancellation off and the subtractor is not running, so only a close, loud voice cuts in while she speaks.",
  );
}

/* ------------------------------------------------------------------ noise */

export function planNoise(
  facts: AudioFacts,
  pcClass: PcClass,
  pick: NoisePick,
  noisyRoom: boolean,
  thirdPartySelected: boolean,
): { decision: Decision<NoiseChoice>; suggest: CleanupEngine | null } {
  if (pick !== "auto") {
    if ((CLEANUP_ENGINES as readonly string[]).includes(pick)) {
      const engine = pick as CleanupEngine;
      const ok = facts.probed ? cleanupAvailable(engine, facts) : true;
      if (ok === false)
        return {
          decision: owner(
            engine,
            "You picked this.",
            facts.desktop
              ? `${CLEANUP_LABEL[engine]} is not on this PC yet, so the plain sound and the browser's filter are used until it is downloaded.`
              : `${CLEANUP_LABEL[engine]} needs the FRIDAY desktop app, so the browser's filter is used.`,
          ),
          suggest: facts.desktop ? engine : null,
        };
      return { decision: owner(engine, "You picked this."), suggest: null };
    }
    return {
      decision: owner(
        pick as NoiseChoice,
        pick === "off"
          ? "You switched noise suppression off."
          : "You kept the browser's own noise filter as it is.",
      ),
      suggest: null,
    };
  }
  if (!facts.probed)
    return {
      decision: auto(
        "browser",
        "This PC has not been read yet, so the browser's filter is used, as before.",
      ),
      suggest: null,
    };
  if (thirdPartySelected)
    return {
      decision: auto(
        "off",
        `${facts.inputLabel} already cleans this microphone, so no second filter is stacked on it.`,
      ),
      suggest: null,
    };
  if (!noisyRoom)
    return {
      decision: auto(
        "browser",
        "The room is quiet: the browser's filter only. A clean-up copy can hurt recognition on clean sound.",
      ),
      suggest: null,
    };
  // A weak or standard PC gets the 0.5 MB engine (the one setup downloads for every profile); a strong one may
  // use the larger one first, and still falls back to the small one. Nothing else is named here: an engine that
  // is not on this PC is never "chosen", it is suggested for download.
  const order: CleanupEngine[] = pcClass === "strong" ? ["dpdfnet2", "gtcrn"] : ["gtcrn"];
  const skipped: string[] = [];
  for (const engine of order) {
    const problem = facts.cleanupProblems?.[engine];
    if (problem) {
      skipped.push(`${CLEANUP_LABEL[engine]} was skipped: ${problem}`);
      continue;
    }
    if (cleanupAvailable(engine, facts) === true)
      return {
        decision: auto(
          engine,
          `The room is loud, so ${CLEANUP_LABEL[engine]} cleans a copy for the speech model (your pick overrides this; whether it helps on your voice is not measured).${skipped.length ? ` ${skipped.join(" ")}` : ""}`,
        ),
        suggest: null,
      };
  }
  const want = order.find((engine) => !facts.cleanupProblems?.[engine]) ?? null;
  return {
    decision: auto(
      "browser",
      `${
        facts.desktop
          ? "The room is loud, but no FRIDAY clean-up engine is ready, so the browser's filter is used."
          : "The room is loud; FRIDAY's own clean-up needs the desktop app, so the browser's filter is used."
      }${skipped.length ? ` ${skipped.join(" ")}` : ""}`,
    ),
    suggest: facts.desktop ? want : null,
  };
}

/* ------------------------------------------------------------------ the plan */

export type AudioPlan = {
  pc: { class: PcClass; reason: string };
  route: { kind: AudioRoute; reason: string };
  echo: Decision<EchoChoice>;
  posture: EchoPosture;
  noise: Decision<NoiseChoice>;
  /** A clean-up engine worth downloading for a loud room, when one is missing. */
  suggest: CleanupEngine | null;
  vad: Decision<"auto" | "silero" | "energy">;
  classifier: Decision<"off" | "shadow" | "live">;
  wait: Decision<(typeof EAGERNESS_ORDER)[number]>;
  earSize: Decision<string>;
  /** The size Auto plans before any measured step. */
  plannedSize: string;
  /** Sentences for the owner that need an action (a headset, a download). */
  advice: string[];
  /** The gain control in use (`voice.ears.agc`), or null when the caller did not say. */
  agc?: "browser" | "own" | "off" | null;
};

export function planAudio(
  facts: AudioFacts,
  mine: OwnerAudio,
  live: EchoLiveState = { referenceTrusted: false, fellBack: false },
): AudioPlan {
  const pc = classifyPc(facts.hardware);
  const route = classifyRoute(facts);
  const thirdPartySelected = isThirdPartyMic(facts.inputLabel);
  const echo = planEcho(facts, route.route, pc.pcClass, mine.echo);
  const posture = echoPosture({
    route: route.route,
    choice: echo.note ? "browser" : echo.value,
    trackEcho: facts.trackEcho,
    live,
    probed: facts.probed,
  });
  const { decision: noise, suggest } = planNoise(
    facts,
    pc.pcClass,
    mine.noise,
    mine.tuning.noisyRoom,
    thirdPartySelected,
  );

  const vad: Decision<"auto" | "silero" | "energy"> =
    mine.vad !== "auto"
      ? owner(mine.vad, "You picked this.")
      : auto(
          "auto",
          facts.installed && facts.installed["silero-vad"]
            ? "The Listen Gate (a small speech detector) is installed, so it tells speech from noise."
            : "The Listen Gate is not installed, so loudness against the room's floor tells speech from noise.",
        );
  const classifier: Decision<"off" | "shadow" | "live"> =
    mine.classifier === "live"
      ? owner("live", "You picked this.")
      : mine.classifier === "off"
        ? owner("off", "You switched the turn model off.")
        : auto(
            "shadow",
            "The turn model scores each turn and never acts until its gates are met on this PC; its figures feed the measured end-of-speech wait.",
          );

  const frozen = mine.tuningPin === "frozen";
  const wait: Decision<(typeof EAGERNESS_ORDER)[number]> = (() => {
    const step = frozen ? 0 : mine.tuning.waitStep;
    const value = steppedEagerness(mine.eagerness, step);
    if (step === 0 || value === mine.eagerness)
      return (frozen ? owner : auto)(
        mine.eagerness,
        frozen
          ? "Tuning is frozen: your end-of-speech wait is used as it is."
          : `Your end-of-speech wait (${mine.eagerness}); no measured change yet.`,
      );
    return auto(value, `Measured turns moved your ${mine.eagerness} wait one step to ${value}.`);
  })();

  const earSize: Decision<string> = (() => {
    if (mine.sttSize && mine.sttSize !== "auto")
      return owner(mine.sttSize, "You picked this size.");
    const usable = new Set(facts.usableSizes);
    const step = frozen ? 0 : mine.tuning.sizeStep;
    const value = steppedSize(facts.plannedSize, step, (size) => usable.has(size));
    if (value === facts.plannedSize)
      return auto(
        facts.plannedSize,
        step === 0 || frozen
          ? `Auto plans the ${facts.plannedSize} size for this PC.`
          : `Measured speed asked for another size, but none is installed that fits; the ${facts.plannedSize} size stays.`,
      );
    return auto(
      value,
      `Auto planned ${facts.plannedSize}; measured decode speed moved it to ${value}, which is installed.`,
    );
  })();

  const advice: string[] = [];
  if (posture.advice) advice.push(posture.advice);
  if (suggest)
    advice.push(
      `The room is loud. Download ${CLEANUP_LABEL[suggest]} (a few MB at most) from the Models page to clean the sound for the speech model.`,
    );
  if (route.route === "bluetooth-call")
    advice.push(
      "A Bluetooth headset in call mode makes the sound thin. A wired or built-in microphone keeps it clear.",
    );
  // Her voice and the microphone on one headset, named from the device list's group ids (advice only, nothing is switched).
  if (facts.bluetoothAdvice) advice.push(facts.bluetoothAdvice);

  return {
    pc: { class: pc.pcClass, reason: pc.reason },
    route: { kind: route.route, reason: route.reason },
    echo,
    posture,
    noise,
    suggest,
    vad,
    classifier,
    wait,
    earSize,
    plannedSize: facts.plannedSize,
    advice,
    agc: mine.agc ?? null,
  };
}

/* ------------------------------------------------------------------ what readers apply */

/** The values the capture and the stream-open read, after the plan and any fallback note. */
export type FrontEnd = {
  /** The `echoCancellation` constraint asked of the browser. */
  browserEcho: boolean;
  /** The `noiseSuppression` constraint asked of the browser. */
  browserNoise: boolean;
  /** Her own playback is subtracted from the microphone (`EchoLive` runs). */
  echoReference: boolean;
  /**
   * The PC's own playback is the echo reference. It is the browser's whole-PC echo mode (`echoCancellation: "all"`, asked
   * on the microphone by `voice-audio.ts`); the Doctor row says whether the live track accepted it. There is no separate
   * loopback capture, and the streaming ear gets the flag only as a record.
   */
  pcAudioRef: boolean;
  denoise: CleanupEngine | "off";
  eagerness: (typeof EAGERNESS_ORDER)[number];
  classifier: "off" | "shadow" | "live";
  /** An ear size to ask for, or null to leave the ear size to the speech budget (Auto). */
  earSize: string | null;
};

/** A pick that cannot work here is applied as its fallback (the note says so), so the readers never see an impossible value. */
export function frontEndOf(plan: AudioPlan): FrontEnd {
  const echo = plan.echo.note ? "browser" : plan.echo.value;
  const noise =
    plan.noise.source === "owner" &&
    plan.noise.note &&
    (CLEANUP_ENGINES as readonly string[]).includes(plan.noise.value)
      ? "browser"
      : plan.noise.value;
  return {
    browserEcho: echo !== "off",
    browserNoise: noise !== "off",
    echoReference: echo === "own" || echo === "both",
    pcAudioRef: echo === "pc" || echo === "both",
    denoise: (CLEANUP_ENGINES as readonly string[]).includes(noise)
      ? (noise as CleanupEngine)
      : "off",
    eagerness: plan.wait.value,
    classifier: plan.classifier.value,
    earSize:
      plan.earSize.source === "owner" || plan.earSize.value === plan.plannedSize
        ? null
        : plan.earSize.value,
  };
}

/** The one line the record and the Doctor keep: every choice and whether it was the owner's or Auto's. */
export function planLine(plan: AudioPlan): string {
  const tag = (d: Decision<unknown>): string =>
    `${String(d.value)} (${d.source === "owner" ? "your pick" : "auto"})`;
  // With her own voice subtracted, who levels the microphone matters: the browser's gain moves under the canceller and
  // slows its convergence, FRIDAY's own slow leveller sits after it. Named only when it is relevant, so a line without
  // the subtractor reads as before.
  const own = plan.echo.value === "own" || plan.echo.value === "both";
  return [
    `PC ${plan.pc.class}`,
    `route ${plan.route.kind}`,
    `echo ${tag(plan.echo)}${own && plan.agc ? ` with ${plan.agc} gain` : ""}`,
    `noise ${tag(plan.noise)}`,
    `turn model ${tag(plan.classifier)}`,
    `wait ${tag(plan.wait)}`,
    `ear ${tag(plan.earSize)}`,
    `gate ${plan.posture.level}`,
  ].join(" · ");
}

/* ------------------------------------------------------------------ measured clean-up trouble */

/** A clean-up engine whose real-time factor is above this is slower than the sound it cleans and delays every turn. */
export const CLEANUP_MAX_RTF = tuning.cleanup.maxRtf;

/**
 * What the streaming ear reported about its clean-up copy (`denoise` in the stream-open reply), as a reason to leave an
 * engine out of Auto on this PC, or null when it is fine or was not measured. Only a named FRIDAY engine counts.
 */
export function cleanupTrouble(report: {
  engine?: unknown;
  wanted?: unknown;
  active?: unknown;
  rtf?: unknown;
  reason?: unknown;
}): { engine: CleanupEngine; reason: string } | null {
  const named = typeof report.wanted === "string" ? report.wanted : String(report.engine ?? "");
  const engine = named.replace(/^friday-/, "") as CleanupEngine;
  if (!(CLEANUP_ENGINES as readonly string[]).includes(engine)) return null;
  if (report.active === false) {
    const why =
      typeof report.reason === "string" && report.reason ? report.reason : "it did not start";
    return { engine, reason: `it did not start on this PC (${why.slice(0, 100)})` };
  }
  if (typeof report.rtf === "number" && Number.isFinite(report.rtf) && report.rtf > CLEANUP_MAX_RTF)
    return {
      engine,
      reason: `it ran at ${report.rtf.toFixed(2)} times the length of the sound on this PC (limit ${CLEANUP_MAX_RTF})`,
    };
  return null;
}
