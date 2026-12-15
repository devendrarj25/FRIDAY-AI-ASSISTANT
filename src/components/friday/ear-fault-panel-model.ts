/**
 * FRIDAY · Auto mode ear fault panel: what to show (pure).
 *
 * `EarFaultPanel` only draws this answer. The ear comes from `EarView` (`deriveEarView`), the sizes already on this
 * PC from `installedEarSizes`, and the words from the one ear vocabulary (`earProblemLine`, `earLine`). Nothing here
 * reads a store, a device or the clock. "Use another installed size now" names a size that is already on disk: no
 * button here ever fetches weights that are installed.
 */
import { earLine, type EarLang } from "@/lib/friday/ear-lines";
import { nearestInstalled } from "@/lib/friday/ear-ladder";
import { announceStep, earProblemLine } from "@/lib/friday/voice-health";
import { earCanHear, type EarView } from "@/lib/friday/voice-state";

export type EarPanelInput = {
  ear: EarView;
  /** Auto is running; the panel never shows outside it. */
  active: boolean;
  /** A voice repair is running right now (its download can be cancelled). */
  repairRunning: boolean;
  /** The desktop app answers repair calls. In a plain browser there is nothing to retry. */
  canRepair: boolean;
  online: boolean;
  /** Sizes whose files are on this PC, and the size FRIDAY wants to open. */
  installedSizes: readonly string[];
  chosenSize: string;
  plannedSize: string;
  /** The model list has not been read yet. */
  loading?: boolean;
  language?: EarLang;
};

export type EarPanelKind =
  "preparing" | "downloading" | "verifying" | "fault" | "degraded" | "wake-only";

export type EarPanelModel =
  | { page: "none" }
  | { page: "loading"; line: string }
  | { page: "offline"; line: string }
  | {
      page: "show";
      kind: EarPanelKind;
      /** One short plain sentence. */
      message: string;
      /** 0..100 while a model is fetched. */
      percent: number | null;
      retry: boolean;
      /** Only while a repair is running. */
      cancel: boolean;
      /** An installed size to switch to now; null when none is usable. */
      useSize: string | null;
      /** "Trying again in 30 s", only while FRIDAY retries by herself. */
      wait: string;
      /** What the polite live region says; empty until the next quarter of a download. */
      live: string;
    };

export const EAR_RETRY_LABEL = "Retry";
export const EAR_CANCEL_LABEL = "Cancel download";
export const EAR_USE_SIZE_LABEL = "Use another installed size now";

/** The label of the size button with the size it would open, so the button names what it does. */
export function sizeButtonLabel(size: string): string {
  return `${EAR_USE_SIZE_LABEL} (${size})`;
}

export function earPanelModel(input: EarPanelInput): EarPanelModel {
  const lang = input.language ?? "en";
  const { ear } = input;
  if (!input.active) return { page: "none" };
  if (ear.state === "ready") return { page: "none" };
  if (input.loading) return { page: "loading", line: earLine("getting-ready", lang) };
  const useSize = nearestInstalled({
    chosenSize: input.chosenSize,
    plannedSize: input.plannedSize,
    installedSizes: input.installedSizes,
    windowsSpeech: { available: false, onDevice: null },
    wakeReady: false,
  });
  const wait = ear.nextTryS !== null ? earLine("next-try", lang, { n: ear.nextTryS }) : "";
  const step = announceStep(ear.percent);
  const liveLine = step > 0 ? earLine("getting-ready-pct", lang, { pct: step }) : "";
  if (ear.state === "downloading") {
    if (!input.online && !input.repairRunning)
      return { page: "offline", line: earLine("offline", lang) };
    return {
      page: "show",
      kind: "downloading",
      message:
        ear.percent === null
          ? earLine("getting-ready", lang)
          : earLine("getting-ready-pct", lang, { pct: ear.percent }),
      percent: ear.percent,
      retry: false,
      cancel: input.repairRunning,
      useSize,
      wait: "",
      live: liveLine,
    };
  }
  if (ear.state === "verifying" || ear.state === "preparing") {
    return {
      page: "show",
      kind: ear.state === "verifying" ? "verifying" : "preparing",
      message: earLine(ear.state === "verifying" ? "checking-model" : "getting-ready", lang),
      percent: null,
      retry: false,
      cancel: input.repairRunning,
      useSize,
      wait: "",
      live: "",
    };
  }
  if (earCanHear(ear.state)) {
    // Degraded: she hears on a labelled fallback, and says so. Retry fetches the proper model again.
    const windows = ear.rung === "windows-speech";
    return {
      page: "show",
      kind: "degraded",
      message:
        ear.cause === "ear-pin-mismatch"
          ? earLine("pin-kept", lang)
          : earLine(windows ? "degraded-windows" : "degraded-local", lang),
      percent: null,
      retry: input.canRepair && ear.cause !== "ear-pin-mismatch",
      cancel: false,
      useSize,
      wait,
      live: "",
    };
  }
  // Unavailable: the cause names why, in the one vocabulary.
  if (ear.cause === "ear-offline" && !input.online && !useSize)
    return { page: "offline", line: earProblemLine(ear, lang) };
  return {
    page: "show",
    kind: ear.rung === "wake-only" ? "wake-only" : "fault",
    message: earProblemLine(ear, lang),
    percent: null,
    // A crash hold and an incompatible engine are not cured by pressing again; the owner presses once the hold ends.
    retry: input.canRepair && ear.cause !== "ear-engine-incompatible",
    cancel: input.repairRunning,
    useSize,
    wait,
    live: earProblemLine(ear, lang),
  };
}
