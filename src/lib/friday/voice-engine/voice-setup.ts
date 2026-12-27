/**
 * FRIDAY · one press for where she hears, thinks and speaks (pure).
 *
 * The mode is one word (Auto, Local, Cloud, Hybrid or Custom) over three stored parts: listening (`earMode`), the brain
 * (`stageModes.brain`) and speaking (`speakerMode`). It is DERIVED from them, never stored a second time, so an older
 * install needs no migration and the three rows and the one control can never disagree.
 *
 * Choosing a cloud mode used to leave four more switches closed (cloud voice, the allowed provider, three limits), and
 * nothing said so. `applyVoiceSetup` opens exactly those the choice needs, in one write, and only with his visible yes.
 * It never touches paid access, its approval or the spend limit, never lowers or raises a limit he set, and never turns
 * privacy mode off: those stay his own presses.
 */
import { laneBacksNeed } from "./voice-engine-registry";
import { sanitizeCloudPrefs, toRouterSettings, type VoiceCloudPrefs } from "./voice-cloud-settings";
import { sanitizeEngineMode, stageMode, type EngineMode } from "./voice-mode";
import { PAID_BY_DEFAULT, routeVoice, UsageLedger, type Need } from "./voice-provider-router";

export const VOICE_MODES = ["auto", "local", "cloud", "hybrid", "custom"] as const;
export type VoiceModeName = (typeof VOICE_MODES)[number];
export const VOICE_PARTS = ["ear", "brain", "speaker"] as const;
export type VoicePart = (typeof VOICE_PARTS)[number];

/** The stored voice preferences this file reads; a missing one reads as its default. */
export type VoiceSetupPrefs = {
  earMode?: unknown;
  speakerMode?: unknown;
  engineMode?: unknown;
  stageModes?: { brain?: unknown } | null;
  cloudVoice?: Partial<VoiceCloudPrefs> | null;
  liveConversation?: unknown;
  privacyMode?: unknown;
};

/** The three parts as they are stored. */
export function voicePartsOf(voice: VoiceSetupPrefs): Record<VoicePart, EngineMode> {
  return {
    ear: stageMode(voice, "ear"),
    brain: sanitizeEngineMode(voice.stageModes?.brain),
    speaker: stageMode(voice, "speaker"),
  };
}

/** The one word for the three parts: the same everywhere is that mode, anything mixed is Custom. */
export function voiceModeOf(voice: VoiceSetupPrefs): VoiceModeName {
  const parts = voicePartsOf(voice);
  return parts.ear === parts.brain && parts.brain === parts.speaker ? parts.ear : "custom";
}

/**
 * Live talk is one engine that hears, thinks and speaks, so it runs only when nothing was asked to stay here: in Cloud,
 * or in Auto when he switched Live talk on by itself.
 */
export function liveFitsMode(voice: VoiceSetupPrefs): boolean {
  const mode = voiceModeOf(voice);
  return mode === "cloud" || mode === "auto";
}

export type VoiceChoice =
  | { mode: "auto" | "local" | "cloud" | "hybrid" }
  /** Custom: the parts named here change, the others stay. */
  | { mode: "custom"; parts: Partial<Record<VoicePart, "auto" | "local" | "cloud">> }
  /** The Live talk row by itself. */
  | { live: boolean };

/** Starter limits for a day and a month, set only where none is stored yet. Starting values, his to change. */
export const STARTER_LIMITS = Object.freeze({
  dailyRequests: 200,
  monthlyRequests: 3_000,
  monthlyAudioMinutes: 600,
});

/** What he says yes to, in one line, before the first sound leaves this PC. */
export const CLOUD_CONSENT = Object.freeze({
  line: "Your microphone audio goes to Google. With a free key Google may read it and use it to improve its products.",
  yes: "Yes, use Cloud",
  no: "Stay on this PC",
});

export type VoiceSetupPatch = {
  earMode?: EngineMode;
  speakerMode?: EngineMode;
  stageModes?: { brain: EngineMode };
  cloudVoice?: VoiceCloudPrefs;
  liveConversation?: boolean;
};

export type VoiceSetup =
  | { ok: true; patch: VoiceSetupPatch }
  /** His yes is needed first; nothing was changed. */
  | { ok: false; ask: typeof CLOUD_CONSENT };

const EAR_PROVIDERS = ["gemini", "sarvam", "openai", "groq", "openrouter"] as const;
const SPEAKER_PROVIDERS = ["gemini", "sarvam", "azure-speech"] as const;
const FREE_PROVIDERS: ReadonlySet<string> = new Set(["gemini", "azure-speech"]);

