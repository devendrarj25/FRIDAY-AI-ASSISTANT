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

/* ------------------------------------------------------------------ the 16 GB voice budget
 * The owner's memory policy: Windows, Electron and FRIDAY keep about 4 to 6 GB, active speech uses 2 to 4 GB and 1 to
 * 2 GB stay free (the low end applies to an 8 GB PC, the high end from 16 GB). Speech never gets more than 4 GB, only one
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
  /** The NVIDIA driver can run CUDA 12 programs. Alone it picks no GPU size; it only offers `gpuUpgrade`. */
  cudaDriverReady?: boolean;
};

export type BudgetOptions = {
  cpuThreads?: number;
  /** "low" steps a CPU-only PC down to base; any other value changes nothing. */
  cpuClass?: string;
  /**
   * The old call shape (the video memory the planned chat models hold on the card). It is accepted and ignored: the
   * card's TOTAL video memory decides speech (from 7 GB turbo at float16, from 3 GB turbo at int8_float16, from 1.2 GB
   * the small ear on the GPU at int8_float16, below that the CPU table).
   */
  llmResidentVramGb?: number;
};

/** One model of the speech plan: its catalog id (a Whisper size uses the faster-whisper id) and where it runs. */
export type SpeechCell = {
  id: string;
  device: "cpu" | "cuda";
  compute: "int8" | "float16" | "int8_float16";
};

/** The speech plan of one PC: per language a fast and a best ear, the voice chain, and what the plan skips. */
export type SpeechTierPlan = {
  tier: "T8" | "T16" | "T32" | "G6";
  ramTier: "T8" | "T16" | "T32";
  gpuClass: "nvidia-6gb-plus" | "other-gpu" | "none";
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
  sttCompute: "int8" | "float16" | "int8_float16";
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
  /** The speech plan per language and tier (the same table as `speechTierPlan` in electron/voice-weights.cjs). */
  speechTier: SpeechTierPlan;
  notes: string[];
  /** A CPU-only 16 GB PC: large-v3-turbo kept on disk as the final decoder of a turn, never the live ear, off until measured. */
  finalDecoder?: { size: string; catalogId: string; auto: false; reason: string };
  /** Set when the driver is ready but the runtime libraries are not verified: what the installer and Doctor can show. */
  gpuUpgrade?: { needs: "cuda-runtime"; vramGb: number; detail: string };
};

const SPEECH_CAP_GB = 4;
/** The card's TOTAL video memory from which large-v3-turbo runs on the GPU at int8_float16 (the chat models are never subtracted). */
const GPU_SPEECH_MIN_VRAM_GB = 3;
/** The TOTAL video memory from which the SMALL ear runs on the GPU at int8_float16 (about 1 GB); below it speech stays on the CPU. */
const GPU_SPEECH_SMALL_MIN_VRAM_GB = 1.2;
/** The total video memory from which large-v3-turbo runs at float16; from 3 GB up to here it runs at int8_float16. */
const GPU_TURBO_FP16_MIN_VRAM_GB = 7;
/** Total RAM from which a PC counts as a 16 GB PC (Windows reports 15.8 GB, an integrated GPU may keep a little). */
const SIXTEEN_GB_TIER = 15;
/** Total RAM from which a CPU-only PC listens with small; the same figure as electron/voice-weights.cjs and kernel/stt.py. */
const SMALL_MIN_RAM_GB = 8;
/** The size a CPU-only 16 GB PC keeps on disk as its optional final decoder (never the live ear). */
const FINAL_DECODER_SIZE = "large-v3-turbo";
const IDLE_UNLOAD_MS: Record<ProfileName, number> = {
  lite: 180_000,
  balanced: 600_000,
  quality: 900_000,
};
const LANGUAGE_PACKS = ["voice-pack-english", "voice-pack-hindi", "voice-pack-hinglish"];
const LADDER = ["tiny", "base", "small", "medium", "large-v3-turbo"];
const round1 = (value: number) => Math.round(value * 10) / 10;
const minRam = (id: string) => voiceModelFacts[id]?.minRamGb ?? 0;

