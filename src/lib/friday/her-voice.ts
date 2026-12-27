/**
 * FRIDAY · which voice she speaks with on this PC: one list and one value.
 *
 * Three stored places can name it, from three generations: the active library voice (`activeId`: one of his own voices,
 * a Windows or an online voice), a voice of the per-engine map for FRIDAY's own engine, and the local style
 * (`localVoiceStyle`: her own voice, her sisters, the bundled presets). The page shows ONE value over them, and a pick
 * clears the others, so the last pick is always the one that is heard.
 */
import { LOCAL_VOICE_CHOICES } from "./voice-engine/friday-voice-profile";
import type { EngineVoiceMap } from "./voice-engine/identity-prefs";
import { cleanOwnStyle, listOwnVoices, type OwnVoice } from "./own-voices";
import { preferences, sanitizeLocalVoiceStyle, type VoiceModel } from "./preferences";
import {
  activeVoiceSettings,
  adoptOwnVoice,
  selectVoiceModel,
  speakSample,
  speechBlockedReason,
} from "./voice-library";

export type HerVoiceGroup = "friday" | "mine" | "other";
export type HerVoiceOrigin = "FRIDAY" | "Made" | "Uploaded" | "Preset" | "Windows" | "Online";

export type HerVoice = {
  /** What the list writes: "" her own voice, a style, `own:<id>` or `lib:<library id>`. */
  value: string;
  label: string;
  hint: string;
  group: HerVoiceGroup;
  origin: HerVoiceOrigin;
  /** The library entry behind the row, when there is one. */
  model?: VoiceModel;
  own?: OwnVoice;
};

export const HER_VOICE_GROUPS: Record<HerVoiceGroup, string> = {
  friday: "FRIDAY",
  mine: "My voices",
  other: "Other engines",
};

/** Bright and calm are moods of her own voice, not voices: the mood row has them. */
const MOOD_STYLES = new Set(["friday-bright", "friday-calm"]);

/** Every voice she can be given, in the order of the list: her own and her sisters, his, then the other engines'. */
export function herVoiceRows(models: readonly VoiceModel[], own: readonly OwnVoice[]): HerVoice[] {
  const shipped = LOCAL_VOICE_CHOICES.filter((row) => !MOOD_STYLES.has(row.id)).map(
    (row): HerVoice => {
      const hers = row.id === "" || row.id.startsWith("sister-");
      return {
        value: row.id,
        label: row.label,
        hint: row.hint,
        group: hers ? "friday" : "other",
        origin: hers ? "FRIDAY" : "Preset",
      };
    },
  );
  const byStyle = new Map(models.filter((m) => m.style).map((m) => [m.style!, m]));
  const mine = own.map((voice): HerVoice => {
    const model = byStyle.get(voice.style);
    return {
      value: voice.style,
      label: voice.label,
      hint: voice.origin === "made" ? "made from your words" : "made from a recording",
      group: "mine",
      origin: voice.origin === "made" ? "Made" : "Uploaded",
      own: voice,
      ...(model ? { model } : {}),
    };
  });
  // An entry whose voice is not in the list that was read (another PC's settings, a browser preview) stays visible.
  for (const [style, model] of byStyle)
    if (cleanOwnStyle(style) && !own.some((voice) => voice.style === style))
      mine.push({
        value: style,
        label: model.label,
        hint: "made from a recording",
        group: "mine",
        origin: "Uploaded",
        model,
      });
  const library = models
    .filter((model) => model.kind !== "file")
    .map((model): HerVoice => ({
      value: `lib:${model.id}`,
      label: model.label,
      hint: model.kind === "neural" ? "an online voice" : "a voice of Windows",
      group: "other",
      origin: model.kind === "neural" ? "Online" : "Windows",
      model,
    }));
  return [
    ...shipped.filter((row) => row.group === "friday"),
    ...mine,
    ...shipped.filter((row) => row.group === "other"),
    ...library,
  ];
}

type StoredVoice = {
  models?: readonly VoiceModel[];
  activeId?: string;
  localVoiceStyle?: unknown;
  engineVoices?: EngineVoiceMap;
};

/** The one value in force, in the order the speak path reads them. */
export function herVoiceValue(voice: StoredVoice): string {
  const active = (voice.models ?? []).find((model) => model.id === voice.activeId);
  if (active) {
    const own = cleanOwnStyle(active.style);
    if (own) return own;
    if (active.kind !== "file") return `lib:${active.id}`;
  }
  const mapped = voice.engineVoices?.supertonic?.hi || voice.engineVoices?.supertonic?.en || "";
  const style = String(mapped || voice.localVoiceStyle || "");
  return style === "friday" || MOOD_STYLES.has(style) ? "" : style;
}

/** The voice map without a pick for FRIDAY's own engine: what a pick in the one list, or a reset, leaves. */
export function withoutOwnEngineVoice(map: EngineVoiceMap | undefined): EngineVoiceMap {
  const next = { ...(map ?? {}) };
  delete next.supertonic;
  return next;
}

/** Speak with this voice from now on. */
export function pickHerVoice(row: HerVoice): void {
  const voice = preferences.getSnapshot().voice;
  const engineVoices = withoutOwnEngineVoice(voice.engineVoices);
  if (row.own) {
    preferences.setVoice({ engineVoices });
    adoptOwnVoice(row.own);
    return;
  }
  if (row.model) {
    preferences.setVoice({ engineVoices });
    selectVoiceModel(row.model.id);
    return;
  }
  preferences.setVoice({
    engineVoices,
    activeId: "",
    localVoiceStyle: sanitizeLocalVoiceStyle(row.value),
  });
  void preferences.flush();
}

/** The three lines a voice is judged by. */
export type HearLine = "hi" | "en" | "hinglish";

/** Hear one voice without saving it. Null when it plays, else why not. */
export function hearHerVoice(row: HerVoice, text: string, lang: "hi-IN" | "en-IN"): string | null {
  const blocked = speechBlockedReason();
  if (blocked) return blocked;
  const now = activeVoiceSettings();
  const tuning = { rate: now.rate, pitch: now.pitch, volume: now.volume, lang };
  const played =
    row.model && row.model.kind !== "file"
      ? speakSample(text, { ...tuning, kind: row.model.kind, voiceName: row.model.voiceName })
      : // Without a name and a kind no library voice stands in for the one that was asked for.
        speakSample(text, { ...tuning, voiceName: "", previewStyle: row.value });
  return played ? null : "Speech synthesis is unavailable on this machine";
}

/* ------------------------------------------------------------------------------------------- his own voices, one read */

let own: readonly OwnVoice[] = [];
let asked = false;
const listeners = new Set<() => void>();

/** His own voices as they lie on the disk: read when a page first shows them, and again after every change. */
export const ownVoiceList = {
  getSnapshot: () => own,
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    if (!asked) void ownVoiceList.refresh();
    return () => void listeners.delete(fn);
  },
  async refresh(): Promise<void> {
    asked = true;
    try {
      own = await listOwnVoices();
    } catch {
      own = [];
    }
    for (const fn of listeners) fn();
  },
  /** Tests start from nothing read. */
  reset(): void {
    own = [];
    asked = false;
    listeners.clear();
  },
};
