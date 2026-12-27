/**
 * FRIDAY · the three parts of a voice turn in plain lines: who hears, thinks and speaks now, where, and, when a part he
 * asked the cloud for stays on this PC, why and the one press that changes it (pure).
 *
 * The reasons are the words of the voice router (`pickCloudRoad`), read through the one table of reasons and repairs the
 * Live line uses (`live-status.ts`), so the page never invents a second explanation.
 */
import {
  classifyLiveFailure,
  liveRepairFor,
  type LiveCode,
} from "@/lib/friday/voice-engine/live-status";
import {
  pickCloudRoad,
  voicePartsOf,
  VOICE_PARTS,
  type CloudFacts,
  type VoicePart,
  type VoiceSetupPrefs,
} from "@/lib/friday/voice-engine/voice-setup";

export const PART_LABEL: Record<VoicePart, string> = {
  ear: "Hearing",
  brain: "Thinking",
  speaker: "Speaking",
};

/** What the button beside a reason does. */
export type PartRepair = "add-key" | "turn-on" | "privacy-off" | "use-pc" | "get-model";

export type PartLine = {
  part: VoicePart;
  label: string;
  /** "PC" or "cloud". */
  place: "PC" | "cloud";
  name: string;
  /** Why this part is not in the cloud although he asked for it; "" when nothing is wrong. */
  why: string;
  repair: { action: PartRepair; label: string } | null;
};

const PROVIDER: Record<string, string> = {
  gemini: "Gemini",
  sarvam: "Sarvam AI",
  "azure-speech": "Azure Speech",
  openai: "OpenAI",
  groq: "Groq",
  openrouter: "OpenRouter",
};

const WHY: Partial<Record<LiveCode, string>> = {
  "no-key": "no key is saved for it",
  "key-refused": "the saved key was refused",
  "cloud-off": "cloud voice is switched off",
  "not-allowed": "no cloud voice provider is allowed yet",
  "quota-local": "your own limit for cloud voice is used up or not set",
  "quota-provider": "the free limit is used up for now",
  "paid-off": "only a paid one is left and paid access is off",
  "no-free-model": "no free model was found for this key",
  privacy: "Keep speech on this PC is on",
  offline: "there is no internet",
};

/** The press that repairs a reason. A wait, a used-up limit and a paid service end in "Use this PC". */
export function partRepairFor(why: string): { action: PartRepair; label: string } | null {
  if (!why) return null;
  const { action, label } = liveRepairFor(classifyLiveFailure({ text: why }));
  if (action === "add-key" || action === "replace-key") return { action: "add-key", label };
  if (action === "turn-on") return { action: "turn-on", label };
  if (action === "privacy-off") return { action: "privacy-off", label };
  return { action: "use-pc", label: "Use this PC" };
}

export function partLines(
  voice: VoiceSetupPrefs,
  facts: CloudFacts & { liveReady: boolean },
  /** The names of what runs on this PC now, and the model the router would take for a spoken turn. */
  here: {
    ear: string;
    brain: string;
    speaker: string;
    brainLocal: boolean | null;
    /** The models were read and none can answer. */
    noModel?: boolean;
  },
): PartLine[] {
  const asked = voicePartsOf(voice);
  const road = pickCloudRoad(voice, facts);
  return VOICE_PARTS.map((part) => {
    const now = road.parts[part];
    if (part === "brain" && road.road === "chain") {
      // In Cloud the reason below is the nearer one: no cloud model may answer.
      if (here.noModel && asked.brain !== "cloud")
        return {
          part,
          label: PART_LABEL[part],
          place: "PC" as const,
          name: "no model is ready yet",
          why: "",
          repair: { action: "get-model" as const, label: "Get a model" },
        };
      const place = here.brainLocal === false ? ("cloud" as const) : ("PC" as const);
      const missed = asked.brain === "cloud" && here.brainLocal === true;
      return {
        part,
        label: PART_LABEL[part],
        place,
        name: here.brain,
        why: missed ? "no cloud model may answer now" : "",
        repair: missed ? { action: "add-key" as const, label: "Open cloud models" } : null,
      };
    }
    const cloud = now.where === "cloud";
    const missed = !cloud && asked[part] === "cloud";
    const code = missed ? classifyLiveFailure({ text: now.why || "offline" }) : null;
    return {
      part,
      label: PART_LABEL[part],
      place: cloud ? ("cloud" as const) : ("PC" as const),
      name: cloud
        ? road.road === "live"
          ? "Gemini Live"
          : (PROVIDER[now.provider] ?? now.provider)
        : here[part],
      why: code ? (WHY[code] ?? now.why) : "",
      repair: missed ? partRepairFor(now.why || "offline") : null,
    };
  });
}

/** One line of a part: "Hearing: FRIDAY Ear (PC)". */
export const partLineText = (line: PartLine): string =>
  line.repair?.action === "get-model"
    ? `${line.label}: ${line.name}`
    : `${line.label}: ${line.name || "not read yet"} (${line.place})`;