/**
 * The optional models a fresh setup plans (the same table as `optionalPlanFor` in electron/voice-weights.cjs): the Roman
 * Hinglish ear on every profile, the Hindi Whisper backup when the speech budget carries it, the light Hindi voice from
 * 8 GB of RAM, the two small denoisers (not wired to the live stream) on every profile but lite, and on a CPU-only
 * 16 GB PC large-v3-turbo as the optional final decoder.
 */
function optionalPlanFor(
  total: number,
  speechBudgetGb: number,
  profile: ProfileName,
  finalDecoder = false,
  tierIds: string[] = [],
): string[] {
  const ids = ["hinglish-ear"];
  if (speechBudgetGb >= (voiceModelFacts["hindi-fallback-ear"]?.minRamGb ?? Infinity))
    ids.push("hindi-fallback-ear");
  if (total >= 8) ids.push("hindi-light-tts");
  if (profile !== "lite") ids.push("denoise-gtcrn", "denoise-dpdfnet");
  if (finalDecoder) ids.push(STT_SIZE_MODEL[FINAL_DECODER_SIZE] ?? "faster-whisper-large-v3-turbo");
  for (const id of tierIds) {
    if (!ids.includes(id) && (voiceModelFacts[id]?.minRamGb ?? Infinity) <= speechBudgetGb)
      ids.push(id);
  }
  return ids;
}

/* The speech plan per language and tier: TOTAL RAM and TOTAL video memory only (same table as `speechTierPlan` in
 * electron/voice-weights.cjs; core/__tests__/voice-tier-plan.test.ts keeps them equal). T8 is a CPU PC of 8 to 15 GB,
 * T16 15 to 30 GB, T32 30 GB and up, G6 a verified NVIDIA card with 6 GB of video memory or more. */
