/**
 * FRIDAY · voice library.
 *
 * One canonical place for the voices FRIDAY can speak with:
 *   - "system" voices installed in Windows / the browser (SpeechSynthesis)
 *   - "file"  voices FRIDAY made from a recording the owner gave her
 *             (own-voices.ts; the voice itself lies in <workspace>/voices/library)
 *
 * Every entry carries its own tuning (language, rate, pitch, volume), so each
 * voice keeps the customisation it was saved with. The list lives inside the
 * preferences store, which already persists to
 * <workspace>/config/friday-preferences.json — so it survives restarts.
 */
import { applyExpression, expressionFor, pauseAfter } from "./voice-engine/expression";
import { runSpeechPipeline } from "./voice-engine/speech-pipeline";
import { splitSpokenSentences } from "./voice-engine/language-segmenter";
import {
  estimateClipMs,
  estimateWordTimes,
  PlayedTextTracker,
  type PlayedCut,
  type PlayedReply,
  type WordTime,
} from "./voice-engine/played-text";
import { DELIVERY_TAG_WORDS, stripDeliveryTags } from "./voice-engine/delivery-tags";
import { attachSpeechAudio, pulseSpeechAudio, stopSpeechAudio } from "./character/speech-audio";
import {
  bytesToPcm16,
  PcmClipPlayer,
  pcm16ToWavBase64,
  type PcmClip,
  type PcmContext,
} from "./voice-engine/pcm-clip-player";
import { echoLive } from "./voice-engine/echo-live";
import { PLAYBACK_STALL_NOTE, playbackDeadlineMs } from "./voice-engine/playback-deadline";
import { LOCAL_VOICE_STYLES, preferences, type VoiceModel } from "./preferences";
import { listAudioDevices } from "./voice-audio";
import { readFridayVoiceStatus } from "./voice-diagnostics-rows";
import { dominantScript, fallbackUtterLang, noteOutputDevices } from "./tts-ladder";
import { routeToSpeaker, type SinkTarget } from "./voice-engine/audio-devices";
import { ttsEnginePlan } from "./voice-engine/voice-choices";
import { models } from "./models-engine";
import { billing } from "./billing";
import { sanitizeCloudPrefs } from "./voice-engine/voice-cloud-settings";
import { looksSensitive } from "./brain/memory-policy";
import {
  DEFAULT_LOCAL_STYLE,
  ownerPresetStyle,
  profileVoiceStyle,
} from "./voice-engine/friday-voice-profile";
import {
  TTS_INFO,
  TtsFallbackManager,
  cloudTtsInfos,
  type TtsProvider,
  type TtsProviderInfo,
} from "./voice-engine/tts-provider";
import {
  HINDI_LIGHT_ENGINE,
  HINDI_LIGHT_MODEL_ID,
  chooseHindiLightVoice,
  hindiLightFallbackNote,
} from "./tts-ladder";
import { bestVoiceFields, presetFields, type VoicePresetId } from "./voice-presets";
import { alertsAudible } from "./settings-runtime";
import { readVoiceSurface, shouldDuck, spokenReplyAllowed } from "./voice-session";
import {
  identityFor,
  identityLanguage,
  identityVersionOf,
  moodOf,
  pitchWithExpression,
  prepareTextForEngine,
  type Identity,
  type IdentitySettings,
} from "./voice-engine/identity-for";
import {
  identitySettingsFromPrefs,
  speakingPickFromPrefs,
  type SpeakingPick,
} from "./voice-engine/voice-identity-store";
import { resolveSpeakingPick } from "./voice-engine/speaking-engines";
import { speakingNow, type SpeakingNow } from "./voice-engine/speaking-now";
import { ReplyEngineLock, retryOnce } from "./voice-engine/reply-engine";
import { GEMINI_MOOD_STYLE, rememberCloudIdentity } from "./voice-engine/voice-cloud-client";
import { finishWavBase64 } from "./voice-engine/pcm-clip-player";
import type { SpeakingEngineId } from "./tts-ladder";
import { captionWords, spokenCaptions, type ClauseCaption } from "./voice-engine/spoken-captions";
import type { PcmStream } from "./voice-engine/pcm-clip-player";
import {
  cleanOwnStyle,
  makeOwnVoice,
  removeOwnVoice,
  type OwnVoice,
  type OwnVoiceConsent,
} from "./own-voices";

export type { VoiceModel };

export type NeuralVoice = { id: string; label: string; lang: string };

type VoiceBridge = {
  neuralVoiceStatus?: () => Promise<{
    available: boolean;
    reason?: string;
    version?: string;
    fridayVoice?: unknown;
  }>;
  installNeuralVoice?: () => Promise<{ ok: boolean; error?: string; version?: string }>;
  listNeuralVoices?: () => Promise<{ available: boolean; reason?: string; voices: NeuralVoice[] }>;
  speakNeural?: (payload: {
    text: string;
    voice: string;
    rate: number;
    volume: number;
    pitch: number;
    lang?: string;
    /** The local voice style id (friday, friday-bright, friday-calm, F1 to F5, M1, M2). Ignored by cloud voices. */
    style?: string;
    /** The identity: pitch offset in semitones for FRIDAY Voice and the Windows voice (bounded to +-2). */
    pitchSt?: number;
    /** The owner's loudness trim in dB (the online voice moves it through its own volume). */
    gainDb?: number;
    /** A hash of the identity settings, so a changed voice map, mood or trim never replays an old clip. */
    identityVersion?: number;
    /** The pace for FRIDAY Voice when it differs from `rate` (its recipe multiplies its own speed). */
    localRate?: number;
    /** `system`: the owner picked the Windows voice by hand, so only that one is asked. */
    prefer?: string;
  }) => Promise<{
    ok: boolean;
    reason?: string;
    mime?: string;
    audioBase64?: string;
    engine?: string;
    cloud?: boolean;
    voice?: string;
    note?: string;
  }>;
  /** The same clause as `speakNeural`, from the local voice only, as raw 16-bit mono samples (no file, no WAV). */
  speakNeuralPcm?: (payload: {
    text: string;
    rate: number;
    lang?: string;
    style?: string;
    seq?: number;
    /** `hindi-light` asks for the optional light Hindi voice; left out, the clause is made as it always was. */
    engine?: string;
    /** The utterance this clause belongs to; `cancelNeuralPcm` for the same id drops it (running, queued or late). */
    utt?: string;
    /** True only for FRIDAY's own words in a spoken reply: the voice may act on the delivery tags in `text`. */
    trusted?: boolean;
    /** True for the first clause of a reply: the voice takes the quickest route to its first sound. */
    first?: boolean;
    /** Silence the voice leaves after this clause (milliseconds), so the pause lives in the clip. */
    pauseMs?: number;
    /** The identity: a bounded pitch offset in semitones, the owner's loudness trim, and the shared finishing step. */
    pitchSt?: number;
    gainDb?: number;
    finish?: boolean;
  }) => Promise<{
    ok: boolean;
    reason?: string;
    /** True when the utterance was cancelled: no samples, and not a failure of the voice. */
    cancelled?: boolean;
    engine?: string;
    /** Why another engine spoke than the one asked for (`hindi-light-not-installed`, `hindi-light-failed`...). */
    fallback?: string;
    voice?: string;
    sampleRate?: number;
    pcm?: ArrayLike<number> & { length: number };
    /** The voice's own word timings for this clause, when it has them. */
    wordTimes?: ReadonlyArray<{ word?: unknown; startMs?: unknown; endMs?: unknown }>;
    /** The silence the voice really left after the clause (milliseconds); absent when it left none. */
    pausedMs?: number;
  }>;
  /**
   * The same clause heard while it is made: frames come through `onNeuralPcmFrame` with the `stream` name given here,
   * the promise is the end of the stream. `text` is what is shown; `i` in a frame counts its words.
   */
  speakNeuralStream?: (payload: {
    stream: string;
    text: string;
    rate: number;
    lang?: string;
    style?: string;
    seq?: number;
    utt?: string;
    trusted?: boolean;
    first?: boolean;
    pauseMs?: number;
    pitchSt?: number;
    gainDb?: number;
  }) => Promise<StreamEnd>;
  onNeuralPcmFrame?: (listener: (frame: StreamFrame) => void) => () => void;
  /** Drop one utterance in the local voice (barge-in or stop). The worker keeps running. */
  cancelNeuralPcm?: (payload: { utt: string }) => Promise<{ ok: boolean; reason?: string }>;
  duckAudio?: (payload: {
    on: boolean;
  }) => Promise<{ ok: boolean; ducked?: boolean; reason?: string }>;
  importVoiceModel?: (payload: {
    name: string;
    dataBase64: string;
  }) => Promise<{ path: string; name: string; size: number }>;
  removeVoiceModel?: (filePath: string) => Promise<boolean>;
  listVoiceModels?: () => Promise<Array<{ path: string; name: string; size: number }>>;
};

type StreamFrame = {
  stream?: string;
  n?: number;
  pcm?: ArrayLike<number> & { length: number };
  sampleRate?: number;
  /** The voice that makes it, in the first frame. */
  engine?: string;
  words?: ReadonlyArray<{ i: number; startMs: number; said?: string }>;
};

type StreamEnd = {
  ok: boolean;
  reason?: string;
  cancelled?: boolean;
  engine?: string;
  voiceId?: string;
  fallback?: string;
  /** How many frames were sent. */
  frames?: number;
  /** Seconds of work per second of speech: under 0.5 the voice is well ahead of the speaker. */
  rtf?: number;
  pausedMs?: number;
  durMs?: number;
  /** The voice measured the word times itself; otherwise they are spread by weight. */
  measuredTimes?: boolean;
  wordTimes?: ReadonlyArray<{ word?: unknown; startMs?: unknown; endMs?: unknown; said?: unknown }>;
};

const bridge = (): VoiceBridge | null =>
  typeof window === "undefined"
    ? null
    : ((window as unknown as { friday?: VoiceBridge }).friday ?? null);

/** Voices the operating system / browser exposes right now. */
export function systemVoices(): SpeechSynthesisVoice[] {
  if (typeof window === "undefined" || !window.speechSynthesis) return [];
  try {
    return window.speechSynthesis.getVoices();
  } catch {
    return [];
  }
}

/** Chrome/Edge populate the voice list asynchronously — notify when ready. */
export function onSystemVoices(cb: (voices: SpeechSynthesisVoice[]) => void): () => void {
  if (typeof window === "undefined" || !window.speechSynthesis) return () => {};
  const synth = window.speechSynthesis;
  const emit = () => cb(systemVoices());
  emit();
  synth.addEventListener?.("voiceschanged", emit);
  return () => synth.removeEventListener?.("voiceschanged", emit);
}

