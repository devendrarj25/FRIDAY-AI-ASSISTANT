/**
 * FRIDAY · every speaking engine, for the manual picker (pure).
 *
 * The owner can leave FRIDAY on Auto (the ladder in `tts-ladder.ts`) or pick any one engine by hand: her own voice,
 * the light Hindi voice, Kokoro, the online Neural voice, Sarvam, Azure Speech, the Windows voice, the page's own
 * speech. `speakingEngineRows` lists them all with whether each can speak right now, the plain reason when it cannot,
 * its cost class and where the text goes, and which preference writes make the pick (so the page binds a row to
 * `speakingEngine` and, for a keyed voice, to the cloud voice choice). A paid or unknown-cost voice is `hidden` until
 * paid access is on (the billing firewall), and an online voice is refused here exactly where the main process
 * refuses it (privacy mode, voice mode Local, no key, offline). `resolveSpeakingPick` turns the pick into what the
 * speak path does. Nothing here speaks, stores or asks the network.
 */
import { modeGates } from "./voice-mode";
import { cloudTtsInfos, TTS_INFO } from "./tts-provider";
import { PROFILE_ENGINES } from "./friday-voice-profile";
import type { SpeakingPick } from "./voice-identity-store";
import { SPEAKING_ENGINE_IDS, type SpeakingEngineId, type SpeakingKind } from "../tts-ladder";

export type EngineFacts = {
  /** The FRIDAY desktop app is running (the voices that are made by the main process need it). */
  desktop: boolean;
  online: boolean;
  privacyMode: boolean;
  /** The owner's voice mode (auto, local, hybrid, cloud). */
  mode: string | undefined;
  /** The billing firewall's answer for paid use. */
  billingAllowsPaid: boolean;
  /** null means not checked yet. */
  localReady: boolean | null;
  kokoroReady: boolean | null;
  hindiLightReady: boolean | null;
  systemVoices: number | null;
  browserSpeech: boolean;
  /** Which provider keys are saved (the names only, never a key). */
  keys: Record<string, boolean>;
  cloud: { cloudEnabled: boolean; allowedProviders: readonly string[] };
};

export type SpeakingEngineRow = {
  id: SpeakingEngineId;
  label: string;
  kind: SpeakingKind;
  /** free-local, free-online, keyed or system (`PROFILE_ENGINES`). */
  costClass: "free-local" | "free-online" | "keyed" | "system";
  /** Where the text goes: this PC or an online service. */
  privacy: "on-device" | "cloud";
  available: boolean;
  /** Plain words for why it cannot speak now; empty when it can. */
  reason: string;
  /** The billing firewall hides it until paid access is on. */
  hidden: boolean;
  /** What picking the row writes: the engine pick, and for a keyed voice the cloud voice to speak with. */
  writes: { speakingEngine: SpeakingEngineId; cloudSpeakWith?: "sarvam" | "azure-speech" };
};

const LABELS: Record<SpeakingEngineId, string> = {
  supertonic: "FRIDAY's own voice (on this PC)",
  "hindi-light": "Light Hindi voice (on this PC)",
  kokoro: "Kokoro voice (on this PC)",
  edge: "Online Neural voice",
  sarvam: "Sarvam voice (your key)",
  "azure-speech": "Azure Speech voice (your key)",
  sapi: "Windows system voice",
  browser: "Browser speech (the page's own)",
};

const state = (ready: boolean | null, missing: string): string => (ready === false ? missing : "");

