/**
 * FRIDAY · the voice engine registry: ONE table of every speech engine FRIDAY uses or may use.
 *
 * Roles: speech to text, text to speech, voice activity, turn end, wake word, speaker, language ID, denoise and Hindi
 * punctuation. Each row carries what the Capability Registry asks of a voice engine (docs/FRIDAY_MASTER_ROADMAP.md 2.2):
 * Hindi named yes or no, the licence of the code and of the weights apart, the runtime and whether it is torch-free,
 * the files with their sizes, memory, CPU or GPU, streaming, a latency class, the status and the owner-decision flags.
 * The rows are data (`voice-engine-table.ts`); this file holds the types and the rules that read them.
 *
 * Honesty rules, each pinned by a test:
 *  - a pinned engine's memory, disk and CPU or GPU numbers are the model catalogue's `voiceModelFacts`, which a test
 *    keeps equal to `FACTS` in electron/voice-pins.cjs; the table repeats none of them;
 *  - an engine is `usable` only with a live wrapper (a file of this repository that runs it) AND a self-test, and
 *    never while its status is `candidate-runtime-missing`; a candidate is listed so the Models page and the Install
 *    Manager can say "not installable yet" and why, never offered as a working choice;
 *  - the fallback chain per role and language is explicit data, then trimmed by detected facts (`budgetFor`, the same
 *    `checkModelFits`), never by a GPU name; it names every engine it left out and why, and changes no audible default.
 * Pure: no file, network, clock or model.
 */
import { voiceModelFacts } from "../model-catalog";
import { budgetFor, checkModelFits, type BudgetGpu, type HardwareFacts } from "./hardware-profile";
import {
  VOICE_ENGINE_TABLE,
  VOICE_CHAINS,
  EAR_LADDERS,
  EAR_CLOUD_LANE,
} from "./voice-engine-table";

export type VoiceRole =
  "stt" | "tts" | "vad" | "turn" | "wake" | "speaker" | "langid" | "denoise" | "punct";
export type VoiceLang = "hi" | "en" | "hinglish";
/**
 * The script an ear writes (or needs written) for its turns: `devanagari` for the Hindi ears, `latin` for the English
 * and Roman Hinglish ears, `any` where the output follows the speech (the Whisper sizes, Trelis, Sarvam code-mix).
 * The script policy reads it after the ear, so a Roman line from a Devanagari ear (or the reverse) is flagged.
 */
export type ScriptNeed = "devanagari" | "latin" | "any";
export const VOICE_LANGS: readonly VoiceLang[] = ["hi", "en", "hinglish"];
/** `unverified`: nobody measured it for FRIDAY; the engine stays eligible only where it was eligible before. */
export type LangSupport = "yes" | "no" | "unverified";
export type EngineRuntime =
  "onnxruntime" | "ctranslate2" | "gguf" | "python-package" | "system" | "cloud" | "rules";
export type LatencyClass = "streaming" | "fast" | "batch" | "heavy" | "cloud" | "instant";
/**
 * `installed-by-default`: part of what a fresh setup fetches or what the app ships, and it has a wrapper and a self-test.
 * `optional-pinned`: pinned by revision and SHA-256, installable from the Install Manager; whether it is used is `usable`.
 * `candidate-runtime-missing`: not installable, because no pin or no wrapper exists; the row says what is missing.
 * `cloud-lane`: a hosted lane (an online ear or voice) that the main process runs, or lists as not connected, behind both
 *   firewalls; it is switched on under Cloud voice and never picked by hand, so it is never `usable` here (see `lane`).
 * `system-fallback`: a last rung the operating system or the page provides (Windows speech, the page's speech synthesis);
 *   it may use an online service, so the row never says it stays on this PC, and it is not an automatic first choice.
 */
export type EngineStatus =
  | "installed-by-default"
  | "optional-pinned"
  | "candidate-runtime-missing"
  | "cloud-lane"
  | "system-fallback";
/** What the owner must decide before the engine may be installed or become a default. */
export type OwnerFlag =
  | "openrail-m"
  | "cc-by-credit"
  | "cc-by-nc"
  | "gated"
  | "gpl-separate-process"
  | "community-conversion";

export type EngineFile = { name: string; bytes: number; sha256: string | null };
export type EngineFacts = {
  minRamGb: number;
  recommendedRamGb: number;
  minVramGb: number;
  diskBytes: number;
  cpuOk: boolean;
  gpuOk: boolean;
  /** `measured`: peak memory read on a run; `estimated`: taken from the file sizes or a model of the same kind. */
  basis: "measured" | "estimated";
};