const uid = () => `voice_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

function currentModels(): VoiceModel[] {
  return preferences.getSnapshot().voice.models ?? [];
}

function writeModels(models: VoiceModel[], activeId?: string) {
  preferences.setVoice({
    models,
    ...(activeId === undefined ? {} : { activeId }),
  });
  void preferences.flush();
}

/** Register a system (installed) voice as a reusable, tunable FRIDAY voice. */
export function addSystemVoice(voiceName: string, lang: string): VoiceModel {
  const base = preferences.getSnapshot().voice;
  const existing = currentModels().find((m) => m.kind === "system" && m.voiceName === voiceName);
  if (existing) {
    writeModels(currentModels(), existing.id);
    return existing;
  }
  const model: VoiceModel = {
    id: uid(),
    label: voiceName,
    kind: "system",
    voiceName,
    lang: lang || base.speechLang,
    rate: base.rate,
    pitch: base.pitch,
    volume: base.volume,
    addedAt: Date.now(),
  };
  writeModels([...currentModels(), model], model.id);
  return model;
}

/**
 * Make a voice from a sound file and speak with it from now on. The recording is checked and the voice is made on this
 * PC; a file that cannot make one is refused with the reason (thrown) and the voice in use stays as it is. `consent`
 * says it is the owner's own voice or that he has the person's permission: without it nothing is made.
 */
export async function importVoiceFile(file: File, consent: OwnVoiceConsent): Promise<VoiceModel> {
  const made = await makeOwnVoice({ file, label: file.name.replace(/\.[^.]+$/, ""), consent });
  if (!made.ok) throw new Error(made.reason);
  return adoptOwnVoice(made.voice, file.size);
}

/** One of the owner's own voices as a voice of the library, made the active one. Asked twice it stays one entry. */
export function adoptOwnVoice(
  voice: Pick<OwnVoice, "id" | "style" | "label">,
  sizeBytes = 0,
): VoiceModel {
  const held = currentModels().find((m) => m.style === voice.style);
  if (held) {
    writeModels(
      currentModels().map((m) => (m.id === held.id ? { ...m, label: voice.label } : m)),
      held.id,
    );
    return { ...held, label: voice.label };
  }
  const base = preferences.getSnapshot().voice;
  const model: VoiceModel = {
    id: uid(),
    label: voice.label,
    kind: "file",
    voiceName: voice.label,
    style: voice.style,
    ...(sizeBytes ? { sizeBytes } : {}),
    lang: base.speechLang,
    rate: base.rate,
    pitch: base.pitch,
    volume: base.volume,
    addedAt: Date.now(),
  };
  writeModels([...currentModels(), model], model.id);
  return model;
}

/** An own voice was removed: its library entry goes with it, and FRIDAY's own voice speaks again. */
export function dropOwnVoice(style: string): void {
  const gone = currentModels().filter((m) => m.style === style);
  if (!gone.length) return;
  const wasActive = gone.some((m) => m.id === preferences.getSnapshot().voice.activeId);
  writeModels(
    currentModels().filter((m) => m.style !== style),
    wasActive ? "" : undefined,
  );
}

/**
 * The style of the own voice in use, or "". A voice file saved before FRIDAY could speak with one has no style: it is
 * not a voice she can use, so her own voice speaks and `oldVoiceFileNote` says what to do.
 */
function activeOwnStyle(): string {
  const voice = preferences.getSnapshot().voice;
  const active = (voice.models ?? []).find((m) => m.id === voice.activeId);
  return active?.kind === "file" ? cleanOwnStyle(active.style) : "";
}

/** One line when the voice in use is an old file FRIDAY cannot speak with; empty otherwise. */
export function oldVoiceFileNote(): string {
  const voice = preferences.getSnapshot().voice;
  const active = (voice.models ?? []).find((m) => m.id === voice.activeId);
  return active?.kind === "file" && !cleanOwnStyle(active.style)
    ? `"${active.label}" was saved before FRIDAY could speak with a voice file. Import it again to use it; her own voice speaks now.`
    : "";
}

/** Save the tuning of one voice (language, rate, pitch, volume, label). */
export function updateVoiceModel(id: string, patch: Partial<VoiceModel>) {
  writeModels(currentModels().map((m) => (m.id === id ? { ...m, ...patch, id: m.id } : m)));
}

/** Make one voice the active FRIDAY voice for Auto mode. */
/**
 * Set how FRIDAY's voice is delivered (speed, pitch, volume). The active library voice carries its own copy of the
 * three numbers and wins over the plain preferences when it speaks, so both are written: otherwise a slider moved
 * while a library voice is active would change nothing.
 */
export function setVoiceDelivery(patch: { rate?: number; pitch?: number; volume?: number }) {
  const voice = preferences.getSnapshot().voice;
  preferences.setVoice({ ...patch, voicePreset: "custom" });
  if (voice.activeId) updateVoiceModel(voice.activeId, patch);
}

/** Set her mood ("" is Auto) and put the sliders back to neutral, for the preferences and the active library voice. */
export function applyVoicePreset(id: VoicePresetId | "") {
  const fields = presetFields(id);
  preferences.setVoice(fields);
  const voice = preferences.getSnapshot().voice;
  if (voice.activeId) {
    updateVoiceModel(voice.activeId, {
      ...(fields.rate !== undefined ? { rate: fields.rate } : {}),
      ...(fields.pitch !== undefined ? { pitch: fields.pitch } : {}),
      ...(fields.volume !== undefined ? { volume: fields.volume } : {}),
    });
  }
}

/** Back to FRIDAY's own voice on Auto mood with neutral sliders. The owner's library and his other engine picks are kept. */
export function resetToBestVoice() {
  const { supertonic: _picked, ...engineVoices } =
    preferences.getSnapshot().voice.engineVoices ?? {};
  preferences.setVoice({
    ...bestVoiceFields(),
    engineVoices,
    activeId: "",
    voiceName: "",
    speechLang: "hi-IN",
  });
}

export function selectVoiceModel(id: string) {
  const model = currentModels().find((m) => m.id === id);
  if (!model) return;
  preferences.setVoice({
    activeId: id,
    voiceName: model.voiceName,
    speechLang: model.lang,
    rate: model.rate,
    pitch: model.pitch,
    volume: model.volume,
  });
  void preferences.flush();
}

/**
 * Remove a voice; imported files are deleted from the workspace too. One of his own voices leaves the list only when it
 * is really gone from the disk: the answer is the reason when it is not, else "".
 */
export async function removeVoiceModel(id: string): Promise<string> {
  const model = currentModels().find((m) => m.id === id);
  const style = model?.kind === "file" ? cleanOwnStyle(model.style) : "";
  if (style) {
    const gone = await removeOwnVoice(style.slice("own:".length)).catch((error: unknown) => ({
      ok: false,
      code: "failed",
      reason: String((error as Error)?.message ?? error),
    }));
    // "gone": its folder was deleted by hand, so only the entry is left to take away.
    if (!gone.ok && gone.code !== "gone") return gone.reason || "The voice could not be removed";
  }
  const next = currentModels().filter((m) => m.id !== id);
  const activeId = preferences.getSnapshot().voice.activeId === id ? "" : undefined;
  writeModels(next, activeId);
  if (!style && model?.kind === "file" && model.filePath) {
    try {
      await bridge()?.removeVoiceModel?.(model.filePath);
    } catch {
      /* file already gone — the entry is removed either way */
    }
  }
  return "";
}

/* --------------------------------------------------------- neural voices */

/** Is the free edge-tts neural path usable right now (and if not, why)? */
export async function neuralVoiceStatus(): Promise<{
  available: boolean;
  reason?: string;
  version?: string;
  /** The own speech engine, as the worker reports it (read it with `readFridayVoiceStatus`). */
  fridayVoice?: unknown;
}> {
  const api = bridge();
  if (!api?.neuralVoiceStatus)
    return { available: false, reason: "Neural voices need the FRIDAY desktop app." };
  try {
    return await api.neuralVoiceStatus();
  } catch (error) {
    return { available: false, reason: (error as Error)?.message ?? "unavailable" };
  }
}

/**
 * One reading of "can FRIDAY Voice speak on this PC", the same one prewarm and Doctor use: the own engine reports
 * ready, or the worker's older flag says available, or the package row of the Install Manager says installed. The
 * reason is the local failure the worker gave (empty when its own engine is ready), so a status line can carry it.
 */
export function localVoiceReadiness(
  status: { available?: boolean; reason?: string; fridayVoice?: unknown } | null | undefined,
  packageInstalled: boolean,
): { ready: boolean; reason: string } {
  const own = readFridayVoiceStatus(status?.fridayVoice);
  const ownReady = Boolean(own && own.ready);
  const ready = ownReady || status?.available === true || packageInstalled;
  if (ownReady) return { ready, reason: "" };
  const reason = (own?.reason || status?.reason || "").trim().slice(0, 120);
  return { ready, reason };
}

/** Install edge-tts through the shared Python toolchain (free, no API key). */
export async function installNeuralVoice() {
  const api = bridge();
  if (!api?.installNeuralVoice) return { ok: false, error: "Desktop app required." };
  return api.installNeuralVoice();
}

/** Neural voices FRIDAY can speak with (Indian female voices come first). */
export async function listNeuralVoices(): Promise<NeuralVoice[]> {
  const api = bridge();
  if (!api?.listNeuralVoices) return [];
  try {
    const result = await api.listNeuralVoices();
    return result?.voices ?? [];
  } catch {
    return [];
  }
}

/** Register a neural voice as a tunable, selectable FRIDAY voice. */
export function addNeuralVoice(voice: NeuralVoice): VoiceModel {
  const base = preferences.getSnapshot().voice;
  const existing = currentModels().find((m) => m.kind === "neural" && m.voiceName === voice.id);
  if (existing) {
    writeModels(currentModels(), existing.id);
    return existing;
  }
  const model: VoiceModel = {
    id: uid(),
    label: voice.label,
    kind: "neural",
    voiceName: voice.id,
    lang: voice.lang,
    rate: base.rate,
    pitch: base.pitch,
    volume: base.volume,
    addedAt: Date.now(),
  };
  writeModels([...currentModels(), model], model.id);
  return model;
}

/**
 * The neural voice for a language. An explicit voice named by the caller (the active library voice) wins when it
 * speaks that language; otherwise the owner's own Hindi or English pick (Settings → Voice → FRIDAY's voice);
 * otherwise Swara for Hindi and Neerja for English.
 */
export function neuralVoiceFor(lang: string, preferred?: string): string {
  const hindi = /^hi/i.test(lang);
  if (preferred && /Neural$/.test(preferred)) {
    const preferredIsHindi = preferred.startsWith("hi-");
    if (preferredIsHindi === hindi) return preferred;
  }
  const own = hindi
    ? preferences.getSnapshot().voice.hindiVoice
    : preferences.getSnapshot().voice.englishVoice;
  if (own && /Neural$/.test(own) && own.startsWith(hindi ? "hi-" : "en-")) return own;
  return hindi ? "hi-IN-SwaraNeural" : "en-IN-NeerjaNeural";
}

/**
 * The online Neural voice for a language when FRIDAY Voice cannot speak and the cloud is allowed: the owner's own
 * Hindi or English pick (Swara and Neerja by default). Only the conductor's cloud rung asks for it; it is never
 * what a clause with no explicit voice gets.
 */
export function cloudFallbackVoice(lang: string): string {
  return neuralVoiceFor(lang);
}

/**
 * Cloud id for this clause. Only an explicit Neural voice (the owner's pick, or the cloud rung's fallback named by
 * the conductor) reaches the cloud: a tuning with no Neural name is FRIDAY Voice, never a silent online default.
 * Supertonic passes kind neural with an empty name. Privacy and the system path pass allowCloud false.
 */
export function cloudVoiceFor(
  tuning: { kind?: string | undefined; voiceName?: string | undefined },
  lang: string,
  allowCloud: boolean,
): string {
  if (!allowCloud) return "";
  if (tuning.kind === "file" || tuning.kind === "system") return "";
  const name = tuning.voiceName || "";
  return /Neural$/i.test(name) ? neuralVoiceFor(lang, name) : "";
}

const HINGLISH_WORDS: Record<string, string> = {
  hai: "है",
  hain: "हैं",
  hoon: "हूं",
  ho: "हो",
  nahi: "नहीं",
  nahin: "नहीं",
  kya: "क्या",
  kal: "कल",
  subah: "सुबह",
  baje: "बजे",
  bolo: "बोलो",
  bol: "बोल",
  karo: "करो",
  karna: "करना",
  chahiye: "चाहिए",
  theek: "ठीक",
  thik: "ठीक",
  haan: "हाँ",
  han: "हाँ",
  mujhe: "मुझे",
  tum: "तुम",
  aap: "आप",
  namaste: "नमस्ते",
  shukriya: "शुक्रिया",
  dhanyavad: "धन्यवाद",
  abhi: "अभी",
  lekin: "लेकिन",
  yaar: "यार",
  kholo: "खोलो",
  batao: "बताओ",
  suno: "सुनो",
  ruko: "रुको",
  chalo: "चलो",
  jao: "जाओ",
  aao: "आओ",
  aayega: "आएगा",
  kahan: "कहां",
  kab: "कब",
  kyun: "क्यों",
  kaise: "कैसे",
  accha: "अच्छा",
  achha: "अच्छा",
  bilkul: "बिल्कुल",
  zaroor: "जरूर",
  chalao: "चलाओ",
  dikhao: "दिखाओ",
  samjho: "समझो",
  me: "में",
  mein: "में",
  ka: "का",
  ki: "की",
  ke: "के",
  ko: "को",
  se: "से",
  par: "पर",
  pe: "पे",
  aur: "और",
  bhi: "भी",
  toh: "तो",
  na: "ना",
};

const HINGLISH_STRONG = new Set(
  Object.keys(HINGLISH_WORDS).filter(
    (word) =>
      ![
        "me",
        "mein",
        "ka",
        "ki",
        "ke",
        "ko",
        "se",
        "par",
        "pe",
        "aur",
        "ho",
        "na",
        "bhi",
        "toh",
      ].includes(word),
  ),
);

const SPOKEN_PROTECT =
  /(`[^`]*`|https?:\/\/\S+|\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b|[A-Za-z]:\\[^\s]+)/g;

/** A delivery tag the assistant wrote (`[warm]`, `[pause:300]`): kept whole through the word steps below. */
const SPOKEN_TAG = new RegExp(
  `\\[(?:${DELIVERY_TAG_WORDS.filter((word) => word !== "pause").join("|")}|pause(?::\\d{1,4})?)\\]`,
  "g",
);

function maskSpoken(text: string): { text: string; holes: string[] } {
  const holes: string[] = [];
  const hide = (span: string) => {
    const token = `\uE000${holes.length}\uE000`;
    holes.push(span);
    return token;
  };
  return { text: text.replace(SPOKEN_PROTECT, hide).replace(SPOKEN_TAG, hide), holes };
}

function unmaskSpoken(text: string, holes: string[]): string {
  return text.replace(/\uE000(\d+)\uE000/g, (_all, index: string) => holes[Number(index)] ?? "");
}

function clauseIsHinglish(clause: string): boolean {
  if (/[\u0900-\u097F]/.test(clause)) return true;
  return clause.split(/[^A-Za-z]+/).some((word) => HINGLISH_STRONG.has(word.toLowerCase()));
}

function applyHinglishWords(clause: string): string {
  return clause.replace(/[A-Za-z]+/g, (word) => HINGLISH_WORDS[word.toLowerCase()] ?? word);
}

/** Text with no mark for longer than a clause may be, cut between two words (nothing of it is ever left unsaid). */
function cutUnbroken(clause: string): string[] {
  if (clause.length <= CLAUSE_JOIN_CHARS) return [clause];
  const out: string[] = [];
  let line = "";
  for (const word of clause.split(/\s+/)) {
    if (line && line.length + word.length + 1 > CLAUSE_JOIN_CHARS) {
      out.push(line);
      line = "";
    }
    line = line ? `${line} ${word}` : word;
  }
  return line ? [...out, line] : out;
}

/** The voice takes 500 characters a clause (the kernel's cap); a joined clause stays well under it. */
const CLAUSE_JOIN_CHARS = 320;

/**
 * What is sent to the speaker. The screen keeps the original text (`shown`, word for word the same words).
 * Roman Hinglish words become Devanagari so Swara does not read them with an
 * English accent. Emails, URLs, code spans, paths, numbers, and unknown names
 * stay as written. A real English clause stays on the English voice.
 */
export function spokenClauses(text: string): Array<{ text: string; lang: string; shown: string }> {
  const masked = maskSpoken(text);
  const clauses = masked.text
    .split(/(?<=[।.!?,;])\s+/)
    .filter((part) => part.trim())
    .flatMap(cutUnbroken);
  const out: Array<{ text: string; lang: string; shown: string }> = [];
  // A clause of delivery tags only (`[pause:300]`) has no words to say: it leads the next clause instead.
  let lead = "";
  for (const clause of clauses.length ? clauses : [masked.text]) {
    const hindi = clauseIsHinglish(clause);
    const spoken = hindi ? applyHinglishWords(clause) : clause;
    const lang = hindi ? "hi-IN" : "en-IN";
    const found = unmaskSpoken(spoken, masked.holes).trim();
    const written = unmaskSpoken(clause, masked.holes).trim();
    if (!found) continue;
    if (!stripDeliveryTags(found).trim()) {
      lead = lead ? `${lead} ${found}` : found;
      continue;
    }
    const restored = lead ? `${lead} ${found}` : found;
    const shown = lead ? `${lead} ${written}` : written;
    lead = "";
    const last = out[out.length - 1];
    // A run of one language is one clause, up to what the voice takes in one go: a long answer is cut at its sentences.
    const full = last !== undefined && last.shown.length + shown.length > CLAUSE_JOIN_CHARS;
    if (last && last.lang === lang && !full) {
      last.text = `${last.text} ${restored}`;
      last.shown = `${last.shown} ${shown}`;
    } else out.push({ text: restored, lang, shown });
  }
  const tail = out[out.length - 1];
  if (lead && tail) {
    tail.text = `${tail.text} ${lead}`;
    tail.shown = `${tail.shown} ${lead}`;
  }
  return out.length ? out : [{ text: text.trim(), lang: "en-IN", shown: text.trim() }];
}

export type SpeechRoute = {
  engine: string;
  voiceId: string;
  lang: string;
  cloud: boolean;
  note: string;
};

