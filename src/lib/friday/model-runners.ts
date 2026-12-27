/**
 * Which program on this PC runs a local model: the page's reading of config/model-runners.json, the one table the main
 * process uses for an own model too (electron/model-import.cjs). A model nothing here runs offers no download, so
 * many GB never end in a file nobody can use; it keeps its official page and says why. Pure.
 */
import table from "../../../config/model-runners.json";
import type { ModelSpec } from "./model-catalog";

type RunnerInfo = { name: string; package: string | null };

export const MODEL_RUNNERS = table.runners as Readonly<Record<string, RunnerInfo>>;

/** Image models that are one checkpoint file for ComfyUI: catalogue id to the file on its official page. */
export const IMAGE_FILES = table.catalogue.imageFiles as Readonly<Record<string, string>>;

type FileSet = { runner: string; note: string; files: readonly string[] };

/**
 * Models that are a fixed set of files for one program: the main file first, then what it needs beside it (a text
 * encoder, a VAE). The whole set lands in the model's own folder.
 */
export const FILE_SETS = table.catalogue.fileSets as Readonly<Record<string, FileSet>>;

const NONE = table.catalogue.none as Readonly<Record<string, string>>;
const NONE_CATEGORY = table.catalogue.noneCategories as Readonly<Record<string, string>>;
const PROGRAMS = table.catalogue.programs as Readonly<Record<string, string>>;

export type RunnerMatch = {
  /** A key of `runners` in the table, or null when nothing here runs it. */
  runner: string | null;
  name: string;
  /** The Install Manager package of the runner, or null when the owner installs it himself. */
  package: string | null;
  /** Why nothing runs it, or what the owner has to know. */
  reason: string;
  /** The runners that take over when the first one cannot, in order. */
  alternatives: string[];
};

type RunnerRule = {
  format?: readonly string[];
  kind?: readonly string[];
  container?: readonly string[];
  runner: string | null;
  alternatives?: readonly string[];
  reason?: string;
};

/** The rule of the table for a model: the same reading as `ruleFor` in electron/model-import.cjs. */
export function ruleOf(model: { format: string; kind: string; container: string }): RunnerRule {
  const allows = (list: readonly string[] | undefined, value: string) =>
    !list || list.includes(value);
  return (
    (table.rules as readonly RunnerRule[]).find(
      (rule) =>
        allows(rule.format, model.format) &&
        allows(rule.kind, model.kind) &&
        allows(rule.container, model.container),
    ) ?? { runner: null, reason: "No runner here loads this format." }
  );
}

const KIND_OF: Partial<Record<ModelSpec["category"], string>> = {
  Vision: "vision",
  Multimodal: "vision",
  Embedding: "embedding",
  Reranking: "rerank",
};

/** Catalogue rows that are programs (ComfyUI, AUTOMATIC1111), not models. */
export const isProgramRow = (id: string): boolean => id in PROGRAMS;

const nameOf = (runner: string) => MODEL_RUNNERS[runner]?.name ?? runner;

const match = (runner: string, reason = "", alternatives: readonly string[] = []): RunnerMatch => ({
  runner,
  name: nameOf(runner),
  package: MODEL_RUNNERS[runner]?.package ?? null,
  reason,
  alternatives: [...alternatives],
});

const noRunner = (reason: string): RunnerMatch => ({
  runner: null,
  name: "",
  package: null,
  reason,
  alternatives: [],
});

/** The program that runs a catalogue model on this PC. */
export function runnerFor(
  spec: Pick<ModelSpec, "id" | "category" | "provider" | "format">,
): RunnerMatch {
  const set = FILE_SETS[spec.id];
  if (set) return match(set.runner, set.note);
  const reason = NONE[spec.id] ?? NONE_CATEGORY[spec.category] ?? PROGRAMS[spec.id];
  if (reason) return noRunner(reason);
  if (spec.category === "Image")
    return IMAGE_FILES[spec.id]
      ? match("comfyui", "Runs in ComfyUI.")
      : noRunner("No runner here loads it.");
  if (spec.category === "Speech to Text" || spec.category === "Text to Speech")
    return match("speech");
  // An engine tag is a GGUF too, whatever its row says. A repository is downloaded whole, so it is a folder.
  const format = spec.provider === "ollama" ? "GGUF" : spec.format;
  const rule = ruleOf({
    format,
    kind: KIND_OF[spec.category] ?? "chat",
    container: format === "GGUF" ? "file" : "folder",
  });
  if (!rule.runner) return noRunner(rule.reason ?? "No runner here loads this format.");
  const others = rule.alternatives ?? [];
  const name = nameOf(rule.runner);
  return match(
    rule.runner,
    others.length
      ? `Runs on ${name}, or on ${others.map(nameOf).join(" or ")} if ${name} cannot run it.`
      : `Runs on ${name}.`,
    others,
  );
}
