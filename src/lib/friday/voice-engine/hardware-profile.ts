/**
 * FRIDAY · performance profile for the voice stack.
 *
 * Takes what the machine reports (nothing is assumed about a CPU or GPU model) and chooses Lite, Balanced or
 * Quality with the engines and sizes to use. Rules that hold for every profile:
 *   · one heavy local speech model at a time;
 *   · a GPU with less than 8 GB serves the language model OR speech recognition, never both;
 *   · with no usable GPU every essential voice feature runs on the CPU;
 *   · a model that is not on disk is listed as a download that needs the owner's yes; nothing is fetched here.
 */

import { STT_SIZE_MODEL, packMembers, voiceModelFacts, voicePackById } from "../model-catalog";

export type HardwareFacts = {
  cpuModel?: string;
  cpuThreads: number;
  ramTotalGb: number;
  ramAvailableGb: number;
  gpuName?: string;
  vramGb?: number;
  cuda?: boolean;
  diskFreeGb?: number;
};

export type ProfileName = "lite" | "balanced" | "quality";

export type VoiceProfile = {
  name: ProfileName;
  stt: {
    engine: "faster-whisper";
    model: "base" | "small" | "medium" | "large-v3-turbo";
    device: "cpu" | "cuda";
    computeType: "int8" | "float16";
    threads: number;
    beam: number;
  };
  /** Where and how large the language model runs. Which model is Setup's choice (electron/setup-plan.cjs), never guessed here. */
  llm: { device: "cpu" | "gpu"; context: number };
  tts: { engine: "supertonic"; device: "cpu" };
  vad: { engine: "silero-onnx"; device: "cpu" };
  maxBackgroundWorkers: number;
  reasons: string[];
  /** Models this profile would use that may not be on disk; each needs the owner's approval to download. */
  downloadsNeedApproval: boolean;
};

export type ModelOnDisk = { stt?: string[] };

export function selectProfile(facts: HardwareFacts, requested?: ProfileName): VoiceProfile {
  const reasons: string[] = [];
  const threads = Math.max(1, Math.floor(facts.cpuThreads || 1));
  const ram = Math.max(0, facts.ramAvailableGb);
  const vram = facts.cuda && facts.vramGb ? facts.vramGb : 0;
  const gpuUsable = vram >= 3;

  let name: ProfileName = "balanced";
  if (ram < 6 || threads < 4 || facts.ramTotalGb < 8) {
    name = "lite";
    reasons.push("low memory or few CPU threads");
  } else if (vram >= 8 && ram >= 12 && threads >= 8) {
    name = "quality";
    reasons.push("8 GB or more of video memory with enough RAM");
  } else reasons.push("a mid-range machine");
  if (requested) {
    // The owner may ask for a lighter profile any time; a heavier one only when the machine can carry it.
    const rank: Record<ProfileName, number> = { lite: 0, balanced: 1, quality: 2 };
    if (rank[requested] <= rank[name]) {
      name = requested;
      reasons.push(`the owner chose ${requested}`);
    } else reasons.push(`${requested} was asked for but this machine fits ${name}`);
  }

  // The same rule as the CPU speech engine (`cpu_threads` in kernel/stt.py): about half the logical processors,
  // 4 to 8, and never more than the PC has.
  const sttThreads = Math.min(threads, Math.max(4, Math.min(8, Math.floor(threads / 2))));
  const llmOnGpu = gpuUsable && name !== "lite";
  const sttOnGpu = name === "quality" && vram >= 12;
  if (!gpuUsable) reasons.push("no usable GPU: everything runs on the CPU");
  else if (!sttOnGpu)
    reasons.push("the GPU is kept for the language model; speech recognition stays on the CPU");

  const stt: VoiceProfile["stt"] = {
    engine: "faster-whisper",
    // The big turbo size only where the video memory carries it; a quality PC without that keeps medium.
    model:
      name === "lite"
        ? "base"
        : name === "quality" && ram >= 16
          ? vram >= 8
            ? "large-v3-turbo"
            : "medium"
          : "small",
    device: sttOnGpu ? "cuda" : "cpu",
    computeType: sttOnGpu ? "float16" : "int8",
    threads: sttThreads,
    beam: name === "quality" ? 2 : 1,
  };
  const llm: VoiceProfile["llm"] = {
    device: llmOnGpu ? "gpu" : "cpu",
    context: name === "lite" ? 2048 : 4096,
  };
  return {
    name,
    stt,
    llm,
    tts: { engine: "supertonic", device: "cpu" },
    vad: { engine: "silero-onnx", device: "cpu" },
    maxBackgroundWorkers: 1,
    reasons,
    downloadsNeedApproval: true,
  };
}

/** Models the profile wants that are not on disk. Nothing is downloaded; the list goes to the owner. */
export function missingModels(profile: VoiceProfile, onDisk: ModelOnDisk): string[] {
  const out: string[] = [];
  if (!(onDisk.stt ?? []).includes(profile.stt.model))
    out.push(`faster-whisper ${profile.stt.model}`);
  return out;
}

export type ModelNeeds = { name: string; ramGb: number; vramGb?: number; diskGb: number };

export type ModelFit = { ok: boolean; level: "fits" | "tight" | "too-big"; reasons: string[] };

