/**
 * What the Models page says about the runners (pure): which program serves a model now, where it sits, why another one
 * stepped in, and what each runner is for. Everything here only words what `runners:state` reports; which runner takes a
 * model is decided in the main process (electron/llama-service.cjs) from config/model-runners.json.
 */
import type { RunnerModel, RunnersState } from "./desktop";
import { MODEL_RUNNERS } from "./model-runners";

/** The runners FRIDAY uses for models, in the order she asks them, with what each one is for. */
export const RUNNER_CHAIN = [
  {
    id: "llamacpp",
    use: "The main runner. It runs GGUF models for chat, pictures and memory on the graphics card, the processor or both.",
  },
  {
    id: "ollama",
    use: "The second runner. It takes over when llama.cpp cannot run a model.",
  },
  {
    id: "onnx",
    use: "For ONNX models, which llama.cpp cannot read. Memory models run at once; chat needs this package.",
  },
  {
    id: "transformers",
    use: "For Safetensors models from Hugging Face, which llama.cpp cannot read.",
  },
] as const;

/** FRIDAY starts this one with the model that needs it, so it has no launcher of its own in config/local-runners.json. */
export const TILE_OF_ITS_OWN = "onnx";

const CHAIN_IDS: readonly string[] = RUNNER_CHAIN.map((one) => one.id);

export const runnerUse = (id: string): string =>
  RUNNER_CHAIN.find((one) => one.id === id)?.use ?? "";

/** The chain first in its order, then the other programs as they are listed. */
export function inChainOrder<T extends { id: string }>(rows: readonly T[]): T[] {
  const rank = (id: string) => {
    const at = CHAIN_IDS.indexOf(id);
    return at < 0 ? CHAIN_IDS.length : at;
  };
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => rank(a.row.id) - rank(b.row.id) || a.index - b.index)
    .map((entry) => entry.row);
}

/** The name of a runner in the owner's words. */
export const runnerName = (id: string): string => MODEL_RUNNERS[id]?.name ?? id;

/* ---------------------------------------------------------------- one model */

const plain = (tag: string) =>
  String(tag ?? "")
    .trim()
    .toLowerCase()
    .replace(/^(?:own:)?(?:ollama|llamacpp):/, "")
    .replace(/:latest$/, "");

/** The row of a model by the tag it goes by, whichever runner's prefix that tag carries. */
export function runnerRowOf(
  state: Pick<RunnersState, "llamacpp"> | null | undefined,
  tag: string | null | undefined,
): RunnerModel | null {
  if (!tag) return null;
  const want = plain(tag);
  return state?.llamacpp?.models?.find((row) => plain(row.tag) === want) ?? null;
}

export type RunnerModelState = "loaded" | "loading" | "failed" | "idle";

export function modelStateOf(row: Pick<RunnerModel, "state">): RunnerModelState {
  switch (row.state) {
    case "loaded":
    case "loading":
    case "failed":
      return row.state;
    default:
      return "idle";
  }
}

export type RunnerPlace = "GPU" | "CPU" | "GPU + CPU" | "";

/** Where a loaded model sits. Not known is "", never a guess. */
export function placeOf(placement: string | null | undefined): RunnerPlace {
  switch (placement) {
    case "gpu":
      return "GPU";
    case "cpu":
      return "CPU";
    case "hybrid":
      return "GPU + CPU";
    default:
      return "";
  }
}

const PLACE_WORDS: Record<Exclude<RunnerPlace, "">, string> = {
  GPU: "on the graphics card",
  CPU: "on the processor",
  "GPU + CPU": "split between the graphics card and the processor",
};

const endless = (text: string | null | undefined) => (text ?? "").trim().replace(/[.\s]+$/, "");

/** "Runs on llama.cpp", with the place while it is loaded, or "Runs on Ollama: <why>". */
export function runsOnLine(row: RunnerModel, main = "llamacpp"): string {
  const place = modelStateOf(row) === "loaded" ? placeOf(row.placement) : "";
  const line = `Runs on ${runnerName(row.runner)}${place ? `, ${PLACE_WORDS[place]}` : ""}`;
  if (row.runner === main) return line;
  const why = row.pick === row.runner ? "your choice" : endless(row.reason);
  return why ? `${line}: ${why}` : line;
}

/** The runners that can take this model, the main one first. One entry means there is nothing to choose. */
export function runnerChoices(row: RunnerModel): string[] {
  const fits = row.choices?.length ? row.choices : [row.runner];
  return inChainOrder([...new Set(fits)].map((id) => ({ id }))).map((one) => one.id);
}

/** The main runner tried it and could not, and the owner did not send it elsewhere himself: worth another try. */
export const canRetryMain = (row: RunnerModel): boolean =>
  !row.pick && modelStateOf(row) === "failed";

/* ----------------------------------------------------------- the main runner */

/** The build in the owner's words: which part of the PC it computes on. */
export function buildWords(backend: string | null | undefined): string {
  const id = (backend ?? "").toLowerCase();
  if (!id) return "";
  if (id.startsWith("cuda")) return "NVIDIA build (CUDA)";
  if (id.startsWith("vulkan")) return "Vulkan build";
  if (id.startsWith("cpu")) return "processor build";
  if (id.startsWith("metal")) return "Metal build";
  return `${backend} build`;
}

export type MainRunnerView = {
  label:
    | "Running"
    | "Starting"
    | "Ready"
    | "Not installed"
    | "Needs an update"
    | "Did not start"
    | "Off";
  line: string;
  /** Version and build, or "" when it is not installed. */
  build: string;
  loaded: RunnerModel[];
};