const EMPTY_ROUTE: SpeechRoute = { engine: "", voiceId: "", lang: "", cloud: false, note: "" };
let speechRoute: SpeechRoute = EMPTY_ROUTE;

export function lastSpeechRoute(): SpeechRoute {
  return { ...speechRoute };
}

/** "Speaking now with": the engine and voice that really spoke the last reply, from its route and the identity. */
export function speakingNowWith(): SpeakingNow {
  const route = lastSpeechRoute();
  return speakingNow(route.engine ? route : null, identitySettingsNow());
}

export function rememberSpeechRoute(route: SpeechRoute) {
  speechRoute = {
    engine: route.engine,
    voiceId: route.voiceId,
    lang: route.lang,
    cloud: route.cloud,
    note: route.note,
  };
}

/** Shown when Windows has no female Indian voice. The chip already on screen. */
export const NO_INDIAN_VOICE =
  "No Indian voice is installed. Windows Settings, Time and language, Speech, Add voices, Hindi (India).";

/**
 * Listening stays as it is for the online default. An offline voice is named.
 * A missing Indian voice replaces the label with the install hint.
 */
export function statusWithVoice(label: string): string {
  const route = lastSpeechRoute();
  if (route.note) return route.note;
  const named = ` · ${route.voiceId}`;
  // Every clause of a reply asks again with the line that is on screen: the voice is named once.
  return route.voiceId && !route.cloud && !label.endsWith(named) ? `${label}${named}` : label;
}

/** Female Indian names first. A male or non-Indian voice is not a silent pick. */
export function pickSpokenVoice(
  voices: Array<{ name: string; lang: string }>,
  wanted: string,
): { name: string; note: string } {
  const needle = wanted.trim().toLowerCase();
  const exact = voices.find((voice) => voice.name.toLowerCase() === needle);
  if (exact) return { name: exact.name, note: "" };
  const named = voices.find((voice) => /swara|heera|kalpana|neerja/i.test(voice.name));
  if (named) return { name: named.name, note: "" };
  const partial = voices.find(
    (voice) => needle.length > 8 && voice.name.toLowerCase().includes(needle.slice(0, 18)),
  );
  if (partial && /swara|heera|kalpana|neerja/i.test(partial.name)) {
    return { name: partial.name, note: "" };
  }
  return { name: "", note: NO_INDIAN_VOICE };
}

/**
 * Split a reply into Hindi (Devanagari) and English (Latin) runs so a natural
 * Hinglish sentence is spoken by the matching neural voice per clause instead
 * of forcing the whole line into one locale.
 */
export function splitByLanguage(text: string): Array<{ text: string; lang: string }> {
  const clauses = text.split(/(?<=[।.!?,;])\s+/).filter((part) => part.trim());
  const out: Array<{ text: string; lang: string }> = [];
  for (const clause of clauses.length ? clauses : [text]) {
    const devanagari = (clause.match(/[\u0900-\u097F]/g) ?? []).length;
    const latin = (clause.match(/[A-Za-z]/g) ?? []).length;
    const lang = devanagari > latin ? "hi-IN" : "en-IN";
    const last = out[out.length - 1];
    if (last && last.lang === lang) last.text = `${last.text} ${clause.trim()}`;
    else out.push({ text: clause.trim(), lang });
  }
  return out;
}

/** When sound last came out of the speaker (a clip began, a level was read, an element advanced); 0 before any. */
let lastSoundStamp = 0;
const noteSound = () => {
  lastSoundStamp = Date.now();
};
/** The moment FRIDAY's voice was last heard coming out (0 when none yet): the supervisor's proof a speaker is alive. */
export const lastSoundAt = (): number => lastSoundStamp;

/** Set when a clip passed its deadline and the reply moved on; read once by the caller, which tells the owner. */
let playbackStall = "";
/** The line for a clip that never finished (empty when none); reading it clears it. */
export function takePlaybackStallNote(): string {
  const note = playbackStall;
  playbackStall = "";
  return note;
}

let currentAudio: HTMLAudioElement | null = null;
/** Bumped on every stop so a late neural clip from the previous turn cannot play. */
let speechGeneration = 0;
/**
 * Everything that can be waiting on speech to finish: a clip being played, a pause between two clauses. Stopping
 * calls each one, so no promise is left pending behind an interrupt and the next turn can start at once.
 */
const cancelHooks = new Set<() => void>();

/** Run `body` with a hook that ends it early; the hook is removed when `body` settles. */
function cancellable<T>(body: (settle: (value: T) => void) => () => void, onCancel: T): Promise<T> {
  return new Promise<T>((resolve) => {
    let done = false;
    let cleanup: () => void = () => undefined;
    const hook = () => finish(onCancel);
    const finish = (value: T) => {
      if (done) return;
      done = true;
      cancelHooks.delete(hook);
      try {
        cleanup();
      } catch {
        /* nothing left to clean */
      }
      resolve(value);
    };
    cancelHooks.add(hook);
    cleanup = body(finish);
    if (done) cleanup(); // settled while the body was still setting up
  });
}

/**
 * What was really heard of the reply being spoken. Every clause registers as it starts; `playedReplySnapshot()`
 * answers at any moment (a stop included) with the whole clauses played plus the words of the one in progress.
 */
const playedTracker = new PlayedTextTracker();

type ClipProbe = () => { elapsedMs: number; durMs?: number; open?: boolean } | null;

/**
 * One clause starts to play: the record of what was heard and the live caption (`spokenCaptions`) both read the same
 * player clock and the same word times, so sound, caption and memory agree on every word. `times` is one entry per
 * shown word when the voice gave them (`exact`); without them the words are spread over the clip by weight.
 */
function trackClause(
  shown: string,
  durMs: number,
  probe: ClipProbe,
  options: {
    span?: { startMs: number; endMs: number } | null;
    times?: readonly WordTime[] | null;
    exact?: boolean;
  } = {},
): {
  end: () => void;
  drop: () => void;
  /** The voice broke off after this many words: they are what was heard of it. */
  keep: (count: number) => void;
  caption: ClauseCaption;
} {
  const heard = playedTracker.startClip(
    shown,
    durMs,
    probe,
    undefined,
    options.span ?? null,
    options.times ?? null,
    options.exact === true,
  );
  const words = captionWords(shown);
  const given =
    options.exact !== true && options.times?.length === words.length ? options.times : null;
  const caption = spokenCaptions.open({
    words,
    clock: () => probe()?.elapsedMs ?? 0,
    ...(given ? { times: given } : {}),
    // Without times of their own the words are spread over the clip, once its length is known.
    ...(given || options.exact ? {} : { length: () => probe()?.durMs ?? durMs }),
  });
  return {
    end: () => {
      heard.end();
      caption.end();
    },
    drop: () => {
      heard.drop();
      caption.drop();
    },
    keep: (count) => {
      heard.keep(count);
      caption.keep(count);
    },
    caption,
  };
}

/**
 * What was heard of the reply, cut at the last clause boundary by the milliseconds the speaker really played (the
 * sample player's clock minus its output buffer). Null when the last clause did not go through the sample player:
 * then only `playedReplySnapshot()` can say. Changes nothing.
 */
export function playedReplyCut(): PlayedCut | null {
  if (!pcmPlayer || !pcmPlayedLast) return null;
  return playedTracker.heardAtMs(pcmPlayer.playedMs());
}

/**
 * The wall-clock time her scheduled speech ends, from the sample player's own queue, or null when nothing is queued
 * or the last clause did not go through the sample player. Changes nothing.
 */
export function playbackEndsAt(now = Date.now()): number | null {
  if (!pcmPlayer || !pcmPlayedLast) return null;
  try {
    const queued = pcmPlayer.stats().queuedMs;
    return queued > 0 ? now + queued : null;
  } catch {
    return null;
  }
}

/** How far FRIDAY's own voice is lowered while the owner may be talking over her (1 = not lowered). */
let duckLevel = 1;
let currentAudioVolume = 1;

/**
 * Lower her voice at once without stopping it (`on`), or bring it back. The raw-sample player ducks through its gain
 * stage, the audio element through its volume; a system voice cannot be lowered and keeps going unchanged.
 */
export function duckSpeech(on: boolean, level = 0.3): void {
  duckLevel = on ? Math.min(1, Math.max(0, level)) : 1;
  try {
    pcmPlayer?.setDuck(duckLevel);
  } catch {
    /* nothing audible to lower */
  }
  if (currentAudio) {
    try {
      currentAudio.volume = Math.min(1, Math.max(0, currentAudioVolume * duckLevel));
    } catch {
      /* the element is gone */
    }
  }
}

/** A reply of this run is about to be spoken: forget the clauses of an earlier one (`force` also for the same run). */
export function beginPlayedReply(runId: string, force = false): void {
  playedTracker.begin(runId, force);
  spokenCaptions.begin(runId, force);
}

/** The part of the current reply that was heard so far. Changes nothing. */
export function playedReplySnapshot(): PlayedReply {
  return playedTracker.snapshot();
}

/** Stop whatever FRIDAY is saying right now (neural playback or SAPI). */
export function stopSpeaking() {
  // The local voice may still be making a clause of this utterance: tell it to drop the utterance (worker stays up).
  const dead = pcmUttAsked !== "" && pcmUttAsked === utteranceId() ? pcmUttAsked : "";
  speechGeneration += 1;
  if (dead) cancelPcmUtterance(dead);
  // Before anything is paused: the clock and the audio element's position are still the moment of the stop.
  playedTracker.stop();
  spokenCaptions.stop();
  // What follows starts at its own loudness, never at a lowered one left from a hold.
  duckSpeech(false);
  try {
    window.speechSynthesis?.cancel();
  } catch {
    /* not available */
  }
  stopSpeechAudio();
  // The raw-sample player cannot pause: a stop flushes its queue and every audible source at once.
  try {
    pcmPlayer?.stop();
  } catch {
    /* nothing audible to stop */
  }
  if (currentAudio) {
    try {
      currentAudio.pause();
    } catch {
      /* already stopped */
    }
    currentAudio = null;
  }
  // Settle every pending playback and pause, and let each give back what it holds.
  for (const hook of [...cancelHooks]) {
    try {
      hook();
    } catch {
      /* one hook failing must not keep the others waiting */
    }
  }
  resetPrefetchedSpeech();
}

/** How many playbacks or pauses are waiting to be cancelled (a stuck count means a leak). */
export const pendingSpeechOperations = (): number => cancelHooks.size;

/* ------------------------------------------------------------- speaker choice */

/** The speaker the owner saved in Settings > Voice; "" is the system default. */
const savedSpeaker = (): string => preferences.getSnapshot().voice.outputDeviceId || "";

let speakerNoteText = "";

/** One line when the saved speaker could not be used and the default plays instead; empty otherwise. */
export const speakerFallbackNote = (): string => (savedSpeaker() ? speakerNoteText : "");

/** Send one playback target (an audio element or the PCM player's context) to the saved speaker. Never throws. */
async function routeSpeaker(target: SinkTarget): Promise<void> {
  try {
    const listed = await listAudioDevices();
    noteOutputDevices(listed);
    const { outputs } = listed;
    const result = await routeToSpeaker(
      target,
      savedSpeaker(),
      outputs.map((row) => ({ id: row.id, label: row.label })),
    );
    speakerNoteText = result.fellBack ? result.note : "";
  } catch {
    speakerNoteText = "";
  }
}

/** Read the output list once and remember it, so the output check names the real sink. Never throws. */
export async function refreshOutputDevices(): Promise<void> {
  try {
    noteOutputDevices(await listAudioDevices());
  } catch {
    noteOutputDevices(null);
  }
}

/**
 * The owner changed the speaker (or plugged one in or out): the speech that is playing and the PCM player move to
 * it now, and what plays next follows. A browser that cannot choose a speaker keeps the default and says so.
 */
export async function applySpeakerChoice(): Promise<void> {
  if (currentAudio) await routeSpeaker(currentAudio as unknown as SinkTarget);
  if (pcmContext) await routeSpeaker(pcmContext as unknown as SinkTarget);
  if (!currentAudio && !pcmContext && savedSpeaker()) {
    const listed = await listAudioDevices();
    noteOutputDevices(listed);
    const { outputs } = listed;
    const result = await routeToSpeaker(
      {},
      savedSpeaker(),
      outputs.map((row) => ({ id: row.id, label: row.label })),
    );
    speakerNoteText = result.fellBack ? result.note : "";
  }
}

/** Moments of one clip's playback: its samples are decoded, and its first sample is playing. */
type ClipEvents = {
  onDecoded?: (() => void) | undefined;
  onFirstSample?: (() => void) | undefined;
};

function playBase64(
  audioBase64: string,
  mime: string,
  volume: number,
  ready?: unknown,
  release?: () => void,
  heardText = "",
  events: ClipEvents = {},
): Promise<boolean> {
  // A clip that is still arriving comes as an element that is already attached to its stream and paused.
  const audio =
    (ready as HTMLAudioElement | undefined) ?? new Audio(`data:${mime};base64,${audioBase64}`);
  currentAudioVolume = Math.min(Math.max(volume, 0), 1);
  audio.volume = currentAudioVolume * duckLevel;
  currentAudio = audio;
  // Feed the desktop companion the real speech envelope for lip-sync.
  attachSpeechAudio(audio);
  // The element's own position says how much of the clause was heard when a stop comes.
  const heard = heardText
    ? trackClause(heardText, 0, () => ({
        elapsedMs: (Number(audio.currentTime) || 0) * 1000,
        ...(Number.isFinite(audio.duration) && audio.duration > 0
          ? { durMs: audio.duration * 1000 }
          : {}),
      }))
    : null;
  // true: the clip started and ended (or a stop cut it, which is not a failure); false: it never played.
  return cancellable<boolean>((finish) => {
    audio.onended = () => {
      heard?.end();
      finish(true);
    };
    audio.onerror = () => {
      heard?.drop();
      finish(false);
    };
    const failed = () => {
      heard?.drop();
      finish(false);
    };
    // A speaker that vanishes mid-clip can leave the element with neither "ended" nor "error": past the clip's own
    // length plus a grace it counts as unheard, and the reply goes on through the next voice (like a refused play()).
    let deadline: ReturnType<typeof setTimeout> | null = null;
    const armDeadline = () => {
      if (deadline !== null) clearTimeout(deadline);
      deadline = setTimeout(
        () => {
          playbackStall = PLAYBACK_STALL_NOTE;
          failed();
        },
        playbackDeadlineMs(Number(audio.duration)),
      );
    };
    const onProgress = () => noteSound();
    // Decoded: the element holds playable data ("loadeddata", or already had it). First sample: "playing", or the
    // play() promise resolving, whichever comes first. Each fires once.
    let decodedSaid = false;
    let sampleSaid = false;
    const onDecoded = () => {
      if (decodedSaid) return;
      decodedSaid = true;
      try {
        events.onDecoded?.();
      } catch {
        /* a stamp that failed never fails the clip */
      }
    };
    const onPlaying = () => {
      onDecoded();
      if (sampleSaid) return;
      sampleSaid = true;
      try {
        events.onFirstSample?.();
      } catch {
        /* a stamp that failed never fails the clip */
      }
    };
    const listen = typeof audio.addEventListener === "function";
    if (listen) {
      audio.addEventListener("loadedmetadata", armDeadline);
      audio.addEventListener("durationchange", armDeadline);
      audio.addEventListener("timeupdate", onProgress);
      audio.addEventListener("loadeddata", onDecoded);
      audio.addEventListener("playing", onPlaying);
    }
    if (Number(audio.readyState) >= 2) onDecoded();
    noteSound();
    armDeadline();
    // A saved speaker is set before the first sample; with none saved the clip plays at once, as it always did.
    if (savedSpeaker())
      void routeSpeaker(audio)
        .then(() => audio.play())
        .then(onPlaying)
        .catch(failed);
    else void Promise.resolve(audio.play()).then(onPlaying).catch(failed);
    return () => {
      // Whether it ended, failed or was cancelled: detach, stop and give the clip's resources back.
      if (deadline !== null) clearTimeout(deadline);
      if (listen) {
        audio.removeEventListener("loadedmetadata", armDeadline);
        audio.removeEventListener("durationchange", armDeadline);
        audio.removeEventListener("timeupdate", onProgress);
        audio.removeEventListener("loadeddata", onDecoded);
        audio.removeEventListener("playing", onPlaying);
      }
      audio.onended = null;
      audio.onerror = null;
      try {
        audio.pause();
      } catch {
        /* already stopped */
      }
      release?.();
      if (currentAudio === audio) currentAudio = null;
      stopSpeechAudio();
    };
  }, true);
}