/**
 * Whether a model fits this machine, with the reason. RAM and video memory are compared with what is free now,
 * keeping a margin for the system and for the other voice parts. "tight" runs but will be slow or may swap.
 */
export function checkModelFits(
  model: ModelNeeds,
  facts: HardwareFacts,
  target: "cpu" | "gpu" = "cpu",
): ModelFit {
  const reasons: string[] = [];
  const marginGb = 2;
  const rank: Record<ModelFit["level"], number> = { fits: 0, tight: 1, "too-big": 2 };
  const found: ModelFit["level"][] = [];
  const raise = (to: ModelFit["level"]) => void found.push(to);
  if (facts.diskFreeGb !== undefined && facts.diskFreeGb < model.diskGb * 1.2) {
    reasons.push(`needs about ${model.diskGb} GB of disk, ${facts.diskFreeGb} GB free`);
    raise("too-big");
  }
  if (model.ramGb + marginGb > facts.ramAvailableGb) {
    reasons.push(`needs about ${model.ramGb} GB of RAM, ${facts.ramAvailableGb} GB free`);
    raise(model.ramGb > facts.ramAvailableGb ? "too-big" : "tight");
  }
  if (target === "gpu") {
    const vram = facts.cuda && facts.vramGb ? facts.vramGb : 0;
    if (!vram) {
      reasons.push("no usable GPU; it would run on the CPU");
      raise("tight");
    } else if ((model.vramGb ?? model.ramGb) > vram) {
      reasons.push(
        `needs about ${model.vramGb ?? model.ramGb} GB of video memory, ${vram} GB present`,
      );
      raise("too-big");
    } else if ((model.vramGb ?? model.ramGb) + 0.5 > vram) {
      reasons.push("almost fills the video memory");
      raise("tight");
    }
  }
  const level = found.reduce<ModelFit["level"]>(
    (worst, next) => (rank[next] > rank[worst] ? next : worst),
    "fits",
  );
  return { ok: level !== "too-big", level, reasons };
}

/* ------------------------------------------------------------------ the voice budget (8 GB floor)
 * The owner's memory policy: Windows, Electron and FRIDAY keep about 4 to 6 GB, active speech uses 2 to 4 GB and 1 to
 * 2 GB stay free (the low end applies to an 8 GB PC, the high end from 16 GB). Speech never gets more than 4 GB below 15 GB of RAM (5 GB from 15 GB, see `speechCapGb`), only one
 * recogniser and one voice are resident, and a GPU size is chosen only after the kernel's runtime check (kernel/stt.py
 * `cuda_runtime_ready`: cuBLAS 12 and cuDNN 9) has passed; the NVIDIA driver alone only adds `gpuUpgrade`. This is the same table as `budgetFor` in electron/voice-weights.cjs, which setup and
 * Doctor call; core/__tests__/voice-hardware-budget.test.ts keeps the two equal.
 */

export type BudgetGpu = {
  name?: string;
  vramGb?: number;
  /** Video memory free right now. Carried for the run-time guard only: the TOTAL (`vramGb`) decides the plan. */
  vramFreeGb?: number;
  /** The kernel's own verdict (cuBLAS 12 and cuDNN 9 found): the only thing that lets a GPU size be chosen. */
  cudaRuntimeReady?: boolean;
  /** The NVIDIA driver can run CUDA 12 programs. With the card's size it plans the GPU row as deferred until the libraries load. */
  cudaDriverReady?: boolean;
  /** The card's CUDA compute capability (float16 needs 7.0, 6.1 to 6.9 run int8_float32). Unknown means a modern card. */
  computeCap?: number;
  /** A recorded GPU speech proof that failed: the plan never promises GPU speech it could not run. */
  proofFailed?: string;
  /** A passed proof that ran a smaller size on the card because the planned one failed there. */
  proofStandIn?: { planned: string; model: string; compute: string };
};

export type BudgetOptions = {
  cpuThreads?: number;
  /** "low" steps a CPU-only PC down to base; any other value changes nothing. */
  cpuClass?: string;
  /** Physical cores; with 24 GB of RAM they let a measured bench promote large-v3-turbo to the CPU live ear. */
  physicalCores?: number;
  /** The measured real-time factor of large-v3-turbo int8 on this PC (kernel/cpu_bench.py), when one exists. */
  cpuBench?: { rtf: number };
  /**
   * The old call shape (the video memory the planned chat models hold on the card). It is accepted and ignored: the
   * card's TOTAL video memory decides speech (from 11 GB turbo beside the brain; from 3.5 GB the brain needs the
   * card and the ears run on the processor; from 1.2 GB the small ear on the GPU; below that the CPU table).
   */
  llmResidentVramGb?: number;
};

/** One model of the speech plan: its catalog id (a Whisper size uses the faster-whisper id) and where it runs. */
export type SpeechCell = {
  id: string;
  device: "cpu" | "cuda";
  compute: "int8" | "float16" | "int8_float16" | "int8_float32";
};

