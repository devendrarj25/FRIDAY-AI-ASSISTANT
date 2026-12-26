/**
 * FRIDAY · voice provider router: capability, quota and the zero-spend rule.
 *
 * Picks the engine for one need (speech to text, text to speech, text, realtime audio) from what each provider
 * really offers, never from its name. The rules are fixed:
 *   · local is the default and the fallback; a cloud provider is considered only when cloud is switched on,
 *     the provider is on the allow list, a key is saved, privacy mode is off and the need is not SENSITIVE;
 *   · a paid provider is never chosen unless paid use is allowed AND approved AND the billing firewall allows it;
 *   · a free quota is a configured number, never assumed unlimited; when it is used up the answer is "local",
 *     with the reason, and never a paid provider;
 *   · the decision says which provider is active and why the others were refused.
 * `facts` fields are what the provider documentation said when the table was written; a provider that is
 * `verified: false` is listed but only chosen when the owner has allowed it by name.
 */

import { modeGates, type EngineMode } from "./voice-mode";

export type Need = "text" | "stream-text" | "stt" | "tts" | "realtime-audio";

/**
 * What a cloud lane IS, for a settings page and for the router. It describes; it never switches anything on.
 *   · costProof: "official" = a provider pricing page read for this row names a free allowance; "cached" = an older
 *     copy of such a page (a proven-free lane stays usable and is not turned to unknown by age alone); "none" = no
 *     proof, so the router treats the lane like a paid one and the settings page hides it until paid access is on;
 *     "trial" = only a one-time signup credit, which is not a free allowance, so it is treated exactly like "none";
 *   · trainsOnData: "no" only with a source for it; "unknown" until the provider's data page was read;
 *   · region: where the provider says it processes the audio ("unknown" when the row does not say);
 *   · codemixMode: "native" = a switch for mixed Hindi and English, "detect" = no switch, the model reads mixed
 *     speech by itself, "none" = mixed speech is not supported.
 */
export type LaneDescriptor = {
  costProof: "official" | "cached" | "none" | "trial";
  trainsOnData: "no" | "yes" | "unknown";
  region: "in" | "us" | "eu" | "unknown";
  codemixMode: "native" | "detect" | "none";
};

export type ProviderCaps = {
  id: string;
  label: string;
  kind: "local" | "cloud";
  needs: Need[];
  hindi: boolean;
  hinglish: boolean;
  functionCalling: boolean;
  interruption: boolean;
  /** True when the provider has any usable free allowance; the size is the owner's setting, not stored here. */
  freeTier: "none" | "limited" | "unknown";
  /** The provider's documentation was read for this row. */
  verified: boolean;
  note: string;
  /** Cloud rows only. A row without one keeps the older rules exactly. */
  lane?: LaneDescriptor;
};

/**
 * Starting table. Rows say what is believed from provider documentation; `verified: false` means the page was
 * not read from the build machine. Quotas are never stored here.
 */
