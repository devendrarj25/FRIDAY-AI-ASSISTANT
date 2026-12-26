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
import { finishWavBase64 } from "./pcm-clip-player";
import { PITCH_MAX_ST, type VoiceMood } from "./identity-for";

export type CloudSpeakResult =
  | {
      ok: true;
      audioBase64: string;
      mime: string;
      provider: string;
      audio?: unknown;
      release?: () => void;
      /** The sound went out as frames of the stream that was named (`stream`); there is no clip to play. */
      streamed?: boolean;
      durMs?: number;
      /** What the shared finishing step did to a WAV (a streamed or mp3 clip is not finished here). */
      finish?: { applied: boolean; gainDb: number; reason: string };
    }
  | { ok: false; error: string; streamed?: boolean; durMs?: number };

/** What the identity asks of a keyed voice besides the words (see `identityFor`). Every field is optional. */
export type CloudIdentityParams = {
  /** The voice id (Azure voice name or Sarvam speaker); empty keeps the provider's own default. */
  voice?: string;
  /** Pitch offset in semitones, bounded to +-2; Sarvam gets it as its own -0.5..0.5 control. */
  pitchSt?: number;
  /** The speaking style: an Azure `express-as` name the voice lists, or plain words for Gemini ("playful and warm"). */
  speakingStyle?: string;
  /** The owner's loudness trim in dB; Sarvam gets it as its loudness control, a WAV is finished in this renderer. */
  trimDb?: number;
  /** The shared finishing target (LUFS) for a WAV the provider returns. */
  targetLufs?: number;
};

/** Sarvam's pitch control takes -0.5..0.5; a semitone offset maps onto it linearly (+-2 st is +-0.5). */
export const sarvamPitchOf = (semitones: number): number =>
  Math.round(
    Math.min(
      0.5,
      Math.max(
        -0.5,
        (Math.max(-PITCH_MAX_ST, Math.min(PITCH_MAX_ST, semitones)) / PITCH_MAX_ST) * 0.5,
      ),
    ) * 100,
  ) / 100;

/** Sarvam's loudness control is a multiplier; a dB trim maps onto it, held to the range the provider takes. */
export const sarvamLoudnessOf = (trimDb: number): number =>
  Math.round(Math.min(2.5, Math.max(0.1, 10 ** (trimDb / 20))) * 100) / 100;

/** How she is asked to sound on Gemini, by mood: a direction beside the words, never read aloud (voice-cloud.cjs). */
export const GEMINI_MOOD_STYLE: Record<VoiceMood, string> = {
  playful: "sweet, playful and quick-witted, like a lively young Indian woman",
  cheerful: "bright, cheerful and full of energy, like a happy young Indian woman",
  gentle: "soft, tender and caring, like a kind young Indian woman",
  calm: "calm, steady and unhurried, like a reassuring young Indian woman",
  natural: "warm, natural and friendly, like a young Indian woman talking",
};

type SpeakReply = {
  ok: boolean;
  error?: string;
  audioBase64?: string;
  mime?: string;
  streamed?: boolean;
  durMs?: number;
};

export type CloudSpeakDeps = {
  speak?: NonNullable<ReturnType<typeof desktopApi>>["voiceCloudSpeak"];
  ledger: UsageLedger;
  persistLedger?: () => void;
};

/** Roughly 15 characters per second of speech, used only to count audio minutes before the audio exists. */
/**
 * The identity numbers of a clause waiting for its cloud call, keyed by the exact text and the provider. The speak
 * path (`voice-library`) files them just before it asks the owner's cloud voice for the clause, and the call reads
 * them here, so the identity reaches the provider even through a caller that only passes text and pace. A key is
 * used once; the table is bounded.
 */
const identityHints = new Map<string, CloudIdentityParams>();
const HINT_LIMIT = 32;

export function rememberCloudIdentity(
  provider: string,
  text: string,
  params: CloudIdentityParams,
): void {
  if (identityHints.size >= HINT_LIMIT) {
    const oldest = identityHints.keys().next().value;
    if (oldest !== undefined) identityHints.delete(oldest);
  }
  identityHints.set(`${provider}|${text}`, params);
}

function takeCloudIdentity(provider: string, text: string): CloudIdentityParams | undefined {
  const key = `${provider}|${text}`;
  const found = identityHints.get(key);
  identityHints.delete(key);
  return found;
}

export const estimateSpeechMinutes = (text: string): number =>
  Math.max(0.02, text.length / 15 / 60);