/** The speech plan of one PC: per language a fast and a best ear, the voice chain, and what the plan skips. */
export type SpeechTierPlan = {
  tier: "T8" | "T16" | "T32" | "G6";
  ramTier: "T8" | "T16" | "T32";
  gpuClass: "nvidia-ear-and-brain" | "other-gpu" | "none";
  stt: {
    english: { fast: SpeechCell; best: SpeechCell; alt?: SpeechCell };
    hindi: { fast: SpeechCell; best: SpeechCell };
    romanHinglish: {
      fast: SpeechCell;
      best: SpeechCell;
      gate?: { kind: "rtf"; maxRtf: number; fallback: string };
    };
    mixedHinglish: { fast: SpeechCell; best: SpeechCell };
    streaming: SpeechCell | null;
    languageAuto: { id: string; streamingLid: string | null };
  };
  tts: {
    chain: {
      id: string;
      role: string;
      label?: string;
      runner?: string;
      voices?: string[];
      wired?: boolean;
    }[];
    fastVoice: string;
    frontend: { id: string; state: string; pin: string; steps: string[]; note: string };
  };
  onDemand: { id: string; runner: string; reason: string }[];
  skipped: { id: string; reason: string }[];
};

export type VoiceBudget = {
  profile: ProfileName;
  sttSize: string;
  sttDevice: "cpu" | "cuda";
  sttCompute: "int8" | "float16" | "int8_float16" | "int8_float32";
  /** The card belongs to the brain, but a large ear the owner picks himself may open on it. */
  ownPickOnCard?: true;
  ttsEngine: "supertonic";
  packs: {
    id: string;
    install: string[];
    optional: string[];
    skipped: { id: string; reason: string }[];
  }[];
  /** Catalog ids a fresh setup fetches, in install order. */
  install: string[];
  /** Optional catalog ids a fresh setup also plans (a failed fetch is only a notice), in install order. */
  optionalInstall: string[];
  /** Speech sizes this machine may load on its own, smallest first. */
  allowedSizes: string[];
  maxResidentModels: 2;
  idleUnloadMs: number;
  threads: number;
  speechBudgetGb: number;
  /** The models resident while speech runs: the live ear, the voice, the helpers and (on the CPU) the one on-demand ear. */
  residents: { role: string; id: string; gb: number }[];
  /** The speech plan per language and tier (the same table as `speechTierPlan` in electron/voice-weights.cjs). */
  speechTier: SpeechTierPlan;
  /** What this PC does not get and why: the Doctor's quiet record, never printed as rows. */
  decisions: { id: string; role: string; reason: string }[];
  notes: string[];
  /** A CPU PC with the RAM and cores: large-v3-turbo is promoted to the live ear only by a measured bench. */
  cpuPromotion?: {
    state: "pending-bench" | "promoted" | "stayed-small";
    rtf?: number;
    candidate: string;
    minRamGb: number;
    minCores: number;
    maxRtf: number;
  };
  /** The GPU row is planned and the CUDA libraries are on their way: it applies when they load. */
  gpuDeferred?: { needs: "cuda-runtime"; vramGb: number; detail: string };
  /** The older name of `gpuDeferred` (the Models page and Doctor read it). */
  gpuUpgrade?: { needs: "cuda-runtime"; vramGb: number; detail: string };
};

const SPEECH_CAP_GB = 4;
/** The card's TOTAL video memory from which large-v3-turbo runs beside the brain at int8_float16; below it the brain needs the card and the ears run on the processor. */
const GPU_SPEECH_MIN_VRAM_GB = 11;
/** From this much video memory a card carries a brain. */
const GPU_BRAIN_MIN_VRAM_GB = 3.5;
/** The video memory from which the small ear runs at float16. */
const GPU_SMALL_FP16_MIN_VRAM_GB = 3;
/** The TOTAL video memory from which the SMALL ear runs on the GPU at int8_float16 (about 1 GB); below it speech stays on the CPU. */
const GPU_SPEECH_SMALL_MIN_VRAM_GB = 1.2;
/** The total video memory from which large-v3-turbo runs at float16; below it int8_float16 leaves the room to the brain's window. */
const GPU_TURBO_FP16_MIN_VRAM_GB = 30;
/** Total RAM from which a PC counts as a 16 GB PC (Windows reports 15.8 GB, an integrated GPU may keep a little). */
const SIXTEEN_GB_TIER = 15;
/** Speech RAM cap by PC size: 4 GB below 15 (8 GB is the floor), 5 GB from 15 (a 16 GB PC), 8 GB from 30, 12 GB from 60 (electron/voice-weights.cjs `speechCapGb`). */
const SPEECH_CAP_STEPS: [number, number][] = [
  [60, 12],
  [30, 8],
  [15, 5],
];
export function speechCapGb(total: number): number {
  for (const [from, cap] of SPEECH_CAP_STEPS) if (total >= from) return cap;
  return SPEECH_CAP_GB;
}
/** The turbo size a measured CPU promotion may give the live ear, and the line a PC must clear (kernel/stt.py `cpu_promotion_ok`). */
const CPU_PROMOTION_SIZE = "large-v3-turbo";
const CPU_PROMOTION = { minRamGb: 24, minCores: 8, maxRtf: 0.5 } as const;
/** Total RAM a GPU PC needs for the turbo ear on the card. */
const GPU_TURBO_MIN_RAM_GB = 8;
/** Windows reports a little under the nominal memory (an 8 GB PC about 7.7 GB): every `8 GB` line is drawn with the `ramSlack` of config/setup-thresholds.json. */
export const RAM_SLACK = 0.93;
/** The RAM floor of FRIDAY (`ramFloorGb` of config/setup-thresholds.json): an unknown memory reading plans as this PC. */
export const RAM_FLOOR_GB = 8;
const nominalGb = (gb: number): number => gb * RAM_SLACK;
/** CTranslate2 compute capability lines: int8 from 6.1, float16 and int8_float16 from 7.0; the CUDA libraries are installed from 7.5. */
const CC_INT8_MIN = 6.1;
const CC_FP16_MIN = 7.0;
const CC_LIBS_MIN = 7.5;
/** The final reader's thread share of kernel/voice_budget.py (`steady("asr_final")`: cap 6, one core for the audio group). */
const asrFinalThreads = (cores: number) => Math.max(1, Math.min(6, Math.floor(cores) - 1));
const IDLE_UNLOAD_MS: Record<ProfileName, number> = {
  lite: 180_000,
  balanced: 600_000,
  quality: 900_000,
};
const LANGUAGE_PACKS = ["voice-pack-english", "voice-pack-hindi", "voice-pack-hinglish"];
const LADDER = ["tiny", "base", "small", "medium", "large-v3-turbo"];
const round1 = (value: number) => Math.round(value * 10) / 10;
const minRam = (id: string) => voiceModelFacts[id]?.minRamGb ?? 0;

