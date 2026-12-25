import { WINDOWS_SPEECH_ONLINE_LABEL } from "./ear-ladder";
import { earGettingReady, type EarStatusCodes } from "./voice-heal";

export type SttEngine = "whisper.cpp" | "faster-whisper" | "moonshine" | "cloud" | "command";

export type SttChoice = {
  engine: SttEngine;
  quality:
    | "pretrained-base"
    | "pretrained-optional"
    | "english-stream"
    | "cloud-opt-in"
    | "fallback-keywords";
  localFilesOnly: true;
  downloads: false;
  argv: string[];
};

const memory = new Map<string, number>();

export function resetSttMemory(): void {
  memory.clear();
}

export function rememberBenchmark(engine: SttEngine, ms: number): void {
  const previous = memory.get(engine);
  memory.set(engine, previous === undefined ? ms : Math.min(previous, ms));
}

export function chooseStt(input: {
  whisperCpp: boolean;
  modelReady: boolean;
  fasterWhisper: boolean;
  moonshine: boolean;
  english: boolean;
  cloudAllowed: boolean;
  network: boolean;
  cli: string;
  model: string;
  wav: string;
}): SttChoice {
  const ranked = [...memory.entries()].sort((a, b) => a[1] - b[1]);
  const fastest = ranked[0]?.[0];
  const local = (engine: SttEngine, quality: SttChoice["quality"], argv: string[]): SttChoice => ({
    engine,
    quality,
    localFilesOnly: true,
    downloads: false,
    argv,
  });
  if (fastest === "whisper.cpp" && input.whisperCpp && input.modelReady) {
    return local("whisper.cpp", "pretrained-base", [
      input.cli,
      "-m",
      input.model,
      "-f",
      input.wav,
      "--no-prints",
    ]);
  }
  if (input.whisperCpp && input.modelReady) {
    return local("whisper.cpp", "pretrained-base", [
      input.cli,
      "-m",
      input.model,
      "-f",
      input.wav,
      "--no-prints",
    ]);
  }
  if (fastest === "faster-whisper" && input.fasterWhisper) {
    return local("faster-whisper", "pretrained-optional", []);
  }
  if (input.fasterWhisper) return local("faster-whisper", "pretrained-optional", []);
  if (input.moonshine && input.english) return local("moonshine", "english-stream", []);
  if (input.cloudAllowed && input.network) return local("cloud", "cloud-opt-in", []);
  return local("command", "fallback-keywords", []);
}

/** Hold the last word until a later partial repeats it. */
export function whisperMutePlan(muted: boolean): { stop: boolean } {
  return { stop: muted };
}

export function holdUnstable(partial: string, priorHeld = ""): { stable: string; held: string } {
  const words = partial.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return { stable: "", held: "" };
  const held = words[words.length - 1] ?? "";
  if (priorHeld && held === priorHeld) return { stable: words.join(" "), held: "" };
  if (words.length === 1) return { stable: "", held };
  return { stable: words.slice(0, -1).join(" "), held };
}

export type LiveSttEngine = "faster-whisper" | "moonshine" | "windows-speech" | "none";

export type LiveSttStatus = "ready" | "downloading" | "loading" | "blocked" | "missing";

/** A rung that could listen while faster-whisper is still getting ready: shown beside it, never in its place. */
export type LiveSttFallback = "moonshine" | "windows-speech";

/**
 * The live ladder. faster-whisper, then Moonshine when English weights are
 * already on disk, then Windows speech when that language pack is installed.
 * Privacy mode stays on this list. Nothing here is a cloud engine.
 */