/** One allowed provider with a saved key already serves this part, so nothing has to be added for it. */
function alreadyServed(
  stage: "ear" | "speaker",
  cloud: VoiceCloudPrefs,
  keys: Record<string, boolean> | undefined,
): boolean {
  if (!keys) return false;
  const paid = cloud.paidAllowed && cloud.paidApproved && cloud.spendLimitUsd > 0;
  return (stage === "ear" ? EAR_PROVIDERS : SPEAKER_PROVIDERS).some(
    (id) =>
      cloud.allowedProviders.includes(id) && keys[id] === true && (paid || FREE_PROVIDERS.has(id)),
  );
}

/**
 * The one write a choice needs. `consent` is his yes to the line of `CLOUD_CONSENT`, given on the screen; a choice that
 * sends his voice or her words out without it is answered with that line and changes nothing. `keys` says which
 * provider keys are saved, so a provider he already uses is not joined by another one.
 */
export function applyVoiceSetup(
  voice: VoiceSetupPrefs,
  choice: VoiceChoice,
  facts: { consent?: boolean; keys?: Record<string, boolean> } = {},
): VoiceSetup {
  const patch: VoiceSetupPatch = {};
  const now = voicePartsOf(voice);
  let parts = now;
  let live: boolean;
  if ("live" in choice) {
    live = choice.live;
    // One engine cannot be split: Live talk asked for from a mode with a part on this PC is a wish for Cloud.
    if (live && !liveFitsMode(voice)) parts = { ear: "cloud", brain: "cloud", speaker: "cloud" };
  } else if (choice.mode === "custom") {
    parts = { ...now, ...choice.parts };
    live = false;
  } else {
    parts = { ear: choice.mode, brain: choice.mode, speaker: choice.mode };
    live = choice.mode === "cloud";
  }
  const out = (mode: EngineMode) => mode === "cloud" || mode === "hybrid";
  // His yes is asked for what is NEW: his voice or her words begin to leave this PC with this press. A part that went out
  // already asks nothing again when another one is changed or brought home.
  const held = sanitizeCloudPrefs(voice.cloudVoice);
  // A part he asks for by name whose provider is not allowed yet: without this the press would change nothing.
  const named = "live" in choice || choice.mode !== "custom" ? {} : choice.parts;
  const shut = (["ear", "speaker"] as const).some(
    (part) =>
      named[part] === "cloud" &&
      !held.allowedProviders.includes("gemini") &&
      !alreadyServed(part, held, facts.keys),
  );
  const opens =
    shut ||
    (live && voice.liveConversation !== true) ||
    (out(parts.ear) && !out(now.ear)) ||
    (out(parts.speaker) && !out(now.speaker)) ||
    (!held.cloudEnabled && (live || out(parts.ear) || out(parts.speaker)));
  if (opens && facts.consent !== true) return { ok: false, ask: CLOUD_CONSENT };

  if (parts.ear !== now.ear) patch.earMode = parts.ear;
  if (parts.speaker !== now.speaker) patch.speakerMode = parts.speaker;
  if (parts.brain !== now.brain) patch.stageModes = { brain: parts.brain };
  if (live !== (voice.liveConversation === true)) patch.liveConversation = live;
  if (opens) {
    const cloud = held;
    const needsGemini =
      live ||
      (out(parts.ear) && !alreadyServed("ear", cloud, facts.keys)) ||
      (out(parts.speaker) && !alreadyServed("speaker", cloud, facts.keys));
    patch.cloudVoice = sanitizeCloudPrefs({
      ...cloud,
      cloudEnabled: true,
      localEnabled: true, // this PC stays the safety net of every cloud part
      allowedProviders:
        needsGemini && !cloud.allowedProviders.includes("gemini")
          ? [...cloud.allowedProviders, "gemini"]
          : cloud.allowedProviders,
      dailyRequests: cloud.dailyRequests || STARTER_LIMITS.dailyRequests,
      monthlyRequests: cloud.monthlyRequests || STARTER_LIMITS.monthlyRequests,
      monthlyAudioMinutes: cloud.monthlyAudioMinutes || STARTER_LIMITS.monthlyAudioMinutes,
    });
  }
  return { ok: true, patch };
}

export type CloudFacts = {
  /** Which provider keys are saved (never a key). */
  keys: Record<string, boolean>;
  online: boolean;
  billingAllowsPaid: boolean;
  ledger?: UsageLedger;
};

