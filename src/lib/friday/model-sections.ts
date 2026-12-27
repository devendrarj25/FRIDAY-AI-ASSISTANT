/**
 * The Models page: its tabs, the sub-tabs of each one and the blocks they hold, and the address that opens them.
 * The renderer never marks an installer runnable: Windows signature checks
 * stay in electron/local-library.cjs.
 */

import {
  SUPPORT_RANK,
  checkSupport,
  estimateFit,
  type SupportCheck,
  type SupportLevel,
  type SystemProfile,
} from "./model-catalog";

export const MODEL_SECTIONS = [
  { key: "chat", label: "Chat" },
  { key: "voice", label: "Voice" },
  { key: "local", label: "Local" },
  { key: "cloud", label: "Cloud" },
  { key: "limits", label: "Limits" },
] as const;

export type ModelSection = (typeof MODEL_SECTIONS)[number]["key"];

export function isModelSection(value: unknown): value is ModelSection {
  return MODEL_SECTIONS.some((section) => section.key === value);
}

/** The page's own address for its tab row. */
export const MODELS_TABS = {
  path: "/models",
  sections: MODEL_SECTIONS,
  isSection: isModelSection,
} as const;

/** The sub-tabs of each tab, in order: one job each. The first one opens with the tab. */
export const MODEL_VIEWS: Readonly<
  Record<ModelSection, readonly { readonly key: string; readonly label: string }[]>
> = {
  chat: [
    { key: "now", label: "Answering now" },
    { key: "usable", label: "Models you can use" },
    { key: "jobs", label: "Jobs" },
    { key: "multi", label: "Several at once" },
    { key: "health", label: "Test & health" },
  ],
  voice: [
    { key: "pipeline", label: "Pipeline" },
    { key: "ears", label: "Ears" },
    { key: "voices", label: "Voices" },
    { key: "packs", label: "Language packs" },
    { key: "cloud", label: "Cloud & helpers" },
  ],
  local: [
    { key: "installed", label: "Installed" },
    { key: "get", label: "Get models" },
    { key: "engines", label: "Engines" },
    { key: "import", label: "Add your own" },
    { key: "images", label: "Images" },
    { key: "pc", label: "This PC & speed" },
  ],
  cloud: [
    { key: "keys", label: "Keys" },
    { key: "free", label: "Free now" },
    { key: "allowed", label: "Allowed models" },
    { key: "browse", label: "Catalogue" },
  ],
  limits: [
    { key: "privacy", label: "Privacy" },
    { key: "billing", label: "Paid & cost" },
    { key: "proof", label: "Free proof" },
    { key: "usage", label: "Usage" },
  ],
};

/** Sub-tabs that were merged into another one: an old link opens the place that took them over. */
export const VIEW_ALIAS: Readonly<Partial<Record<ModelSection, Readonly<Record<string, string>>>>> =
  {
    voice: { wake: "cloud" },
    local: { fit: "pc", servers: "engines" },
    cloud: { providers: "keys" },
  };

/** The sub-tab a key names, old keys included, or undefined. */
export function modelViewKey(section: ModelSection, value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const key = VIEW_ALIAS[section]?.[value] ?? value;
  return MODEL_VIEWS[section].some((view) => view.key === key) ? key : undefined;
}

export const isModelView = (section: ModelSection, value: unknown): value is string =>
  modelViewKey(section, value) !== undefined;

/** What a model is for, in the owner's words: the filter of Get models, and what a link can ask it to show. */
export const MODEL_KINDS = [
  { key: "chat", label: "Chat" },
  { key: "coding", label: "Coding & reasoning" },
  { key: "vision", label: "Vision" },
  { key: "ears", label: "Ears" },
  { key: "voices", label: "Voices" },
  { key: "memory", label: "Embedding" },
  { key: "images", label: "Image" },
] as const;

export type ModelKind = (typeof MODEL_KINDS)[number]["key"];

export const isModelKind = (value: unknown): value is ModelKind =>
  MODEL_KINDS.some((kind) => kind.key === value);

export const DEFAULT_MODEL_SECTION: ModelSection = "chat";

export const LOCAL_ANSWER_STRATEGIES = ["show-all", "first-good", "majority", "judged"] as const;

export type LocalAnswer = (typeof LOCAL_ANSWER_STRATEGIES)[number];

export function normaliseLocalAnswer(value: string): LocalAnswer {
  return (LOCAL_ANSWER_STRATEGIES as readonly string[]).includes(value)
    ? (value as LocalAnswer)
    : "show-all";
}