/* The PC class of the listening plan (src/lib/friday/voice-engine/audio-plan.ts re-exports it; electron/voice-weights.cjs
 * `listeningPcClass` is the same rule): what setup fetches for clean-up and what the listening plan runs agree. */
export type HardwareView = {
  cpuClass: "low" | "mid" | "high" | null;
  threads: number | null;
  ramGb: number | null;
  gpu: boolean | null;
};

export type PcClass = "weak" | "standard" | "strong" | "unknown";

export function classifyPc(hardware: HardwareView | null): { pcClass: PcClass; reason: string } {
  if (
    !hardware ||
    (hardware.cpuClass === null && hardware.threads === null && hardware.ramGb === null)
  ) {
    return {
      pcClass: "unknown",
      reason:
        "This PC could not be read, so it is planned as a standard PC and heavy options stay off.",
    };
  }
  const { cpuClass, threads, ramGb, gpu } = hardware;
  const weak: string[] = [];
  if (cpuClass === "low") weak.push("a low-class processor");
  if (threads !== null && threads <= 4) weak.push(`${threads} processor threads`);
  if (ramGb !== null && ramGb < nominalGb(8))
    weak.push(`${Math.round(ramGb * 10) / 10} GB of memory`);
  if (weak.length)
    return {
      pcClass: "weak",
      reason: `A light PC (${weak.join(", ")}): the cheapest options are used.`,
    };
  const strong =
    (cpuClass === "high" || gpu === true) &&
    (threads === null || threads >= 8) &&
    (ramGb === null || ramGb >= nominalGb(16));
  if (strong)
    return {
      pcClass: "strong",
      reason:
        "A strong PC (a high-class processor or a GPU, with room to spare): the fuller options are allowed.",
    };
  return { pcClass: "standard", reason: "A standard PC: the balanced options are used." };
}

/**
 * The voice extras a fresh setup plans (the same table as `optionalPlanFor` in electron/voice-weights.cjs): exactly ONE
 * item per job, the best this PC carries. Roman Hinglish: hinglish-ear-pro when the tier plans it and the budget carries
 * it, else hinglish-ear (Swift). Noise clean-up: the cleaner the listening plan picks first for this PC class
 * (`classifyPc` of audio-plan.ts): DPDFNet2 on a strong PC, GTCRN elsewhere. FRIDAY Speaker on every profile. The tier's
 * English ear, never on the lite profile (the tiny English ear serves there). The large-v3-turbo weights a CPU PC benches.
 * Not planned (on demand): the Hindi Whisper backup, the light Hindi voice and the mixed-script Trelis ear.
 */
export function optionalPlanFor(
  _total: number,
  speechBudgetGb: number,
  benchCandidate = false,
  tierIds: string[] = [],
  profile: ProfileName = "balanced",
  pcClass: PcClass = "standard",
): string[] {
  const fits = (id: string) => (voiceModelFacts[id]?.minRamGb ?? Infinity) <= speechBudgetGb;
  const tier = tierIds.filter(
    (id, at) =>
      tierIds.indexOf(id) === at && fits(id) && !(profile === "lite" && id === "parakeet-ear"),
  );
  const ids: string[] = [];
  if (!tier.includes("hinglish-ear-pro")) ids.push("hinglish-ear");
  ids.push(pcClass === "strong" ? "denoise-dpdfnet" : "denoise-gtcrn");
  ids.push("speaker-wespeaker");
  if (benchCandidate)
    ids.push(STT_SIZE_MODEL[CPU_PROMOTION_SIZE] ?? "faster-whisper-large-v3-turbo");
  for (const id of tier) if (!ids.includes(id)) ids.push(id);
  return ids;
}