/**
 * Raw-sample playback (setting `voice.pcmPlayback`, local voice only). The player is made on first use; the first
 * failure of any kind turns it off for a cool-down (30 s, doubling per failure in a row, 10 min at most) and says
 * why (`pcmPlaybackNote`), speech goes on through the page audio element, and the next try after the cool-down
 * brings it back; so a PCM problem never costs the owner a sentence and never costs the session its player.
 */
let pcmPlayer: PcmClipPlayer | null = null;
let pcmContext: PcmContext | null = null;
let pcmOffReason = "";
/** Failures since the last clip that played through the sample player, and when raw samples may be tried again. */
let pcmStrikes = 0;
let pcmRetryAt = 0;
let pcmSeq = 0;
/** Tags one page load, so an utterance id of an older page can never match this one's. */
const PAGE_TAG = Math.random().toString(36).slice(2, 8) || "p";
/** The utterance id the local voice was last asked to make a clause for ("" when none this session). */
let pcmUttAsked = "";

/** The id of the utterance being spoken now: one per speech generation (a stop starts a new one). */
const utteranceId = (): string => `${PAGE_TAG}-${speechGeneration}`;

function cancelPcmUtterance(utt: string): void {
  try {
    void Promise.resolve(bridge()?.cancelNeuralPcm?.({ utt })).catch(() => undefined);
  } catch {
    /* no bridge, or it threw: the stale clause is dropped by the playback generation anyway */
  }
}
let pcmPlayedLast = false;

const audioContextCtor = (): (new () => unknown) | null => {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    AudioContext?: new () => unknown;
    webkitAudioContext?: new () => unknown;
  };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
};

/** How long raw-sample playback stays off after this many failures in a row: 30 s, doubling, never over 10 min. */
export function pcmCoolDownMs(strikes: number): number {
  const n = Math.max(1, Math.floor(strikes));
  return Math.min(30_000 * 2 ** (n - 1), 600_000);
}

function pcmFailed(reason: string) {
  pcmStrikes += 1;
  pcmOffReason = reason.replace(/\s+/g, " ").trim().slice(0, 160) || "unknown";
  pcmRetryAt = Date.now() + pcmCoolDownMs(pcmStrikes);
}

/** Off only while the cool-down runs: after it, one more try is allowed and a success clears the record. */
const pcmCoolingDown = (): boolean => pcmOffReason !== "" && Date.now() < pcmRetryAt;

/** Why raw-sample playback is off for this session, as one line; empty while it works or the setting is off. */
export function pcmPlaybackNote(): string {
  const voice = preferences.getSnapshot().voice;
  if ((voice.pcmPlayback !== true && voice.hindiLightVoice !== true) || !pcmCoolingDown())
    return "";
  return `PCM playback is off for this session (${pcmOffReason}); speech plays through the audio element.`;
}

/** True when the last clause played through the raw-sample player. */
export const lastClipUsedPcm = (): boolean => pcmPlayedLast;

/** Forget the player and the session decision (a new session, or a test). */
export function resetPcmPlayback(): void {
  try {
    echoLive.detach();
  } catch {
    /* nothing to forget */
  }
  try {
    pcmPlayer?.dispose();
  } catch {
    /* nothing audible */
  }
  pcmPlayer = null;
  pcmContext = null;
  pcmOffReason = "";
  pcmStrikes = 0;
  pcmRetryAt = 0;
  pcmSeq = 0;
  pcmUttAsked = "";
  pcmPlayedLast = false;
}

/**
 * How much scheduled speech the speaker still has, and whether it is close to running dry (an answer is open and the
 * backlog is below the floor). Null while nothing was played through the sample player. The driver of a streamed reply
 * hands over a shorter next clause when `underrunRisk` is true; the audio is never stretched to fill the gap.
 */
export function playbackPressure(): { backlogMs: number; underrunRisk: boolean } | null {
  if (!pcmPlayer) return null;
  return { backlogMs: pcmPlayer.backlogMs(), underrunRisk: pcmPlayer.underrunRisk };
}

function getPcmPlayer(): PcmClipPlayer {
  if (pcmPlayer) return pcmPlayer;
  const Ctor = audioContextCtor();
  if (!Ctor) throw new Error("no AudioContext");
  const context = new Ctor() as PcmContext;
  pcmContext = context;
  if (savedSpeaker()) void routeSpeaker(context as unknown as SinkTarget);
  const created = new PcmClipPlayer(context, {
    // Clauses of one answer join with a short equal-power overlap and the answer fades in and out: no clicks.
    join: true,
    onLevel: (rms) => {
      // The measured loudness of the samples that are playing drives the companion's mouth.
      try {
        if (rms > 0) {
          noteSound();
          pulseSpeechAudio(Math.min(1, Math.pow(rms * 3.4, 0.72)));
        } else stopSpeechAudio();
      } catch {
        /* the companion is not on screen */
      }
    },
  });
  pcmPlayer = created;
  // The raw-sample path is the only one with a tap on what the speaker plays. With `voice.echoReference` on, the
  // microphone frames are cleaned against it; with it off this listens and keeps nothing. The page audio element
  // path has no tap: the browser's own echo cancellation is all that helps there.
  echoLive.attach(created);
  return created;
}

/**
 * The one sample player of the page, for a short line made in advance (the instant acknowledgement). It sounds through
 * the same context and the same echo reference tap as the reply, so the microphone is cleaned against it too. Null
 * when this window has no audio context.
 */
export function sharedPcmPlayer(): PcmClipPlayer | null {
  try {
    return getPcmPlayer();
  } catch {
    return null;
  }
}

/**
 * The light Hindi voice (setting `voice.hindiLightVoice`). The Models page is the source of what is installed; the
 * probe is replaceable so a test can answer without a models store. One line says when a clause asked for it and
 * another voice spoke (or it is switched on but not downloaded): `hindiLightNote`, never silent.
 */
let hindiLightProbe: (() => boolean | null) | null = null;
let hindiLightSaid = "";

export function setHindiLightInstalledProbe(probe: (() => boolean | null) | null): void {
  hindiLightProbe = probe;
}

function hindiLightInstalled(): boolean | null {
  if (hindiLightProbe) return hindiLightProbe();
  try {
    const state = models.getSnapshot();
    if (state.installed[HINDI_LIGHT_MODEL_ID]) return true;
    return state.lastScanAt ? false : null;
  } catch {
    return null;
  }
}

/** Why the light Hindi voice did not speak a line of this session, as one line; empty while it works or is off. */
export function hindiLightNote(): string {
  return preferences.getSnapshot().voice.hindiLightVoice === true ? hindiLightSaid : "";
}

/** The clause as raw samples is wanted: the setting is on, the engine is the local voice, and nothing failed yet. */
function pcmWanted(plan: SegmentPlan, tuning: SpeechTuning, api: VoiceBridge | null): boolean {
  return (
    (preferences.getSnapshot().voice.pcmPlayback === true || plan.engine !== "") &&
    !pcmCoolingDown() &&
    tuning.kind === "neural" &&
    plan.cloudVoice === "" &&
    typeof api?.speakNeuralPcm === "function" &&
    audioContextCtor() !== null
  );
}

/** The voice's own word timings, or null when it gave none or they are not usable (the words are then timed by weight). */
function engineWordTimes(raw: unknown): WordTime[] | null {
  if (!Array.isArray(raw) || !raw.length) return null;
  const out: WordTime[] = [];
  for (const item of raw as Array<{ word?: unknown; startMs?: unknown; endMs?: unknown }>) {
    const startMs = Number(item?.startMs);
    const endMs = Number(item?.endMs);
    if (typeof item?.word !== "string" || !item.word) return null;
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) return null;
    out.push({ word: item.word, startMs, endMs });
  }
  return out;
}

/** One clause as raw samples from the local voice; null (and a recorded reason) when it could not be made. */
async function makePcmClip(plan: SegmentPlan, api: VoiceBridge): Promise<SpeechClip | null> {
  pcmSeq += 1;
  const utt = utteranceId();
  pcmUttAsked = utt;
  const identity = clauseIdentity(
    plan,
    plan.engine === "kokoro"
      ? "kokoro"
      : plan.engine === HINDI_LIGHT_ENGINE
        ? "hindi-light"
        : "supertonic",
  );
  const result = await Promise.resolve(
    api.speakNeuralPcm?.({
      // The light Hindi voice and Kokoro never get a tag (they would reject the clause as not speakable): a pause
      // tag reaches them as punctuation. FRIDAY Voice keeps the tags it reads.
      text: plan.engine
        ? prepareTextForEngine(plan.text, identity.engine, { trusted: plan.trusted })
        : plan.text,
      rate: identity.rate,
      lang: plan.lang,
      style: styleFor(identity),
      // The identity: a bounded pitch offset, the owner's loudness trim and the shared finishing step.
      ...(identity.pitchSt ? { pitchSt: identity.pitchSt } : {}),
      ...(identity.gainDb ? { gainDb: identity.gainDb } : {}),
      finish: true,
      seq: pcmSeq,
      utt,
      ...(plan.engine ? { engine: plan.engine } : {}),
      // The tags travel only with FRIDAY's own words, and never to the light Hindi voice (it has no use for them).
      ...(plan.trusted && !plan.engine ? { trusted: true } : {}),
      ...(plan.first ? { first: true } : {}),
      ...(plan.pauseMs > 0 ? { pauseMs: plan.pauseMs } : {}),
    }),
  ).catch((error: unknown) => ({
    ok: false,
    reason: String((error as Error)?.message || error),
  }));
  const rate = Number((result as { sampleRate?: number } | undefined)?.sampleRate) || 0;
  const bytes = (result as { pcm?: ArrayLike<number> & { length: number } } | undefined)?.pcm;
  if (!result?.ok || !bytes || !(rate > 0)) {
    // A cancelled utterance is the stop doing its job, not a fault: no samples, and PCM playback stays on.
    if (
      (result as { cancelled?: boolean } | undefined)?.cancelled === true ||
      (result as { reason?: string } | undefined)?.reason === "cancelled"
    ) {
      return null;
    }
    const reason = String((result as { reason?: string } | undefined)?.reason || "no samples");
    // Nothing to say is not a failure of the player.
    if (!/^nothing to speak|empty-text/i.test(reason)) pcmFailed(`synthesis: ${reason}`);
    return null;
  }
  const samples = bytesToPcm16(bytes);
  if (!samples.length) {
    pcmFailed("synthesis: the voice returned no samples");
    return null;
  }
  const info = result as { engine?: string; voice?: string; fallback?: string };
  const engineTimes = engineWordTimes((result as { wordTimes?: unknown }).wordTimes);
  const paddedMs = Math.max(
    0,
    Math.min(plan.pauseMs, Number((result as { pausedMs?: unknown }).pausedMs) || 0),
  );
  if (plan.engine === HINDI_LIGHT_ENGINE) hindiLightSaid = hindiLightFallbackNote(info);
  const pinnedNote =
    plan.engine === "kokoro" && info.fallback
      ? `Kokoro could not speak (${info.fallback}); ${info.engine === "kokoro" ? "Kokoro" : "FRIDAY voice"} spoke instead.`
      : "";
  return {
    audioBase64: "",
    mime: "audio/wav",
    pcm: {
      samples,
      rate,
      ...(engineTimes ? { wordTimes: engineTimes } : {}),
      ...(paddedMs > 0 ? { paddedMs } : {}),
    },
    route: {
      engine: String(info.engine || "supertonic-3"),
      voiceId: String(info.voice || ""),
      lang: plan.lang,
      cloud: false,
      note: pinnedNote,
    },
  };
}

/** A clip that is being made: its frames as they came, and a way to hear of the next one. */
type LiveClip = {
  rate: number;
  /** Everything that arrived so far, in order. */
  frames: Array<{ samples: Int16Array; words: NonNullable<StreamFrame["words"]> }>;
  /** The end of the stream, or null while it runs. */
  ended: StreamEnd | null;
  onChange: (() => void) | null;
  /** Shown words that were not said because the voice broke off; "" when it said them all. */
  unsaid: string;
  release: () => void;
};

/** Seconds of work per second of speech of the last streamed clause: a voice well ahead of the speaker starts sooner. */
let streamRtf = 1;
const LATE_FRAMES_MS = 400;
const STREAM_FAST_RTF = 0.5;
const STREAM_FAST_HOLD_MS = 80;

/** A cloud voice can be heard while it is made: raw samples may be played and frames reach this window. */
function cloudStreamWanted(api: VoiceBridge): boolean {
  return (
    preferences.getSnapshot().voice.pcmPlayback === true &&
    !pcmCoolingDown() &&
    typeof api.onNeuralPcmFrame === "function" &&
    audioContextCtor() !== null
  );
}