/**
 * The release of a runner in config/local-runners.json. `url`, `bytes` and `sha256` are filled only when a resolved
 * record is handed in (the file itself keeps the choice: repo, asset and a size hint), so each one may be missing.
 */
type RunnerRelease = {
  repo?: string;
  url?: string | null;
  bytes?: number | null;
  sizeHint?: number | null;
  sha256?: string | null;
} | null;

/** Days since the launcher list in config/local-runners.json was last read against the official pages. */
export function pinAgeDays(checked: string, now = Date.now()): number | null {
  const start = Date.parse(`${String(checked || "").slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(start)) return null;
  return Math.max(0, Math.floor((now - start) / 86_400_000));
}

export function pinAgeLabel(checked: string, now = Date.now()): string {
  const days = pinAgeDays(checked, now);
  if (days == null) return "Not checked yet";
  return days === 0 ? "Checked today" : `Checked ${days} ${days === 1 ? "day" : "days"} ago`;
}

export function launcherLines(
  runner: { officialPage?: string; release?: RunnerRelease; source?: { digest?: string } | null },
  clicked = false,
) {
  const release = runner.release;
  if (!release?.url && !release?.repo) {
    return {
      source: runner.officialPage || "",
      size: "",
      check: "FRIDAY has no installer for it; get it from its official page",
      canRun: false,
    };
  }
  // The file is named when the installer is resolved; until then the official page is the source.
  const source = release.url || runner.officialPage || "";
  const size = release.bytes ?? release.sizeHint;
  if (!release.sha256 && (release.url || runner.source?.digest === "first-seen")) {
    return {
      source,
      size: size ? String(size) : "",
      check: "The maker publishes no checksum (sha256) for this file",
      canRun: false,
    };
  }
  if (!clicked) {
    return {
      source,
      size: String(size || ""),
      check: "You will be asked first",
      canRun: false,
    };
  }
  return {
    source,
    size: String(size || ""),
    check: "Its Windows signature is checked before it runs",
    canRun: false,
  };
}

export function selectCloud(
  models: { id: string; type?: string; access?: string }[],
  mode: "free" | "paid" | "both",
  paidEnabled: boolean,
) {
  const cloud = models.filter((model) => model.type === "cloud");
  const free = cloud.filter((model) => model.access === "free").map((model) => model.id);
  const paid = cloud.filter((model) => model.access === "paid").map((model) => model.id);
  if (mode === "free") return { ids: free, refused: "" };
  if (!paidEnabled) {
    return { ids: free, refused: "Paid models stay off until you confirm." };
  }
  if (mode === "paid") return { ids: paid, refused: "" };
  return { ids: [...free, ...paid], refused: "" };
}

/** What a cloud model is for, as the main process resolved it (model-capabilities.cjs). */
export const CLOUD_KINDS = [
  "Chat",
  "Vision",
  "Coding",
  "Reasoning",
  "Research",
  "Image",
  "Video",
  "Speech to Text",
  "Text to Speech",
  "Embedding",
  "Other",
] as const;

type Capabilities = Record<string, unknown> | undefined;

export function cloudKindOf(capabilities: Capabilities): string {
  const stated = capabilities?.["kind"];
  if (typeof stated === "string" && stated) return stated;
  return capabilities?.["chat"] === false ? "Other" : "Chat";
}

/** The short facts about a model: what it can do, and its measured context. */
export function capabilityLine(capabilities: Capabilities): string {
  if (!capabilities) return "";
  const on = (key: string) => capabilities[key] === true;
  const parts = [
    on("vision") ? "sees images" : "",
    on("imageGeneration") ? "makes images" : "",
    on("video") ? "makes video" : "",
    on("speechToText") ? "hears speech" : "",
    on("textToSpeech") ? "speaks" : "",
    on("tools") ? "tools" : "",
    on("reasoning") ? "reasoning" : "",
    on("coding") ? "code" : "",
    on("research") ? "web research" : "",
    on("embeddings") ? "vectors" : "",
  ].filter(Boolean);
  const k = Number(capabilities["contextK"] || 0);
  if (k >= 1)
    parts.push(k >= 1000 ? `${Math.round(k / 1000)}M context` : `${Math.round(k)}K context`);
  return parts.join(" · ");
}

/** Count of cloud models per kind, for the filter that narrows the list. */
export function countKinds(models: { type?: string; capabilities?: Capabilities }[]) {
  const counts = new Map<string, number>();
  for (const model of models) {
    if (model.type !== "cloud") continue;
    const kind = cloudKindOf(model.capabilities);
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  return counts;
}

export function firstPage<T>(rows: T[], count: number) {
  const take = Math.max(0, count);
  return { rows: rows.slice(0, take), more: rows.length > take };
}

function ageWords(ageMs: number): string {
  const hours = Math.floor(ageMs / 3_600_000);
  if (hours < 1) return "under an hour";
  if (hours < 48) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

/**
 * One plain line per pricing source: why its models are called free, when the
 * official page was last read, and whether that copy is fresh or the last good
 * one ("cached"). A cached copy keeps proven-free models free. No proof at all
 * stays unknown.
 */
export function knowledgeLine(row: {
  id: string;
  basis: string;
  ageMs: number | null;
  state: "fresh" | "cached" | "no-proof";
}): string {
  if (row.state === "no-proof" || row.ageMs == null) {
    return `${row.id}: no official evidence yet, models stay unknown (${row.basis})`;
  }
  const when = `read ${ageWords(row.ageMs)} ago`;
  return row.state === "fresh"
    ? `${row.id}: ${row.basis}, ${when}`
    : `${row.id}: ${row.basis}, cached ${ageWords(row.ageMs)}. Refresh is due; proven-free models stay free until it runs.`;
}

/**
 * Engine id -> package name in the installer catalog (src/lib/friday/catalog.ts), for every local engine the Models page
 * installs, updates and starts: the launcher tiles of config/local-runners.json and the engines the desktop starts by id
 * (electron/models.cjs ENGINE_CONTROL) that have no tile. A runner with no catalog row (GPT4All) installs from its
 * official page.
 */
const RUNNER_PACKAGE: Record<string, string> = {
  ollama: "Ollama",
  lmstudio: "LM Studio",
  llamacpp: "llama.cpp",
  jan: "Jan",
  koboldcpp: "KoboldCpp",
  onnx: "ONNX runner",
  transformers: "Hugging Face runner",
  localai: "LocalAI",
  vllm: "vLLM",
};

export function runnerPackage(runnerId: string): string {
  return RUNNER_PACKAGE[runnerId] ?? "";
}

/** Every engine id the Models page maps to an installer package. */
export const ENGINE_IDS: readonly string[] = Object.keys(RUNNER_PACKAGE);

/** The engine id that starts a catalog package, or "" when none does (a library or a CLI). */
export function engineOfPackage(pkg: string): string {
  return Object.keys(RUNNER_PACKAGE).find((id) => RUNNER_PACKAGE[id] === pkg) ?? "";
}

/** One row of "More engines": a model-owned package with no launcher tile, or an engine the desktop reports. */
export type MoreEngineRow = {
  key: string;
  name: string;
  /** The installer catalog package, or null when the engine is only started (no catalog row). */
  pkg: string | null;
  /** The id the desktop starts and stops it by, or null for a package nothing starts. */
  engineId: string | null;
};

/**
 * The rows of "More engines": every runtime the Models page owns that is not already a launcher tile (vLLM, LocalAI,
 * llama-cpp-python, FRIDAY Core, the Hugging Face CLI ...), in catalog order, then any engine the desktop reports that
 * neither a tile nor a catalog row covers. Cloud providers (configured with a key) are left out. Pure.
 */
export function moreEngineRows(
  entries: readonly { pkg: string; method: string }[],
  tileIds: readonly string[],
  live: readonly { id: string; name: string }[] = [],
): MoreEngineRow[] {
  const tilePackages = new Set(tileIds.map((id) => RUNNER_PACKAGE[id]).filter(Boolean));
  const tiles = new Set(tileIds);
  const rows: MoreEngineRow[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (entry.method === "api-key" || tilePackages.has(entry.pkg) || seen.has(entry.pkg)) continue;
    seen.add(entry.pkg);
    const engineId = engineOfPackage(entry.pkg);
    rows.push({ key: entry.pkg, name: entry.pkg, pkg: entry.pkg, engineId: engineId || null });
  }
  const covered = new Set(rows.map((row) => row.engineId).filter(Boolean));
  for (const engine of live) {
    if (tiles.has(engine.id) || covered.has(engine.id)) continue;
    covered.add(engine.id);
    const pkg = runnerPackage(engine.id);
    rows.push({
      key: `engine:${engine.id}`,
      name: engine.name || engine.id,
      pkg: pkg || null,
      engineId: engine.id,
    });
  }
  return rows;
}

/** The install button a package's row offers, from the installer's own row actions: Install, Update, or none. Pure. */
export function engineInstallAction(actions: readonly string[]): "install" | "update" | null {
  if (actions.includes("update")) return "update";
  if (actions.includes("install")) return "install";
  return null;
}

/** "7B", "1.5b", "135M" -> billions of parameters, or null when the text names none. */
export function paramsBillions(text: string): number | null {
  const hit = /(\d+(?:\.\d+)?)\s*([bm])\b/i.exec(String(text || ""));
  if (!hit) return null;
  const value = Number(hit[1]);
  if (!Number.isFinite(value) || value <= 0) return null;
  return /m/i.test(hit[2] || "") ? value / 1000 : value;
}

/** Whether a model found online runs on this PC, from the size its name states. */
export function onlineFit(
  item: { params: string; kind?: string },
  system: SystemProfile,
): SupportCheck {
  if (item.kind === "cloud") return checkSupport({ ...estimateFit(1), kind: "cloud" }, system);
  const billions = paramsBillions(item.params);
  if (billions == null) {
    return {
      level: "Unknown",
      reason: "its size is not stated, so fit is not known",
      tone: "muted",
    };
  }
  return checkSupport(estimateFit(billions), system);
}

export type FitFilter = "runs" | "all";

/**
 * Order rows by how well they run on this PC, installed ones first, and (for
 * "runs") leave out what is too big. Nothing is hidden before the PC has been
 * measured, and the number left out is returned so the page can say so.
 */
export function arrangeByFit<T>(
  rows: readonly T[],
  levelOf: (row: T) => SupportLevel,
  options: { fit: FitFilter; measured: boolean; installed?: (row: T) => boolean },
): { shown: T[]; hidden: number } {
  const hide = options.fit === "runs" && options.measured;
  const kept = hide ? rows.filter((row) => levelOf(row) !== "Unsupported") : [...rows];
  const rank = (row: T) => (options.installed?.(row) ? -10 : 0) + SUPPORT_RANK[levelOf(row)];
  const shown = kept
    .map((row, index) => ({ row, index }))
    .sort((a, b) => rank(a.row) - rank(b.row) || a.index - b.index)
    .map((entry) => entry.row);
  return { shown, hidden: rows.length - kept.length };
}

/** What goes in and what comes out of a model, in the words the page uses. */
export type Modality = { input: string[]; output: string[]; label: string; key: string };

export const MODALITY_FILTERS = [
  { key: "text>text", label: "Text → Text" },
  { key: "image>text", label: "Image → Text" },
  { key: "audio>text", label: "Audio → Text" },
  { key: "text>audio", label: "Text → Audio" },
  { key: "text>image", label: "Text → Image" },
  { key: "text>vector", label: "Text → Vector" },
] as const;

/**
 * Input → output of a model from its category and capabilities. A chat model that
 * also reads images is "Image → Text" for the filter but still lists Text as an input.
 */
export function modalityOf(model: {
  category: string;
  caps?: readonly string[] | undefined;
}): Modality {
  const caps = model.caps ?? [];
  let input = ["Text"];
  let output = ["Text"];
  switch (model.category) {
    case "Vision":
    case "Multimodal":
      input = ["Text", "Image", ...(caps.includes("audio") ? ["Audio"] : [])];
      break;
    case "Image":
      output = ["Image"];
      break;
    case "Speech to Text":
      input = ["Audio"];
      break;
    case "Text to Speech":
      output = ["Audio"];
      break;
    case "Embedding":
      output = ["Vector"];
      break;
    case "Reranking":
      output = ["Score"];
      break;
    default:
      if (caps.includes("vision")) input = ["Text", "Image"];
  }
  const main = input.includes("Image") ? "Image" : (input.find((x) => x !== "Text") ?? "Text");
  return {
    input,
    output,
    label: `${input.join(" + ")} → ${output.join(" + ")}`,
    key: `${main.toLowerCase()}>${output[0]!.toLowerCase()}`,
  };
}

/* ------------------------------------------------------------------ blocks */

/**
 * The facts a block's one-line summary reads. The page builds this once from its stores (use-models-page.ts); this
 * file stays free of React, so a summary is a plain function that a test can call.
 */
export type ModelsSummaryInput = {
  /** The desktop bridge is connected, so counts are measured, not estimated. */
  bridge: boolean;
  /** Local models in the Get models list (the same pool the list counts), and hosted models in the cloud catalogue. */
  catalogTotal: number;
  cloudCatalog: number;
  installedLocal: number;
  /** Local models that fit this PC, and the ones the page recommends. */
  fitCount: number;
  recommended: number;
  probed: boolean;
  /** "NVIDIA GeForce RTX 2060 6 GB - 16 GB RAM - Windows 11", or "" before the PC is checked. */
  systemLine: string;
  updates: number;
  running: number;
  localProviders: number;
  cloudProviders: number;
  cloudConnected: number;
  imported: number;
  benchmarks: number;
  /** Chat jobs (Brain, Coding, ...) the owner assigned a model to, and how many there are. */
  jobsSet: number;
  jobsTotal: number;
  /** Jobs FRIDAY does not read yet (Embeddings, Reranking, Image generation). */
  jobsUnused: number;
  multiPicked: number;
  /** The chat mode is Multi (not just a stored strategy), so the block is "On". */
  multiOn: boolean;
  routeModeLabel: string;
  qualityLabel: string;
  strategyLabel: string;
  policyLabel: string;
  /** Cloud models the router can see, and how many of them can answer right now. */
  cloudModels: number;
  cloudUsable: number;
};

export const EMPTY_SUMMARY_INPUT: ModelsSummaryInput = {
  bridge: false,
  catalogTotal: 0,
  cloudCatalog: 0,
  installedLocal: 0,
  fitCount: 0,
  recommended: 0,
  probed: false,
  systemLine: "",
  updates: 0,
  running: 0,
  localProviders: 0,
  cloudProviders: 0,
  cloudConnected: 0,
  imported: 0,
  benchmarks: 0,
  jobsSet: 0,
  jobsTotal: 0,
  jobsUnused: 0,
  multiPicked: 0,
  multiOn: false,
  routeModeLabel: "Auto",
  qualityLabel: "Balanced",
  strategyLabel: "Auto",
  policyLabel: "Free first",
  cloudModels: 0,
  cloudUsable: 0,
};

export type ModelBlock = {
  /** The id a deep link names: /models?section=local&open=get. */
  id: string;
  section: ModelSection;
  /** The sub-tab of its tab that holds it. */
  view: string;
  title: string;
  /** One line about it as it is now: what Ask FRIDAY reads about this page. */
  summary: (input: ModelsSummaryInput) => string;
  /** What the owner called it before: old tab keys and panel titles, so nothing is lost. */
  replaces?: readonly string[];
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const known = (input: ModelsSummaryInput, text: string) =>
  input.bridge ? text : `${text} (estimate)`;

/** Every block of the five tabs, in the order it appears. */
export const MODEL_BLOCKS: readonly ModelBlock[] = [
  // ---- Chat
  {
    id: "now",
    section: "chat",
    view: "now",
    title: "Answering chat now",
    summary: (i) => `Routing: ${i.routeModeLabel}`,
  },
  {
    id: "usable",
    section: "chat",
    view: "usable",
    title: "Chat models you can use",
    summary: (i) => plural(i.installedLocal + i.cloudUsable, "model"),
  },
  {
    id: "jobs",
    section: "chat",
    view: "jobs",
    title: "Task routing",
    summary: (i) =>
      `${plural(i.jobsSet, "chat job")} set${i.jobsUnused ? `, ${i.jobsUnused} not used yet` : ""}`,
    replaces: ["routing"],
  },
  {
    id: "modes",
    section: "chat",
    view: "multi",
    title: "Routing & Modes",
    summary: (i) => `${i.routeModeLabel} - ${i.qualityLabel} quality - ${i.strategyLabel}`,
  },
  {
    id: "multi",
    section: "chat",
    view: "multi",
    title: "Multi-model mode",
    summary: (i) => `${i.multiOn ? "On" : "Off"} - ${plural(i.multiPicked, "model")} picked`,
  },
  {
    id: "playground",
    section: "chat",
    view: "health",
    title: "Routing playground",
    summary: () => "Dry run - no model is called",
  },
  {
    id: "health",
    section: "chat",
    view: "health",
    title: "Router health and usage",
    summary: () => "Router, last models tried, usage and model status",
    replaces: ["live"],
  },
  // ---- Voice
  {
    id: "pipeline",
    section: "voice",
    view: "pipeline",
    title: "Voice pipeline",
    summary: () => "Ear, brain and voice",
  },
  {
    id: "stack",
    section: "voice",
    view: "pipeline",
    title: "Voice stack (live)",
    summary: () => "What the voice session is doing now",
  },
  {
    id: "voice-jobs-ears",
    section: "voice",
    view: "ears",
    title: "Speech to text",
    summary: () => "How large the ear is that voice mode loads",
  },
  {
    id: "ears",
    section: "voice",
    view: "ears",
    title: "Ears (hear you)",
    summary: () => "Speech to text engines",
  },
  {
    id: "voice-jobs-voices",
    section: "voice",
    view: "voices",
    title: "Text to speech",
    summary: () => "Which voice speaks",
  },
  {
    id: "voices",
    section: "voice",
    view: "voices",
    title: "Voices (speak)",
    summary: () => "Text to speech engines",
  },
  {
    id: "packs",
    section: "voice",
    view: "packs",
    title: "Voice language packs",
    summary: () => "English, Hindi and Hinglish",
  },
  {
    id: "lanes",
    section: "voice",
    view: "cloud",
    title: "Cloud voice lanes",
    summary: () => "Which cloud voices may be used, and why not",
  },
  {
    id: "wake",
    section: "voice",
    view: "cloud",
    title: "Wake word and speaker",
    summary: () => "Wake word and speaker match",
  },
  {
    id: "helpers",
    section: "voice",
    view: "wake",
    title: "Helper engines",
    summary: () => "VAD, turn end, denoise, punctuation, language ID",
  },
  // ---- Local
  {
    id: "installed",
    section: "local",
    view: "installed",
    title: "Installed models",
    summary: (i) => plural(i.installedLocal, "model"),
    replaces: ["installed"],
  },
  {
    id: "runtime",
    section: "local",
    view: "installed",
    title: "Live Runtime",
    summary: (i) => (i.running ? `${i.running} loaded` : "Nothing is loaded"),
    replaces: ["runtime"],
  },
  {
    id: "get",
    section: "local",
    view: "get",
    title: "Get models",
    summary: (i) =>
      i.probed
        ? `${i.catalogTotal} known - ${i.fitCount} fit this PC - ${i.recommended} recommended`
        : `${i.catalogTotal} known - fit not checked yet`,
    replaces: ["catalog"],
  },
  {
    id: "engines",
    section: "local",
    view: "engines",
    title: "Engines and launchers",
    summary: () => "Launchers and runtimes, installed, updated, started and stopped",
  },
  {
    id: "servers",
    section: "local",
    view: "engines",
    title: "Local providers",
    summary: (i) => `${plural(i.localProviders, "local server")} FRIDAY can talk to`,
  },
  {
    id: "import",
    section: "local",
    view: "import",
    title: "Add your own model",
    summary: (i) => (i.imported ? `${i.imported} imported` : "Nothing imported yet"),
  },
  {
    id: "comfy",
    section: "local",
    view: "images",
    title: "ComfyUI",
    summary: () => "Image workflows on this PC",
  },
  {
    id: "system",
    section: "local",
    view: "pc",
    title: "System support",
    summary: (i) => (i.probed && i.systemLine ? i.systemLine : "This PC has not been checked yet"),
  },
  {
    id: "fit",
    section: "local",
    view: "pc",
    title: "Engines this PC can run",
    summary: () => "Engines and tools, by what this PC can run",
  },
  {
    id: "bench",
    section: "local",
    view: "pc",
    title: "Benchmarks & comparison",
    summary: (i) => (i.benchmarks ? plural(i.benchmarks, "run") : "None yet"),
    replaces: ["benchmarks"],
  },
  // ---- Cloud
  {
    id: "free",
    section: "cloud",
    view: "free",
    title: "Free models now",
    summary: () => "Proven by an official page",
  },
  {
    id: "connect",
    section: "cloud",
    view: "keys",
    title: "Connect a cloud provider",
    summary: (i) => `${i.cloudProviders} supported`,
    replaces: ["connect"],
  },
  {
    id: "allowlist",
    section: "cloud",
    view: "allowed",
    title: "Cloud models you allow",
    summary: (i) => `${i.cloudUsable} of ${plural(i.cloudModels, "cloud model")} usable now`,
  },
  {
    id: "browse",
    section: "cloud",
    view: "browse",
    title: "Browse cloud catalogue",
    summary: (i) => `${plural(i.cloudCatalog, "hosted model")} in the catalogue`,
  },
  {
    id: "providers",
    section: "cloud",
    view: "keys",
    title: "All cloud providers",
    summary: (i) => `${i.cloudProviders} - ${i.cloudConnected} connected`,
    replaces: ["providers"],
  },
  // ---- Limits
  {
    id: "privacy",
    section: "limits",
    view: "privacy",
    title: "Privacy firewall",
    summary: (i) => (i.qualityLabel === "Private" ? "Private (chat)" : "Standard"),
  },
  {
    id: "billing",
    section: "limits",
    view: "billing",
    title: "Billing safety",
    summary: () => "Paid access, kill switch, budget",
  },
  {
    id: "proof",
    section: "limits",
    view: "proof",
    title: "Free proof and catalogue",
    summary: (i) => known(i, "Pricing evidence and catalogue changes"),
  },
  {
    id: "decisions",
    section: "limits",
    view: "proof",
    title: "Free-tier decisions",
    summary: () => "What you declared free",
  },
  {
    id: "cost",
    section: "limits",
    view: "billing",
    title: "Cost policy",
    summary: (i) => i.policyLabel,
  },
  {
    id: "usage",
    section: "limits",
    view: "usage",
    title: "Usage and spend",
    summary: () => "Tokens used and reset",
  },
];

/** Blocks that belong to the page, not to one tab: the strip, the attention row, the activity log. */
export const MODEL_PAGE_BLOCKS = [
  { id: "strip", title: "In use now" },
  { id: "attention", title: "Needs attention" },
  { id: "activity", title: "Model activity log" },
] as const;

export function blocksFor(section: ModelSection, view: string): ModelBlock[] {
  return MODEL_BLOCKS.filter((block) => block.section === section && block.view === view);
}

/** Blocks that became part of another one, by the id an old link names. */
export const BLOCK_ALIAS: Readonly<Record<string, string>> = {
  keys: "providers",
  allowed: "allowlist",
  "voice-jobs": "voice-jobs-ears",
};

export function blockById(id: string): ModelBlock | undefined {
  const key = BLOCK_ALIAS[id] ?? id;
  return MODEL_BLOCKS.find((block) => block.id === key);
}

/** Where a block id lives: its tab, or "page" for the strip, attention row and activity log. */
export function homeOfBlock(id: string): ModelSection | "page" | null {
  const block = blockById(id);
  if (block) return block.section;
  return MODEL_PAGE_BLOCKS.some((entry) => entry.id === id) ? "page" : null;
}

/** What Ask FRIDAY is told about this page: the open place, then every block in one line. Pure. */
export function modelsFacts(
  input: ModelsSummaryInput,
  place: { section: ModelSection; view: string },
): string {
  const tab = MODEL_SECTIONS.find((section) => section.key === place.section)?.label ?? "";
  const view = MODEL_VIEWS[place.section].find((entry) => entry.key === place.view)?.label ?? "";
  return [
    `[Models page] The owner looks at Models > ${tab} > ${view}.`,
    ...MODEL_BLOCKS.map((block) => `${block.title}: ${block.summary(input)}`),
  ].join("\n");
}

/* -------------------------------------------------------------- deep links */

export type ModelsLink = {
  section?: ModelSection | undefined;
  /** A sub-tab of the section. */
  view?: string | undefined;
  /** A block: its tab and sub-tab open and it is brought into view. */
  open?: string | undefined;
  /** What Get models shows first (`open=get`). */
  kind?: ModelKind | undefined;
};

/**
 * Old tab keys of the nine-tab page, with the section each was reached from.
 * Every one still lands on the block that took its place.
 */
export const LEGACY_MODEL_TABS = [
  "catalog",
  "installed",
  "providers",
  "live",
  "routing",
  "runtime",
  "benchmarks",
  "connect",
  "activity",
] as const;

export const LEGACY_MODEL_SECTIONS = ["local", "cloud", "routing"] as const;

/**
 * An old /models link (section local|cloud|routing, tab catalog|installed|...)
 * becomes the new tab and block. Settings, the brain and saved links keep working.
 */
export function legacyModelsLink(section?: string, tab?: string): ModelsLink {
  const from = String(section ?? "");
  switch (String(tab ?? "")) {
    case "catalog":
      return from === "cloud"
        ? { section: "cloud", open: "browse" }
        : { section: "local", open: "get" };
    case "installed":
      return { section: "local", open: "installed" };
    case "runtime":
      return { section: "local", open: "runtime" };
    case "benchmarks":
      return { section: "local", open: "bench" };
    case "connect":
      return from === "local"
        ? { section: "local", open: "import" }
        : { section: "cloud", open: "connect" };
    case "activity":
      return { open: "activity" };
    case "providers":
      return { section: "cloud", open: "providers" };
    case "routing":
      return { section: "chat", open: "jobs" };
    case "live":
      return { section: "chat", open: "health" };
    default:
      break;
  }
  if (from === "local") return { section: "local" };
  if (from === "cloud") return { section: "cloud" };
  if (from === "routing") return { section: "chat" };
  return isModelSection(from) ? { section: from } : {};
}

/**
 * The route's validateSearch: /models?section=chat|voice|local|cloud|limits&view=<sub-tab>&open=<block-id>&kind=<model kind>.
 * It also accepts the old section and tab keys. Anything unknown is dropped, so a bad link
 * never breaks the page, and /models with no search stays valid.
 */
export function parseModelsSearch(raw: Record<string, unknown>): ModelsLink {
  const section = typeof raw["section"] === "string" ? raw["section"] : undefined;
  const tab = typeof raw["tab"] === "string" ? raw["tab"] : undefined;
  const open = typeof raw["open"] === "string" ? raw["open"] : undefined;
  const mapped: ModelsLink =
    tab || (section && !isModelSection(section))
      ? legacyModelsLink(section, tab)
      : { section: section as ModelSection | undefined };
  const link: ModelsLink = {};
  const wanted = open && homeOfBlock(open) ? open : mapped.open;
  const home = wanted ? homeOfBlock(wanted) : null;
  const tabKey = mapped.section ?? (home && home !== "page" ? home : undefined);
  if (tabKey && isModelSection(tabKey)) link.section = tabKey;
  if (home && wanted) {
    link.open = blockById(wanted)?.id ?? wanted;
    // A block name wins over a section that does not hold it.
    if (home !== "page" && link.section !== home) link.section = home;
  }
  // A block already says which sub-tab it is in.
  const view = link.section ? modelViewKey(link.section, raw["view"]) : undefined;
  if (view && !blockById(link.open ?? "")) link.view = view;
  if (isModelKind(raw["kind"]) && link.section === "local") link.kind = raw["kind"];
  return link;
}

/** The sub-tab a link opens: the block's own, then the one it names, then the first of the tab. Pure. */
export function viewOfLink(section: ModelSection, link: ModelsLink | undefined): string {
  const block = blockById(link?.open ?? "");
  if (block?.section === section) return block.view;
  const view = link?.section === section ? modelViewKey(section, link.view) : undefined;
  if (view) return view;
  return MODEL_VIEWS[section][0]!.key;
}

/* ------------------------------------------------------------- saved choices */

export const MODELS_SECTION_KEY = "friday.models.section.v1";

type StorageLike = Pick<Storage, "getItem" | "setItem">;

function readJson(storage: StorageLike | null | undefined, key: string): unknown {
  try {
    const text = storage?.getItem(key);
    return text ? (JSON.parse(text) as unknown) : null;
  } catch {
    return null;
  }
}

function writeJson(storage: StorageLike | null | undefined, key: string, value: unknown) {
  try {
    storage?.setItem(key, JSON.stringify(value));
  } catch {
    /* storage blocked: the choice lasts until the page closes */
  }
}

/** The tab the owner opened last. A damaged or unknown value reads as nothing. */
export function readSavedSection(storage: StorageLike | null | undefined): ModelSection | null {
  const stored = readJson(storage, MODELS_SECTION_KEY);
  const value =
    stored && typeof stored === "object" ? (stored as Record<string, unknown>)["section"] : stored;
  return isModelSection(value) ? value : null;
}

export function writeSavedSection(storage: StorageLike | null | undefined, section: ModelSection) {
  writeJson(storage, MODELS_SECTION_KEY, { v: 1, section });
}

/**
 * The tab that opens: a link first, then the last one the owner used, then Local on a first run
 * (nothing installed, no cloud provider), else Chat.
 */
export function initialSection(input: {
  link?: ModelsLink;
  saved?: ModelSection | null;
  firstRun?: boolean;
}): ModelSection {
  if (input.link?.section) return input.link.section;
  if (input.saved) return input.saved;
  return input.firstRun ? "local" : DEFAULT_MODEL_SECTION;
}
