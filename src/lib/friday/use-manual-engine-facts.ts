import { useCallback, useEffect, useMemo, useState } from "react";
import { desktopApi } from "./desktop";
import { HINDI_LIGHT_MODEL_ID } from "./voice-engine/tts-provider";
import { NEURAL_VOICE_MODEL } from "./model-catalog";
import { sanitizeCloudPrefs } from "./voice-engine/voice-cloud-settings";
import { stageMode } from "./voice-engine/voice-mode";
import type { SpeechBudgetView } from "./voice-engine/voice-choices";
import { useAssistantSlice } from "./use-assistant-mode";
import { useBilling } from "./use-billing";
import { useModels } from "./use-models";
import { useNetwork } from "./use-network";
import { usePreferences } from "./use-preferences";
import { useVoiceModeStatus, type VoiceModeState } from "./use-voice-mode-status";
import { onSystemVoices } from "./voice-library";
import type { ManualFacts } from "@/components/friday/settings/voice-engines-model";

export type ManualFactsRead = {
  facts: ManualFacts;
  /** The live voice status read (the ears and voices the main process reports). */
  modeState: VoiceModeState;
  /** Read the live voice status and the saved-key list again (the Retry button). */
  refresh: () => Promise<boolean>;
};

/**
 * The facts the manual engine rows and the voice pickers need, from what the app already reads: the model store, the
 * voice status of the main process, the saved-key list (names only), the speech budget, the billing firewall, the
 * network and the system voices. Read on open and on `refresh`, never on a timer. Missing pieces read as unknown, and
 * the rows say so.
 */
export function useManualEngineFacts(): ManualFactsRead {
  const prefs = usePreferences();
  const modelState = useModels();
  const billing = useBilling();
  const net = useNetwork();
  const wakeReady = useAssistantSlice((state) => state.wakeEngine.ready);
  const { state: modeState, refresh: refreshMode } = useVoiceModeStatus();
  const [keys, setKeys] = useState<Record<string, boolean>>({});
  const [budget, setBudget] = useState<SpeechBudgetView>(null);
  const [systemVoices, setSystemVoices] = useState<number | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => onSystemVoices((list) => setSystemVoices(list.length)), []);

  useEffect(() => {
    let live = true;
    const api = desktopApi();
    void Promise.resolve(api?.voiceCloudKeyStatus?.())
      .then((row) => {
        if (live && row && typeof row === "object") setKeys(row);
      })
      .catch(() => {
        if (live) setKeys({});
      });
    const read = api?.voiceBudget;
    if (read) {
      void read()
        .then((row) => {
          if (live && row?.ok)
            setBudget({ sttSize: row.sttSize, speechBudgetGb: row.speechBudgetGb });
        })
        .catch(() => undefined);
    }
    return () => {
      live = false;
    };
  }, [attempt]);

  const refresh = useCallback(() => {
    setAttempt((n) => n + 1);
    return refreshMode();
  }, [refreshMode]);

  const scanned = Boolean(modelState.lastScanAt);
  const installed = scanned ? modelState.installed : null;
  const voice = prefs.voice;
  const paidAccess =
    billing.bridge === "desktop" && billing.error === null && billing.billing.paidAccess === true;

  const facts = useMemo<ManualFacts>(() => {
    const chain = modeState.phase === "ready" ? modeState.status.local.tts : null;
    const kokoro = chain?.chain.find((link) => link.id === "kokoro");
    const cloud = sanitizeCloudPrefs(voice.cloudVoice);
    const desktop = Boolean(desktopApi());
    return {
      desktop,
      privacyMode: voice.privacyMode === true,
      paidAccess,
      online: net.online,
      installed,
      budget,
      wakeModelReady: wakeReady === true,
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
        keys,
        cloud: { cloudEnabled: cloud.cloudEnabled, allowedProviders: cloud.allowedProviders },
      },
    };
  }, [modeState, voice, paidAccess, net.online, installed, budget, wakeReady, systemVoices, keys]);

  return { facts, modeState, refresh };
}