/** One row per engine, in the order the ladder walks them. */
export function speakingEngineRows(facts: EngineFacts): SpeakingEngineRow[] {
  const gates = modeGates(facts.mode, { privacyMode: facts.privacyMode });
  const costs = new Map(cloudTtsInfos().map((info) => [info.id, info.cost]));
  return SPEAKING_ENGINE_IDS.map((id): SpeakingEngineRow => {
    const caps = PROFILE_ENGINES[id];
    const cloud = caps.kind === "cloud";
    let reason = "";
    let hidden = false;
    if (id === "supertonic")
      reason = state(facts.localReady, "FRIDAY's own voice is not installed yet");
    else if (id === "hindi-light")
      reason = state(facts.hindiLightReady, "The light Hindi voice is not installed");
    else if (id === "kokoro") reason = state(facts.kokoroReady, "Kokoro is not ready on this PC");
    else if (id === "sapi")
      reason = !facts.desktop
        ? "The Windows voice is made by the desktop app"
        : facts.systemVoices === 0
          ? "No Windows voice is installed"
          : "";
    else if (id === "browser")
      reason = facts.browserSpeech ? "" : "This page has no speech synthesis";
    else if (cloud) {
      if (!facts.desktop) reason = "Online voices are made by the desktop app";
      else if (facts.privacyMode) reason = "Privacy mode keeps the voice on this PC";
      else if (!gates.cloudAllowed) reason = gates.reason;
      else if (!facts.online) reason = "No internet right now";
      else if (id !== "edge") {
        if (!facts.cloud.cloudEnabled) reason = "Cloud voice is switched off";
        else if (!facts.cloud.allowedProviders.includes(id))
          reason = "This provider is not allowed under Cloud voice";
        else if (facts.keys[id] !== true) reason = "No key is saved for this provider";
        // A cost with no official free proof is paid; paid stays hidden until the owner turns paid access on.
        if ((costs.get(id) ?? "paid") === "paid" && !facts.billingAllowsPaid) hidden = true;
      }
    }
    return {
      id,
      label: id === "edge" ? `${LABELS.edge} (${TTS_INFO.edge.label})` : LABELS[id],
      kind: caps.kind,
      costClass: caps.cost,
      privacy: cloud ? "cloud" : "on-device",
      available: reason === "",
      reason,
      hidden,
      writes:
        id === "sarvam" || id === "azure-speech"
          ? { speakingEngine: id, cloudSpeakWith: id }
          : { speakingEngine: id },
    };
  });
}

/** The rows the page shows: a hidden (paid or unknown-cost) row is left out until paid access is on. */
export const visibleSpeakingRows = (rows: readonly SpeakingEngineRow[]): SpeakingEngineRow[] =>
  rows.filter((row) => !row.hidden);

export type SpeakingPlan = {
  /** An online voice may be asked first. */
  cloud: boolean;
  /** The FRIDAY voice op on this PC may be asked. */
  neural: boolean;
  /** The local engine word the voice op is asked for; absent lets the chain choose. */
  engine?: "kokoro" | "hindi-light";
  /** Only the Windows voice is asked (the main process makes it). */
  forceSystem: boolean;
  /** The online Neural voice is the first choice for every clause. */
  edgeFirst: boolean;
  /** Plain words for the page and the route read-out: what the pick does. */
  note: string;
};

/**
 * What the speak path does for a manual pick. Auto (or an unknown word) returns null: the existing order stays. A
 * keyed voice (`sarvam`, `azure-speech`) is asked first only through the cloud voice choice the page also writes;
 * an online pick under privacy mode or voice mode Local stays local, and says so.
 */
export function resolveSpeakingPick(
  pick: SpeakingPick,
  facts: { privacyMode: boolean; mode: string | undefined },
): SpeakingPlan | null {
  if (pick === "auto") return null;
  const gates = modeGates(facts.mode, { privacyMode: facts.privacyMode });
  const base = { cloud: false, neural: true, forceSystem: false, edgeFirst: false, note: "" };
  switch (pick) {
    case "supertonic":
      return base;
    case "hindi-light":
    case "kokoro":
      return { ...base, engine: pick };
    case "sapi":
      return { ...base, neural: true, forceSystem: true };
    case "browser":
      return { ...base, neural: false };
    case "edge":
      return gates.cloudAllowed
        ? { ...base, cloud: true, edgeFirst: true }
        : {
            ...base,
            note: `The online voice was picked; ${gates.reason}, so a voice on this PC spoke.`,
          };
    default:
      return gates.cloudAllowed
        ? { ...base, cloud: true }
        : { ...base, note: `${pick} was picked; ${gates.reason}, so a voice on this PC spoke.` };
  }
}