/** Her local voice can be heard while it is made: the bridge has the stream and raw samples may be played. */
function streamWanted(plan: SegmentPlan, tuning: SpeechTuning, api: VoiceBridge | null): boolean {
  return (
    preferences.getSnapshot().voice.pcmPlayback === true &&
    !pcmCoolingDown() &&
    tuning.kind !== "system" &&
    !plan.forceSystem &&
    plan.engine === "" &&
    plan.cloudVoice === "" &&
    typeof api?.speakNeuralStream === "function" &&
    typeof api.onNeuralPcmFrame === "function" &&
    audioContextCtor() !== null
  );
}

/**
 * Ask for one clause as a stream. Resolves with a playable clip at its first frame, so the first word is heard long
 * before the clause is finished; null when no frame came (the caller makes the clause the older way).
 */
function makeStreamClip(plan: SegmentPlan, api: VoiceBridge): Promise<SpeechClip | null> {
  const utt = utteranceId();
  pcmUttAsked = utt;
  const identity = clauseIdentity(plan, "supertonic");
  const style = styleFor(identity);
  return listenToStream(
    api,
    { engine: "friday-live", voiceId: style, lang: plan.lang, cloud: false, note: "" },
    (stream, seq) =>
      api.speakNeuralStream?.({
        stream,
        // The words as they are shown: the voice reads Roman Hindi and numbers itself and says when each word begins.
        text: plan.trusted ? plan.source : plan.shown,
        rate: identity.rate,
        lang: plan.lang,
        style,
        seq,
        utt,
        ...(identity.pitchSt ? { pitchSt: identity.pitchSt } : {}),
        ...(identity.gainDb ? { gainDb: identity.gainDb } : {}),
        ...(plan.trusted ? { trusted: true } : {}),
        ...(plan.first ? { first: true } : {}),
      }) ?? Promise.resolve(null),
  );
}

/**
 * One clause that is heard while it is made, by whichever voice sends frames under a stream's name (the voice of this PC,
 * or a cloud voice through the main process). `ask` starts it and settles with its end. `wordsFor` gives the words of
 * the first frame a schedule when the voice names no word times itself.
 */
function listenToStream(
  api: VoiceBridge,
  route: SpeechRoute,
  ask: (stream: string, seq: number) => Promise<StreamEnd | null>,
  wordsFor?: () => NonNullable<StreamFrame["words"]>,
): Promise<SpeechClip | null> {
  pcmSeq += 1;
  const seq = pcmSeq;
  const stream = `${PAGE_TAG}-s${seq}`;
  return new Promise<SpeechClip | null>((resolve) => {
    const live: LiveClip = {
      rate: 0,
      frames: [],
      ended: null,
      onChange: null,
      unsaid: "",
      release: () => {
        off();
        live.onChange = null;
        live.frames = [];
      },
    };
    const off =
      api.onNeuralPcmFrame?.((frame) => {
        if (frame?.stream !== stream || !frame.pcm) return;
        if (Number(frame.sampleRate) > 0) live.rate = Number(frame.sampleRate);
        if (!(live.rate > 0)) return;
        if (frame.engine) route.engine = frame.engine;
        live.frames.push({
          samples: bytesToPcm16(frame.pcm),
          words: frame.words ?? (live.frames.length === 0 ? (wordsFor?.() ?? []) : []),
        });
        if (live.frames.length === 1)
          resolve({ audioBase64: "", mime: "audio/wav", live, route, release: live.release });
        live.onChange?.();
        if (waiting && live.frames.length >= waiting.count) waiting.settle();
      }) ?? (() => undefined);
    /** The answer overtook its last frames on the way here: they are waited for, a moment at most. */
    let waiting: { count: number; settle: () => void } | null = null;
    const over = (end: StreamEnd) => {
      const count = Number(end.frames) || 0;
      if (end.ok && live.frames.length < count) {
        const settle = () => {
          clearTimeout(timer);
          waiting = null;
          closed(end);
        };
        const timer = setTimeout(settle, LATE_FRAMES_MS);
        waiting = { count, settle };
        return;
      }
      closed(end);
    };
    const closed = (end: StreamEnd) => {
      off();
      if (end.ok) {
        if (Number(end.rtf) > 0) streamRtf = Number(end.rtf);
        route.engine = String(end.engine || route.engine);
        route.voiceId = String(end.voiceId || route.voiceId);
      } else if (!end.cancelled && end.reason !== "cancelled" && live.frames.length) {
        route.note = `Her voice stopped in the middle of a line (${end.reason || "no reason"}).`;
      }
      live.ended = end;
      if (!live.frames.length) resolve(null);
      live.onChange?.();
    };
    ask(stream, seq).then(
      (end) => over(end ?? { ok: false, reason: "no answer" }),
      (error: unknown) => over({ ok: false, reason: String((error as Error)?.message || error) }),
    );
  });
}

/** The same sound through the page audio element, once it is made: for a window whose sample player cannot start. */
async function liveAsWav(
  live: LiveClip,
  volume: number,
  stale: () => boolean,
  shown: string,
  events: ClipEvents,
): Promise<boolean> {
  if (!live.ended)
    await cancellable<void>((finish) => {
      live.onChange = () => {
        if (live.ended) finish();
      };
      return () => {
        live.onChange = null;
      };
    }, undefined);
  if (stale()) return true;
  const total = live.frames.reduce((sum, frame) => sum + frame.samples.length, 0);
  const all = new Int16Array(total);
  let at = 0;
  for (const frame of live.frames) {
    all.set(frame.samples, at);
    at += frame.samples.length;
  }
  return playBase64(
    pcm16ToWavBase64(all, live.rate),
    "audio/wav",
    volume,
    undefined,
    live.release,
    shown,
    { onDecoded: events.onDecoded, onFirstSample: events.onFirstSample },
  );
}

/**
 * Play a clip that is still being made. Word times arrive with the sound and go straight to the caption and to the
 * record of what was heard. False when it never sounded, so the clause is said again by the next voice.
 */
async function playLiveClip(
  live: LiveClip,
  volume: number,
  stale: () => boolean,
  shown: string,
  options: { gapMs?: number; early?: boolean } & ClipEvents = {},
): Promise<boolean> {
  let playing: PcmStream;
  try {
    const player = getPcmPlayer();
    await player.ready();
    if (stale()) return true;
    const onFirstSample = options.onFirstSample;
    playing = player.openStream(live.rate, volume, {
      gapMs: Math.max(0, Math.round(options.gapMs ?? 0)),
      ...(streamRtf < STREAM_FAST_RTF ? { holdMs: STREAM_FAST_HOLD_MS } : {}),
      onFirst: (inMs) => {
        options.onDecoded?.();
        if (onFirstSample) setTimeout(() => onFirstSample(), inMs);
      },
    });
  } catch (error) {
    pcmFailed(`playback: ${String((error as Error)?.message || error)}`);
    pcmPlayedLast = false;
    return stale() ? true : liveAsWav(live, volume, stale, shown, options);
  }
  pcmPlayedLast = true;
  pcmStrikes = 0;
  pcmOffReason = "";
  const words = captionWords(shown);
  const times: WordTime[] = [];
  const track = trackClause(
    shown,
    0,
    () => ({ elapsedMs: playing.playedMs(), durMs: playing.durationMs, open: !playing.closed }),
    { times, exact: true },
  );
  const begins = (i: number, startMs: number, said?: string) => {
    if (i < times.length || i >= words.length) return;
    // A word ends where the next one begins; one the voice ran over begins with its neighbour.
    const last = times[times.length - 1];
    if (last) last.endMs = startMs;
    while (times.length <= i)
      times.push({
        word: words[times.length]!,
        startMs,
        endMs: times.length < i ? startMs : Infinity,
      });
    track.caption.begins(i, startMs, said);
  };
  return cancellable<boolean>((finish) => {
    let taken = 0;
    let natural = false;
    let handedOver = false;
    let lead: ReturnType<typeof setTimeout> | null = null;
    const feed = () => {
      if (stale()) return;
      try {
        while (taken < live.frames.length) {
          const frame = live.frames[taken]!;
          taken += 1;
          for (const word of frame.words) begins(word.i, word.startMs, word.said);
          playing.push(frame.samples);
        }
        if (!live.ended || playing.closed) return;
        const rows = live.ended.wordTimes;
        if (live.ended.ok && rows?.length === words.length) {
          const clean = rows.map((row) => ({
            startMs: Number(row.startMs) || 0,
            endMs: Number(row.endMs) || 0,
            said: typeof row.said === "string" ? row.said : "",
          }));
          times.splice(0, times.length, ...clean.map((row, k) => ({ ...row, word: words[k]! })));
          track.caption.times(clean);
        } else {
          // The voice broke off: the word it was at is said again by the clause that follows, so it is not kept here.
          const said = live.ended.ok ? words.length : Math.max(0, times.length - 1);
          const last = times[times.length - 1];
          if (last) last.endMs = playing.durationMs;
          if (said < words.length) {
            times.length = Math.min(times.length, said);
            track.keep(said);
            live.unsaid = words.slice(said).join(" ");
          }
        }
        playing.end();
        // With another clause waiting, hand over just before this one ends, so the next is laid right behind it.
        if (options.early && live.ended.ok)
          lead = setTimeout(
            () => {
              handedOver = true;
              finish(true);
            },
            Math.max(0, playing.remainingMs() - PCM_HANDOVER_LEAD_MS),
          );
      } catch (error) {
        pcmFailed(`playback: ${String((error as Error)?.message || error)}`);
        track.drop();
        finish(false);
      }
    };
    void playing.ended.then(() => {
      natural = true;
      if (!stale()) track.end();
      finish(true);
    });
    live.onChange = feed;
    feed();
    return () => {
      live.onChange = null;
      if (lead !== null) clearTimeout(lead);
      if (!natural && !handedOver) playing.stop();
      if (natural || !handedOver) live.release();
    };
  }, true);
}

/**
 * Play a raw-sample clip through the gapless scheduler. If the player cannot start (no audio context, a refused
 * clip) this clause is played from the same samples through the audio element, and PCM playback stays off.
 */
async function playPcmClip(
  clip: SpeechClip,
  volume: number,
  stale: () => boolean,
  heardText = "",
  options: { gapMs?: number; early?: boolean } & ClipEvents = {},
): Promise<boolean> {
  const pcm = clip.pcm;
  if (!pcm) return true;
  let playing: PcmClip;
  let endsInMs = 0;
  try {
    const player = getPcmPlayer();
    await player.ready();
    if (stale()) return true;
    // The pause before this clause is silence in the scheduler: it is never crossfaded into the clause before.
    const gapMs = Math.max(0, Math.round(options.gapMs ?? 0));
    playing = player.start(pcm.samples, pcm.rate, volume, gapMs > 0 ? { gapMs } : {});
    endsInMs = player.backlogMs();
    // Raw samples need no decoding: they are ready the moment the player takes them. The first sample sounds when
    // the scheduler reaches it, plus the output latency (`firstSampleInMs`), not when the clip was handed over.
    options.onDecoded?.();
    const onFirstSample = options.onFirstSample;
    if (onFirstSample) setTimeout(() => onFirstSample(), playing.firstSampleInMs);
  } catch (error) {
    pcmFailed(`playback: ${String((error as Error)?.message || error)}`);
    pcmPlayedLast = false;
    if (stale()) return true;
    return playBase64(
      pcm16ToWavBase64(pcm.samples, pcm.rate),
      "audio/wav",
      volume,
      undefined,
      undefined,
      heardText,
      { onDecoded: options.onDecoded, onFirstSample: options.onFirstSample },
    );
  }
  pcmPlayedLast = true;
  pcmStrikes = 0;
  pcmOffReason = "";
  // The audio clock of the sample player says how much of the clause has been played.
  // The voice's own word times when it gave them; otherwise the words are timed by weight over the speech itself
  // (the pause the voice left after the clause is not speech).
  const speechMs = Math.max(0, playing.durationMs - (pcm.paddedMs ?? 0));
  const heard = heardText
    ? trackClause(
        heardText,
        playing.durationMs,
        () => ({ elapsedMs: playing.playedMs(), durMs: playing.durationMs }),
        { span: playing.span, times: pcm.wordTimes ?? estimateWordTimes(heardText, speechMs) },
      )
    : null;
  return cancellable<boolean>((finish) => {
    let natural = false;
    let handedOver = false;
    let lead: ReturnType<typeof setTimeout> | null = null;
    void playing.ended.then(() => {
      natural = true;
      if (!stale()) heard?.end();
      finish(true);
    });
    // With another clause waiting, hand over just before this one ends so the next is scheduled while this tail is
    // still queued: the two join with an overlap, not a gap. The last clause is awaited to its real end.
    if (options.early) {
      lead = setTimeout(
        () => {
          handedOver = true;
          finish(true);
        },
        Math.max(0, endsInMs - PCM_HANDOVER_LEAD_MS),
      );
    }
    return () => {
      if (lead !== null) clearTimeout(lead);
      // A stop or a newer reply: cut the queue and every audible source. A clip that ended by itself, or was handed
      // over to the next one, is left alone (a stop flushes the queue anyway).
      if (!natural && !handedOver) playing.stop();
    };
  }, true);
}

/** How long before the end of a clause the next one is handed to the scheduler (longer than the join overlap). */
const PCM_HANDOVER_LEAD_MS = 160;

function playWavClip(
  clip: SpeechClip,
  volume: number,
  heardText = "",
  events: ClipEvents = {},
): Promise<boolean> {
  pcmPlayedLast = false;
  return playBase64(
    clip.audioBase64,
    clip.mime,
    volume,
    clip.audio,
    clip.release,
    heardText,
    events,
  );
}

/** A pause between two clauses that a stop cuts short. */
const pauseSpeech = (ms: number): Promise<void> =>
  cancellable<void>((finish) => {
    const timer = setTimeout(() => finish(), ms);
    return () => clearTimeout(timer);
  }, undefined);

function duckOthers(speaking: boolean) {
  const api = bridge();
  if (!api?.duckAudio) return;
  const enabled = preferences.getSnapshot().voice.duckOthers !== false;
  const on = shouldDuck({ enabled, speaking, quiet: !alertsAudible() });
  void api.duckAudio({ on }).catch(() => undefined);
}

/** A pinned engine (Settings > Voice) takes the owner's cloud clip maker out of the line: nothing online is asked. */
/** The manual engine pick of one Settings preview (`speakSample`), in force only while that one sample is made. */
let previewPick: SpeakingPick = "auto";
/** The voice a Settings preview asks for on that engine (not saved); "" for none. */
let previewVoiceId = "";