/**
 * A hosted lane as the main process names it (`CLOUD_LANES` in electron/voice-mode.cjs): the provider id, the stage and
 * whether a request is really built for it. A parity test keeps these rows equal to that table, to `CLOUD_STT`
 * (electron/stt.cjs) and to the provider router, so the registry can say which online ears and voices exist.
 */
export type CloudLane = { id: string; stage: "ear" | "speaker"; connected: boolean };

export type VoiceEngine = {
  id: string;
  label: string;
  role: VoiceRole;
  /** The id the TTS ladder uses for this engine when it differs from `id`. */
  ladderId?: string;
  /** Upstream Hugging Face repository, or null. */
  repo: string | null;
  /** The key of this engine's pin in electron/voice-pins.cjs `PINS`, or null when it is not pinned. */
  pinRepo: string | null;
  languages: Record<VoiceLang, LangSupport>;
  /** The script this engine writes (see `ScriptNeed`); `any` when it follows the speech. */
  needsScript: ScriptNeed;
  codeLicence: string;
  weightLicence: string;
  runtime: EngineRuntime;
  /** No torch, vLLM, vosk, piper-tts, kokoro-onnx, sherpa-onnx or silero-vad pip in the path. */
  torchFree: boolean;
  /** Exact files of a candidate that is not pinned; null for a pinned engine (the pin lists them) or a built-in. */
  files: EngineFile[] | null;
  /** Numbers of an engine that is not pinned; a pinned engine reads `voiceModelFacts`. */
  facts: EngineFacts | null;
  streaming: boolean;
  latency: LatencyClass;
  status: EngineStatus;
  flags: OwnerFlag[];
  /** The repository file that runs this engine in the live path, or null when none does yet. */
  wrapper: string | null;
  /** A self-test exists (Doctor row) that opens the engine, not only hashes its files. */
  selfTest: boolean;
  /**
   * For a candidate: what is missing, in one sentence. For a usable engine that is not an automatic default: why it is
   * not the benchmarked default (the speech worker may still read it for its own language when it is installed).
   */
  blockedBy: string;
  /**
   * The benchmarked default order (`chainFor`) may choose this engine. False for an engine the owner can pick by hand
   * that never replaces the engine of today as the benchmarked default until a measured run (`npm run voice:bench`)
   * shows it wins; the speech worker can still read it for its own language when its files are installed (kernel/stt.py,
   * kernel/ear_pick.py): "can be picked" (`isUsable`) and "is in the benchmarked default" (`isDefaultEligible`) are two
   * facts, and neither means "manual only".
   */
  autoDefault: boolean;
  /**
   * The languages (of the owner's listening modes) for which the speech worker honours a manual pick of this ear
   * (kernel/ear_pick.py `_TABLE`); absent means every language the row speaks.
   */
  pickLangs?: VoiceLang[];
  /** Hosted rows: the lane this row stands for. */
  lane?: CloudLane;
  /** The publisher's own numbers (not measured by FRIDAY), each with its dataset. */
  publishedWer?: { dataset: string; wer: number }[];
  /** The speech size this row stands for, for the Whisper ladder (tiny = 0). */
  sizeRank?: number;
  evidence: string[];
};

export const VOICE_ENGINES: readonly VoiceEngine[] = VOICE_ENGINE_TABLE;
export const voiceEngineById: ReadonlyMap<string, VoiceEngine> = new Map(
  VOICE_ENGINES.map((engine) => [engine.id, engine] as const),
);

/** The memory, disk and CPU or GPU numbers of one engine: the catalogue's facts when pinned, else the row's own. */
export function engineFacts(engine: VoiceEngine): EngineFacts | null {
  if (engine.pinRepo) {
    const pinned = voiceModelFacts[engine.id];
    if (!pinned) return null;
    return {
      minRamGb: pinned.minRamGb,
      recommendedRamGb: pinned.recommendedRamGb,
      minVramGb: pinned.minVramGb,
      diskBytes: pinned.diskBytes,
      cpuOk: pinned.cpuOk,
      gpuOk: pinned.gpuOk,
      basis: pinned.basis,
    };
  }
  return engine.facts;
}