const T32_MIN_RAM_GB = 30;
const G6_MIN_VRAM_GB = 6;
const LARGE_FP16_MIN_VRAM_GB = 8;
const NO_GPU_TEXT = "no GPU available";
const STREAM_EAR_ID = "stream-ear-nemotron";
const WHISPER = (size: string) => STT_SIZE_MODEL[size] ?? `faster-whisper-${size}`;
const cell = (
  id: string,
  device: SpeechCell["device"] = "cpu",
  compute: SpeechCell["compute"] = "int8",
): SpeechCell => ({ id, device, compute });
const gpuCell = (id: string, vram: number, fp16From: number): SpeechCell =>
  cell(id, "cuda", vram >= fp16From ? "float16" : "int8_float16");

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
  choice: { size: string; device: SpeechCell["device"]; compute: SpeechCell["compute"] },
): SpeechTierPlan {
  const ramTier = total >= T32_MIN_RAM_GB ? "T32" : total >= SIXTEEN_GB_TIER ? "T16" : "T8";
  const g6 = gpuInfo.cudaRuntimeReady === true && vram >= G6_MIN_VRAM_GB;
  const big = ramTier !== "T8";
  const swift = cell("hinglish-ear");
  const collabora = cell("hindi-fallback-ear");
  const stt: SpeechTierPlan["stt"] = {
    english: {
      fast: cell(WHISPER("base")),
      best: g6
        ? cell(WHISPER(choice.size), choice.device, choice.compute)
        : big
          ? cell("parakeet-ear")
          : cell(WHISPER("small")),
      ...(ramTier === "T32" && !g6 ? { alt: cell(WHISPER("large-v3-turbo")) } : {}),
    },
    hindi: {
      fast: collabora,
      // hindi-vaani-ear stays a registered candidate: no kernel loader reads it (whisper_ears.choose has no branch, the repo
      // has no tokenizer.json), so the plan never schedules its download. The GPU tier keeps the Hindi ear already installed.
      best: g6 || big ? cell("hindi-ear") : collabora,
    },
    romanHinglish: {
      fast: swift,
      best: g6
        ? gpuCell("hinglish-ear-pro", vram, GPU_TURBO_FP16_MIN_VRAM_GB)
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
        ? gpuCell("hinglish-ear-trelis", vram, LARGE_FP16_MIN_VRAM_GB)
        : big
          ? cell("hinglish-ear-trelis")
          : collabora,
    },
    streaming: big || g6 ? cell(STREAM_EAR_ID) : null,
    languageAuto: { id: "script-ratio-lid", streamingLid: big || g6 ? STREAM_EAR_ID : null },
  };
  const kokoro = total >= SIXTEEN_GB_TIER ? "kokoro-82m-fp16" : "kokoro-82m-q8f16";
  const tts: SpeechTierPlan["tts"] = {
    chain: [
      { id: "supertonic-3", role: "first", label: "Roman Hinglish default" },
      {
        id: kokoro,
        role: "fallback",
        runner: "sherpa-onnx",
        voices: ["hf_alpha", "hf_beta", "af_heart"],
        wired: false,
      },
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
      note: "kernel/voice_text_frontend.py converts Roman Hinglish text before Supertonic speaks it",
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
    gpuClass: g6 ? "nvidia-6gb-plus" : vram > 0 || gpuInfo.name ? "other-gpu" : "none",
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
  for (const row of [
    plan.stt.english.best,
    plan.stt.hindi.best,
    plan.stt.romanHinglish.best,
    plan.stt.mixedHinglish.best,
  ]) {
    if (!whisper.has(row.id) && !ids.includes(row.id)) ids.push(row.id);
  }
  return ids;
}

/** Resident memory a speech size needs with the voice and the two helpers loaded beside it. */
export function residentNeedGb(size: string): number {
  return round1(
    minRam(STT_SIZE_MODEL[size] ?? "") +
      minRam("supertonic-3") +
      minRam("silero-vad") +
      minRam("smart-turn"),
  );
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
    total = 8;
    notes.push("the memory of this PC is unknown, so it is treated as an 8 GB PC");
  }
  const cpuThreads = Math.max(1, Math.floor(Number(options.cpuThreads) || 4));
  const t = Math.min(1, Math.max(0, (total - 8) / 8));
  const baselineGb = 4 + 2 * t;
  const headroomGb = 1 + t;
  const byTotal = Math.max(0, total - baselineGb - headroomGb);
  const speechBudgetGb = round1(Math.min(SPEECH_CAP_GB, byTotal));
  const sixteen = total >= SIXTEEN_GB_TIER;
  notes.push(
    `memory policy: about ${round1(baselineGb)} GB for Windows, Electron and FRIDAY, up to ${SPEECH_CAP_GB} GB for speech (${speechBudgetGb} GB here), ${round1(headroomGb)} GB kept free`,
  );

  const vram =
    Number(vramGb) > 0 ? Number(vramGb) : Number(gpuInfo.vramGb) > 0 ? Number(gpuInfo.vramGb) : 0;
  const verified = gpuInfo.cudaRuntimeReady === true;
  const driverOnly = !verified && gpuInfo.cudaDriverReady === true && (vram > 0 || !!gpuInfo.name);
  // The card's TOTAL video memory decides, never a free or "already resident" reading. No GPU-name matching.
  const gpuFits = verified && vram >= GPU_SPEECH_SMALL_MIN_VRAM_GB;
  const turboFits = verified && vram >= GPU_SPEECH_MIN_VRAM_GB;
  const weakCpu = options.cpuClass === "low";
  let device: "cpu" | "cuda" = "cpu";
  let size: string;
  let compute: VoiceBudget["sttCompute"] = "int8";
  if (turboFits && sixteen) {
    device = "cuda";
    size = "large-v3-turbo";
    compute = vram >= GPU_TURBO_FP16_MIN_VRAM_GB ? "float16" : "int8_float16";
  } else {
    if (total >= SMALL_MIN_RAM_GB && speechBudgetGb >= residentNeedGb("small")) size = "small";
    else if (total >= 4) size = "base";
    else size = "tiny";
    if (gpuFits) {
      device = "cuda";
      compute = turboFits ? "float16" : "int8_float16";
    }
    if (device === "cpu" && weakCpu && size === "small") {
      size = "base";
      notes.push(
        "a low-end processor listens with base, which keeps the reply inside the latency budget",
      );
    }
  }
  if (!verified && (vram > 0 || gpuInfo.name)) {
    notes.push(
      `${gpuInfo.name || "a GPU"} was found but the CUDA 12 libraries (cuBLAS 12, cuDNN 9) are not verified, so speech stays on the CPU in int8; FRIDAY never downloads CUDA libraries from third parties`,
    );
    if (driverOnly) {
      notes.push(
        "the NVIDIA driver can run CUDA 12 programs, so installing the CUDA runtime libraries would let the GPU carry speech",
      );
    }
  } else if (device === "cuda") {
    notes.push(
      `GPU speech: the CUDA 12 libraries are verified and the card has ${vram} GB of video memory in total${compute === "int8_float16" ? `; ${size} runs at int8_float16 to fit` : ""}`,
    );
  } else if (verified) {
    notes.push(
      `the GPU has ${vram} GB of video memory in total, below the ${GPU_SPEECH_SMALL_MIN_VRAM_GB} GB GPU speech needs, so it stays on the CPU`,
    );
  }
  if (device === "cpu") {
    notes.push(
      sixteen && !weakCpu
        ? `CPU only: ${size} int8 is the live ear; large-v3-turbo is kept on disk as the optional final decoder and is off until it is measured on this PC; medium and large-v3 are never loaded automatically on the CPU; choose one in Settings to load it yourself`
        : `CPU only: ${size} int8 is the live ear; medium, large-v3-turbo and large-v3 are never loaded automatically on the CPU; choose one in Settings to load it yourself`,
    );
  }

  const allowedSizes = LADDER.slice(0, LADDER.indexOf(size) + 1);
  const profile: ProfileName =
    device === "cuda" && size !== "small" ? "quality" : size === "small" ? "balanced" : "lite";
  const ear = STT_SIZE_MODEL[size] ?? "faster-whisper-small";
  const wanted = [
    "silero-vad",
    "smart-turn",
    ear,
    "supertonic-3",
    "hindi-ear",
    ...(size !== "tiny" && profile !== "lite" ? ["hindi-punct"] : []),
  ];
  const install = wanted.filter((id, at) => wanted.indexOf(id) === at);
  const cpuFinal = device === "cpu" && sixteen && !weakCpu;
  const speechTier = speechTierPlan(total, vram, gpuInfo, { size, device, compute });
  const tierIds = tierOptionalIds(speechTier).filter((id) => !install.includes(id));
  const optionalInstall = optionalPlanFor(total, speechBudgetGb, profile, cpuFinal, tierIds);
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
  return {
    profile,
    sttSize: size,
    sttDevice: device,
    sttCompute: compute,
    ttsEngine: "supertonic",
    packs,
    install,
    optionalInstall,
    allowedSizes,
    maxResidentModels: 2,
    idleUnloadMs: IDLE_UNLOAD_MS[profile],
    threads: Math.min(cpuThreads, Math.max(4, Math.min(8, Math.floor(cpuThreads / 2)))),
    speechBudgetGb,
    speechTier,
    notes,
    ...(cpuFinal
      ? {
          finalDecoder: {
            size: FINAL_DECODER_SIZE,
            catalogId: STT_SIZE_MODEL[FINAL_DECODER_SIZE] ?? "faster-whisper-large-v3-turbo",
            auto: false as const,
            reason: "kept on disk as the final decoder; off until it is measured on this PC",
          },
        }
      : {}),
    ...(driverOnly
      ? {
          gpuUpgrade: {
            needs: "cuda-runtime" as const,
            vramGb: round1(vram),
            detail: `${gpuInfo.name || "GPU"} found; install the CUDA runtime libraries (cuBLAS 12, cuDNN 9) to use it for speech`,
          },
        }
      : {}),
  };
}