export function planLiveStt(input: {
  whisperReady: boolean;
  weightsReady: boolean;
  downloading?: boolean;
  percent?: number;
  blocked?: boolean;
  blockReason?: string;
  size?: string;
  sizeReason?: string;
  english: boolean;
  moonshineReady: boolean;
  windowsSpeech: boolean;
  privacy?: boolean;
  /**
   * faster-whisper is installed and on its way (starting, waiting for the load slot, loading, warming, resting, or the
   * package check has not answered yet). It stays the engine: a lower rung is only reported as `fallback`.
   */
  loading?: boolean;
  loadingReason?: string;
}): {
  engine: LiveSttEngine;
  status: LiveSttStatus;
  reason: string;
  /** False for the Windows rung: it may use Microsoft's online service unless proven to run on this device. */
  local: boolean;
  /** The lower rung that is ready while faster-whisper gets ready (information for the Doctor, never the engine). */
  fallback?: LiveSttFallback;
} {
  void input.privacy;
  if (input.whisperReady && input.weightsReady) {
    const size = input.size || "base";
    return {
      engine: "faster-whisper",
      status: "ready",
      reason: input.sizeReason || `faster-whisper ${size}`,
      local: true,
    };
  }
  if (input.downloading) {
    const pct = Number(input.percent);
    const mark = Number.isFinite(pct) && pct > 0 ? ` ${Math.round(pct)}%` : "";
    return {
      engine: "faster-whisper",
      status: "downloading",
      reason: `downloading${mark}`,
      local: true,
    };
  }
  if (input.loading && !input.blocked) {
    // Windows speech becomes the engine only when faster-whisper is really missing or failed; while it loads or rests
    // it stays the engine and the lower rung is a named fallback (the owner's run of 2026-12-21 showed windows-speech
    // as the engine while the faster-whisper model loaded, so Auto read the ear as broken).
    const fallback: LiveSttFallback | undefined =
      input.english && input.moonshineReady
        ? "moonshine"
        : input.windowsSpeech
          ? "windows-speech"
          : undefined;
    return {
      engine: "faster-whisper",
      status: "loading",
      reason: input.loadingReason || "faster-whisper is getting ready",
      local: true,
      ...(fallback ? { fallback } : {}),
    };
  }
  const blocked = input.blocked
    ? {
        engine: "faster-whisper" as const,
        status: "blocked" as const,
        reason: input.blockReason || "blocked",
        local: true as const,
      }
    : null;
  if (input.english && input.moonshineReady) {
    return {
      engine: "moonshine",
      status: "ready",
      reason: "Moonshine English weights are on disk",
      local: true,
    };
  }
  if (input.windowsSpeech) {
    return {
      engine: "windows-speech",
      status: "ready",
      reason: `${WINDOWS_SPEECH_ONLINE_LABEL}: a Windows speech language pack is installed`,
      local: false,
    };
  }
  if (blocked) return blocked;
  return {
    engine: "none",
    status: "missing",
    reason: "Install a local speech model, or add a Windows speech language pack.",
    local: true,
  };
}

export type LiveSttFacts = {
  available?: boolean;
  ready?: boolean;
  engine?: string;
  reason?: string | null | undefined;
  dependency?: string;
  worker?: string;
  inference?: string;
  /** The main process's stage of the speech engine (electron/stt.cjs `stage`), when it reports one. */
  stage?: string;
  loading?: unknown;
  moonshineReady?: boolean;
  windowsSpeech?: boolean;
  downloading?: boolean;
  /** FRIDAY's own ears as the speech worker reports them (the status payload's `ownEars`). */
  ownEars?: ReadonlyArray<{ label: string; ready: boolean; loaded: boolean }>;
};

/** The same ladder Auto mode uses, fed by a kernel status payload. */
export function liveSttFromStatus(
  state: LiveSttFacts,
  lang: string,
  privacy = false,
): ReturnType<typeof planLiveStt> {
  const reason = state.reason || "";
  const blockedWords = /blocked:|not allowlisted/i.test(reason);
  const loading = !blockedWords && earGettingReady(state as EarStatusCodes, reason);
  return planLiveStt({
    whisperReady: state.engine === "faster-whisper" && Boolean(state.available),
    weightsReady: Boolean(state.ready),
    downloading: Boolean(state.downloading) || /download/i.test(reason),
    blocked: /blocked:|not allowlisted/i.test(reason),
    blockReason: reason,
    english: /^en/i.test(lang),
    moonshineReady: Boolean(state.moonshineReady),
    windowsSpeech: Boolean(state.windowsSpeech),
    privacy,
    ...(loading ? { loading: true, ...(reason ? { loadingReason: reason } : {}) } : {}),
  });
}

let remembered: ReturnType<typeof planLiveStt> | null = null;

export function rememberLiveStt(plan: ReturnType<typeof planLiveStt> | null): void {
  remembered = plan;
}

export function rememberedLiveStt(): ReturnType<typeof planLiveStt> | null {
  return remembered;
}

/**
 * One short sentence naming FRIDAY's own ears that are installed and ready on this PC ("" when none is), so the Doctor
 * row does not name only the generic engine while an own ear may be the one hearing the owner.
 */
export function ownEarsLine(ears: LiveSttFacts["ownEars"]): string {
  const ready = (ears ?? []).filter((ear) => ear.ready);
  if (!ready.length) return "";
  const names = ready.map((ear) => (ear.loaded ? `${ear.label} (loaded)` : ear.label));
  return `Own ears ready: ${names.join(", ")}.`;
}

export function sttLadderDoctor(
  plan: ReturnType<typeof planLiveStt>,
  ears?: LiveSttFacts["ownEars"],
): {
  id: string;
  label: string;
  group: string;
  status: "Ready" | "Warning";
  detail: string;
  fixable: false;
} {
  return {
    id: "stt:ladder",
    label: "Speech engine",
    group: "Voice",
    status: plan.status === "ready" ? "Ready" : "Warning",
    detail: [`${plan.engine}: ${plan.reason}`, ownEarsLine(ears)].filter(Boolean).join(". "),
    fixable: false,
  };
}

export function sttQualityLabel(engine: SttEngine): string {
  if (engine === "command") return "keyword fallback, not a full transcriber";
  if (engine === "whisper.cpp") return "pretrained base model, not a from-scratch model";
  if (engine === "cloud") return "cloud engine, off unless the owner turned it on";
  return "optional pretrained engine";
}