/**
 * The voice identity settings right now: the owner's pace, pitch, mood, per-engine voices and loudness trim. A
 * library voice that carries its own pace or pitch (`tuning`) keeps it. The keyed voices' own picks come from the
 * cloud voice choice.
 */
function identitySettingsNow(tuning?: { rate: number; pitch: number }): IdentitySettings {
  const voice = preferences.getSnapshot().voice;
  const base = identitySettingsFromPrefs(voice as unknown as Record<string, unknown>);
  let cloud = { sarvamSpeaker: "", azureVoice: "" };
  try {
    const prefs = sanitizeCloudPrefs(voice.cloudVoice);
    cloud = { sarvamSpeaker: prefs.sarvamSpeaker, azureVoice: prefs.azureVoice };
  } catch {
    /* the cloud choice is optional */
  }
  // A preview hears one voice of one engine before it is saved: it stands in for the per-engine voice map.
  const engineVoices =
    previewPick !== "auto" && previewVoiceId
      ? { ...base.engineVoices, [previewPick]: { hi: previewVoiceId, en: previewVoiceId } }
      : base.engineVoices;
  return {
    ...base,
    ...cloud,
    engineVoices,
    ...(tuning
      ? {
          rate: tuning.rate,
          pitchSt: identitySettingsFromPrefs({ pitch: tuning.pitch }).pitchSt,
        }
      : {}),
  };
}

/** The style a clause is asked for: a Settings preview's, else the identity's (the mood's recipe or the preset). */
const styleFor = (identity: Identity): string => previewStyle || activeOwnStyle() || identity.style;

/** The manual engine pick in force: a preview's, else the stored one ("auto" keeps the ladder). */
function manualPick(): SpeakingPick {
  if (previewPick !== "auto") return previewPick;
  return speakingPickFromPrefs(
    preferences.getSnapshot().voice as unknown as Record<string, unknown>,
  );
}

/** What the owner's voice engine pick and voice mode allow for this line right now. */
function ttsPlanNow() {
  const voice = preferences.getSnapshot().voice;
  const manual = resolveSpeakingPick(manualPick(), {
    privacyMode: voice.privacyMode === true,
    mode: voice.speakerMode,
  });
  const plan = manual
    ? {
        cloud: manual.cloud,
        neural: manual.neural,
        ...(manual.engine ? { engine: manual.engine } : {}),
        forceSystem: manual.forceSystem,
        edgeFirst: manual.edgeFirst,
        note: manual.note,
      }
    : {
        ...ttsEnginePlan(voice.ttsEngine, voice.speakerMode),
        forceSystem: false,
        edgeFirst: false,
        note: "",
      };
  // Privacy mode keeps the voice on this PC whatever is picked.
  return voice.privacyMode === true ? { ...plan, cloud: false } : plan;
}

/** The Kokoro row of the voice ladder: a local voice, never an online one. */
const KOKORO_INFO: TtsProviderInfo = {
  id: "kokoro",
  label: "the Kokoro voice",
  kind: "local",
  languages: ["en", "hi"],
  cost: "free",
  privacy: "on-device",
};

function pinnedEngine(tuning: SpeechTuning, pick: { cloud: boolean }): SpeechTuning {
  if (pick.cloud || !tuning.cloudClip) return tuning;
  const { cloudClip: _dropped, cloudProvider: _with, ...rest } = tuning;
  void _dropped;
  void _with;
  return rest;
}

/**
 * Speak with the best available voice: local Supertonic or a selected cloud
 * Neural voice first, then the installed SAPI/browser voices.
 * Returns the source that actually produced sound.
 * Local audio plays through the page audio element so the one capture graph
 * can cancel its echo.
 */
type SpeechTuning = {
  voiceName: string;
  lang: string;
  rate: number;
  pitch: number;
  volume: number;
  kind?: VoiceModel["kind"] | undefined;
  allowCloud?: boolean;
  /** Per-clause expression. Off keeps the owner's settings exactly (the pauses stay). */
  expressive?: boolean;
  /**
   * The text is FRIDAY's own words in a spoken reply, so its delivery tags (`[warm]`, `[pause:300]`) may shape the
   * voice. Absent or false: every tag is removed before anything is made, whatever the text says.
   */
  deliveryTags?: boolean;
  /** Which provider `cloudClip` speaks with (voice-setup.ts `cloudSpeakerFor`); absent reads the stored pick. */
  cloudProvider?: "gemini" | "sarvam" | "azure-speech";
  /**
   * An owner-chosen cloud speech provider (a Gemini, Sarvam or Azure voice). Asked first for each clause;
   * null means "not this time" and the normal ladder takes over.
   */
  cloudClip?: (
    text: string,
    lang: string,
    /** `stream`: a name under which the sound may be sent while it is made (the answer is then `streamed`). */
    tone: { rate: number; pitch: number; volume: number; stream?: string },
  ) => Promise<{
    streamed?: { ok: boolean; durMs: number; reason?: string };
    audioBase64: string;
    mime: string;
    engine: string;
    voice?: string;
    /** A paused audio element fed by a stream; played instead of the base64 clip. */
    audio?: unknown;
    /** Gives back the stream, buffers and object URL of `audio` when the clip is dropped or cancelled. */
    release?: () => void;
  } | null>;
};

type SpeechClip = {
  audioBase64: string;
  mime: string;
  route: SpeechRoute;
  /** The ladder slot that made it (`cloud-clip` or the local engine id): the engine the rest of the reply keeps. */
  slot?: string;
  audio?: unknown;
  release?: () => void;
  /** The local voice still being made: played while it arrives. */
  live?: LiveClip;
  /** Raw samples from the local voice (setting `voice.pcmPlayback`); played by the scheduler, not the audio element. */
  pcm?: {
    samples: Int16Array;
    rate: number;
    /** The voice's own word timings, when it has them. */
    wordTimes?: readonly WordTime[];
    /** Milliseconds of silence the voice left at the end of the clip. */
    paddedMs?: number;
  };
};

type SegmentPlan = {
  /** What the voice is asked to say. Holds delivery tags only for FRIDAY's own words (`trusted`). */
  text: string;
  /** The same words with every delivery tag removed: what is heard, sent to a cloud voice or checked. */
  plain: string;
  /** The words as the page shows them (Roman Hindi stays Roman), one for one the words of `plain`. */
  shown: string;
  /** `shown` with its delivery tags, for the voice that reads the shown words itself. */
  source: string;
  /** `text` carries delivery tags the voice may act on. */
  trusted: boolean;
  /** The first clause of a reply: the voice takes the quickest route to its first sound. */
  first: boolean;
  /** Silence left after this clause inside the clip (0 for the last clause). */
  pauseMs: number;
  lang: string;
  cloudVoice: string;
  rate: number;
  pitch: number;
  volume: number;
  pauseAfterMs: number;
  /** The clause's own pitch expression (a question rises a little), as a multiplier; the identity adds it to its offset. */
  exprPitch: number;
  /** `hindi-light` when this clause asks the local voice op for the light Hindi voice; otherwise empty. */
  engine: string;
  /** The owner picked the Windows voice by hand: only the system voice is asked, nothing else. */
  forceSystem: boolean;
  /** The settings this clause was planned with (identity numbers are read from them at each speak path). */
  settings: IdentitySettings;
  key: string;
};

/** The engine id a planned clause is made by first (the identity numbers are asked for this one). */
function planEngineOf(plan: SegmentPlan): SpeakingEngineId {
  if (plan.forceSystem) return "sapi";
  if (plan.cloudVoice) return "edge";
  if (plan.engine === HINDI_LIGHT_ENGINE) return "hindi-light";
  if (plan.engine === "kokoro") return "kokoro";
  return "supertonic";
}

/** The identity of a clause on one engine (the numbers the speak path sends). */
function clauseIdentity(
  plan: SegmentPlan,
  engine: SpeakingEngineId = planEngineOf(plan),
): Identity {
  return identityFor(engine, plan.lang, plan.settings, { rate: plan.rate });
}

const round2 = (value: number): number => Math.round(value * 100) / 100;

/** What each clause of a reply will sound like: its language, its voice and its small expression. */
function planSegments(
  segments: Array<{ text: string; lang: string; shown: string }>,
  tuning: SpeechTuning,
  allowCloud: boolean,
  firstClause = false,
): SegmentPlan[] {
  return segments.map((clause, index) => {
    // Only FRIDAY's own words keep their tags; a tag in anything else is text to remove, never a cue.
    const plain = stripDeliveryTags(clause.text);
    const trusted = tuning.deliveryTags === true && plain !== clause.text;
    const segment = { text: plain, lang: clause.lang };
    const expression =
      tuning.expressive === false
        ? {
            kind: "plain" as const,
            rate: 1,
            pitch: 1,
            volume: 1,
            pauseAfterMs: pauseAfter(segment.text),
          }
        : expressionFor(segment.text);
    const tone = applyExpression(tuning, expression);
    const settings = identitySettingsNow(tuning);
    const pickNow = ttsPlanNow();
    // The owner picked the online Neural voice by hand: it is the first choice for every clause, named by the
    // identity (the per-engine voice map, then the owner's own Hindi or English pick, then Swara and Neerja).
    const cloudVoice =
      allowCloud && pickNow.edgeFirst && tuning.kind !== "file" && tuning.kind !== "system"
        ? identityFor("edge", segment.lang, settings).voiceId
        : cloudVoiceFor(tuning, segment.lang, allowCloud);
    const light = chooseHindiLightVoice({
      enabled: preferences.getSnapshot().voice.hindiLightVoice === true,
      installed: hindiLightInstalled(),
      local: tuning.kind === "neural" && cloudVoice === "",
      lang: segment.lang,
      text: segment.text,
    });
    if (light.note) hindiLightSaid = light.note;
    // An engine the owner pinned (Settings > Voice) is asked for by name on every local clause.
    const pinned = tuning.kind === "neural" && cloudVoice === "" ? (ttsPlanNow().engine ?? "") : "";
    const engine = pinned || (light.use ? HINDI_LIGHT_ENGINE : "");
    return {
      text: trusted ? clause.text : plain,
      plain,
      shown: stripDeliveryTags(clause.shown),
      source: clause.shown,
      trusted,
      first: firstClause && index === 0,
      pauseMs: index < segments.length - 1 ? expression.pauseAfterMs : 0,
      lang: segment.lang,
      cloudVoice,
      rate: tone.rate,
      pitch: tone.pitch,
      volume: tone.volume,
      pauseAfterMs: expression.pauseAfterMs,
      exprPitch: expression.pitch,
      engine,
      forceSystem: pickNow.forceSystem,
      settings,
      key: JSON.stringify([
        trusted ? clause.text : plain,
        segment.lang,
        cloudVoice,
        round2(tone.rate),
        round2(tone.pitch),
        round2(tone.volume),
        Boolean(tuning.cloudClip),
        localStyle(),
        ...(engine ? [engine] : []),
        // The identity (voice map, mood, trim, pitch) and the manual pick are part of the clip's identity.
        identityVersionOf(settings),
        manualPick(),
      ]),
    };
  });
}

/**
 * The style the local voice is asked for: an explicit preset the owner picked, else the profile's own style, else
 * FRIDAY's own voice ("friday"). A preview (`speakSample` with a style) overrides it for that one sample only.
 */
function localStyle(): string {
  if (previewStyle) return previewStyle;
  const own = activeOwnStyle();
  if (own) return own;
  const voice = preferences.getSnapshot().voice;
  // The identity names the local voice: the owner's preset, else the mood's recipe (FRIDAY's own voice by default).
  return (
    identityFor("supertonic", "en", identitySettingsNow()).style ||
    ownerPresetStyle(voice) ||
    profileVoiceStyle(voice, "supertonic") ||
    DEFAULT_LOCAL_STYLE
  );
}

/** The local voice style a clause would be spoken with right now (the warm-up uses the same one). */
export function activeLocalStyle(): string {
  return localStyle();
}

/** The style a Settings preview asks for, set only while that one sample is made. */
let previewStyle = "";

/** A previewed style id as the engine gets it: a listed id ("" is the FRIDAY voice), or "" for no override. */
export function previewStyleToken(asked: unknown): string {
  if (typeof asked !== "string") return "";
  if (cleanOwnStyle(asked)) return cleanOwnStyle(asked);
  const known = (LOCAL_VOICE_STYLES as readonly string[]).includes(asked);
  return known ? asked || DEFAULT_LOCAL_STYLE : "";
}

/** The cloud voice the owner picked, for one clause; null when it gave nothing. */
async function cloudClipOf(plan: SegmentPlan, tuning: SpeechTuning): Promise<SpeechClip | null> {
  if (!tuning.cloudClip) return null;
  let provider: "gemini" | "sarvam" | "azure-speech" | "" = "";
  let streaming = false;
  try {
    const prefs = sanitizeCloudPrefs(preferences.getSnapshot().voice.cloudVoice);
    provider = tuning.cloudProvider ?? prefs.speakWith;
    streaming = prefs.streaming && provider !== "gemini";
  } catch {
    /* the cloud choice is read by the clip maker itself too */
  }
  // The identity of this keyed voice: its pace, pitch, voice id and style, with `[pause:N]` left for the main
  // process to turn into a break (a streamed clause gets plain text, so no tag can ever be read aloud there).
  const engine: SpeakingEngineId =
    provider === "azure-speech" || provider === "gemini" ? "azure-speech" : "sarvam";
  const identity = clauseIdentity(plan, engine);
  const text = streaming
    ? plan.plain
    : prepareTextForEngine(plan.text, engine, { trusted: plan.trusted });
  if (provider) {
    rememberCloudIdentity(provider, text, {
      // Gemini has voices and moods of its own: the main process reads the owner's pick, the mood goes as words.
      voice: provider === "gemini" ? "" : identity.voiceId,
      pitchSt: pitchWithExpression(identity, plan.exprPitch),
      speakingStyle:
        provider === "gemini" ? GEMINI_MOOD_STYLE[moodOf(plan.settings)] : identity.style,
      trimDb: identity.gainDb,
      targetLufs: identity.finish.targetLufs,
    });
  }
  const tone = { rate: identity.rate, pitch: plan.pitch, volume: plan.volume };
  const api = bridge();
  const got: { clip: Awaited<ReturnType<NonNullable<SpeechTuning["cloudClip"]>>> } = { clip: null };
  if (provider === "gemini" && api && cloudStreamWanted(api)) {
    const heard = await listenToStream(
      api,
      { engine: provider, voiceId: "", lang: plan.lang, cloud: true, note: "" },
      async (stream) => {
        got.clip = await tuning.cloudClip!(text, plan.lang, { ...tone, stream }).catch(() => null);
        const end = got.clip?.streamed;
        if (!end) return { ok: false, reason: "not streamed" };
        const durMs = end.durMs;
        return {
          ok: end.ok,
          durMs,
          ...(end.reason ? { reason: end.reason } : {}),
          ...(end.ok ? { wordTimes: estimateWordTimes(plan.shown, durMs) } : {}),
        };
      },
      () =>
        estimateWordTimes(plan.shown, estimateClipMs(plan.shown)).map(({ startMs }, i) => ({
          i,
          startMs,
        })),
    );
    // With no frame at all the provider made the whole line instead (or refused it): the clip below.
    if (heard) return heard;
  } else got.clip = await tuning.cloudClip(text, plan.lang, tone).catch(() => null);
  const cloud = got.clip;
  if (!cloud?.audioBase64 && !cloud?.audio) return null;
  return {
    audioBase64: cloud.audioBase64,
    mime: cloud.mime,
    ...(cloud.audio ? { audio: cloud.audio } : {}),
    ...(cloud.release ? { release: cloud.release } : {}),
    route: {
      engine: cloud.engine,
      voiceId: cloud.voice ?? identity.voiceId,
      lang: plan.lang,
      cloud: true,
      note: "",
    },
  };
}