/** Why an engine may not be used now, or "" when it may. The one definition of "usable". */
export function unusableReason(engine: VoiceEngine): string {
  if (engine.status === "system-fallback") {
    return engine.blockedBy || "a last-resort rung of the operating system, not picked by hand";
  }
  if (engine.status === "cloud-lane") {
    return (
      engine.blockedBy ||
      "an online lane: it is switched on under Cloud voice, behind both firewalls, never picked by hand"
    );
  }
  if (engine.status === "candidate-runtime-missing") {
    return engine.blockedBy || "its runtime is not built in FRIDAY";
  }
  if (!engine.wrapper) return engine.blockedBy || "no live wrapper runs it yet";
  if (!engine.selfTest) return "it has no self-test yet";
  return "";
}
export const isUsable = (engine: VoiceEngine): boolean => unusableReason(engine) === "";

/** Usable AND part of the benchmarked default order (`chainFor`); `autoDefault: false` is not "manual only": the worker may still read an installed own ear. */
export const isDefaultEligible = (engine: VoiceEngine): boolean =>
  isUsable(engine) && engine.autoDefault;

/** The hosted lanes (online ears and voices) the registry knows, with whether the main process builds a request for each. */
export const cloudLanes = (): VoiceEngine[] => VOICE_ENGINES.filter((engine) => engine.lane);

/** True when the main process builds a request for this provider at this stage (false for a lane it only lists). */
export function laneConnected(providerId: string, stage: "ear" | "speaker"): boolean {
  return VOICE_ENGINES.some(
    (engine) =>
      engine.lane?.id === providerId && engine.lane.stage === stage && engine.lane.connected,
  );
}

/**
 * Whether the main process builds a request for this provider at one need of the provider router: a speech-to-text need
 * is the ear stage, a text-to-speech need the speaker stage; every other need (text, realtime) has no lane row.
 */
export function laneBacksNeed(providerId: string, need: string): boolean {
  if (need === "stt") return laneConnected(providerId, "ear");
  if (need === "tts") return laneConnected(providerId, "speaker");
  return true;
}

/** Only these may be named "installed by default": a wrapper and a self-test are part of the promise. */
export const defaultEngines = (): VoiceEngine[] =>
  VOICE_ENGINES.filter((engine) => engine.status === "installed-by-default");

export type ChainEntry = {
  id: string;
  label: string;
  /** The Hindi, English or Hinglish verdict for this engine: "unverified" is shown, not hidden. */
  languageSupport: LangSupport;
  fit: "fits" | "tight" | "not-checked";
};
export type ChainResult = {
  role: VoiceRole;
  lang: VoiceLang;
  /** Engines that may speak or listen, best first. The first is what a fresh PC with these facts would try first. */
  order: ChainEntry[];
  /** Everything left out, each with one honest reason. */
  blocked: { id: string; why: string }[];
};

export type ChainFacts = {
  hardware: HardwareFacts;
  /** The kernel's verdict that CUDA 12 libraries are there; without it no GPU speech size is allowed. */
  cudaRuntimeReady?: boolean;
  /** Catalog ids on disk. When given, an engine that is not installed is `blocked` ("not installed") unless it ships built in. */
  installed?: ReadonlySet<string>;
};

const BUILT_IN: ReadonlySet<EngineRuntime> = new Set<EngineRuntime>(["system", "rules", "cloud"]);

/** Whisper sizes this PC may load on its own, from `budgetFor` (the same table setup uses). */
export function allowedSpeechSizes(facts: ChainFacts): string[] {
  const hw = facts.hardware;
  const gpu: BudgetGpu = {
    ...(hw.gpuName ? { name: hw.gpuName } : {}),
    ...(hw.vramGb ? { vramGb: hw.vramGb } : {}),
    ...(facts.cudaRuntimeReady === true ? { cudaRuntimeReady: true } : {}),
  };
  return budgetFor(hw.ramTotalGb, hw.ramAvailableGb, hw.vramGb ?? 0, gpu, {
    cpuThreads: hw.cpuThreads,
  }).allowedSizes;
}

const SIZE_NAMES = ["tiny", "base", "small", "medium", "large-v3", "large-v3-turbo"] as const;

/**
 * The fallback chain for one role and language on this PC. The order is the table's (`VOICE_CHAINS`); then each
 * engine is kept only when it is usable, speaks the language, is installed (when the caller knows), and fits: a
 * speech size must be one `budgetFor` allows, and any other engine must pass `checkModelFits`. No GPU name is read.
 */
