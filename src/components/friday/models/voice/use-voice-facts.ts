import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { desktopApi } from "@/lib/friday/desktop";
import { HINDI_LIGHT_MODEL_ID } from "@/lib/friday/voice-engine/tts-provider";
import { NEURAL_VOICE_MODEL } from "@/lib/friday/model-catalog";
import { sanitizeCloudPrefs, loadLedger } from "@/lib/friday/voice-engine/voice-cloud-settings";
import { stageMode } from "@/lib/friday/voice-engine/voice-mode";
import { isJobActive } from "@/lib/friday/models-engine";
import { useBilling } from "@/lib/friday/use-billing";
import { useModels } from "@/lib/friday/use-models";
import { useNetwork } from "@/lib/friday/use-network";
import { usePreferences } from "@/lib/friday/use-preferences";
import { useSharedVoiceStatus } from "@/lib/friday/use-shared-voice-status";
import { onSystemVoices } from "@/lib/friday/voice-library";
import type { SpeechBudgetView } from "@/lib/friday/voice-engine/voice-choices";
import type { LaneFacts, VoiceFacts } from "@/lib/friday/models-voice";

/**
 * The facts the Voice tab reads that are not stored in the preferences: the names of the saved keys (never a key), the
 * counted cloud usage of this PC, and whether the voice status was asked for. One small shared store, so the seven
 * blocks of the tab read once instead of once each. Read when the first block mounts and again on `refresh`; never on
 * a timer.
 */
type Extra = {
  keys: Record<string, boolean>;
  budget: SpeechBudgetView;
  usage: LaneFacts["usage"];
  /** True until the first read finished, so a block can say "reading". */
  reading: boolean;
  /** The names of the saved keys were really read. A read that failed is not "no key". */
  keysRead: boolean;
};

let extra: Extra = { keys: {}, budget: null, usage: {}, reading: true, keysRead: false };
let inFlight: Promise<void> | null = null;
const listeners = new Set<() => void>();

const publish = (next: Extra) => {
  extra = next;
  listeners.forEach((fn) => fn());
};

function readUsage(): LaneFacts["usage"] {
  try {
    const store = typeof localStorage === "undefined" ? null : localStorage;
    const ledger = loadLedger(store);
    const snap = ledger.snapshot();
    return Object.fromEntries(
      Object.entries(snap).map(([id, row]) => [
        id,
        { day: row.day, month: row.month, audioMinutes: row.audioMinutes },
      ]),
    );
  } catch {
    return {};
  }
}

async function readBudget(): Promise<SpeechBudgetView> {
  try {
    const row = await desktopApi()?.voiceBudget?.();
    return row?.ok ? { sttSize: row.sttSize, speechBudgetGb: row.speechBudgetGb } : null;
  } catch {
    return null;
  }
}

function readExtra(): Promise<void> {
  inFlight ||= Promise.all([
    Promise.resolve(desktopApi()?.voiceCloudKeyStatus?.()).catch(() => null),
    readBudget(),
  ])
    .then(([row, budget]) => {
      publish({
        keys: row && typeof row === "object" ? { ...row } : {},
        budget,
        usage: readUsage(),
        reading: false,
        keysRead: Boolean(row) && typeof row === "object",
      });
    })
    .catch(() =>
      publish({ keys: {}, budget: null, usage: readUsage(), reading: false, keysRead: false }),
    )
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};

/** Tests start each case from a clean state. */
export function resetVoiceFactsForTest() {
  extra = { keys: {}, budget: null, usage: {}, reading: true, keysRead: false };
  inFlight = null;
  listeners.clear();
}

export type VoiceFactsRead = {
  facts: VoiceFacts;
  lane: LaneFacts;
  /** What this PC can carry for speech (the speech size choices read it); null until read or when unknown. */
  budget: SpeechBudgetView;
  /** True until the first read of the saved-key names and the speech budget finished. */
  reading: boolean;
  /** The speech status read: loading, offline (browser preview), error, or ready. */
  phase: VoiceFacts["statusPhase"];
  error: unknown;
  /** Read the live voice status, the saved-key list and the usage again. */
  refresh: () => void;
  /** True while a download of this model id runs. */
  downloading: (modelId: string) => boolean;
};

/** Everything the Voice tab's lists read, from the stores the app already has. */
export function useVoiceFacts(): VoiceFactsRead {
  const prefs = usePreferences();
  const modelState = useModels();
  const billing = useBilling();
  const net = useNetwork();
  const { state, refresh: refreshStatus } = useSharedVoiceStatus();
  const read = useSyncExternalStore(
    subscribe,
    () => extra,
    () => extra,
  );
  const [systemVoices, setSystemVoices] = useState<number | null>(null);

  useEffect(() => onSystemVoices((list) => setSystemVoices(list.length)), []);
  useEffect(() => {
    void readExtra();
  }, []);

  const refresh = useCallback(() => {
    refreshStatus();
    void readExtra();
  }, [refreshStatus]);

  const voice = prefs.voice;
  const scanned = Boolean(modelState.lastScanAt);
  const installed = scanned ? modelState.installed : null;
  const paidAccess =
    billing.bridge === "desktop" && billing.error === null && billing.billing.paidAccess === true;

  const downloading = useMemo(() => {
    const out: Record<string, number> = {};
    for (const job of modelState.jobs) {
      if (isJobActive(job.phase)) out[job.modelId] = job.progress;
    }
    return out;
  }, [modelState.jobs]);

  const status = state.phase === "ready" ? state.status : null;

  const facts = useMemo<VoiceFacts>(() => {
    const chain = status?.local?.tts ?? null;
    const kokoro = chain?.chain.find((link) => link.id === "kokoro");
    const cloud = sanitizeCloudPrefs(voice.cloudVoice);
    const desktop = Boolean(desktopApi());
    return {
      desktop,
      privacyMode: voice.privacyMode === true,
      paidAccess,
      online: net.online,
      installed,
      downloading,
      status,
      statusPhase: state.phase,
      voice,
      keys: read.keys,
      speaking: {
        desktop,
        online: net.online,
        privacyMode: voice.privacyMode === true,
        mode: stageMode(voice, "speaker"),
        billingAllowsPaid: paidAccess,
        localReady: installed ? Boolean(installed[NEURAL_VOICE_MODEL]) : null,
        kokoroReady: kokoro ? kokoro.state === "ready" : null,
        hindiLightReady:
          chain?.hindiLight != null
            ? chain.hindiLight.ready
            : installed
              ? Boolean(installed[HINDI_LIGHT_MODEL_ID])
              : null,
        systemVoices,
        browserSpeech: typeof speechSynthesis !== "undefined",
        keys: read.keys,
        cloud: { cloudEnabled: cloud.cloudEnabled, allowedProviders: cloud.allowedProviders },
      },
    };
  }, [
    status,
    state.phase,
    voice,
    paidAccess,
    net.online,
    installed,
    downloading,
    read.keys,
    systemVoices,
  ]);

  const lane = useMemo<LaneFacts>(
    () => ({
      voice,
      keys: read.keys,
      paidAccess,
      privacyMode: voice.privacyMode === true,
      keysKnown: read.keysRead,
      usage: read.usage,
    }),
    [voice, read.keys, read.keysRead, read.usage, paidAccess],
  );

  return {
    facts,
    lane,
    budget: read.budget,
    reading: read.reading,
    phase: state.phase,
    error: state.phase === "error" ? state.error : null,
    refresh,
    downloading: (modelId: string) => downloading[modelId] !== undefined,
  };
}