/* The speech plan per language and tier: TOTAL RAM and TOTAL video memory only (same table as `speechTierPlan` in
 * electron/voice-weights.cjs; core/__tests__/voice-tier-plan.test.ts keeps them equal). T16 is a CPU PC of 16 to 30 GB (the floor),
 *  T32 30 GB and up, G6 a verified NVIDIA card with 11 GB of video memory or more. */
const T16_MIN_RAM_GB = SIXTEEN_GB_TIER;
const T32_MIN_RAM_GB = 30;
const G6_MIN_VRAM_GB = GPU_SPEECH_MIN_VRAM_GB;
const NO_GPU_TEXT = "no GPU available";
const STREAM_EAR_ID = "stream-ear-nemotron";
const WHISPER = (size: string) => STT_SIZE_MODEL[size] ?? `faster-whisper-${size}`;
const cell = (
  id: string,
  device: SpeechCell["device"] = "cpu",
  compute: SpeechCell["compute"] = "int8",
): SpeechCell => ({ id, device, compute });
/** The compute type on the card from its compute capability (CTranslate2 quantization table). */
function gpuComputeFor(vram: number, fp16From: number, cc: number | null): SpeechCell["compute"] {
  if (cc !== null && cc < CC_FP16_MIN) return "int8_float32";
  return vram >= fp16From ? "float16" : "int8_float16";
}
const ccOf = (gpuInfo: BudgetGpu): number | null =>
  Number(gpuInfo.computeCap) > 0 ? Number(gpuInfo.computeCap) : null;
const gpuCell = (
  id: string,
  vram: number,
  fp16From: number,
  cc: number | null = null,
): SpeechCell => cell(id, "cuda", gpuComputeFor(vram, fp16From, cc));

function gpuSkipReason(vram: number, gpuInfo: BudgetGpu): string {
  if (!(vram > 0 || gpuInfo.name)) return NO_GPU_TEXT;
  if (gpuInfo.cudaRuntimeReady !== true)
    return `${NO_GPU_TEXT} for this model (it needs an NVIDIA card with the CUDA 12 libraries verified; ${gpuInfo.name || "the card found"} is not used for it)`;
  return `${NO_GPU_TEXT} for this model (it needs an NVIDIA card with ${G6_MIN_VRAM_GB} GB of video memory or more, this one has ${vram} GB)`;
}

export function speechTierPlan(
  total: number,
  vram: number,
  gpuInfo: BudgetGpu,
  choice: {
    size: string;
    device: SpeechCell["device"];
    compute: SpeechCell["compute"];
    gpuUsable: boolean;
  },
): SpeechTierPlan {
  const ramTier = total >= T32_MIN_RAM_GB ? "T32" : total >= T16_MIN_RAM_GB ? "T16" : "T8";
  const big = ramTier !== "T8";
  const cc = ccOf(gpuInfo);
  const g6 = choice.gpuUsable === true && vram >= G6_MIN_VRAM_GB;
  const swift = cell("hinglish-ear");
  const collabora = cell("hindi-fallback-ear");
  // The CPU tiers carry the ears by the speech budget: from 15 GB the full set; an 8 to 15 GB PC (speech budget 2.7 to 4 GB, one
  // recogniser resident beside the voice (0.5 GB) and the helpers (0.3 GB)) keeps parakeet (1.2 GB) and the streaming ear (1.8 GB)
  // but takes the light Roman Hinglish and mixed ears, because the 2 GB and 3.2 GB ones would take the whole budget.
  // A card only changes the device.
  const stt: SpeechTierPlan["stt"] = {
    english: {
      fast: cell(WHISPER("base")),
      best: g6 ? cell(WHISPER(choice.size), choice.device, choice.compute) : cell("parakeet-ear"),
      ...(ramTier === "T32" && !g6 ? { alt: cell(WHISPER("large-v3-turbo")) } : {}),
    },
    hindi: {
      fast: collabora,
      // hindi-vaani-ear stays a registered candidate: no kernel loader reads it (whisper_ears.choose has no branch, the repo
      // has no tokenizer.json), so the plan never schedules its download. The GPU tier keeps the Hindi ear already installed.
      best: cell("hindi-ear"),
    },
    romanHinglish: {
      fast: swift,
      best: g6
        ? gpuCell("hinglish-ear-pro", vram, GPU_TURBO_FP16_MIN_VRAM_GB, cc)
        : big
          ? cell("hinglish-ear-pro")
          : swift,
      ...(big || g6
        ? { gate: { kind: "rtf" as const, maxRtf: 1.0, fallback: "hinglish-ear" } }
        : {}),
    },
    mixedHinglish: {
      fast: swift,
      best: g6
        ? gpuCell("hinglish-ear-trelis", vram, GPU_TURBO_FP16_MIN_VRAM_GB, cc)
        : big
          ? cell("hinglish-ear-trelis")
          : collabora,
    },
    streaming: cell(STREAM_EAR_ID),
    languageAuto: { id: "script-ratio-lid", streamingLid: STREAM_EAR_ID },
  };
  const tts: SpeechTierPlan["tts"] = {
    chain: [
      { id: "friday-live-voice", role: "first", label: "Hinglish and English, live" },
      { id: "supertonic-3", role: "second", label: "Roman Hinglish" },
      { id: "windows-sapi", role: "last resort" },
    ],
    fastVoice: "hindi-light-tts",
    frontend: {
      id: "roman-hinglish-frontend",
      state: "wired",
      pin: "lekhani-hi",
      steps: [
        "roman-vs-english word id",
        "roman Hindi words to Devanagari",
        "numbers and dates read out",
      ],
      note: "kernel/voice_text_frontend.py converts Roman Hinglish text before a voice speaks it",
    },
  };
  const onDemand: SpeechTierPlan["onDemand"] = [
    { id: "inaya", runner: "torch", reason: "torch voice, never fetched by setup" },
    {
      id: "piper-hi-in",
      runner: "onnx",
      reason: "non-commercial licence, the owner accepts it first",
    },
  ];
  const skipped: SpeechTierPlan["skipped"] = [];
  if (g6) {
    onDemand.push(
      { id: "indic-parler-tts", runner: "torch", reason: "torch voice, never fetched by setup" },
      { id: "indicf5", runner: "torch", reason: "torch voice, never fetched by setup" },
    );
  } else {
    const reason = gpuSkipReason(vram, gpuInfo);
    for (const id of ["gpu-speech-large", "indic-parler-tts", "indicf5"])
      skipped.push({ id, reason });
  }
  return {
    tier: g6 ? "G6" : ramTier,
    ramTier,
    gpuClass: g6 ? "nvidia-ear-and-brain" : vram > 0 || gpuInfo.name ? "other-gpu" : "none",
    stt,
    tts,
    onDemand,
    skipped,
  };
}