export const PROVIDERS: ProviderCaps[] = [
  {
    id: "local-ollama",
    label: "Ollama (this PC)",
    kind: "local",
    needs: ["text", "stream-text"],
    hindi: true,
    hinglish: true,
    functionCalling: true,
    interruption: true,
    freeTier: "none",
    verified: false,
    note: "Runs on this PC. Hindi quality depends on the model chosen.",
  },
  {
    id: "local-faster-whisper",
    label: "faster-whisper (this PC)",
    kind: "local",
    needs: ["stt"],
    hindi: true,
    hinglish: true,
    functionCalling: false,
    interruption: false,
    freeTier: "none",
    verified: false,
    note: "Chunked (incremental) recognition, not a native streaming engine.",
  },
  {
    id: "local-supertonic",
    label: "Supertonic 3 (this PC)",
    kind: "local",
    needs: ["tts"],
    hindi: true,
    hinglish: true,
    functionCalling: false,
    interruption: true,
    freeTier: "none",
    verified: false,
    note: "Hindi and English voices; mixed text is read span by span.",
  },
  {
    id: "local-sapi",
    label: "Windows speech (this PC)",
    kind: "local",
    needs: ["tts", "stt"],
    hindi: true,
    hinglish: false,
    functionCalling: false,
    interruption: true,
    freeTier: "none",
    verified: false,
    note: "Emergency fallback; needs the Hindi language pack for Hindi.",
  },
  {
    id: "openai",
    label: "OpenAI",
    kind: "cloud",
    needs: ["text", "stream-text", "stt", "tts", "realtime-audio"],
    hindi: true,
    hinglish: true,
    functionCalling: true,
    interruption: true,
    freeTier: "unknown",
    verified: false,
    note: "Realtime is a paid API; it is chosen only with paid use allowed and approved.",
    lane: { costProof: "none", trainsOnData: "unknown", region: "unknown", codemixMode: "detect" },
  },
  {
    id: "gemini",
    label: "Google Gemini",
    kind: "cloud",
    needs: ["text", "stream-text", "stt", "tts", "realtime-audio"],
    hindi: true,
    hinglish: true,
    functionCalling: true,
    interruption: true,
    freeTier: "limited",
    verified: false,
    note: "Live API connected 2026-11-07 from Google's SDK source: wss address with the key in the query, setup message, audio in 16 kHz and out 24 kHz. The audio mime string and speechConfig shape are not confirmed by those sources. Never run on a live account. The free allowance is the owner's setting. Pricing page read 2026-11-27: free of charge, and free-tier content is used to improve Google products. Speech generation (generateContent with an AUDIO answer) is connected 2026-12-20 in electron/voice-cloud.cjs; the billing firewall is asked per model there. Speech to text with the same key is connected 2026-12-26: one clip (gemini-transcribe-1) in voice-cloud.cjs and a live stream (gemini-transcribe-live-1) in electron/gemini-ear.cjs, both free of charge on the Free tier of the pricing page read that day.",
    lane: { costProof: "official", trainsOnData: "yes", region: "unknown", codemixMode: "detect" },
  },
  {
    id: "anthropic",
    label: "Anthropic Claude",
    kind: "cloud",
    needs: ["text", "stream-text"],
    hindi: true,
    hinglish: true,
    functionCalling: true,
    interruption: true,
    freeTier: "none",
    verified: false,
    note: "Text only. The consumer voice mode is not an embeddable API.",
    lane: { costProof: "none", trainsOnData: "unknown", region: "unknown", codemixMode: "detect" },
  },
  {
    id: "xai",
    label: "xAI Grok",
    kind: "cloud",
    needs: ["text", "stream-text", "realtime-audio"],
    hindi: true,
    hinglish: true,
    functionCalling: true,
    interruption: true,
    freeTier: "unknown",
    verified: false,
    note: "Voice WebSocket connected (OpenAI-style events, Bearer key). The 24 kHz PCM16 default comes from secondary sources only; the xAI pages read state no format. Text is also available. Never run on a live account.",
    lane: { costProof: "none", trainsOnData: "unknown", region: "unknown", codemixMode: "detect" },
  },
  {
    id: "sarvam",
    label: "Sarvam AI",
    kind: "cloud",
    needs: ["stt", "tts", "text"],
    hindi: true,
    hinglish: true,
    functionCalling: false,
    interruption: false,
    freeTier: "unknown",
    verified: true,
    note: "Docs read 2026-11-08: one-shot text-to-speech and speech-to-text (hi-IN, en-IN; codemix for Hinglish) plus realtime speech-to-text (partial and final transcripts, saaras:v4) and text-to-speech (bulbul:v4-flash) over WebSocket; the key goes in the api-subscription-key header. Streaming is connected here and unit tested; never run on a live account. Pricing page read 2026-11-27: a one-time signup credit (no separate free tier), which is not a free allowance, so the lane stays unproven until paid access is on; the size is not stored here.",
    lane: { costProof: "trial", trainsOnData: "unknown", region: "in", codemixMode: "native" },
  },
  {
    id: "azure-speech",
    label: "Azure Speech",
    kind: "cloud",
    needs: ["stt", "tts"],
    hindi: true,
    hinglish: false,
    functionCalling: false,
    interruption: false,
    freeTier: "limited",
    verified: true,
    note: "Docs read 2026-11-07: text-to-speech REST with SSML and a regional address. The speech-to-text page and a Hindi voice name were not read; the owner sets the voice. The free allowance is the owner's setting.",
    lane: {
      costProof: "official",
      trainsOnData: "unknown",
      region: "unknown",
      codemixMode: "none",
    },
  },
  {
    id: "groq",
    label: "Groq Whisper",
    kind: "cloud",
    needs: ["stt"],
    hindi: true,
    hinglish: false,
    functionCalling: false,
    interruption: false,
    freeTier: "unknown",
    verified: false,
    note: "Research 2026-12-13, unverified: batch OpenAI-compatible speech to text. The console page shows free-tier limits but the plan mapping is unclear, so there is no free-allowance proof recorded and the lane is treated like a paid one. The script of Hinglish output is unpredictable: it sits behind Sarvam and Azure, and the script policy runs after it.",
    lane: { costProof: "none", trainsOnData: "unknown", region: "unknown", codemixMode: "none" },
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    kind: "cloud",
    needs: ["stt"],
    hindi: true,
    hinglish: false,
    functionCalling: false,
    interruption: false,
    freeTier: "unknown",
    verified: false,
    note: "Docs read 2026-12-20, unverified on a live account: an OpenAI-compatible /api/v1/audio/transcriptions with its own transcription model list; every audio model is billed per use, so the lane is treated like a paid one. The script of Hinglish output is unpredictable, so the script policy runs after it.",
    lane: { costProof: "none", trainsOnData: "unknown", region: "unknown", codemixMode: "none" },
  },
  {
    id: "google-chirp",
    label: "Google Chirp 3 HD",
    kind: "cloud",
    needs: ["tts"],
    hindi: true,
    hinglish: false,
    functionCalling: false,
    interruption: false,
    freeTier: "unknown",
    verified: false,
    note: "Research 2026-12-13, unverified: hi-IN streaming voices need a Cloud project (the most setup of any lane) and no SSML in streaming. Free-tier amounts were not read. No connection is built here yet; hidden until proven.",
    lane: { costProof: "none", trainsOnData: "unknown", region: "unknown", codemixMode: "none" },
  },
  {
    id: "deepgram",
    label: "Deepgram Nova-3",
    kind: "cloud",
    needs: ["stt"],
    hindi: true,
    hinglish: false,
    functionCalling: false,
    interruption: false,
    freeTier: "unknown",
    verified: false,
    note: "Research 2026-12-13, unverified: Hindi streaming speech to text; the only allowance is a one-time credit, which is not a free allowance. Its Aura voices have no Hindi (rejected). No connection is built here yet; hidden until proven.",
    lane: { costProof: "none", trainsOnData: "unknown", region: "unknown", codemixMode: "none" },
  },
  {
    id: "elevenlabs",
    label: "ElevenLabs",
    kind: "cloud",
    needs: ["stt", "tts"],
    hindi: true,
    hinglish: false,
    functionCalling: false,
    interruption: false,
    freeTier: "unknown",
    verified: false,
    note: "Research 2026-12-13, unverified: Scribe and voices run on plan credits, not a free API allowance. No connection is built here yet; hidden until proven.",
    lane: { costProof: "none", trainsOnData: "unknown", region: "unknown", codemixMode: "none" },
  },
  {
    id: "cloudflare",
    label: "Cloudflare Workers AI Whisper",
    kind: "cloud",
    needs: ["stt"],
    hindi: true,
    hinglish: false,
    functionCalling: false,
    interruption: false,
    freeTier: "unknown",
    verified: false,
    note: "Research 2026-12-13, unverified: a daily free allowance is stated for Workers AI but a call needs an account id as well as a token, and its voices have no Hindi (rejected). No connection is built here yet; hidden until proven.",
    lane: { costProof: "none", trainsOnData: "unknown", region: "unknown", codemixMode: "none" },
  },
];