/** The voice op of this PC for one clause: raw samples first when wanted, then a WAV (or the online voice's file). */
async function localClipOf(
  plan: SegmentPlan,
  tuning: SpeechTuning,
  api: VoiceBridge | null,
): Promise<SpeechClip | null> {
  if (api && streamWanted(plan, tuning, api)) {
    const utterance = utteranceId();
    const live = await makeStreamClip(plan, api);
    if (live) return live;
    if (utterance !== utteranceId()) return null;
  }
  if (api && pcmWanted(plan, tuning, api)) {
    const utterance = utteranceId();
    const raw = await makePcmClip(plan, api);
    if (raw) return raw;
    // Stopped meanwhile: a stale clause is not made again as a WAV.
    if (utterance !== utteranceId()) return null;
    // The clause is made again below, as a WAV, by the path that always worked.
  }
  if (!api?.speakNeural) return null;
  const edge = clauseIdentity(plan, "edge");
  const local = clauseIdentity(plan, "supertonic");
  const system = clauseIdentity(plan, "sapi");
  const result = await api
    .speakNeural({
      // The online voice reads a pause tag as punctuation; the Windows voice gets it as a break (main process).
      text: plan.cloudVoice
        ? prepareTextForEngine(plan.text, "edge", { trusted: plan.trusted })
        : plan.forceSystem
          ? prepareTextForEngine(plan.text, "sapi", { trusted: plan.trusted })
          : plan.plain,
      voice: plan.cloudVoice,
      rate: plan.cloudVoice ? edge.rate : local.rate,
      localRate: local.rate,
      volume: plan.volume,
      pitch: plan.cloudVoice ? 2 ** (pitchWithExpression(edge, plan.exprPitch) / 12) : plan.pitch,
      pitchSt: plan.forceSystem ? pitchWithExpression(system, plan.exprPitch) : local.pitchSt,
      gainDb: edge.gainDb,
      identityVersion: edge.version,
      lang: plan.lang,
      style: styleFor(local),
      ...(plan.forceSystem ? { prefer: "system" } : {}),
    })
    .catch(() => null);
  if (!result?.ok || !result.audioBase64) return null;
  // The Windows voice has no kernel step: its WAV gets the same finishing step in this renderer (the online Neural
  // voice returns mp3, which is moved through its own volume instead, and FRIDAY Voice was finished in the kernel).
  const mime = result.mime ?? "audio/mpeg";
  const finished =
    /wav/i.test(mime) && /sapi|system/i.test(String(result.engine || ""))
      ? finishWavBase64(result.audioBase64, { trimDb: clauseIdentity(plan, "sapi").gainDb })
      : null;
  return {
    audioBase64: finished?.audioBase64 ?? result.audioBase64,
    mime,
    route: {
      engine: String(result.engine || (plan.cloudVoice ? "edge-tts" : "local")),
      voiceId: String(result.voice || plan.cloudVoice || ""),
      lang: plan.lang,
      cloud: Boolean(result.cloud),
      note: String(result.note || ""),
    },
  };
}

/** One clip maker as a voice of the single text-to-speech interface; it yields the clip as one chunk. */
function clipVoice(info: TtsProviderInfo, make: () => Promise<SpeechClip | null>): TtsProvider {
  return {
    ...info,
    health: () => ({ state: "ready" }),
    cancel: () => undefined,
    async *speak(_text, options) {
      const clip = await make();
      if (clip)
        yield { generation: options.generation, seq: 0, engine: clip.route.engine, payload: clip };
    },
  };
}

const CLOUD_CLIP_INFO: TtsProviderInfo = {
  id: "cloud-clip",
  label: "the cloud voice",
  kind: "cloud",
  languages: ["*"],
  cost: "free-quota",
  privacy: "cloud",
  viaRouter: true,
};

/**
 * The billing firewall's answer for paid use, read from the same store the settings page shows. Anything other
 * than a plain yes (no desktop record, a failed read, an unreadable state) is no: a lane with no free-allowance
 * proof stays refused.
 */
export function billingAllowsPaidNow(): boolean {
  try {
    const state = billing.getSnapshot();
    return state.bridge === "desktop" && state.error === null && state.billing.paidAccess === true;
  } catch {
    return false;
  }
}

/**
 * What the cloud voice the owner picked costs and whether paid use is open, for the fallback manager's rules. A
 * provider with no proof of a free allowance (Sarvam's trial credit) is ranked as paid, so it is not even asked
 * while paid access is off. With no known provider the row keeps the generic label; the real gate is then inside
 * the clip maker itself.
 */
export function cloudClipGate(speaksWith?: string): {
  info: TtsProviderInfo;
  billingAllowsPaid: boolean;
} {
  let cost = CLOUD_CLIP_INFO.cost;
  try {
    const picked =
      speaksWith ?? sanitizeCloudPrefs(preferences.getSnapshot().voice.cloudVoice).speakWith;
    const row = picked ? cloudTtsInfos().find((i) => i.id === picked) : undefined;
    if (row) cost = row.cost;
  } catch {
    cost = "paid";
  }
  return { info: { ...CLOUD_CLIP_INFO, cost }, billingAllowsPaid: billingAllowsPaidNow() };
}

/**
 * Make the audio for one clause. Null when no engine could make it. The voices are the ones this path always
 * used, in the same order (the cloud voice the owner picked, then this PC's voice op); the fallback manager runs
 * them, keeps the privacy and sensitive-line rules in front of any cloud voice, tries at most two, and says which
 * one really spoke and why a better one did not.
 */
async function makeClip(
  plan: SegmentPlan,
  tuning: SpeechTuning,
  api: VoiceBridge | null,
  lock: ReplyEngineLock | null = null,
): Promise<SpeechClip | null> {
  const localId = plan.cloudVoice
    ? "edge"
    : plan.engine === HINDI_LIGHT_ENGINE
      ? HINDI_LIGHT_ENGINE
      : plan.engine === "kokoro"
        ? "kokoro"
        : "supertonic";
  const gate = cloudClipGate(tuning.cloudProvider);
  const localInfo = localId === "kokoro" ? KOKORO_INFO : TTS_INFO[localId];
  // Hybrid speaks on this PC first and asks the cloud voice only when the local one could not; every other mode
  // keeps the order it always had (the owner's cloud voice first).
  const localFirst = preferences.getSnapshot().voice.speakerMode === "hybrid";
  // One engine per reply: a clause is asked of the engine that is already speaking this reply first, and a local
  // engine is asked once more before the next one is tried. The owner's cloud voice is asked once: its caller owns
  // the refusals and the cool-down, so a decline there is a decision, not a hiccup. A reply that moved to the local
  // voice stays there.
  const generation = speechGeneration;
  const stale = () => generation !== speechGeneration;
  const rungs: Array<{ id: string; voice: TtsProvider }> = [];
  const cloudRung = () => {
    if (!tuning.cloudClip) return;
    rungs.push({
      id: CLOUD_CLIP_INFO.id,
      voice: clipVoice(gate.info, () => cloudClipOf(plan, tuning)),
    });
  };
  const localRung = () =>
    rungs.push({
      id: localId,
      voice: clipVoice(localInfo, () => retryOnce(() => localClipOf(plan, tuning, api), stale)),
    });
  if (!localFirst) cloudRung();
  localRung();
  if (localFirst) cloudRung();
  const onLocalAlready = lock?.current() !== null && lock?.current() !== CLOUD_CLIP_INFO.id;
  const kept =
    onLocalAlready && rungs.length > 1 ? rungs.filter((r) => r.id !== CLOUD_CLIP_INFO.id) : rungs;
  const order = lock ? lock.order(kept.map((r) => r.id)) : kept.map((r) => r.id);
  const voices = order
    .map((id) => kept.find((r) => r.id === id)?.voice)
    .filter((v): v is TtsProvider => Boolean(v));
  const out = await new TtsFallbackManager(voices, { maxAttempts: 2 }).speakOrdered(
    { text: plan.plain, lang: plan.lang },
    {
      online: true,
      allowCloud: true,
      privacyMode: preferences.getSnapshot().voice.privacyMode === true,
      sensitive: looksSensitive(plan.plain),
      billingAllowsPaid: gate.billingAllowsPaid,
      // A private line may be spoken by any voice on this PC (FRIDAY Voice first); a cloud voice stays refused.
      privateVoice: "local",
    },
    order,
    { generation: speechGeneration },
  );
  const clip = out.ok ? (out.chunks[0]?.payload as SpeechClip | undefined) : undefined;
  if (!clip) return null;
  lock?.settle(out.engine);
  const takeover = lock?.takeoverNote() ?? "";
  const manual = ttsPlanNow().note;
  const notes = [
    clip.route.note,
    out.note && out.attempts.length > 1 ? out.note : "",
    takeover,
    manual,
  ].filter(Boolean);
  return {
    ...clip,
    ...(out.engine ? { slot: out.engine } : {}),
    route: { ...clip.route, note: notes.join(" ") },
  };
}

/** Clips being made ahead of time for the next sentence of a reply. Each is used once, then forgotten. */
const clipAhead = new Map<string, Promise<SpeechClip | null>>();
const AHEAD_LIMIT = 12;
const AHEAD_LIFETIME_MS = 60_000;

/** A prepared clip that is dropped unused gives back what it holds (a media stream, an object URL). */
const releaseUnused = (promise: Promise<SpeechClip | null>) =>
  void promise.then((clip) => clip?.release?.()).catch(() => undefined);

function remember(key: string, promise: Promise<SpeechClip | null>) {
  if (clipAhead.size >= AHEAD_LIMIT) {
    const oldest = clipAhead.keys().next().value;
    if (oldest !== undefined) {
      const dropped = clipAhead.get(oldest);
      clipAhead.delete(oldest);
      if (dropped) releaseUnused(dropped);
    }
  }
  clipAhead.set(key, promise);
  setTimeout(() => {
    if (clipAhead.get(key) === promise) {
      clipAhead.delete(key);
      releaseUnused(promise);
    }
  }, AHEAD_LIFETIME_MS);
}

async function clipFor(
  plan: SegmentPlan,
  tuning: SpeechTuning,
  api: VoiceBridge | null,
  lock: ReplyEngineLock | null = null,
) {
  const ready = clipAhead.get(plan.key);
  if (ready) {
    clipAhead.delete(plan.key);
    const clip = await ready;
    if (clip) {
      lock?.settle(clip.slot);
      return clip;
    }
  }
  return makeClip(plan, tuning, api, lock);
}

/**
 * Start making the audio for a sentence that will be spoken next, while the current one is still playing, so the
 * gap between two sentences is the end of one clip and the start of the next, not a fresh synthesis. Uses the same
 * tuning as the later `speakText` call; if that differs, the prepared clips are simply not used.
 */
export function prefetchSpeech(text: string, tuning: SpeechTuning): void {
  const spoken = text.trim();
  const api = bridge();
  const pick = ttsPlanNow();
  if (!spoken || !api?.speakNeural || !pick.neural) return;
  tuning = pinnedEngine(tuning, pick);
  const plans = planSegments(
    spokenClauses(spoken),
    tuning,
    tuning.allowCloud !== false && pick.cloud,
  );
  for (const plan of plans.slice(0, 3)) {
    if (!clipAhead.has(plan.key)) remember(plan.key, makeClip(plan, tuning, api));
  }
}

export function resetPrefetchedSpeech(): void {
  for (const promise of clipAhead.values()) releaseUnused(promise);
  clipAhead.clear();
}

/**
 * Speak with the best available voice: an owner-chosen cloud voice, local Supertonic or a selected cloud Neural
 * voice, then the installed SAPI/browser voices. A reply is spoken clause by clause: the next clauses are being
 * made while the current one plays, so the first sound does not wait for the last clause, and each clause carries
 * a little expression (a question rises, an apology softens). Returns the source that actually produced sound.
 * Local audio plays through the page audio element so the one capture graph can cancel its echo.
 */
