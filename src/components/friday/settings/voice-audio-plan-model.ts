/**
 * FRIDAY · Settings, Voice, "Listening plan": the rows and their picks (pure).
 *
 * FRIDAY plans the echo handling, the noise suppression and the tuning for this PC (`voice-engine/audio-plan.ts`);
 * this page shows each choice with its reason and lets the owner pin any of them. Auto is the default of every row.
 * A pick is written through the typed pin API (`voice-engine/audio-pins.ts`) so the rows of "Engines (manual)" read
 * the same pick. Nothing here reads a store, a device or the network.
 */
import {
  CLEANUP_ENGINES,
  DEFAULT_AUDIO_PINS,
  echoPickOf,
  echoPinPatch,
  noisePickOf,
  noisePinPatch,
  tuningPinOf,
  tuningPinPatch,
  type CleanupEngine,
  type EchoPick,
  type NoisePick,
  type PinnableVoice,
  type PinPatch,
  type TuningPin,
} from "@/lib/friday/voice-engine/audio-pins";
import {
  CLEANUP_LABEL,
  cleanupAvailable,
  type AudioFacts,
  type AudioPlan,
  type Decision,
} from "@/lib/friday/voice-engine/audio-plan";

export const ECHO_OPTIONS: ReadonlyArray<{ value: EchoPick; label: string; hint: string }> = [
  {
    value: "auto",
    label: "Auto (FRIDAY decides for this PC)",
    hint: "Headset: the browser's control. Speakers: her own voice is also subtracted.",
  },
  {
    value: "browser",
    label: "Browser's echo control only",
    hint: "Kept as it is; never upgraded.",
  },
  {
    value: "own",
    label: "Subtract FRIDAY's own voice from the microphone",
    hint: "Experimental, in memory only.",
  },
  {
    value: "pc",
    label: "Use the PC's own playback as the echo reference",
    hint: "Experimental. Needs the desktop app.",
  },
  { value: "both", label: "Both references", hint: "Experimental." },
  {
    value: "off",
    label: "No echo control at all",
    hint: "Only for a headset or a room with no speaker. The gate while she speaks turns strict.",
  },
];

export const TUNING_OPTIONS: ReadonlyArray<{ value: TuningPin; label: string }> = [
  { value: "auto", label: "Auto (measured speed may step the ear size and the wait)" },
  { value: "frozen", label: "Frozen (nothing is stepped; what I picked is used)" },
];

export type NoiseOptionState = "ready" | "needs-download" | "not-on-this-pc";

export type NoiseOption = {
  value: NoisePick;
  label: string;
  state: NoiseOptionState;
  reason: string;
};

/** The Install Manager id that downloads a clean-up engine, or null for one that ships with the app. */
export function installIdFor(engine: CleanupEngine): string | null {
  return engine === "gtcrn" ? "denoise-gtcrn" : engine === "dpdfnet2" ? "denoise-dpdfnet" : null;
}

/** The noise choices: Auto, the browser's filter, none, FRIDAY's own three, each with whether it can run now. */
export function noiseOptions(facts: AudioFacts): NoiseOption[] {
  const options: NoiseOption[] = [
    {
      value: "auto",
      label: "Auto (FRIDAY decides for this PC and this room)",
      state: "ready",
      reason:
        "A quiet room uses the browser's filter only; a loud one adds the best clean-up engine that is ready.",
    },
    {
      value: "browser",
      label: "Browser's noise filter only",
      state: "ready",
      reason: "Kept as it is; no clean-up copy is ever added.",
    },
    {
      value: "off",
      label: "No noise suppression",
      state: "ready",
      reason: "For a studio or headset microphone that is already clean.",
    },
  ];
  for (const engine of CLEANUP_ENGINES) {
    const ok = cleanupAvailable(engine, facts);
    options.push({
      value: engine,
      label: CLEANUP_LABEL[engine],
      state: ok === false ? (facts.desktop ? "needs-download" : "not-on-this-pc") : "ready",
      reason:
        ok === false
          ? facts.desktop
            ? "Its model is not downloaded yet; the Install Manager fetches it."
            : "Needs the FRIDAY desktop app."
          : ok === null
            ? "Whether its model is on disk is not known yet."
            : "A cleaned copy goes to the speech model only.",
    });
  }
  return options;
}

export const NOISE_STATE_LABEL: Record<NoiseOptionState, string> = {
  ready: "Ready",
  "needs-download": "Needs download",
  "not-on-this-pc": "Not on this PC",
};

/** The words for a decision's badge. */
export const sourceLabel = (decision: Pick<Decision<unknown>, "source">): string =>
  decision.source === "owner" ? "Your pick" : "Auto";

export type PlanSummaryRow = {
  id: string;
  label: string;
  value: string;
  reason: string;
  source: "owner" | "auto";
  note: string;
};

/** The read-only rows under the pins: what is in force right now and why. */
export function summaryRows(plan: AudioPlan): PlanSummaryRow[] {
  const row = (id: string, label: string, d: Decision<unknown>): PlanSummaryRow => ({
    id,
    label,
    value: String(d.value),
    reason: d.reason,
    source: d.source,
    note: d.note,
  });
  return [
    row("echo", "Echo handling", plan.echo),
    row("noise", "Noise suppression", plan.noise),
    row("vad", "Speech detector", plan.vad),
    row("classifier", "Turn model", plan.classifier),
    row("wait", "End-of-speech wait", plan.wait),
    row("size", "Ear size", plan.earSize),
  ];
}

/** The picks the three selects show, read from the stored keys. */
export function picksOf(voice: PinnableVoice): {
  echo: EchoPick;
  noise: NoisePick;
  tuning: TuningPin;
} {
  return { echo: echoPickOf(voice), noise: noisePickOf(voice), tuning: tuningPinOf(voice) };
}

/** The voice patch for a pick of the echo, the noise or the tuning select. */
export function pickPatch(
  row: "echo" | "noise" | "tuning",
  value: string,
  voice: PinnableVoice,
): (Partial<PinPatch> & { audioPins: PinPatch["audioPins"] }) | null {
  if (row === "echo") {
    const known: readonly string[] = ECHO_OPTIONS.map((o) => o.value);
    return known.includes(value) ? echoPinPatch(value as EchoPick, voice) : null;
  }
  if (row === "noise") {
    const known = ["auto", "browser", "off", ...CLEANUP_ENGINES];
    return known.includes(value) ? noisePinPatch(value as NoisePick, voice) : null;
  }
  return value === "auto" || value === "frozen" ? tuningPinPatch(value, voice) : null;
}

/** The voice patch that puts the echo, the noise and the tuning back on Auto (the other keys are not touched). */
export function listeningAutoPatch(voice: PinnableVoice): {
  audioPins: PinPatch["audioPins"];
  echoReference: boolean;
  noiseSuppression: boolean;
  ears: Record<string, unknown>;
} {
  const echo = echoPinPatch("auto", voice);
  const noise = noisePinPatch("auto", { ...voice, ears: echo.ears });
  return {
    audioPins: { ...DEFAULT_AUDIO_PINS },
    echoReference: echo.echoReference === true,
    noiseSuppression: noise.noiseSuppression !== false,
    ears: noise.ears ?? {},
  };
}