function tierOptionalIds(plan: SpeechTierPlan): string[] {
  const whisper = new Set(
    ["tiny", "base", "small", "medium", "large-v3-turbo", "large-v3"].map(WHISPER),
  );
  const ids: string[] = [];
  // The mixed-script cell is plan data only: it installs on demand with voice.hinglishEar (off by default).
  for (const row of [plan.stt.english.best, plan.stt.hindi.best, plan.stt.romanHinglish.best]) {
    if (!whisper.has(row.id) && !ids.includes(row.id)) ids.push(row.id);
  }
  return ids;
}

/** Resident memory a speech size needs with the voice and the two helpers loaded beside it. */
export function residentNeedGb(size: string): number {
  return round1(
    minRam(STT_SIZE_MODEL[size] ?? "") +
      minRam("friday-live-voice") +
      minRam("silero-vad") +
      minRam("smart-turn"),
  );
}

/**
 * Why each thing this PC could have been offered is not in its plan: the Doctor's quiet record, `{ id, role, reason }`
 * (the same rows as `planDecisions` in electron/voice-weights.cjs).
 */
function planDecisions(input: {
  device: "cpu" | "cuda";
  size: string;
  promotion: VoiceBudget["cpuPromotion"] | null;
  speechTier: SpeechTierPlan;
  total: number;
}): VoiceBudget["decisions"] {
  const { device, size, promotion, speechTier, total } = input;
  const rows: VoiceBudget["decisions"] = [
    {
      id: "kokoro-82m",
      role: "not-planned",
      reason:
        "no working runner: sherpa-onnx ends the process on these graphs, so FRIDAY Voice (Supertonic 3) then Windows SAPI speak",
    },
    {
      id: "espeak-ng-data",
      role: "not-planned",
      reason:
        "GPL data that sherpa-onnx 2.0.3 and newer no longer reads; it would be a separate downloaded process only when no neural voice can be placed",
    },
  ];
  const turboId = STT_SIZE_MODEL[CPU_PROMOTION_SIZE] ?? "faster-whisper-large-v3-turbo";
  if (promotion?.state === "stayed-small")
    rows.push({
      id: turboId,
      role: "not-planned",
      reason: `the bench on this PC measured ${promotion.rtf} of real time, above the ${CPU_PROMOTION.maxRtf} line, so small stays the live ear`,
    });
  else if (!promotion && device === "cpu" && size !== CPU_PROMOTION_SIZE)
    rows.push({
      id: turboId,
      role: "not-planned",
      reason: `a CPU PC needs ${CPU_PROMOTION.minRamGb} GB of RAM and ${CPU_PROMOTION.minCores} cores to bench large-v3-turbo; this PC has ${total} GB`,
    });
  for (const row of speechTier.skipped)
    rows.push({ id: row.id, role: "not-planned", reason: row.reason });
  return rows;
}

