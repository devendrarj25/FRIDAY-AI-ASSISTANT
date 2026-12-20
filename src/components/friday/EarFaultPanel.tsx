import { useEffect, useState } from "react";
import { AlertTriangle, Ear, Loader2, Mic, RotateCcw, X } from "lucide-react";
import { assistantMode } from "@/lib/friday/assistant-mode";
import { desktopApi } from "@/lib/friday/desktop";
import { installedEarSizes } from "@/lib/friday/ear-ladder";
import { checkMicrophone } from "@/lib/friday/mic-check";
import { echoGrantLine, type PreflightResult } from "@/lib/friday/mic-preflight";
import { faultLanguage } from "@/lib/friday/mic-session";
import { preferences } from "@/lib/friday/preferences";
import { useAssistantSlice } from "@/lib/friday/use-assistant-mode";
import { useModels } from "@/lib/friday/use-models";
import { useNetwork } from "@/lib/friday/use-network";
import { PANEL_BUTTON } from "@/components/friday/ui";
import { OPEN_PRIVACY_LABEL } from "@/components/friday/mic-fault-panel-model";
import {
  EAR_CANCEL_LABEL,
  EAR_RETRY_LABEL,
  earPanelModel,
  plannedEarSize,
  sizeButtonLabel,
} from "@/components/friday/ear-fault-panel-model";
import type { EarLang } from "@/lib/friday/ear-lines";
import { cn } from "@/lib/utils";

/** This PC's planned speech size (voice:budget sttSize), read once per app run when the panel first needs it. */
let plannedSizeRead: Promise<string> | null = null;
function readPlannedSize(): Promise<string> {
  plannedSizeRead ??= Promise.resolve(desktopApi()?.voiceBudget?.())
    .then((budget) => (budget?.ok && budget.sttSize ? String(budget.sttSize) : ""))
    .catch(() => "")
    .then((size) => {
      // An unanswered read is asked again next time; a planned size stands for the run.
      if (!size) plannedSizeRead = null;
      return size;
    });
  return plannedSizeRead;
}

/**
 * The speech ear is on its way or cannot hear: what is happening, how far it is, and what the owner can do now.
 * Retry goes through the one repair path (`retryEar`), Cancel drops the download in flight, and "Use another
 * installed size now" opens a size that is already on this PC (nothing is fetched again). It draws
 * `earPanelModel`; the words come from the one ear vocabulary, so the bar, the chip and this panel agree.
 */