export type VoiceCloudSettings = {
  cloudEnabled: boolean;
  localEnabled: boolean;
  allowedProviders: string[];
  /** Saved keys by provider id (presence only; the key itself never reaches this module). */
  keyPresent: Record<string, boolean>;
  dailyRequests: number;
  monthlyRequests: number;
  /** Audio minutes per month; 0 means none allowed. */
  monthlyAudioMinutes: number;
  /** Money the owner allows to spend. Zero by default. */
  spendLimitUsd: number;
  paidAllowed: boolean;
  paidApproved: boolean;
  /** The owner's voice mode (voice-mode.ts). Absent reads `auto`, the order this router always had. */
  mode?: EngineMode;
};

export const DEFAULT_CLOUD_SETTINGS: VoiceCloudSettings = {
  cloudEnabled: false,
  localEnabled: true,
  allowedProviders: [],
  keyPresent: {},
  dailyRequests: 0,
  monthlyRequests: 0,
  monthlyAudioMinutes: 0,
  spendLimitUsd: 0,
  paidAllowed: false,
  paidApproved: false,
};

export type Usage = {
  dayKey: string;
  monthKey: string;
  day: number;
  month: number;
  audioMinutes: number;
};

const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** Counts cloud requests per provider per day and month. The clock is injected. */
export class UsageLedger {
  private readonly rows = new Map<string, Usage>();
  constructor(private readonly now: () => number = Date.now) {}

