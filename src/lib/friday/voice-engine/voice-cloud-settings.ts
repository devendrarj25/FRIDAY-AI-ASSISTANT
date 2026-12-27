/**
 * FRIDAY · cloud voice limits (what is stored) and the facts the voice router reads.
 *
 * Stored in the voice preferences. Everything starts off and at zero: cloud is off, no provider is allowed, no
 * quota is set, paid use is off and unapproved, the spend limit is zero. A quota of zero means "none allowed",
 * never "unlimited". Usage counts live in the browser store of this PC; a provider key is never stored here
 * (only whether one is saved is read, from the main process).
 */
import { keepOnDisk, mirroredStorage } from "../persist";
import type { HardwareFacts } from "./hardware-profile";
import { sanitizeEngineMode, type EngineMode } from "./voice-mode";
import {
  DEFAULT_CLOUD_SETTINGS,
  UsageLedger,
  type Usage,
  type VoiceCloudSettings,
} from "./voice-provider-router";

export type VoiceCloudPrefs = {
  cloudEnabled: boolean;
  localEnabled: boolean;
  allowedProviders: string[];
  dailyRequests: number;
  monthlyRequests: number;
  monthlyAudioMinutes: number;
  spendLimitUsd: number;
  paidAllowed: boolean;
  paidApproved: boolean;
  /** Azure Speech region (for example centralindia) and voice name; empty until the owner sets them. */
  azureRegion: string;
  azureVoice: string;
  /** Sarvam voice name; empty keeps the provider's default. */
  sarvamSpeaker: string;
  /**
   * Speak replies with this cloud voice. Empty leaves the choice to the speaking mode: in Cloud the first keyed voice that
   * may speak (voice-setup.ts `cloudSpeakerFor`, Gemini's free one first), else the local and Neural ladder.
   */
  speakWith: "" | "gemini" | "sarvam" | "azure-speech";
  /** Use one persistent Sarvam stream for the clauses of a reply (needs a bulbul:v4-flash persona as the voice). */
  streaming: boolean;
  /** Show Sarvam's live partial words while the owner speaks. Sends the microphone audio of each utterance to Sarvam. */
  streamCaptions: boolean;
  /** Play a streamed Sarvam clause while it is still arriving (needs Stream Sarvam speech; mp3 through a media source). */
  streamPlayback: boolean;
  /**
   * Who turns a finished utterance into a Brain turn. `captions` (default): Sarvam only draws live words and the local
   * recogniser makes the turn. `sarvam`: the Sarvam final is the input, while every cloud gate passes (it needs live
   * captions and cloud voice on); otherwise, and whenever a gate fails, the local text is used. See stt-authority.ts.
   */
  sttAuthority: "captions" | "sarvam";
};

export const DEFAULT_VOICE_CLOUD_PREFS: VoiceCloudPrefs = {
  cloudEnabled: false,
  localEnabled: true,
  allowedProviders: [],
  dailyRequests: 0,
  monthlyRequests: 0,
  monthlyAudioMinutes: 0,
  spendLimitUsd: 0,
  paidAllowed: false,
  paidApproved: false,
  azureRegion: "",
  azureVoice: "",
  sarvamSpeaker: "",
  speakWith: "",
  streaming: false,
  streamCaptions: false,
  streamPlayback: false,
  sttAuthority: "captions",
};

const whole = (value: unknown, max: number): number => {
  const n = typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : 0;
  return Math.min(max, Math.max(0, n));
};

/** A stored or edited value is always made safe: unknown fields drop, numbers clamp, approval needs allowance. */
export function sanitizeCloudPrefs(
  input: Partial<VoiceCloudPrefs> | null | undefined,
): VoiceCloudPrefs {
  const src = input ?? {};
  const paidAllowed = src.paidAllowed === true;
  return {
    cloudEnabled: src.cloudEnabled === true,
    localEnabled: src.localEnabled !== false,
    allowedProviders: Array.isArray(src.allowedProviders)
      ? [
          ...new Set(
            src.allowedProviders.filter(
              (x): x is string => typeof x === "string" && /^[a-z0-9-]{1,32}$/.test(x),
            ),
          ),
        ]
      : [],
    dailyRequests: whole(src.dailyRequests, 1_000_000),
    monthlyRequests: whole(src.monthlyRequests, 10_000_000),
    monthlyAudioMinutes: whole(src.monthlyAudioMinutes, 1_000_000),
    spendLimitUsd: paidAllowed ? whole(src.spendLimitUsd, 100_000) : 0,
    paidAllowed,
    paidApproved: paidAllowed && src.paidApproved === true,
    azureRegion:
      typeof src.azureRegion === "string" && /^[a-z0-9]{3,30}$/.test(src.azureRegion)
        ? src.azureRegion
        : "",
    azureVoice:
      typeof src.azureVoice === "string" && /^[A-Za-z0-9-]{3,64}$/.test(src.azureVoice)
        ? src.azureVoice
        : "",
    sarvamSpeaker:
      typeof src.sarvamSpeaker === "string" && /^[a-z0-9_]{2,40}$/.test(src.sarvamSpeaker)
        ? src.sarvamSpeaker
        : "",
    speakWith:
      src.speakWith === "gemini" || src.speakWith === "sarvam" || src.speakWith === "azure-speech"
        ? src.speakWith
        : "",
    streaming: src.streaming === true,
    streamCaptions: src.streamCaptions === true,
    streamPlayback: src.streamPlayback === true,
    // Authority over the turn is only ever kept while the stream that supplies it is itself permitted.
    sttAuthority:
      src.sttAuthority === "sarvam" && src.streamCaptions === true && src.cloudEnabled === true
        ? "sarvam"
        : "captions",
  };
}