/** Who answers while the main runner cannot: said as it is, also when there is nobody. */
function standInLine(state: RunnersState, until: string): string {
  return state.chain.some((one) => one.id === "ollama" && one.installed)
    ? `${until}, Ollama serves your models.`
    : `${until}, no local model can answer: Ollama is not installed either.`;
}

/** What the tile of the main runner says. */
export function mainRunnerView(state: RunnersState): MainRunnerView {
  const main = state.llamacpp;
  const loaded = main.models.filter(
    (row) => row.runner === state.main && ["loaded", "loading"].includes(modelStateOf(row)),
  );
  const build = main.installed
    ? [main.tag, buildWords(main.backend)].filter(Boolean).join(" · ")
    : "";
  if (!main.installed)
    return {
      label: "Not installed",
      line: `Not on this PC yet. ${standInLine(state, "Until it is installed")}`,
      build,
      loaded,
    };
  if (!state.enabled)
    return {
      label: "Off",
      line: "Switched off: the order starts at Ollama.",
      build,
      loaded,
    };
  if (main.running)
    return {
      label: "Running",
      line: loaded.length
        ? `${loaded.length} ${loaded.length === 1 ? "model" : "models"} in memory.`
        : "No model in memory. One loads when a turn needs it.",
      build,
      loaded,
    };
  if (main.starting) return { label: "Starting", line: "It is ready in a moment.", build, loaded };
  if (main.needsUpdate)
    return {
      label: "Needs an update",
      line: `This build cannot serve several models. ${standInLine(state, "Until it is updated")}`,
      build,
      loaded,
    };
  if (/^everything is stopped/.test(main.reason ?? ""))
    return {
      label: "Off",
      line: "Stop everything is on: nothing starts until you resume.",
      build,
      loaded,
    };
  if (main.reason)
    return {
      label: "Did not start",
      line: `${endless(main.reason)}. ${standInLine(state, "Until it starts")}`,
      build,
      loaded,
    };
  return {
    label: "Ready",
    line: "Stopped. FRIDAY starts it when a turn needs a model.",
    build,
    loaded,
  };
}

const FAULTS: Partial<Record<MainRunnerView["label"], string>> = {
  "Not installed": "is not installed",
  "Needs an update": "needs an update",
  "Did not start": "did not start",
};

/** What the owner has to know when the main runner cannot serve, or null while it can (or he switched it off). */
export function mainRunnerFault(
  state: RunnersState | null,
): { text: string; detail: string } | null {
  if (!state?.enabled) return null;
  const view = mainRunnerView(state);
  const fault = FAULTS[view.label];
  return fault ? { text: `${runnerName(state.main)} ${fault}`, detail: view.line } : null;
}

/**
 * The stopped programs worth a word: FRIDAY starts her main runner when a turn needs it, and while it serves nobody
 * waits for Ollama.
 */
export function stoppedWorthSaying<T extends { id: string }>(
  stopped: readonly T[],
  state: RunnersState | null,
): T[] {
  if (!state) return [...stopped];
  const serves = state.enabled && !mainRunnerFault(state);
  return stopped.filter((one) => one.id !== "llamacpp" && !(serves && one.id === "ollama"));
}

/** The main runner in the shape of the launcher tiles and chips, so they say the same as everything else here. */
export function mainRunnerLive(state: RunnersState): {
  id: string;
  name: string;
  running: boolean;
  canStart: boolean;
  servable: number;
  models: number;
  state: "serving" | "not-loaded" | "runner-stopped" | "runner-not-installed";
  line: string;
} {
  const { installed, running, models } = state.llamacpp;
  const view = mainRunnerView(state);
  return {
    id: "llamacpp",
    name: runnerName("llamacpp"),
    running,
    canStart: installed && !running,
    servable: view.loaded.length,
    models: models.length,
    state: !installed
      ? "runner-not-installed"
      : !running
        ? "runner-stopped"
        : view.loaded.length
          ? "serving"
          : "not-loaded",
    line: view.line,
  };
}

/* -------------------------------------------------------------- stepping in */

/** The quiet line beside an answer another runner gave because the first one could not, or "". */
export function stepInLine(
  last: RunnersState["last"],
  answer: { modelId?: string | null | undefined; startedAt: number },
): string {
  if (!last || last.at < answer.startedAt) return "";
  if (answer.modelId && plain(answer.modelId) !== plain(last.tag)) return "";
  const why = endless(last.reason) || "it could not load this model";
  return `Answered by ${runnerName(last.to)}: ${runnerName(last.from)}, ${why}`;
}

/** One sentence for "which runner is running?": the main runner, what it holds, and who stands behind it. */
export function runnersLine(state: RunnersState): string {
  const view = mainRunnerView(state);
  const held = view.loaded.map((row) => {
    const place = placeOf(row.placement);
    return `${row.tag}${place ? ` (${place})` : ""}`;
  });
  const behind = state.chain
    .filter((one) => one.id !== state.main && one.installed)
    .map((one) => `${runnerName(one.id)}${one.running ? " (running)" : ""}`);
  return [
    `My main runner is ${runnerName(state.main)}${view.build ? ` (${view.build})` : ""}: ${view.label.toLowerCase()}. ${view.line}`,
    held.length ? `In memory: ${held.join(", ")}.` : "",
    behind.length
      ? `Behind it: ${behind.join(", ")}, for what it cannot run.`
      : "No other runner is installed.",
  ]
    .filter(Boolean)
    .join(" ");
}