/** The first provider that may really serve one part now, in the order given, or why none may. */
function firstLane(
  order: readonly string[],
  need: Need,
  voice: VoiceSetupPrefs,
  mode: EngineMode,
  facts: CloudFacts,
  request: { hard?: boolean; audioMinutes?: number } = {},
): { provider: string; why: string } {
  const cloud = sanitizeCloudPrefs(voice.cloudVoice);
  const ledger = facts.ledger ?? new UsageLedger();
  let why = "";
  for (const id of order) {
    const decision = routeVoice(
      {
        need,
        needHindi: true,
        hard: request.hard ?? true,
        sensitive: false,
        privacyMode: voice.privacyMode === true,
        billingAllowsPaid: facts.billingAllowsPaid,
        online: facts.online,
        audioMinutes: request.audioMinutes ?? 0.1,
        lanes: laneBacksNeed,
      },
      {
        ...toRouterSettings(cloud, facts.keys, mode),
        localEnabled: false, // only the cloud is asked here: its own reason is wanted, not the voice of this PC
        allowedProviders: cloud.allowedProviders.filter((p) => p === id),
      },
      ledger,
    );
    if (decision.active === "cloud" && decision.provider?.id === id)
      return { provider: id, why: "" };
    // The free provider's reason is the one he can repair; a paid one that is off is no news.
    const own = decision.refused.find((r) => r.id === id)?.why ?? decision.reason;
    if (!why || (PAID_BY_DEFAULT.has(id) === false && id === "gemini")) why = own;
  }
  return { provider: "", why };
}

/**
 * The cloud voice of a spoken line: his own pick when he made one, else the first that may speak (Gemini's free voice
 * before a paid one), and only in Cloud speaking. "" keeps the voice of this PC.
 */
export function cloudSpeakerFor(
  voice: VoiceSetupPrefs,
  facts: CloudFacts,
): { provider: "" | "gemini" | "sarvam" | "azure-speech"; why: string } {
  const cloud = sanitizeCloudPrefs(voice.cloudVoice);
  const mode = stageMode(voice, "speaker");
  if (!cloud.speakWith && mode !== "cloud") return { provider: "", why: "" };
  const order = cloud.speakWith ? [cloud.speakWith] : SPEAKER_PROVIDERS;
  const lane = firstLane(order, "tts", voice, mode, facts);
  return { provider: lane.provider as "" | "gemini" | "sarvam" | "azure-speech", why: lane.why };
}

/**
 * The streaming cloud ear that starts his turns, if any: Gemini in Cloud listening (nothing else to switch on), or
 * Sarvam when he made its words the authority. "" leaves the turn to the ear of this PC (or its one-clip upload).
 */
export function cloudEarFor(
  voice: VoiceSetupPrefs,
  facts: CloudFacts,
): { provider: "" | "gemini" | "sarvam"; authority: boolean; why: string } {
  const cloud = sanitizeCloudPrefs(voice.cloudVoice);
  const mode = stageMode(voice, "ear");
  if (cloud.streamCaptions) {
    const lane = firstLane(["sarvam"], "stt", voice, mode, facts, { audioMinutes: 0.5 });
    if (lane.provider)
      return { provider: "sarvam", authority: cloud.sttAuthority === "sarvam", why: "" };
  }
  if (mode !== "cloud") return { provider: "", authority: false, why: "" };
  const lane = firstLane(["gemini"], "stt", voice, mode, facts, { audioMinutes: 0.5 });
  return lane.provider
    ? { provider: "gemini", authority: true, why: "" }
    : { provider: "", authority: false, why: lane.why };
}

export type CloudRoad = {
  /** `live`: one engine hears, thinks and speaks. `chain`: each part by itself. */
  road: "live" | "chain";
  parts: Record<VoicePart, { where: "cloud" | "pc"; provider: string; why: string }>;
};

/**
 * What the three parts would run on now, for the page and the Test. `liveReady` is the lane's own word (`state.live`:
 * not blocked), because only the main process sees the live models. A part with no usable lane reads "pc" with the
 * reason, one part never drags the others with it.
 */
export function pickCloudRoad(
  voice: VoiceSetupPrefs,
  facts: CloudFacts & { liveReady: boolean },
): CloudRoad {
  const parts = voicePartsOf(voice);
  const earLane =
    parts.ear === "cloud" || parts.ear === "hybrid"
      ? firstLane(EAR_PROVIDERS, "stt", voice, parts.ear, facts)
      : { provider: "", why: "" };
  const speaker =
    parts.speaker === "cloud" ? cloudSpeakerFor(voice, facts) : { provider: "" as const, why: "" };
  const place = (provider: string, why: string) =>
    provider
      ? { where: "cloud" as const, provider, why: "" }
      : { where: "pc" as const, provider: "", why };
  const live =
    voice.liveConversation === true &&
    voice.privacyMode !== true &&
    liveFitsMode(voice) &&
    facts.liveReady &&
    facts.keys["gemini"] === true;
  return {
    road: live ? "live" : "chain",
    parts: live
      ? {
          ear: place("gemini", ""),
          brain: place("gemini", ""),
          speaker: place("gemini", ""),
        }
      : {
          ear: place(earLane.provider, earLane.why),
          // The brain is chosen by the one model router after both firewalls; this names only what was asked for.
          brain: place(parts.brain === "cloud" ? "router" : "", ""),
          speaker: place(speaker.provider, speaker.why),
        },
  };
}
