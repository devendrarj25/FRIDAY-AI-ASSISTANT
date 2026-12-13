/**
 * FRIDAY · cloud speech from the renderer: ask the router first, count the use, then let the main process call.
 *
 * Order, always: the voice router must pick this cloud provider (switched on, allowed, key saved, privacy off,
 * inside the day, month and audio quota) -> the request is counted -> the main process re-checks its own gates
 * and makes the call. A refusal returns the reason and counts nothing. The key is never here.
 */
import { desktopApi } from "../desktop";
import { routeVoice, type UsageLedger } from "./voice-provider-router";
import { toRouterSettings, type VoiceCloudPrefs } from "./voice-cloud-settings";
import type { EngineMode } from "./voice-mode";

export type CloudSpeakResult =
  | {
      ok: true;
      audioBase64: string;
      mime: string;
      provider: string;
      audio?: unknown;
      release?: () => void;
    }
  | { ok: false; error: string };

export type CloudSpeakDeps = {
  speak?: NonNullable<ReturnType<typeof desktopApi>>["voiceCloudSpeak"];
  ledger: UsageLedger;
  persistLedger?: () => void;
};

/** Roughly 15 characters per second of speech, used only to count audio minutes before the audio exists. */
export const estimateSpeechMinutes = (text: string): number =>
  Math.max(0.02, text.length / 15 / 60);

export async function speakWithCloud(
  provider: "sarvam" | "azure-speech",
  input: {
    text: string;
    language: string;
    /** Speaking pace, 1 is normal; passed to providers that support it. */
    pace?: number;
    prefs: VoiceCloudPrefs;
    keys: Record<string, boolean>;
    /** The owner's voice mode; Local refuses every cloud call here. Absent reads Auto. */
    mode?: EngineMode;
    privacyMode: boolean;
    online: boolean;
    /** The billing firewall's answer for paid use; a lane with no free-allowance proof (Sarvam) needs it. Absent means no. */
    billingAllowsPaid?: boolean;
    /** The whole reply was classified SENSITIVE (not just this clause): refuse here and tell the main process. */
    sensitiveReply?: boolean;
  },
  deps: CloudSpeakDeps,
): Promise<CloudSpeakResult> {
  const minutes = estimateSpeechMinutes(input.text);
  const decision = routeVoice(
    {
      need: "tts",
      // Speech has no clip confidence: in Hybrid the caller already speaks locally first and asks here only after.
      hard: true,
      needHindi: input.language.startsWith("hi"),
      sensitive: input.sensitiveReply === true,
      privacyMode: input.privacyMode,
      billingAllowsPaid: input.billingAllowsPaid === true,
      online: input.online,
      audioMinutes: minutes,
    },
    // Only the provider asked for may be chosen here.
    {
      ...toRouterSettings(input.prefs, input.keys, input.mode),
      allowedProviders: input.prefs.allowedProviders.filter((id) => id === provider),
    },
    deps.ledger,
  );
  if (decision.active !== "cloud" || decision.provider?.id !== provider) {
    return {
      ok: false,
      error: decision.refused.find((r) => r.id === provider)?.why ?? decision.reason,
    };
  }
  const speak = deps.speak ?? desktopApi()?.voiceCloudSpeak;
  if (!speak) return { ok: false, error: "cloud speech runs in the installed desktop app" };
  deps.ledger.record(provider, minutes);
  deps.persistLedger?.();
  const out = await speak(provider, {
    text: input.text,
    language: input.language,
    ...(input.sensitiveReply === true ? { sensitiveReply: true } : {}),
    ...(provider === "sarvam" && typeof input.pace === "number" ? { pace: input.pace } : {}),
    ...(provider === "sarvam" && input.prefs.sarvamSpeaker
      ? { speaker: input.prefs.sarvamSpeaker }
      : {}),
  });
  const audio = (out as { audio?: unknown }).audio;
  const release = (out as { release?: () => void }).release;
  if (!out.ok || (!out.audioBase64 && !audio))
    return { ok: false, error: out.error ?? "the provider returned no audio" };
  return {
    ok: true,
    audioBase64: out.audioBase64 ?? "",
    mime: out.mime ?? "audio/wav",
    provider,
    ...(audio ? { audio } : {}),
    ...(typeof release === "function" ? { release } : {}),
  };
}

/**
 * May a live speech-to-text stream to Sarvam start now? The same gates as every cloud speech call (cloud on,
 * provider allowed, key saved, privacy off, inside the quota); nothing is counted here. The caller counts one
 * request when it opens the stream and the billed audio when the provider reports it.
 */
export function canStreamSpeechToText(
  input: {
    prefs: VoiceCloudPrefs;
    keys: Record<string, boolean>;
    mode?: EngineMode;
    privacyMode: boolean;
    online: boolean;
    billingAllowsPaid?: boolean;
  },
  ledger: UsageLedger,
): { ok: true } | { ok: false; error: string } {
  const decision = routeVoice(
    {
      need: "stt",
      needHindi: true,
      sensitive: false,
      privacyMode: input.privacyMode,
      billingAllowsPaid: input.billingAllowsPaid === true,
      online: input.online,
      audioMinutes: 0.5,
    },
    {
      ...toRouterSettings(input.prefs, input.keys, input.mode),
      allowedProviders: input.prefs.allowedProviders.filter((id) => id === "sarvam"),
    },
    ledger,
  );
  return decision.active === "cloud" && decision.provider?.id === "sarvam"
    ? { ok: true }
    : { ok: false, error: decision.refused.find((r) => r.id === "sarvam")?.why ?? decision.reason };
}
