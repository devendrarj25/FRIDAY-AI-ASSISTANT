/**
 * Models screen sections. Every existing tab stays reachable from one section.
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
  { key: "local", label: "LOCAL AI" },
  { key: "cloud", label: "CLOUD AI" },
  { key: "routing", label: "ROUTING" },
] as const;

export type ModelSection = (typeof MODEL_SECTIONS)[number]["key"];

export const SECTION_TABS: Record<ModelSection, readonly string[]> = {
  local: ["catalog", "installed", "runtime", "benchmarks", "connect", "activity"],
  cloud: ["providers", "catalog", "connect", "activity"],
  routing: ["routing", "live"],
};

export const LOCAL_ANSWER_STRATEGIES = ["show-all", "first-good", "majority", "judged"] as const;

export type LocalAnswer = (typeof LOCAL_ANSWER_STRATEGIES)[number];

export function isModelSection(value: string): value is ModelSection {
  return MODEL_SECTIONS.some((section) => section.key === value);
}

export function tabsForSection(section: ModelSection) {
  return SECTION_TABS[section];
}

export function sectionCovers(tabKeys: readonly string[]) {
  const covered = new Set(Object.values(SECTION_TABS).flat());
  return tabKeys.filter((key) => !covered.has(key));
}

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

/** Days since the pin date in config/local-runners.json. The file is not rewritten. */
export function pinAgeDays(checked: string, now = Date.now()): number | null {
  const start = Date.parse(`${String(checked || "").slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(start)) return null;
  return Math.max(0, Math.floor((now - start) / 86_400_000));
}

export function pinAgeLabel(checked: string, now = Date.now()): string {
  const days = pinAgeDays(checked, now);
  return days == null ? "Pin age: unknown" : `Pin age: ${days} days`;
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
      check: "no pinned installer; open the official page",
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
      check: "the vendor did not publish a sha256 for this asset",
      canRun: false,
    };
  }
  if (!clicked) {
    return {
      source,
      size: String(size || ""),
      check: "waiting for an owner click",
      canRun: false,
    };
  }
  return {
    source,
    size: String(size || ""),
    check: "Windows signature has not been checked",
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

/** Runner id in config/local-runners.json -> package name in the Install Manager catalog. */
const RUNNER_PACKAGE: Record<string, string> = {
  ollama: "Ollama",
  lmstudio: "LM Studio",
  llamacpp: "llama.cpp",
  jan: "Jan",
  localai: "LocalAI",
};

export function runnerPackage(runnerId: string): string {
  return RUNNER_PACKAGE[runnerId] ?? "";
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