export async function speakText(
  text: string,
  tuning: SpeechTuning,
  hooks: {
    onStart?: () => void;
    onEnd?: () => void;
    onFirstAudio?: () => void;
    /** The first clip's samples are decoded and ready for the speaker. */
    onDecoded?: () => void;
    /** The first sample of the reply really reaches the speaker: the first sound, once per call. */
    onFirstSample?: () => void;
    /** This is the first clause of a reply: its voice takes the quickest route to the first sound. */
    first?: boolean;
  } = {},
): Promise<"neural" | "system" | "none"> {
  const spoken = text.trim();
  if (!spoken) return "none";
  const generation = speechGeneration;
  const stale = () => generation !== speechGeneration;
  // Each said once per reply, from whichever clip or voice gets there first; never for a reply that was cut.
  let decodedSaid = false;
  let sampleSaid = false;
  const clipEvents = {
    onDecoded: () => {
      if (decodedSaid || stale()) return;
      decodedSaid = true;
      hooks.onDecoded?.();
    },
    onFirstSample: () => {
      if (sampleSaid || stale()) return;
      sampleSaid = true;
      hooks.onFirstSample?.();
    },
  };
  const closeGroup = playedTracker.openGroup();
  const api = bridge();
  const playback = {
    onStart: () => {
      noteSound();
      duckOthers(true);
      hooks.onStart?.();
    },
    onEnd: () => {
      noteSound();
      duckOthers(false);
      hooks.onEnd?.();
    },
  };
  const pick = ttsPlanNow();
  tuning = pinnedEngine(tuning, pick);
  // A voice file is spoken by the local voice like every other one: the Windows voice is only the last resort.
  const neuralAllowed = pick.neural;
  const allowCloud = tuning.allowCloud !== false && pick.cloud;
  const segments = spokenClauses(spoken);
  try {
    if ((api?.speakNeural || tuning.cloudClip) && neuralAllowed) {
      const plans = planSegments(segments, tuning, allowCloud, hooks.first === true);
      const routes: SpeechRoute[] = [];
      // One engine per reply: this reply keeps the engine that spoke its first clause (see `ReplyEngineLock`).
      const replyLock = new ReplyEngineLock();
      // A clause played from raw samples leaves its pause to the scheduler (silence before the next clause, never
      // crossfaded); the clause after a sample clip that was not is held back by `pauseSpeech` below.
      const gapOwed = new Map<number, number>();
      const viaPcm = new Set<number>();
      // The first clip that was made but could not be heard (the element errored, play() was refused, no speaker).
      // Later clips are skipped, and the rest of the reply goes to the system voice like a clip that was not made.
      const unheard: { at: number | null } = { at: null };
      /** Play one made clip to its end; false when it never sounded. */
      const playClip = async (
        clip: SpeechClip,
        plan: SegmentPlan,
        index: number,
        again = false,
      ): Promise<boolean> => {
        const owed = gapOwed.get(index) ?? 0;
        if (clip.live) {
          viaPcm.add(index);
          const more = index < plans.length - 1;
          if (more) gapOwed.set(index + 1, plan.pauseAfterMs);
          const sounded = await playLiveClip(clip.live, plan.volume, stale, plan.shown, {
            gapMs: owed,
            early: more,
            ...clipEvents,
          });
          rememberSpeechRoute(clip.route); // the end of the stream says which voice really spoke
          const rest = clip.live.unsaid;
          if (!sounded || !rest || again || stale()) return sounded;
          // The voice process broke off in the middle of the line: what is left is made once more and said.
          const left = {
            ...plan,
            text: rest,
            plain: rest,
            shown: rest,
            source: rest,
            trusted: false,
          };
          const next = await makeClip(left, tuning, api, replyLock);
          if (!next) return sounded;
          routes.push(next.route);
          return playClip(next, left, index, true);
        }
        if (clip.pcm) {
          viaPcm.add(index);
          const more = index < plans.length - 1;
          // What the voice already left in the clip is not asked of the scheduler a second time.
          if (more)
            gapOwed.set(index + 1, Math.max(0, plan.pauseAfterMs - (clip.pcm.paddedMs ?? 0)));
          return playPcmClip(clip, plan.volume, stale, plan.shown, {
            gapMs: owed,
            early: more,
            ...clipEvents,
          });
        }
        if (owed > 0) await pauseSpeech(owed);
        if (stale()) return true;
        return playWavClip(clip, plan.volume, plan.shown, clipEvents);
      };
      const outcome = await runSpeechPipeline<SegmentPlan, SpeechClip>({
        items: plans,
        synthesize: async (plan) => {
          const clip = await clipFor(plan, tuning, api, replyLock);
          if (clip) routes.push(clip.route);
          return clip;
        },
        play: async (clip, plan, index) => {
          if (stale() || unheard.at !== null) return;
          const heard = await playClip(clip, plan, index);
          if (!heard && !stale()) unheard.at = index;
        },
        stale,
        ahead: 2,
        onFirstClip: (clip) => {
          rememberSpeechRoute(clip.route);
          // The first audio of this reply has been received from the engine: stamped before it is played.
          hooks.onFirstAudio?.();
          playback.onStart();
        },
        gapAfter: (plan, index) => (viaPcm.has(index) ? 0 : plan.pauseAfterMs),
        sleep: pauseSpeech,
        // A clause made for a reply that was interrupted is never played: give its stream back.
        dispose: (clip) => clip.release?.(),
      });
      if (outcome.stale) return "none";
      const last = routes[routes.length - 1];
      if (last) {
        rememberSpeechRoute({ ...last, lang: [...new Set(routes.map((r) => r.lang))].join("+") });
      }
      const cut = unheard.at ?? outcome.failedAt;
      if (cut === null) {
        playback.onEnd();
        return last?.engine === "sapi" ? "system" : "neural";
      }
      if (unheard.at === 0) {
        // The first clip was made but never sounded (the element failed, play() was refused): that is a failed
        // speech, not a spoken one. The whole reply goes to the system voice; the start was already announced.
        const finished = await speakWithSystemVoice(
          plans.map((plan) => plan.plain).join(" "),
          tuning,
          { onStart: clipEvents.onFirstSample, onEnd: playback.onEnd },
          stale,
        );
        if (!finished && !stale()) playback.onEnd();
        return finished ? "system" : "none";
      }
      if (cut > 0) {
        // Part of the reply was already spoken: finish the rest with the system voice, once, without a second start.
        const rest = plans
          .slice(cut)
          .map((plan) => plan.plain)
          .join(" ");
        const finished = await speakWithSystemVoice(rest, tuning, { onEnd: playback.onEnd }, stale);
        if (!finished && !stale()) playback.onEnd();
        return "neural";
      }
    }
    if (stale()) return "none";
    const heard = segments.map((segment) => stripDeliveryTags(segment.text)).join(" ");
    // The system voice reports its own start ("onstart"): that is its first sound.
    const system = await speakWithSystemVoice(
      heard || spoken,
      tuning,
      {
        onStart: () => {
          playback.onStart();
          clipEvents.onFirstSample();
        },
        onEnd: playback.onEnd,
      },
      stale,
    );
    return system ? "system" : "none";
  } finally {
    closeGroup();
    duckOthers(false);
  }
}

/** How long the system voice may take for this text before it is cut off: its length at the owner's rate, with room. */
export function systemVoiceTimeoutMs(chars: number, rate: number): number {
  const perChar = 90 / Math.min(Math.max(Number.isFinite(rate) && rate > 0 ? rate : 1, 0.5), 3);
  return Math.min(Math.max(15_000, 8_000 + Math.max(0, chars) * perChar * 2), 300_000);
}

/** Text that is mostly Devanagari needs a Hindi voice: without one the system voice would only mispronounce it. */
function needsHindiVoice(text: string): boolean {
  return dominantScript(text) === "devanagari";
}

function speakWithSystemVoice(
  spoken: string,
  tuning: { voiceName: string; lang: string; rate: number; pitch: number; volume: number },
  hooks: { onStart?: () => void; onEnd?: () => void },
  stale: () => boolean,
): Promise<boolean> {
  if (typeof window === "undefined" || !window.speechSynthesis) return Promise.resolve(false);
  const synth = window.speechSynthesis;
  // Devanagari with no Hindi voice installed is not spoken (it would be read letter by letter, or not at all): the
  // caller reports "none" and the install-a-voice message shows.
  if (
    needsHindiVoice(spoken) &&
    !systemVoices().some((voice) => /^hi(?:[-_]|$)/i.test(voice.lang))
  ) {
    return Promise.resolve(false);
  }
  const utter = new SpeechSynthesisUtterance(spoken);
  // The rung's own language follows what the line is written in (the en-in to hi-IN mapping is unchanged).
  const wantedLang = fallbackUtterLang(spoken, tuning.lang);
  // The identity: the same pace and the same bounded pitch offset FRIDAY's other voices are given, and the voice
  // the owner kept for the page's speech in the per-engine map (else the library voice's own name).
  const identity = identityFor(
    "browser",
    identityLanguage(wantedLang),
    identitySettingsNow(tuning),
  );
  utter.lang = wantedLang;
  utter.rate = identity.rate;
  utter.pitch = Math.min(2, Math.max(0.5, 2 ** (identity.pitchSt / 12)));
  utter.volume = tuning.volume;
  const picked = pickSpokenVoice(
    systemVoices().map((voice) => ({ name: voice.name, lang: voice.lang })),
    identity.voiceId || tuning.voiceName,
  );
  const match = picked.name
    ? systemVoices().find((voice) => voice.name === picked.name)
    : undefined;
  if (match) utter.voice = match;
  rememberSpeechRoute({
    engine: "speechSynthesis",
    voiceId: match?.name || "",
    lang: wantedLang,
    cloud: false,
    note: picked.note,
  });
  return new Promise((resolve) => {
    let settled = false;
    let started = false;
    // The system voice reports the character it is saying; that position says how much was heard at a stop.
    let atChar = 0;
    let heard: { end: () => void; drop: () => void } | null = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      stopSpeechAudio();
      if (started && !stale()) hooks.onEnd?.();
      resolve(started && !stale());
    };
    // The watchdog also stops the voice: a line that outlives its time would otherwise keep sounding after the
    // turn moved on.
    const timer = window.setTimeout(
      () => {
        try {
          synth.cancel();
        } catch {
          /* already stopped */
        }
        finish();
      },
      systemVoiceTimeoutMs(spoken.length, tuning.rate),
    );
    utter.onstart = () => {
      if (stale()) {
        try {
          synth.cancel();
        } catch {
          /* already stopped */
        }
        return;
      }
      started = true;
      noteSound();
      // Its clock is the character it says: a word begins at its first character.
      const times = [...spoken.matchAll(/\S+/g)].map((word) => ({
        word: word[0],
        startMs: word.index + 1,
        endMs: word.index + word[0].length + 1,
      }));
      heard = trackClause(
        spoken,
        spoken.length + 1,
        () => ({ elapsedMs: atChar + 1, durMs: spoken.length + 1 }),
        { times },
      );
      hooks.onStart?.();
    };
    // The system voice exposes no audio stream, so real word boundaries drive
    // the companion's mouth instead of a synthetic envelope.
    utter.onboundary = (event) => {
      atChar = Math.max(atChar, Number(event?.charIndex) || 0);
      noteSound();
      pulseSpeechAudio(0.8);
    };
    utter.onend = () => {
      heard?.end();
      finish();
    };
    utter.onerror = () => finish();
    if (stale()) {
      settled = true;
      window.clearTimeout(timer);
      resolve(false);
      return;
    }
    synth.speak(utter);
  });
}

/**
 * Hearable form of an answer. Captions keep the full text; speech drops markdown, code and links and stops after a
 * couple of sentences. `uncapped` keeps every sentence (an approval prompt, a digest line, a reply piece).
 */
export function spokenSummary(text: string, options: { uncapped?: boolean } = {}): string {
  const plain = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/```[\s\S]*$/, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/\[\^[^\]]*\]/g, " ")
    .replace(/\[\d+\]/g, " ")
    .replace(/^\s*#{1,6}\s+/gm, "")
    .replace(/^\s*([-*•]|\d+[.)])\s+/gm, "")
    .replace(/[*_#>|]+/g, " ")
    .replace(/\bSources?:\s*/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!plain) return "";
  const sentences = splitSpokenSentences(plain);
  if (options.uncapped) return sentences.join(" ");
  const kept: string[] = [];
  for (const sentence of sentences) {
    const soFar = kept.join(" ");
    if (soFar && (soFar.length + sentence.length > 240 || soFar.split(/\s+/).length > 45)) break;
    kept.push(sentence);
    if (kept.length >= 2) break;
  }
  return (kept.join(" ") || plain).trim().slice(0, 320);
}

/** Resolve the tuning FRIDAY should speak with right now. */
export function activeVoiceSettings() {
  const voice = preferences.getSnapshot().voice;
  const active = (voice.models ?? []).find((m) => m.id === voice.activeId);
  return {
    kind: active?.kind,
    voiceName: active?.voiceName ?? voice.voiceName,
    // A voice made from a recording speaks every language she does: the reply language stays the one he set.
    lang: (active?.kind === "file" ? undefined : active?.lang) ?? voice.speechLang,
    rate: active?.rate ?? voice.rate,
    pitch: active?.pitch ?? voice.pitch,
    volume: active?.volume ?? voice.volume,
  };
}

/**
 * Why a test voice would stay silent right now, in one plain sentence, or null when it may play. A refusal for the
 * mode or for Mute is never reported as a broken speech engine.
 */
export function speechBlockedReason(): string | null {
  const surface = readVoiceSurface();
  if (surface.mode !== "auto") return "FRIDAY speaks only in Auto mode";
  if (!spokenReplyAllowed(surface.mode, surface.muted))
    return "Voice is muted. Unmute to hear the test";
  return null;
}

/**
 * Speak a sample line. Used by the Voice settings test buttons.
 * Refuses outside Auto mode, same as every other spoken line.
 */
export function speakSample(
  text: string,
  tuning: {
    voiceName: string;
    lang: string;
    rate: number;
    pitch: number;
    volume: number;
    kind?: VoiceModel["kind"] | undefined;
    /** Hear one local voice style without saving it (a Settings preview). Only a listed style id is used. */
    previewStyle?: string;
    /** Hear one engine without saving the manual pick (a Settings preview); the normal speaker pipeline plays it. */
    previewEngine?: SpeakingEngineId;
    /** The voice of `previewEngine` to hear (a voice id or a library voice name); not saved. */
    previewVoice?: string;
  },
): boolean {
  if (typeof window === "undefined") return false;
  const surface = readVoiceSurface();
  if (!spokenReplyAllowed(surface.mode, surface.muted)) return false;
  stopSpeaking();
  const privacy = preferences.getSnapshot().voice.privacyMode === true;
  const {
    previewStyle: asked,
    previewEngine: engineAsked,
    previewVoice: voiceAsked,
    ...rest
  } = tuning;
  const token = previewStyleToken(asked);
  previewStyle = token;
  const pick: SpeakingPick = engineAsked ?? "auto";
  previewPick = pick;
  const voicePreview = engineAsked && voiceAsked ? voiceAsked : "";
  previewVoiceId = voicePreview;
  const done = speakText(text, { ...rest, allowCloud: !privacy });
  void Promise.resolve(done).finally(() => {
    if (previewStyle === token) previewStyle = "";
    if (previewPick === pick) previewPick = "auto";
    if (previewVoiceId === voicePreview) previewVoiceId = "";
  });
  return true;
}

/**
 * Play a clip a Settings preview made by itself (a keyed online voice's sample) through the normal speaker: the
 * same refusal outside Auto and under Mute, the same output device, the same stop. Returns whether it was heard.
 */
export function playPreviewClip(audioBase64: string, mime: string): Promise<boolean> {
  if (typeof window === "undefined" || !audioBase64) return Promise.resolve(false);
  const surface = readVoiceSurface();
  if (!spokenReplyAllowed(surface.mode, surface.muted)) return Promise.resolve(false);
  stopSpeaking();
  pcmPlayedLast = false;
  return playBase64(audioBase64, mime, 1);
}