  private row(provider: string): Usage {
    const t = this.now();
    const dayKey = dayOf(t);
    const monthKey = dayKey.slice(0, 7);
    const old = this.rows.get(provider);
    const row: Usage = {
      dayKey,
      monthKey,
      day: old && old.dayKey === dayKey ? old.day : 0,
      month: old && old.monthKey === monthKey ? old.month : 0,
      audioMinutes: old && old.monthKey === monthKey ? old.audioMinutes : 0,
    };
    this.rows.set(provider, row);
    return row;
  }

  usage(provider: string): Usage {
    return { ...this.row(provider) };
  }

  record(provider: string, audioMinutes = 0): void {
    const row = this.row(provider);
    row.day += 1;
    row.month += 1;
    row.audioMinutes += Math.max(0, audioMinutes);
  }

  /** Add audio minutes to a provider without counting another request. */
  addAudio(provider: string, minutes: number): void {
    this.row(provider).audioMinutes += Math.max(0, minutes);
  }

  snapshot(): Record<string, Usage> {
    return Object.fromEntries([...this.rows.keys()].map((id) => [id, this.usage(id)]));
  }

  restore(saved: Record<string, Usage>): void {
    for (const [id, row] of Object.entries(saved)) this.rows.set(id, { ...row });
  }
}

export type RouteRequest = {
  need: Need;
  /** The text or audio holds SENSITIVE material: a cloud provider is out. */
  sensitive: boolean;
  privacyMode: boolean;
  /** The billing firewall's answer for paid use. */
  billingAllowsPaid: boolean;
  /** The provider is expected to cost money for this call (for example a realtime API). */
  costsMoney?: (provider: ProviderCaps) => boolean;
  /** Minutes of audio this call would use. */
  audioMinutes?: number;
  needHindi?: boolean;
  needInterruption?: boolean;
  /** Hybrid only: the local engine was not sure about this clip, so a cloud lane may be asked. */
  hard?: boolean;
  online: boolean;
  /**
   * Whether the main process builds a request for this provider at this need (the registry's lane rows). When given, a
   * cloud provider without one is refused, so a preview never names a lane the main process would refuse.
   */
  lanes?: (providerId: string, need: Need) => boolean;
};

export type RouteDecision = {
  provider: ProviderCaps | null;
  active: "local" | "cloud" | "none";
  reason: string;
  refused: { id: string; why: string }[];
};

export const PAID_BY_DEFAULT = new Set(["openai", "xai"]);

/** A lane with no free-allowance proof, or only a one-time signup credit: it is treated like a paid lane. */
function lacksFreeProof(p: ProviderCaps): boolean {
  return p.lane?.costProof === "none" || p.lane?.costProof === "trial";
}

/** The refusal for a cloud lane with no cost proof: it is treated like a paid lane. */
const NO_LANE = "no connection is built for it at this step here yet";
const NO_COST_PROOF = "no cost proof: paid access must be on";
const TRIAL_ONLY = "only a one-time trial credit, not a free allowance: paid access must be on";

/** The plain-words training note for a lane, or null when the lane makes no such claim. */
export function trainsOnDataNote(p: ProviderCaps): string | null {
  return p.lane?.trainsOnData === "yes"
    ? "Free-tier audio may be used to improve the provider's products."
    : null;
}

/**
 * The cloud rows a settings page may list. A lane with no cost proof stays hidden until paid access is switched on;
 * a row with proof, or one with no descriptor, is listed as before. This only lists: it never enables a lane, and
 * `routeVoice` still decides every call.
 */