export async function speakWithCloud(
  provider: "gemini" | "sarvam" | "azure-speech",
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
    /** A line of the talk going on now: the quickest voice model is wanted (Gemini), not the fullest. */
    fast?: boolean;
    /** A name for this line's stream: a provider that can (Gemini) sends the sound under it while it is made. */
    stream?: string;
    /** The identity numbers for this engine and language (`identityFor`); optional, so a caller that has none is unchanged. */
    identity?: CloudIdentityParams;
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
  const who = input.identity ?? takeCloudIdentity(provider, input.text);
  const request: Record<string, unknown> = {
    text: input.text,
    language: input.language,
    ...(input.sensitiveReply === true ? { sensitiveReply: true } : {}),
    ...(typeof input.pace === "number" ? { pace: input.pace } : {}),
    ...(provider === "gemini" && input.fast === true ? { fast: true } : {}),
    ...(provider === "gemini" && input.stream ? { stream: input.stream } : {}),
    ...(provider === "sarvam" && input.prefs.sarvamSpeaker
      ? { speaker: input.prefs.sarvamSpeaker }
      : {}),
  };
  if (who) {
    if (provider === "gemini") {
      if (who.voice) request["voice"] = who.voice;
      if (who.speakingStyle) request["style"] = who.speakingStyle;
    } else if (provider === "azure-speech") {
      if (who.voice) request["voice"] = who.voice;
      if (typeof who.pitchSt === "number" && who.pitchSt !== 0) request["pitchSt"] = who.pitchSt;
      if (who.speakingStyle) request["style"] = who.speakingStyle;
    } else {
      if (who.voice && !input.prefs.sarvamSpeaker) request["speaker"] = who.voice;
      if (typeof who.pitchSt === "number" && who.pitchSt !== 0)
        request["pitch"] = sarvamPitchOf(who.pitchSt);
      if (typeof who.trimDb === "number" && who.trimDb !== 0)
        request["loudness"] = sarvamLoudnessOf(who.trimDb);
    }
  }
  // The desktop bridge types the request narrowly; the main process reads the wider shape (voice-cloud.cjs `speak`).
  const out = await (
    speak as unknown as (p: string, r: Record<string, unknown>) => Promise<SpeakReply>
  )(provider, request);
  const audio = (out as { audio?: unknown }).audio;
  const release = (out as { release?: () => void }).release;
  if (out.streamed)
    return out.ok
      ? {
          ok: true,
          audioBase64: "",
          mime: "audio/pcm",
          provider,
          streamed: true,
          durMs: out.durMs ?? 0,
        }
      : {
          ok: false,
          error: out.error ?? "the voice broke off",
          streamed: true,
          durMs: out.durMs ?? 0,
        };
  if (!out.ok || (!out.audioBase64 && !audio))
    return { ok: false, error: out.error ?? "the provider returned no audio" };
  // The shared finishing step for a WAV (a streamed clip or an mp3 is left as it is; the result says which).
  const mime = out.mime ?? "audio/wav";
  let audioBase64 = out.audioBase64 ?? "";
  let finish: { applied: boolean; gainDb: number; reason: string } | undefined;
  if (who && audioBase64 && !audio && /wav/i.test(mime)) {
    const done = finishWavBase64(audioBase64, {
      targetLufs: who.targetLufs ?? -19,
      trimDb: provider === "sarvam" ? 0 : (who.trimDb ?? 0),
    });
    finish = { applied: done.applied, gainDb: done.gainDb, reason: done.reason };
    audioBase64 = done.audioBase64;
  }
  return {
    ok: true,
    audioBase64,
    mime,
    provider,
    ...(audio ? { audio } : {}),
    ...(typeof release === "function" ? { release } : {}),
    ...(finish ? { finish } : {}),
  };
}

export type CloudVoiceRow = {
  id: string;
  label: string;
  language: string;
  gender: string;
  styles: string[];
};
export type CloudVoiceList =
  { ok: true; voices: CloudVoiceRow[]; source: string } | { ok: false; error: string };

/**
 * The voices a provider offers, read at run time through the main process (which holds the key and applies the same
 * gates as speaking). The bridge for it is `voiceCloudListVoices`; a build without it says so instead of inventing a
 * list. Nothing is counted against the quota: a list is not speech.
 */
export async function listCloudVoices(
  provider: "gemini" | "sarvam" | "azure-speech",
  deps: {
    list?: (provider: string) => Promise<unknown>;
  } = {},
): Promise<CloudVoiceList> {
  const bridge = desktopApi() as unknown as {
    voiceCloudListVoices?: (provider: string) => Promise<unknown>;
  } | null;
  const list = deps.list ?? bridge?.voiceCloudListVoices;
  if (typeof list !== "function")
    return { ok: false, error: "the voice list is not available in this build" };
  try {
    const out = (await list(provider)) as
      | { ok?: boolean; error?: string; reason?: string; voices?: unknown; source?: string }
      | undefined;
    if (!out?.ok || !Array.isArray(out.voices))
      return {
        ok: false,
        error: String(out?.error ?? out?.reason ?? "the provider returned no voices"),
      };
    const voices = out.voices
      .map((raw): CloudVoiceRow | null => {
        const row = raw as Record<string, unknown> | null;
        const id =
          typeof row?.["id"] === "string"
            ? row["id"]
            : typeof row?.["name"] === "string"
              ? row["name"]
              : "";
        if (!id) return null;
        return {
          id,
          label: typeof row?.["label"] === "string" && row["label"] ? row["label"] : id,
          language: typeof row?.["language"] === "string" ? row["language"] : "",
          gender: typeof row?.["gender"] === "string" ? row["gender"] : "",
          styles: Array.isArray(row?.["styles"])
            ? (row["styles"] as unknown[]).filter((x): x is string => typeof x === "string")
            : [],
        };
      })
      .filter((row): row is CloudVoiceRow => row !== null);
    return { ok: true, voices, source: String(out.source ?? "provider") };
  } catch (error) {
    return { ok: false, error: String((error as Error)?.message || error) };
  }
}

/**
 * May a live speech-to-text stream to this provider (Sarvam, Gemini) start now? The same gates as every cloud speech call (cloud on,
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
    provider?: "sarvam" | "gemini";
  },
  ledger: UsageLedger,
): { ok: true } | { ok: false; error: string } {
  const provider = input.provider ?? "sarvam";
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
      allowedProviders: input.prefs.allowedProviders.filter((id) => id === provider),
    },
    ledger,
  );
  return decision.active === "cloud" && decision.provider?.id === provider
    ? { ok: true }
    : { ok: false, error: decision.refused.find((r) => r.id === provider)?.why ?? decision.reason };
}