export function chainFor(role: VoiceRole, lang: VoiceLang, facts: ChainFacts): ChainResult {
  const ids = VOICE_CHAINS[role]?.[lang] ?? [];
  const allowed = new Set(allowedSpeechSizes(facts));
  const order: ChainEntry[] = [];
  const blocked: { id: string; why: string }[] = [];
  for (const id of ids) {
    const engine = voiceEngineById.get(id);
    if (!engine) {
      blocked.push({ id, why: "not in the registry" });
      continue;
    }
    const why = refusal(engine);
    if (why.reason) blocked.push({ id, why: why.reason });
    else
      order.push({
        id,
        label: engine.label,
        languageSupport: engine.languages[lang],
        fit: why.fit,
      });
  }
  return { role, lang, order, blocked };

  function refusal(engine: VoiceEngine): { reason: string; fit: ChainEntry["fit"] } {
    const bad = unusableReason(engine);
    if (bad) return { reason: bad, fit: "not-checked" };
    if (!engine.autoDefault) {
      return {
        reason: engine.blockedBy || "not part of the benchmarked default order",
        fit: "not-checked",
      };
    }
    if (engine.languages[lang] === "no") {
      return { reason: `it does not speak ${lang === "hi" ? "Hindi" : lang}`, fit: "not-checked" };
    }
    if (facts.installed && !BUILT_IN.has(engine.runtime) && !facts.installed.has(engine.id)) {
      return { reason: "not installed", fit: "not-checked" };
    }
    if (engine.sizeRank !== undefined) {
      const size = SIZE_NAMES[engine.sizeRank];
      if (size === "large-v3") {
        return {
          reason:
            "chosen only when the owner locks it (the automatic choice stops at large-v3-turbo)",
          fit: "not-checked",
        };
      }
      if (size && !allowed.has(size)) {
        return { reason: "too big for this PC (the speech budget)", fit: "not-checked" };
      }
    }
    const numbers = engineFacts(engine);
    if (!numbers) return { reason: "", fit: "not-checked" };
    const onGpu =
      engine.sizeRank !== undefined && facts.cudaRuntimeReady === true && !numbers.cpuOk;
    const verdict = checkModelFits(
      {
        name: engine.id,
        ramGb: numbers.minRamGb,
        ...(onGpu ? { vramGb: numbers.minVramGb } : {}),
        diskGb: numbers.diskBytes / 1e9,
      },
      facts.hardware,
      onGpu ? "gpu" : "cpu",
    );
    if (!verdict.ok)
      return { reason: verdict.reasons.join("; ") || "it does not fit", fit: "not-checked" };
    return { reason: "", fit: verdict.level === "tight" ? "tight" : "fits" };
  }
}

/** The ids the TTS ladder walks, in order: the Hindi chain's usable engines that have a ladder id. */
export function ttsLadderOrder(): string[] {
  const out: string[] = [];
  for (const id of VOICE_CHAINS.tts?.hi ?? []) {
    const engine = voiceEngineById.get(id);
    // FRIDAY Voice Live and FRIDAY Voice are one rung: the kernel moves between them by itself.
    if (engine && isUsable(engine) && engine.ladderId && !out.includes(engine.ladderId))
      out.push(engine.ladderId);
  }
  return out;
}

/** The speech size a Whisper row stands for ("small", "large-v3-turbo"), or "" for any other engine. */
export function speechSizeOf(engine: Pick<VoiceEngine, "sizeRank">): string {
  return engine.sizeRank === undefined ? "" : (SIZE_NAMES[engine.sizeRank] ?? "");
}

/** The Whisper sizes in order, smallest first, from the rows that carry a `sizeRank`. */
export function speechSizeLadder(): string[] {
  return VOICE_ENGINES.filter((engine) => engine.sizeRank !== undefined)
    .sort((a, b) => (a.sizeRank ?? 0) - (b.sizeRank ?? 0))
    .map((engine) => SIZE_NAMES[engine.sizeRank ?? 0] ?? "");
}

/**
 * The rows for the Models page and the Install Manager: every engine that is not yet usable, with what it is and why it
 * cannot be installed or used yet, so the list is honest ("not installable yet") and no unusable engine looks working.
 */
export function notYetUsable(): {
  id: string;
  label: string;
  status: EngineStatus;
  why: string;
  flags: OwnerFlag[];
}[] {
  return VOICE_ENGINES.filter((engine) => !isUsable(engine)).map((engine) => ({
    id: engine.id,
    label: engine.label,
    status: engine.status,
    why: unusableReason(engine),
    flags: engine.flags,
  }));
}