export function EarFaultPanel() {
  const ear = useAssistantSlice((state) => state.ear);
  const active = useAssistantSlice(
    (state) =>
      state.mode === "auto" &&
      !state.stopped &&
      state.voiceState !== "OFF" &&
      state.voiceState !== "STOPPING",
  );
  const repairRunning = useAssistantSlice((state) => state.repair.running);
  // The Auto bar's download chip shows the same fetch with its own Cancel (VoiceDownloadBar): read it, so the
  // panel does not repeat it.
  const downloadShown = useAssistantSlice(
    (state) =>
      state.download !== null &&
      state.download.stage !== "ready" &&
      state.download.stage !== "failed",
  );
  const modelsState = useModels();
  const net = useNetwork();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [budgetSize, setBudgetSize] = useState("");
  const voice = preferences.getSnapshot().voice;
  const needsPlan = active && ear.state !== "ready" && String(voice.sttSize || "auto") === "auto";
  useEffect(() => {
    if (!needsPlan) return;
    let live = true;
    void readPlannedSize().then((size) => {
      if (live && size) setBudgetSize(size);
    });
    return () => {
      live = false;
    };
  }, [needsPlan]);
  const language = faultLanguage(voice) as EarLang;
  const model = earPanelModel({
    ear,
    active,
    repairRunning,
    downloadShown,
    canRepair: Boolean(desktopApi()?.repairVoice),
    online: net.online,
    installedSizes: installedEarSizes(modelsState.installed),
    chosenSize: String(voice.sttSize || "auto"),
    plannedSize: plannedEarSize(voice.sttSize, budgetSize),
    language,
  });
  if (model.page === "none") return null;
  const retry = async () => {
    setBusy(true);
    setError("");
    try {
      await assistantMode.retryEar();
    } catch {
      setError("The speech model could not be fetched again. Try once more.");
    } finally {
      setBusy(false);
    }
  };
  if (model.page === "loading" || model.page === "offline") {
    return (
      <div className="flex max-w-full flex-col gap-1.5 px-3 pt-2 text-meta-sm" data-ear-fault-panel>
        <p className="text-muted-foreground">{model.line}</p>
      </div>
    );
  }
  const fault = model.kind === "fault" || model.kind === "wake-only";
  return (
    <div className="flex max-w-full flex-col gap-1.5 px-3 pt-2 text-meta-sm" data-ear-fault-panel>
      <p role="status" aria-live="polite" className="sr-only">
        {model.live}
      </p>
      <div
        data-ear-fault={model.kind}
        className={cn(
          "flex flex-wrap items-center gap-1.5 rounded-ctl border px-2 py-1",
          fault
            ? "border-warning/40 bg-warning/10 text-warning"
            : "border-primary/25 bg-primary/5 text-muted-foreground",
        )}
      >
        {fault ? (
          <AlertTriangle className="size-3 shrink-0" aria-hidden="true" />
        ) : model.kind === "degraded" ? (
          <Ear className="size-3 shrink-0" aria-hidden="true" />
        ) : (
          <Loader2 className="size-3 shrink-0 animate-spin" aria-hidden="true" />
        )}
        <span className="min-w-0 break-words">{model.message}</span>
        {model.percent !== null ? (
          <span
            role="progressbar"
            aria-label={model.message}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={model.percent}
            className="h-1 w-20 shrink-0 overflow-hidden rounded-full bg-primary/15"
          >
            <span
              className="block h-full w-full origin-left rounded-full bg-primary transition-transform duration-300"
              style={{ transform: `scaleX(${Math.max(0, Math.min(100, model.percent)) / 100})` }}
            />
          </span>
        ) : null}
        {model.wait ? <span className="text-muted-foreground">{model.wait}</span> : null}
        {model.retry ? (
          <button
            type="button"
            onClick={() => void retry()}
            disabled={busy}
            className={PANEL_BUTTON}
          >
            <RotateCcw className="size-3" aria-hidden="true" />
            {EAR_RETRY_LABEL}
          </button>
        ) : null}
        {model.cancel ? (
          <button
            type="button"
            onClick={() => void assistantMode.cancelEarDownload()}
            className={PANEL_BUTTON}
          >
            <X className="size-3" aria-hidden="true" />
            {EAR_CANCEL_LABEL}
          </button>
        ) : null}
        {model.useSize ? (
          <button
            type="button"
            onClick={() => assistantMode.useInstalledEarSize(model.useSize as string)}
            className={PANEL_BUTTON}
          >
            {sizeButtonLabel(model.useSize)}
          </button>
        ) : null}
      </div>
      {error ? (
        <p className="text-destructive" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/**
 * "Check microphone" under a microphone fault: the preflight's named state in one plain sentence, the Windows
 * privacy button when that is where it is fixed, and an honest echo-cancellation line from the live track.
 */
export function MicCheckRow() {
  const [result, setResult] = useState<PreflightResult | null>(null);
  const [checking, setChecking] = useState(false);
  const [openError, setOpenError] = useState("");
  const run = async () => {
    setChecking(true);
    setOpenError("");
    try {
      setResult(await checkMicrophone());
    } finally {
      setChecking(false);
    }
  };
  const openPrivacy = async () => {
    const open = desktopApi()?.openMicPrivacySettings;
    if (!open) return;
    const reply = await open();
    if (!reply.ok) setOpenError("Windows Settings did not open. Open Privacy, then Microphone.");
  };
  const echo = result?.capture ? echoGrantLine(true, result.capture.echoCancellation) : null;
  return (
    <div className="flex flex-wrap items-center gap-1.5" data-mic-check>
      <button type="button" onClick={() => void run()} disabled={checking} className={PANEL_BUTTON}>
        {checking ? (
          <Loader2 className="size-3 animate-spin" aria-hidden="true" />
        ) : (
          <Mic className="size-3" aria-hidden="true" />
        )}
        Check microphone
      </button>
      {result ? (
        <span
          role="status"
          aria-live="polite"
          data-mic-check-state={result.state}
          className="min-w-0 break-words"
        >
          {result.line}
        </span>
      ) : null}
      {result?.opensPrivacyPage && desktopApi()?.openMicPrivacySettings ? (
        <button type="button" onClick={() => void openPrivacy()} className={PANEL_BUTTON}>
          {OPEN_PRIVACY_LABEL}
        </button>
      ) : null}
      {result?.retry ? (
        <button
          type="button"
          onClick={() => void run()}
          disabled={checking}
          className={PANEL_BUTTON}
        >
          <RotateCcw className="size-3" aria-hidden="true" />
          Retry
        </button>
      ) : null}
      {echo ? <span className="min-w-0 break-words text-muted-foreground">{echo.line}</span> : null}
      {openError ? (
        <span role="alert" className="text-destructive">
          {openError}
        </span>
      ) : null}
    </div>
  );
}