export function budgetFor(
  totalRamGb: number,
  _freeRamGb: number,
  vramGb: number,
  gpuInfo: BudgetGpu = {},
  options: BudgetOptions = {},
): VoiceBudget {
  // TOTAL memory decides; the free figure is kept in the signature for the old call shape and never changes the plan.
  const notes: string[] = [];
  let total = Number(totalRamGb);
  if (!(total > 0)) {
    total = RAM_FLOOR_GB;
    notes.push(`the memory of this PC is unknown, so it is planned as the ${total} GB floor`);
  }
  const cpuThreads = Math.max(1, Math.floor(Number(options.cpuThreads) || 4));
  const t = Math.min(1, Math.max(0, (total - 8) / 8));
  const baselineGb = 4 + 2 * t;
  const headroomGb = 1 + t;
  const byTotal = Math.max(0, total - baselineGb - headroomGb);
  const capGb = speechCapGb(total);
  const speechBudgetGb = round1(Math.min(capGb, byTotal));
  notes.push(
    `memory policy: about ${round1(baselineGb)} GB for Windows, Electron and FRIDAY, up to ${capGb} GB for speech (${speechBudgetGb} GB here), ${round1(headroomGb)} GB kept free`,
  );

  const vram =
    Number(vramGb) > 0 ? Number(vramGb) : Number(gpuInfo.vramGb) > 0 ? Number(gpuInfo.vramGb) : 0;
  const cc = ccOf(gpuInfo);
  const ccOk = cc === null || cc >= CC_INT8_MIN;
  const verified = gpuInfo.cudaRuntimeReady === true;
  // A card that carries the brain and has no room for an ear beside it: the ears run on the processor.
  const brainsCard = vram >= GPU_BRAIN_MIN_VRAM_GB && vram < GPU_SPEECH_MIN_VRAM_GB;
  const deferred =
    !verified &&
    !brainsCard &&
    !gpuInfo.proofFailed &&
    gpuInfo.cudaDriverReady === true &&
    vram >= GPU_SPEECH_SMALL_MIN_VRAM_GB &&
    (cc === null || cc >= CC_LIBS_MIN);
  const usable = verified || deferred;
  // The card's TOTAL video memory decides, never a free or "already resident" reading. No GPU-name matching.
  const gpuFits = usable && ccOk && vram >= GPU_SPEECH_SMALL_MIN_VRAM_GB && !brainsCard;
  const turboFits = usable && ccOk && vram >= GPU_SPEECH_MIN_VRAM_GB;
  const weakCpu = options.cpuClass === "low";
  let device: "cpu" | "cuda" = "cpu";
  let size: string;
  let compute: VoiceBudget["sttCompute"] = "int8";
  if (turboFits && total >= nominalGb(GPU_TURBO_MIN_RAM_GB)) {
    device = "cuda";
    size = "large-v3-turbo";
    compute = gpuComputeFor(vram, GPU_TURBO_FP16_MIN_VRAM_GB, cc);
  } else {
    // Every supported PC (8 GB floor) listens with small on the CPU: its resident need (0.8 GB) fits the 3 GB speech budget of an 8 GB PC.
    size = "small";
    if (gpuFits) {
      device = "cuda";
      compute = gpuComputeFor(vram, GPU_SMALL_FP16_MIN_VRAM_GB, cc);
    }
    if (device === "cpu" && weakCpu && size === "small") {
      size = "base";
      notes.push(
        "a low-end processor listens with base, which keeps the reply inside the latency budget",
      );
    }
  }
  const standIn = gpuInfo.proofStandIn;
  if (
    device === "cuda" &&
    standIn &&
    standIn.planned === size &&
    standIn.model !== size &&
    ["tiny", "base", "small", "medium"].includes(standIn.model)
  ) {
    notes.push(`${size} did not run on the card, so ${standIn.model} listens on the GPU`);
    size = standIn.model;
    if (standIn.compute) compute = standIn.compute as VoiceBudget["sttCompute"];
  }
  let promotion: VoiceBudget["cpuPromotion"] | null = null;
  if (device === "cpu" && !weakCpu && size === "small") {
    const cores = Math.floor(Number(options.physicalCores)) || 0;
    if (total >= CPU_PROMOTION.minRamGb && cores >= CPU_PROMOTION.minCores) {
      const rtf = Number(options.cpuBench?.rtf);
      const base = {
        candidate: STT_SIZE_MODEL[CPU_PROMOTION_SIZE] ?? "faster-whisper-large-v3-turbo",
        minRamGb: CPU_PROMOTION.minRamGb,
        minCores: CPU_PROMOTION.minCores,
        maxRtf: CPU_PROMOTION.maxRtf,
      };
      if (Number.isFinite(rtf) && rtf > 0) {
        promotion = {
          state: rtf <= CPU_PROMOTION.maxRtf ? "promoted" : "stayed-small",
          rtf,
          ...base,
        };
        if (promotion.state === "promoted") size = CPU_PROMOTION_SIZE;
      } else promotion = { state: "pending-bench", ...base };
    }
  }
  if (!verified && gpuInfo.proofFailed) {
    notes.push(
      `${gpuInfo.name || "a GPU"} was found but ${gpuInfo.proofFailed}, so speech stays on the CPU in int8`,
    );
  } else if (brainsCard && ccOk && (verified || gpuInfo.cudaDriverReady === true)) {
    notes.push(
      `the card's ${vram} GB of video memory go to the brain, so the ears run on the processor`,
    );
  } else if (deferred) {
    notes.push(
      `${gpuInfo.name || "the GPU"} carries speech (${size} ${compute}) as soon as the CUDA 12 libraries (cuBLAS 12, cuDNN 9) are installed; setup installs them from PyPI with SHA-256 checks and this plan applies when they load; until then speech runs on the CPU`,
    );
  } else if (!verified && (vram > 0 || gpuInfo.name)) {
    notes.push(
      `${gpuInfo.name || "a GPU"} has no CTranslate2 speech runner on this PC, so speech runs on the CPU in int8 (the CUDA 12 libraries are installed by setup for NVIDIA cards with compute capability ${CC_LIBS_MIN} or higher)`,
    );
  } else if (device === "cuda") {
    notes.push(
      `GPU speech: the CUDA 12 libraries are verified and the card has ${vram} GB of video memory in total${compute === "int8_float16" ? `; ${size} runs at int8_float16 to fit` : ""}${compute === "int8_float32" ? `; compute capability ${cc} runs int8_float32` : ""}`,
    );
  } else if (verified) {
    notes.push(
      `the GPU has ${vram} GB of video memory in total, below the ${GPU_SPEECH_SMALL_MIN_VRAM_GB} GB GPU speech needs, so it stays on the CPU`,
    );
  }
  if (device === "cpu") {
    notes.push(
      promotion?.state === "promoted"
        ? `CPU only: large-v3-turbo int8 is the live ear (measured ${promotion.rtf} of real time on this PC, the line is ${CPU_PROMOTION.maxRtf})`
        : promotion?.state === "pending-bench"
          ? `CPU only: small int8 is the live ear; large-v3-turbo is fetched and measured once on this PC and becomes the live ear when it runs at ${CPU_PROMOTION.maxRtf} of real time or faster`
          : promotion?.state === "stayed-small"
            ? `CPU only: small int8 is the live ear (large-v3-turbo measured ${promotion.rtf} of real time here, above the ${CPU_PROMOTION.maxRtf} line)`
            : `CPU only: ${size} int8 is the live ear`,
    );
  }

  const allowedSizes = LADDER.slice(0, LADDER.indexOf(size) + 1);
  const profile: ProfileName =
    size === "small"
      ? "balanced"
      : device === "cuda" || size === CPU_PROMOTION_SIZE
        ? "quality"
        : "lite";
  const ear = STT_SIZE_MODEL[size] ?? "faster-whisper-small";
  const wanted = [
    "silero-vad",
    "smart-turn",
    ear,
    "friday-live-voice",
    "supertonic-3",
    "hindi-ear",
    ...(size !== "tiny" && profile !== "lite" ? ["hindi-punct"] : []),
  ];
  const install = wanted.filter((id, at) => wanted.indexOf(id) === at);
  const speechTier = speechTierPlan(total, vram, gpuInfo, {
    size,
    device,
    compute,
    gpuUsable: gpuFits,
  });
  const tierIds = tierOptionalIds(speechTier).filter((id) => !install.includes(id));
  const optionalInstall = optionalPlanFor(
    total,
    speechBudgetGb,
    promotion?.state === "pending-bench",
    tierIds,
    profile,
    classifyPc({
      cpuClass: (options.cpuClass as HardwareView["cpuClass"]) ?? null,
      threads: Number(options.cpuThreads) > 0 ? Math.floor(Number(options.cpuThreads)) : null,
      ramGb: Number(totalRamGb) > 0 ? Number(totalRamGb) : null,
      gpu:
        gpuInfo.cudaDriverReady === true || gpuInfo.cudaRuntimeReady === true || vram >= 4
          ? true
          : vram > 0 || gpuInfo.name
            ? false
            : null,
    }).pcClass,
  );
  const packs = LANGUAGE_PACKS.flatMap((id) => {
    const pack = voicePackById.get(id);
    if (!pack) return [];
    const members = packMembers(pack, { sttSize: size }).map((member) => member.id);
    return [
      {
        id,
        install: members.filter((member) => install.includes(member)),
        optional: members.filter((member) => !install.includes(member)),
        skipped: [],
      },
    ];
  });
  const smallId = STT_SIZE_MODEL["small"] ?? "faster-whisper-small";
  const onDemandEar = ear === smallId ? "hinglish-ear" : smallId;
  const residents: VoiceBudget["residents"] = [
    { role: "live-ear", id: ear, gb: minRam(ear) },
    { role: "voice", id: "friday-live-voice", gb: minRam("friday-live-voice") },
    {
      role: "helpers",
      id: "silero-vad+smart-turn",
      gb: round1(minRam("silero-vad") + minRam("smart-turn")),
    },
    ...(device === "cuda"
      ? []
      : [{ role: "on-demand-ear", id: onDemandEar, gb: minRam(onDemandEar) }]),
  ];
  const deferredRow = deferred
    ? {
        needs: "cuda-runtime" as const,
        vramGb: round1(vram),
        detail: `${gpuInfo.name || "GPU"} found; installing the CUDA runtime libraries (cuBLAS 12, cuDNN 9); ${size} ${compute} on the GPU applies when they load`,
      }
    : null;
  return {
    profile,
    sttSize: size,
    sttDevice: device,
    sttCompute: compute,
    // The brain has this card, but a large size the owner picks himself still opens on it when there is room.
    ...(brainsCard && ccOk && verified ? { ownPickOnCard: true as const } : {}),
    ttsEngine: "supertonic",
    packs,
    install,
    optionalInstall,
    allowedSizes,
    maxResidentModels: 2,
    idleUnloadMs: IDLE_UNLOAD_MS[profile],
    threads: asrFinalThreads(cpuThreads),
    speechBudgetGb,
    residents,
    speechTier,
    decisions: planDecisions({ device, size, promotion, speechTier, total }),
    notes,
    ...(promotion ? { cpuPromotion: promotion } : {}),
    ...(deferredRow ? { gpuDeferred: deferredRow, gpuUpgrade: deferredRow } : {}),
  };
}
