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
};

/** Catalogue rows that are programs (ComfyUI, AUTOMATIC1111), not models. */
export const isProgramRow = (id: string): boolean => id in PROGRAMS;

const match = (runner: string, reason = ""): RunnerMatch => ({
  runner,
  name: MODEL_RUNNERS[runner]?.name ?? runner,
  package: MODEL_RUNNERS[runner]?.package ?? null,
  reason,
});

/** The program that runs a catalogue model on this PC. */
export function runnerFor(
  spec: Pick<ModelSpec, "id" | "category" | "provider" | "format">,
): RunnerMatch {
  const reason = NONE[spec.id] ?? NONE_CATEGORY[spec.category] ?? PROGRAMS[spec.id];
  if (reason) return { runner: null, name: "", package: null, reason };
  if (spec.category === "Image")
    return IMAGE_FILES[spec.id]
      ? match("comfyui", "Runs in ComfyUI.")
      : { runner: null, name: "", package: null, reason: "No runner here loads it." };
  if (spec.category === "Speech to Text" || spec.category === "Text to Speech")
    return match("speech");
  // A GGUF is registered with Ollama when it is downloaded, whichever program its row names.
  if (spec.format === "GGUF" || spec.provider === "ollama") return match("ollama");
  if (spec.format === "Safetensors" || spec.format === "PyTorch") return match("transformers");
  return { runner: null, name: "", package: null, reason: "No runner here loads this format." };
}
