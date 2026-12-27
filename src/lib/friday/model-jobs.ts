/**
 * FRIDAY · model jobs registry.
 *
 * The one list of the jobs an owner can give a model (Brain, Coding, Speech to text, Embeddings...). The Models page
 * "Task routing" table, the voice job selects and the catalog's `routingTasks` all read this list, so a new
 * modality (video, music, OCR) is one row here and nothing else.
 *
 * Each job says who reads its assignment (`effect` and `reader`). A job that is saved but read by nothing is marked
 * `effect: "none"` so the page can say "not used yet" instead of pretending. `routerTask` ties a job to the task the
 * main-process router (electron/model-router.cjs ROUTING_TASKS) knows, or the job is `uiOnly`; a test pins every job
 * to one of the two so the lists cannot drift.
 *
 * Pure data and pure helpers: no store, no desktop call. The assignment itself lives in `models-engine.ts`
 * (`routing`), keyed by the job id, so every stored value keeps its key.
 */
import type { ModelCategory } from "./model-catalog";
import type { RoutingTask as RouterTask } from "./model-routing-contract";

/** The job ids. They are the keys of the stored `routing` object, so an id never changes. */
export type ModelJobId =
  | "brain"
  | "coding"
  | "research"
  | "reasoning"
  | "vision"
  | "fast"
  | "speech"
  | "voice"
  | "image"
  | "embedding"
  | "rerank";

export type ModelJobGroup = "chat" | "voice" | "memory-media";

/**
 * Who reads the assignment.
 *  turns   chat and voice turns (the brain prefers it before the router applies both firewalls)
 *  voice   voice mode alone (the speech worker or the speaking voice)
 *  memory  the memory search reorder (the kernel `memory.rerank` call)
 *  pictures  what draws when he asks for a picture (ComfyUI on this PC; without one the router picks a cloud model)
 *  none    saved only: nothing reads it yet, and the page says so
 */
export type ModelJobEffect = "turns" | "voice" | "memory" | "pictures" | "none";

export type ModelJob = {
  /** The stored key. Same value as `key`. */
  id: ModelJobId;
  key: ModelJobId;
  group: ModelJobGroup;
  label: string;
  hint: string;
  accepts: ModelCategory[];
  /** When set, only these ids can do the job; the category alone is not enough. */
  only?: string[];
  effect: ModelJobEffect;
  /** The code that reads the assignment (a file and what it does), or null for a job nothing reads. */
  reader: string | null;
  /** The router task this job maps to, or null when the job never reaches the chat router. */
  routerTask: RouterTask | null;
  /** True when the job never reaches the chat router (voice engine, memory, ComfyUI). */
  uiOnly: boolean;
  /**
   * Reserved for the editable per-job fallback chain (ordered ids). Always null today: the router keeps its own
   * fallback order and the page shows it read-only.
   */
  fallback: readonly string[] | null;
};

/**
 * The speech sizes voice mode can load, by the Models-page id. The speech worker opens these folders
 * (electron/voice-weights.cjs STT_CATALOG says the same); any other Speech to Text row (FRIDAY Listen Gate, FRIDAY Turn,
 * FRIDAY Ear English lite) is a helper or not shipped, and is never offered as "the" speech model.
 */
export const STT_SIZE_MODEL: Record<string, string> = {
  tiny: "faster-whisper-tiny",
  base: "faster-whisper-base",
  small: "faster-whisper-small",
  medium: "faster-whisper-medium",
  "large-v3-turbo": "faster-whisper-large-v3-turbo",
  "large-v3": "faster-whisper",
};

/** The only text-to-speech model FRIDAY's own voice stack loads (the neural voice). */
export const NEURAL_VOICE_MODEL = "supertonic-3";

export const MODEL_JOB_GROUPS: ReadonlyArray<{ id: ModelJobGroup; label: string; hint: string }> = [
  {
    id: "chat",
    label: "Chat jobs",
    hint: "Which model answers each kind of chat or spoken request.",
  },
  { id: "voice", label: "Voice jobs", hint: "The ear that hears you and the voice that speaks." },
  {
    id: "memory-media",
    label: "Memory and media",
    hint: "Search over your memory, and pictures.",
  },
];

const job = (
  spec: Omit<ModelJob, "key" | "fallback" | "uiOnly"> & { fallback?: readonly string[] | null },
): ModelJob => ({
  ...spec,
  key: spec.id,
  uiOnly: spec.routerTask === null,
  fallback: spec.fallback ?? null,
});