/**
 * What choosing a voice mode does to the stored cloud switches. Cloud and Hybrid are the owner's own consent to
 * cloud voice, so they switch it on (nothing leaves this PC until a provider is also on the allowed list, has a saved
 * key and passes the billing firewall) and keep the local engine as the safety net. Local and Auto change nothing
 * stored: Local is enforced by the mode itself, and going back to Auto restores exactly what the owner had set.
 */
export function cloudPrefsForMode(prefs: VoiceCloudPrefs, mode: EngineMode): VoiceCloudPrefs {
  const clean = sanitizeCloudPrefs(prefs);
  if (mode === "cloud" || mode === "hybrid")
    return sanitizeCloudPrefs({ ...clean, cloudEnabled: true, localEnabled: true });
  return clean;
}

export function toRouterSettings(
  prefs: VoiceCloudPrefs,
  keyPresent: Record<string, boolean>,
  mode?: EngineMode,
): VoiceCloudSettings {
  const clean = sanitizeCloudPrefs(prefs);
  const {
    azureRegion: _r,
    azureVoice: _v,
    sarvamSpeaker: _s,
    speakWith: _w,
    streaming: _st,
    streamCaptions: _sc,
    streamPlayback: _sp,
    sttAuthority: _sa,
    ...router
  } = clean;
  return { ...DEFAULT_CLOUD_SETTINGS, ...router, keyPresent, mode: sanitizeEngineMode(mode) };
}

const LEDGER_KEY = "friday.voice.cloudUsage.v1";

type StorageLike = Pick<Storage, "getItem" | "setItem">;

/** Two counts of one month as one: the higher, so a quota is never reset by joining them; else the later month. */
export function joinUsage(
  browser: Record<string, Usage>,
  folder: Record<string, Usage>,
): Record<string, Usage> {
  const out: Record<string, Usage> = { ...folder };
  for (const [id, mine] of Object.entries(browser ?? {})) {
    const other = out[id];
    if (!other || mine.monthKey > other.monthKey) out[id] = mine;
    else if (mine.monthKey === other.monthKey) {
      const later = mine.dayKey >= other.dayKey ? mine : other;
      out[id] = {
        ...later,
        day: mine.dayKey === other.dayKey ? Math.max(mine.day, other.day) : later.day,
        month: Math.max(mine.month, other.month),
        audioMinutes: Math.max(mine.audioMinutes, other.audioMinutes),
      };
    }
  }
  return out;
}

// The count is also kept in the FRIDAY folder, so a new folder or a cleared browser profile does not start it at zero.
keepOnDisk<Record<string, Usage>>(LEDGER_KEY, joinUsage);

/** The browser storage is read and written together with the FRIDAY folder; the storage of a test as it is. */
const kept = (storage: StorageLike | null): StorageLike | null =>
  typeof localStorage !== "undefined" && storage === localStorage ? mirroredStorage() : storage;

/** Usage persists across restarts so a quota cannot be reset by closing the app. Storage can be missing. */
export function loadLedger(storage: StorageLike | null, now: () => number = Date.now): UsageLedger {
  const ledger = new UsageLedger(now);
  try {
    const raw = kept(storage)?.getItem(LEDGER_KEY);
    if (!raw) return ledger;
    const parsed = JSON.parse(raw) as Record<string, Usage>;
    const clean: Record<string, Usage> = {};
    for (const [id, row] of Object.entries(parsed)) {
      if (!/^[a-z0-9-]{1,32}$/.test(id) || !row || typeof row !== "object") continue;
      clean[id] = {
        dayKey: String(row.dayKey ?? ""),
        monthKey: String(row.monthKey ?? ""),
        day: whole(row.day, 1e9),
        month: whole(row.month, 1e9),
        audioMinutes: Math.max(0, Number(row.audioMinutes) || 0),
      };
    }
    ledger.restore(clean);
  } catch {
    /* unreadable usage starts clean; the quota then counts from now */
  }
  return ledger;
}

export function saveLedger(storage: StorageLike | null, ledger: UsageLedger): void {
  try {
    kept(storage)?.setItem(LEDGER_KEY, JSON.stringify(ledger.snapshot()));
  } catch {
    /* a full or blocked store loses the count, never the request that was already refused or allowed */
  }
}

/** Machine facts for the profile selector, from the live system sample. Unknown values stay unknown. */
export function factsFromSample(
  sample: {
    cpu: { cores: number; model: string };
    ram: { freeGb: number; totalGb: number };
    gpu: { available: boolean; name: string | null; vramTotalMb: number | null };
    disks?: { freeGb: number }[];
  } | null,
): HardwareFacts | null {
  if (!sample) return null;
  const nvidia = sample.gpu.available && /nvidia/i.test(sample.gpu.name ?? "");
  return {
    cpuModel: sample.cpu.model,
    cpuThreads: sample.cpu.cores,
    ramTotalGb: sample.ram.totalGb,
    ramAvailableGb: sample.ram.freeGb,
    ...(sample.gpu.name ? { gpuName: sample.gpu.name } : {}),
    ...(sample.gpu.vramTotalMb
      ? { vramGb: Math.round((sample.gpu.vramTotalMb / 1024) * 10) / 10 }
      : {}),
    cuda: nvidia,
    ...(sample.disks?.length ? { diskFreeGb: Math.max(...sample.disks.map((d) => d.freeGb)) } : {}),
  };
}
