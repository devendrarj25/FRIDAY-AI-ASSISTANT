/**
 * FRIDAY · the voices of every engine, listed at run time, and Hear for any of them.
 *
 * `engineVoiceOptions` fills the voice list of one engine from where it really comes from: the keyed providers
 * through the main process (the provider's own list), the online Neural voices through the voice listing, the
 * Windows and page voices through the system, FRIDAY Voice's styles and Kokoro's voices from the engines' own
 * ids. Nothing is typed into a page. A list that cannot be read says why and offers no invented rows.
 *
 * `hearVoice` plays a short sample of one voice of one engine through the normal speaker pipeline (the same
 * refusal outside Auto and under Mute, the output device, the stop); a keyed provider's sample is asked of the
 * provider through the same gates as any cloud speech and is counted like it. Nothing is saved by hearing.
 */
import { desktopApi } from "../desktop";
import {
  billingAllowsPaidNow,
  listNeuralVoices,
  playPreviewClip,
  speakSample,
  speechBlockedReason,
  systemVoices,
} from "../voice-library";
import { LOCAL_VOICE_CHOICES } from "./friday-voice-profile";
import { identityFor, identityLanguage, DEFAULT_IDENTITY_SETTINGS } from "./identity-for";
import { listCloudVoices, speakWithCloud } from "./voice-cloud-client";
import { loadLedger, saveLedger, sanitizeCloudPrefs } from "./voice-cloud-settings";
import { preferences } from "../preferences";
import type { SpeakingEngineId } from "../tts-ladder";

export type VoiceOption = {
  id: string;
  label: string;
  language: string;
  gender: string;
  styles: string[];
};
export type VoiceOptions =
  { ok: true; voices: VoiceOption[]; source: string } | { ok: false; error: string };

/** Kokoro's voice ids as the kernel lists them (`VOICES` in `kernel/tts_kokoro.py`): two Hindi, one English. */
const KOKORO_VOICES: VoiceOption[] = [
  {
    id: "hf_alpha",
    label: "hf_alpha (Hindi, female)",
    language: "hi",
    gender: "female",
    styles: [],
  },
  { id: "hf_beta", label: "hf_beta (Hindi, female)", language: "hi", gender: "female", styles: [] },
  {
    id: "af_heart",
    label: "af_heart (English, female)",
    language: "en",
    gender: "female",
    styles: [],
  },
];

export async function engineVoiceOptions(engine: SpeakingEngineId): Promise<VoiceOptions> {
  switch (engine) {
    case "sarvam":
    case "azure-speech": {
      const out = await listCloudVoices(engine);
      return out.ok ? { ok: true, voices: out.voices, source: out.source } : out;
    }
    case "edge": {
      try {
        const list = await listNeuralVoices();
        return list.length
          ? {
              ok: true,
              source: "the online voice listing",
              voices: list.map((v) => ({
                id: v.id,
                label: v.label,
                language: identityLanguage(v.lang),
                gender: "",
                styles: [],
              })),
            }
          : { ok: false, error: "no online voice listing is available right now" };
      } catch (error) {
        return { ok: false, error: String((error as Error)?.message || error) };
      }
    }
    case "sapi":
    case "browser": {
      const voices = systemVoices();
      return voices.length
        ? {
            ok: true,
            source: "the voices of this Windows install",
            voices: voices.map((v) => ({
              id: v.name,
              label: v.name,
              language: identityLanguage(v.lang),
              gender: "",
              styles: [],
            })),
          }
        : { ok: false, error: "no system voice is installed or the page has not listed them yet" };
    }
    case "supertonic":
      return {
        ok: true,
        source: "FRIDAY Voice's own styles",
        voices: LOCAL_VOICE_CHOICES.filter((c) => c.id !== "").map((c) => ({
          id: c.id,
          label: c.label,
          language: "hi+en",
          gender: c.id.startsWith("M") ? "male" : "female",
          styles: [],
        })),
      };
    case "kokoro":
      return { ok: true, source: "Kokoro's own voice ids", voices: KOKORO_VOICES };
    default:
      return { ok: false, error: "this engine has a single voice" };
  }
}

export type HearResult = { ok: true } | { ok: false; reason: string };

const SAMPLE = {
  hi: "नमस्ते, मैं फ्राइडे हूँ। आपकी आवाज़ का यह एक छोटा नमूना है।",
  en: "Hello, this is FRIDAY. This is a short sample of my voice.",
};

/** Hear one voice of one engine through the normal speaker pipeline. Nothing is saved. */
export async function hearVoice(
  engine: SpeakingEngineId | "gemini",
  voiceId: string,
  language: "hi" | "en" = "en",
  text?: string,
): Promise<HearResult> {
  const blocked = speechBlockedReason();
  if (blocked) return { ok: false, reason: blocked };
  const line = text?.trim() || SAMPLE[language];
  const voice = preferences.getSnapshot().voice;
  if (engine === "sarvam" || engine === "azure-speech" || engine === "gemini") {
    const api = desktopApi();
    const cloud = sanitizeCloudPrefs(voice.cloudVoice);
    const keys = (await api?.voiceCloudKeyStatus?.().catch(() => null)) ?? {};
    const store = typeof localStorage === "undefined" ? null : localStorage;
    const ledger = loadLedger(store);
    const identity = identityFor(
      engine === "gemini" ? "azure-speech" : engine,
      language,
      DEFAULT_IDENTITY_SETTINGS,
    );
    const out = await speakWithCloud(
      engine,
      {
        text: line,
        language: language === "hi" ? "hi-IN" : "en-IN",
        pace: identity.rate,
        prefs: cloud,
        keys,
        mode: voice.speakerMode,
        privacyMode: voice.privacyMode === true,
        online: typeof navigator === "undefined" ? true : navigator.onLine !== false,
        billingAllowsPaid: billingAllowsPaidNow(),
        identity: {
          voice: voiceId,
          pitchSt: identity.pitchSt,
          speakingStyle: engine === "gemini" ? "" : identity.style,
        },
      },
      { ledger, persistLedger: () => saveLedger(store, ledger) },
    );
    if (!out.ok) return { ok: false, reason: out.error };
    const heard = await playPreviewClip(out.audioBase64, out.mime);
    return heard ? { ok: true } : { ok: false, reason: "the sample could not be played" };
  }
  const started = speakSample(line, {
    voiceName: engine === "edge" ? voiceId : "",
    lang: language === "hi" ? "hi-IN" : "en-IN",
    rate: voice.rate,
    pitch: voice.pitch,
    volume: voice.volume,
    kind: engine === "edge" || engine === "supertonic" ? "neural" : "system",
    previewEngine: engine,
    ...(engine === "supertonic" ? { previewStyle: voiceId } : {}),
    ...(engine !== "supertonic" ? { previewVoice: voiceId } : {}),
  });
  return started ? { ok: true } : { ok: false, reason: "FRIDAY speaks only in Auto mode, unmuted" };
}