export const MODEL_JOBS: readonly ModelJob[] = [
  job({
    id: "brain",
    group: "chat",
    label: "Brain (default)",
    accepts: ["Chat", "Reasoning", "Multimodal"],
    hint: "Primary conversation and orchestration model",
    effect: "turns",
    reader:
      "src/lib/friday/brain/task-routing.ts taskPreference (a preference; the router still applies mode and both firewalls)",
    routerTask: "chat",
  }),
  job({
    id: "coding",
    group: "chat",
    label: "Coding",
    accepts: ["Coding", "Chat"],
    hint: "Code generation, refactors, reviews",
    effect: "turns",
    reader: "src/lib/friday/brain/task-routing.ts taskPreference",
    routerTask: "coding",
  }),
  job({
    id: "research",
    group: "chat",
    label: "Research",
    accepts: ["Chat", "Multimodal", "Reasoning"],
    hint: "Long-context reading and synthesis",
    effect: "turns",
    reader: "src/lib/friday/brain/task-routing.ts taskPreference",
    routerTask: "research",
  }),
  job({
    id: "reasoning",
    group: "chat",
    label: "Reasoning",
    accepts: ["Reasoning", "Chat"],
    hint: "Step-by-step planning and hard problems",
    effect: "turns",
    reader: "src/lib/friday/brain/task-routing.ts taskPreference",
    routerTask: "reasoning",
  }),
  job({
    id: "vision",
    group: "chat",
    label: "Vision",
    accepts: ["Vision", "Multimodal"],
    hint: "Screenshots, documents, image understanding",
    effect: "turns",
    reader: "src/lib/friday/brain/task-routing.ts taskPreference",
    routerTask: "vision",
  }),
  job({
    id: "fast",
    group: "chat",
    label: "Fast / cheap",
    accepts: ["Chat", "Coding"],
    hint: "Classification, routing, short replies",
    effect: "turns",
    reader: "src/lib/friday/brain/task-routing.ts taskPreference (a spoken turn leads with it)",
    routerTask: "fast",
  }),
  job({
    id: "speech",
    group: "voice",
    label: "Speech to text",
    accepts: ["Speech to Text"],
    hint: "Microphone and audio file transcription. Unassigned means Auto: voice mode picks the size.",
    only: Object.values(STT_SIZE_MODEL),
    effect: "voice",
    reader:
      "src/lib/friday/models-engine.ts assign (writes preferences.voice.sttSize, read by the speech worker)",
    routerTask: null,
  }),
  job({
    id: "voice",
    group: "voice",
    label: "Text to speech",
    accepts: ["Text to Speech"],
    hint: "FRIDAY's spoken voice. FRIDAY Voice speaks when installed; otherwise Edge or the system voice does.",
    only: [NEURAL_VOICE_MODEL],
    effect: "voice",
    reader: "the voice stack (src/lib/friday/voice-stack.ts)",
    routerTask: null,
  }),
  job({
    id: "image",
    group: "memory-media",
    label: "Image generation",
    accepts: ["Image"],
    hint: "Who draws when you ask for a picture: ComfyUI on this PC, or a connected cloud provider the router picks.",
    effect: "pictures",
    reader:
      "src/lib/friday/image-command.ts runImageRequest (a ComfyUI checkpoint; Automatic is the router's)",
    routerTask: null,
  }),
  job({
    id: "embedding",
    group: "memory-media",
    label: "Embeddings",
    accepts: ["Embedding"],
    hint: "Re-orders memory search results with this model when it runs on this PC. Memory still indexes on its own.",
    effect: "memory",
    reader:
      "src/lib/friday/brain/vector-index.ts embeddingModelProvider (kernel memory.rerank, loopback only)",
    routerTask: "embeddings",
  }),
  job({
    id: "rerank",
    group: "memory-media",
    label: "Reranking",
    accepts: ["Reranking"],
    hint: "A reranking model on this PC that scores how well each memory hit matches the question.",
    effect: "memory",
    reader:
      "src/lib/friday/brain/vector-index.ts rerankModelProvider (electron/rerank-server.cjs, loopback only; a chat model judges through the kernel's memory.rerank)",
    routerTask: null,
  }),
];

export const MODEL_JOB_BY_ID: ReadonlyMap<ModelJobId, ModelJob> = new Map(
  MODEL_JOBS.map((entry) => [entry.id, entry]),
);

export const modelJob = (id: string): ModelJob | undefined => MODEL_JOB_BY_ID.get(id as ModelJobId);

/** The jobs of one group, in the order the page shows them. */
export const jobsInGroup = (group: ModelJobGroup): ModelJob[] =>
  MODEL_JOBS.filter((entry) => entry.group === group);

/** True when something really reads the assignment (so the page never says "not used yet" for it). */
export const jobIsRead = (entry: Pick<ModelJob, "effect">): boolean => entry.effect !== "none";

/** The pill the page shows beside a job: what reads it. A job nothing reads says "not used yet". */
export function jobEffectLabel(entry: Pick<ModelJob, "effect">): {
  label: string;
  tone: "primary" | "muted";
} {
  switch (entry.effect) {
    case "turns":
      return { label: "chat + voice turns", tone: "primary" };
    case "voice":
      return { label: "voice mode", tone: "primary" };
    case "memory":
      return { label: "memory search", tone: "primary" };
    case "pictures":
      return { label: "pictures", tone: "primary" };
    default:
      return { label: "not used yet", tone: "muted" };
  }
}

/**
 * The jobs to try, best first, for one turn. A spoken turn that looks like plain chat leads with the Fast job (a quick
 * reply matters more than depth), then Brain; every other turn leads with its own job, then Brain. Mirrors
 * `taskPreference` in src/lib/friday/brain/task-routing.ts, pinned equal by core/__tests__/model-jobs.test.ts.
 */
export function leadJobsFor(surface: "chat" | "voice", task: ModelJobId): ModelJobId[] {
  return surface === "voice" && task === "brain" ? ["fast", "brain"] : [task, "brain"];
}