export function visibleLanes(
  table: ProviderCaps[],
  settings: Pick<VoiceCloudSettings, "paidAllowed">,
): ProviderCaps[] {
  return table.filter((p) => p.kind === "cloud" && (!lacksFreeProof(p) || settings.paidAllowed));
}

export function routeVoice(
  request: RouteRequest,
  settings: VoiceCloudSettings,
  ledger: UsageLedger,
  table: ProviderCaps[] = PROVIDERS,
): RouteDecision {
  const refused: { id: string; why: string }[] = [];
  const fits = (p: ProviderCaps): boolean =>
    p.needs.includes(request.need) &&
    (!request.needHindi || p.hindi) &&
    (!request.needInterruption || p.interruption);

  const gates = modeGates(settings.mode, {
    privacyMode: request.privacyMode,
    sensitive: request.sensitive,
  });
  const localFits = table.some((p) => p.kind === "local" && fits(p));
  // Hybrid keeps the cloud for a hard clip; a call with nothing local to answer it may still go to the cloud.
  const hybridHold = gates.cloudOnHardOnly && request.hard !== true && localFits;
  const cloudAllowed =
    settings.cloudEnabled &&
    gates.cloudAllowed &&
    !request.privacyMode &&
    !request.sensitive &&
    request.online &&
    !hybridHold;
  const cloudWhy = !settings.cloudEnabled
    ? "cloud AI is switched off"
    : request.privacyMode
      ? "privacy mode keeps this on the PC"
      : request.sensitive
        ? "sensitive content stays on the PC"
        : !gates.cloudAllowed
          ? gates.reason
          : hybridHold
            ? "Hybrid: local first, cloud only for a hard clip"
            : !request.online
              ? "no network"
              : "";

  if (cloudAllowed) {
    for (const p of table.filter((x) => x.kind === "cloud" && fits(x))) {
      if (request.lanes && !request.lanes(p.id, request.need)) {
        refused.push({ id: p.id, why: NO_LANE });
        continue;
      }
      if (!settings.allowedProviders.includes(p.id)) {
        refused.push({ id: p.id, why: "not on the allowed list" });
        continue;
      }
      if (!settings.keyPresent[p.id]) {
        refused.push({ id: p.id, why: "no key saved" });
        continue;
      }
      const paid = request.costsMoney ? request.costsMoney(p) : PAID_BY_DEFAULT.has(p.id);
      const unproven = lacksFreeProof(p);
      if (
        (paid || unproven) &&
        !(
          settings.paidAllowed &&
          settings.paidApproved &&
          settings.spendLimitUsd > 0 &&
          request.billingAllowsPaid
        )
      ) {
        refused.push({
          id: p.id,
          why: paid
            ? "paid use is not allowed and approved"
            : p.lane?.costProof === "trial"
              ? TRIAL_ONLY
              : NO_COST_PROOF,
        });
        continue;
      }
      const usage = ledger.usage(p.id);
      if (settings.dailyRequests <= 0 || usage.day >= settings.dailyRequests) {
        refused.push({ id: p.id, why: "daily quota used up or not set" });
        continue;
      }
      if (settings.monthlyRequests <= 0 || usage.month >= settings.monthlyRequests) {
        refused.push({ id: p.id, why: "monthly quota used up or not set" });
        continue;
      }
      const minutes = request.audioMinutes ?? 0;
      if (minutes > 0 && usage.audioMinutes + minutes > settings.monthlyAudioMinutes) {
        refused.push({ id: p.id, why: "audio minutes used up or not set" });
        continue;
      }
      return {
        provider: p,
        active: "cloud",
        reason: `${p.label} is allowed and inside its quota`,
        refused,
      };
    }
  }

  if (settings.localEnabled) {
    const local = table.find((p) => p.kind === "local" && fits(p));
    if (local) {
      const why =
        cloudWhy || (refused.length ? "every cloud provider was refused" : "local is the default");
      return { provider: local, active: "local", reason: `${local.label}: ${why}`, refused };
    }
  }
  return {
    provider: null,
    active: "none",
    // With nothing on this PC for it, the reason worth telling is why the cloud was not asked.
    reason:
      cloudWhy ||
      (settings.localEnabled ? "no local engine offers this" : "local AI is switched off"),
    refused,
  };
}