/** The decisions only the owner can make, one line each, for every engine that carries a flag. */
export function ownerDecisions(): { id: string; flags: OwnerFlag[]; note: string }[] {
  return VOICE_ENGINES.filter((engine) => engine.flags.length).map((engine) => ({
    id: engine.id,
    flags: engine.flags,
    note: `${engine.label}: code ${engine.codeLicence}, weights ${engine.weightLicence}`,
  }));
}

/** What `earLadderFor` is asked about one turn: the language the owner chose and, for auto, what the script showed. */
export type EarTurn = { lang: VoiceLang | "auto"; sawDevanagari?: boolean };
/** The two firewall verdicts for this turn (privacy: not SENSITIVE; billing: paid or proven-free access is on). */
export type CloudGate = { privacyOk: boolean; billingOk: boolean };

/**
 * The ears one turn may try, best first. English-only ears (languages hi and hinglish both "no") appear only in the
 * English ladder; auto, Hindi and Hinglish never reach them. Auto with Devanagari follows the Hindi ladder, auto
 * otherwise the Hinglish one. The cloud lane is last, and only when both firewalls allow it.
 */
export function earLadderFor(turn: EarTurn, cloud: CloudGate): string[] {
  const key: VoiceLang =
    turn.lang === "auto" ? (turn.sawDevanagari ? "hi" : "hinglish") : turn.lang;
  const ids = [...EAR_LADDERS[key]];
  if (cloud.privacyOk && cloud.billingOk) ids.push(EAR_CLOUD_LANE);
  return ids;
}

/** Walks a ladder with a runner: the first non-empty reading wins, a throw or an empty reading hands on. */
export async function walkEarLadder(
  ids: readonly string[],
  run: (id: string) => Promise<string | null>,
): Promise<{ id: string; text: string } | null> {
  for (const id of ids) {
    const text = await run(id).catch(() => null);
    if (text) return { id, text };
  }
  return null;
}

export type InventoryState =
  /** Usable, and on this PC (or built in). */
  | "ready"
  /** Usable, pinned, and its weights are not on disk. */
  | "needs-download"
  /** Usable and pinned, but the model store has not been read yet, so nothing is claimed about the disk. */
  | "unchecked"
  /** An online lane the main process builds a request for (the gates and the owner's key decide each call). */
  | "online-lane"
  /** An online lane that is only listed: no request is built for it here. */
  | "not-connected"
  /** Not installable or not working yet: the row says why. */
  | "candidate"
  /** A last rung of the operating system or the page. */
  | "last-resort";

export type InventoryRow = {
  id: string;
  label: string;
  role: "stt" | "tts";
  state: InventoryState;
  /** True when it is in the benchmarked default order; false for an own ear the worker reads only for its language, a manual pick, or a last resort. */
  auto: boolean;
  /** One plain sentence: the registry's reason, or "" when there is nothing to add. */
  note: string;
};

export type InventoryFacts = {
  /** Catalog ids on disk (the model store's map keys with a value); null when it has not been read. */
  installed: ReadonlySet<string> | null;
  /** Python-package engines the kernel reported ready (Moonshine English partials). */
  packageReady?: ReadonlySet<string>;
};

/**
 * The ONE list of the ears and voices FRIDAY has or may have, from the registry rows and the facts the caller already
 * holds. It reads nothing itself: the Doctor, Settings and the Brain's voice block all take their words from it, so they
 * cannot name different engines. An engine is never claimed ready without the facts saying it is on disk.
 */
export function voiceInventory(facts: InventoryFacts): InventoryRow[] {
  const rows: InventoryRow[] = [];
  for (const engine of VOICE_ENGINES) {
    if (engine.role !== "stt" && engine.role !== "tts") continue;
    if (engine.id === "moonshine-ear-vocab") continue;
    let state: InventoryState;
    if (engine.status === "cloud-lane")
      state = engine.lane?.connected ? "online-lane" : "not-connected";
    else if (engine.status === "system-fallback") state = "last-resort";
    else if (!isUsable(engine)) state = "candidate";
    else if (engine.runtime === "cloud") state = "online-lane";
    else if (engine.pinRepo) {
      state =
        facts.installed === null
          ? "unchecked"
          : facts.installed.has(engine.id)
            ? "ready"
            : "needs-download";
    } else if (engine.runtime === "python-package") {
      state = facts.packageReady?.has(engine.id) ? "ready" : "needs-download";
    } else state = "ready";
    rows.push({
      id: engine.id,
      label: engine.label,
      role: engine.role,
      state,
      auto: isDefaultEligible(engine),
      note: state === "ready" || state === "needs-download" ? "" : unusableReason(engine),
    });
  }
  return rows;
}
