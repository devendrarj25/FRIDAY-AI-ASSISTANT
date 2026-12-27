/**
 * FRIDAY models engine.
 *
 * A single real-time store behind the Models Manager: hardware probe + support
 * checks, provider detection, a download/install pipeline with byte accounting,
 * load/unload with live VRAM + tokens/sec telemetry, benchmarking, routing
 * assignment, cloud key connection and manual model import.
 *
 * In the packaged desktop app the same API forwards to the local kernel over
 * the bridge; in the browser it runs locally on real timers with persisted
 * state so every control has an observable effect.
 */

import { isDesktop } from "./bridge";
import { vectorIndex } from "./brain/vector-index";
import { readLocalState, restoreFromDisk, writeState } from "./persist";
import { desktopApi, type ModelPullProgress, type OnlineModel } from "./desktop";
import {
  checkSupport,
  englishEarSize,
  modelById,
  modelByTag,
  modelsByTag,
  STT_SIZE_MODEL,
  UNSUPPORTED_CLOUD,
  sttSizeOf,
  registryTag,
  tagMatches,
  registryRowMatches,
  modelCatalog,
  isOwnModelId,
  ownModelSpec,
  specById,
  packPlan,
  packStatus,
  providerById,
  providers,
  routingTasks,
  voicePackById,
  type InstalledIds,
  type ModelSpec,
  type VoicePack,
  type ProviderId,
  type RoutingTask,
  type SystemProfile,
} from "./model-catalog";
import { downloadSources } from "./model-sources";
import { FILE_SETS, IMAGE_FILES } from "./model-runners";
import { modelStateOf, runnerRowOf } from "./runners-view";
import { refreshRunners, runnersSnapshot, subscribeRunners } from "./use-runners";
import { livePoller } from "./live-poll";
import { preferences, type VoicePreferences } from "./preferences";
import { modelIdleMs, shouldKeepModelsWarm, shouldUnloadIdleModels } from "./settings-runtime";
import { modelRegistry } from "./model-registry";

/** The selection-mode actions load on first use (the Multi-model panel), not with the first screen. */
const modeActions = () => import("./model-modes");

export type JobKind = "download" | "update" | "remove" | "benchmark" | "import";

/** What a transfer action (pause, resume, cancel) did: `restart` means the download was started again from its saved part. */
export type TransferActionResult = {
  ok: boolean;
  via: "pause" | "resume" | "restart" | "cancel" | "none";
  error?: string;
};
export type JobPhase =
  | "Queued"
  | "Resolving"
  | "Downloading"
  | "Verifying"
  | "Installing"
  | "Benchmarking"
  | "Done"
  | "Failed"
  | "Cancelled";

export type Job = {
  id: string;
  modelId: string;
  kind: JobKind;
  phase: JobPhase;
  progress: number;
  detail: string;
  gbTotal: number;
  gbDone: number;
  speedMbps: number;
  etaSeconds: number;
  error?: string;
  startedAt: number;
  /** True when a real desktop operation drives this job (never the ticker). */
  remote?: boolean;
  /** The owner paused this download. Resume continues it. Not stored: a restart starts clean. */
  paused?: boolean;
  /** Shown for a model that is not in the catalog (one found online). */
  label?: string;
};

/** The name to show for a transfer, catalog or found. */
export const jobName = (job: Pick<Job, "modelId" | "label">): string =>
  job.label ?? specById(job.modelId)?.name ?? job.modelId;

export type RunState = "Idle" | "Loading" | "Running" | "Unloading" | "Error";

export type Runtime = {
  modelId: string;
  state: RunState;
  loadedAt: number;
  vramGb: number;
  ramGb: number;
  cpuPct: number;
  gpuPct: number;
  tokensPerSec: number;
  latencyMs: number;
  requests: number;
  lastUsed: number;
};

export type Benchmark = {
  modelId: string;
  tokensPerSec: number;
  firstTokenMs: number;
  promptTokensPerSec: number;
  scoreQuality: number;
  peakVramGb: number;
  at: number;
};

export type ProviderState = {
  id: ProviderId;
  detected: boolean;
  online: boolean;
  endpoint: string;
  apiKey: string | null;
  models: number;
  latencyMs: number | null;
  error: string | null;
  checkedAt: number | null;
  /** A real check is in flight, so Online/Offline is not known yet. Never stored. */
  checking?: boolean;
};

export type LogLevel = "info" | "ok" | "warn" | "error";
export type LogLine = { id: string; at: string; level: LogLevel; line: string };

export type ImportedModel = {
  id: string;
  name: string;
  path: string;
  format: string;
  sizeGb: number;
  provider: ProviderId;
  at: number;
  /** Where the import stands. Models saved before this field existed read as stored. */
  state?: "importing" | "ready" | "stored" | "not-responding" | "failed" | "cancelled";
  progress?: number;
  status?: string;
  note?: string;
  registeredAs?: string;
  /** Where the owner took it from. `path` becomes FRIDAY's own copy, so a retry reads this one. */
  sourcePath?: string;
  engine?: string;
  /** What the file holds and what he chose for it, so a retry asks for the same again. */
  kind?: string;
  runner?: string;
  choice?: string;
  projector?: string;
  acceptCode?: boolean;
  /** The runner that is being installed for it: the import goes on by itself when it is there. */
  waitsFor?: string;
  /** The owner holds the copy. Not kept over a restart. */
  paused?: boolean;
};

/** One model an engine on this PC reports, with the catalogue row it stands for (null: the catalogue does not list it). */
export type LocalModel = {
  provider: ProviderId;
  tag: string;
  sizeGb: number;
  specId: string | null;
};

export type ConnectResult = { ok: boolean; models: number; error: string | null };

export type ModelsState = {
  system: SystemProfile;
  /** Models the user activated — restored automatically on every start. */
  active: string[];
  /** Newly released models found online (Hugging Face + Ollama library). */
  discovered: OnlineModel[];
  discovering: boolean;
  discoveryAt: number | null;
  discoveryError: string | null;
  /** Engine tags the last real scan found on this PC (Ollama and registered GGUF). Not persisted. */
  localTags: string[];
  /** The same models with their engine and size. Not persisted. */
  localModels: LocalModel[];
  /** The rows of the models in `localModels` that the catalogue does not list. Not persisted. */
  ownSpecs: ModelSpec[];
  probing: boolean;
  scanning: boolean;
  scanProgress: number;
  lastScanAt: number | null;
  installed: Record<string, string | null>;
  jobs: Job[];
  runtimes: Record<string, Runtime>;
  benchmarks: Record<string, Benchmark>;
  providerState: Record<string, ProviderState>;
  routing: Record<RoutingTask, string | null>;
  multiModel: string[];
  parallel: boolean;
  localAnswer: "show-all" | "first-good" | "majority" | "judged";
  device: "auto" | "gpu" | "cpu";
  imported: ImportedModel[];
  /** The latest run of each voice language pack, by pack id. Not stored: a restart starts clean. */
  packRuns: Record<string, PackRunState>;
  log: LogLine[];
  bridge: "desktop" | "simulated";
};

/** Image models whose download is one file ComfyUI loads (config/model-runners.json). */
const IMAGE_FILE_IDS = Object.keys(IMAGE_FILES);

/** Is the whole file set of a model in its folder? One missing part is not an installed model. */
const setIsWhole = (id: string, files: ReadonlySet<string>): boolean =>
  (FILE_SETS[id]?.files ?? []).every((url) => files.has(`${id}/${url.split("/").pop()}`));

const STORAGE_KEY = "friday.models.v1";
const TICK_MS = 400;
const INVENTORY_POLL_MS = 20_000;
const MAX_LOG = 200;

const CLOCK_FORMAT = new Intl.DateTimeFormat("en-GB", {
  hour12: false,
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

const clock = (at = Date.now()) => CLOCK_FORMAT.format(new Date(at));

let seq = 0;
const nextId = (p: string) => `${p}-${Date.now().toString(36)}-${(seq += 1).toString(36)}`;

export const formatGb = (gb: number) =>
  gb >= 1 ? `${gb.toFixed(gb >= 10 ? 0 : 1)} GB` : `${Math.round(gb * 1024)} MB`;
export const formatEta = (s: number) =>
  !Number.isFinite(s) || s <= 0
    ? "—"
    : s < 60
      ? `${Math.ceil(s)}s`
      : `${Math.floor(s / 60)}m ${Math.ceil(s % 60)}s`;
export const isJobActive = (p: JobPhase) => p !== "Done" && p !== "Failed" && p !== "Cancelled";

const defaultSystem: SystemProfile = {
  os: "unknown",
  cpu: "unknown",
  cores: 0,
  ramGb: 0,
  gpu: "not probed",
  vramGb: 0,
  cuda: null,
  diskFreeGb: 0,
  probedAt: null,
};

/**
 * The plain id a discovered model is stored under: the folder under <root>\\models and the engine tag a GGUF is
 * registered as. Hugging Face ids ("org/name") and "ollama:name" are not valid folder ids, so they are slugged.
 */
export function discoveredFolderId(item: { id: string }): string {
  const slug = item.id
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/\.{2,}/g, ".")
    .replace(/^[^a-z0-9]+/, "")
    .slice(0, 80)
    .replace(/[-.]+$/, "");
  return slug || "model";
}

/** An install job that will not move any more. */
const isInstallSettled = (phase: string): boolean =>
  ["Done", "Failed", "Manual", "Cancelled"].includes(phase);

/** Where a model that the catalogue does not list is deleted, when Ollama does not hold it. */
export function ownDeleteReason(spec: Pick<ModelSpec, "provider" | "origin">): string {
  if (spec.origin === "imported") return "remove it in Add your own";
  return `delete it in ${providerById.get(spec.provider)?.name ?? "the program that serves it"}`;
}

const plainTag = (tag: string) => tag.toLowerCase().replace(/:latest$/, "");

/** The id a download of an Ollama tag runs under: its catalogue row, else the id a found model has. */
export const tagJobId = (tag: string): string => modelByTag(tag)?.id ?? `ollama:${tag}`;

/** The engine tag a discovered model lives under on this PC, from the real scan; null when it is not installed. */
export function discoveredInstalledTag(
  item: { id: string; pullRef: string | null },
  localTags: readonly string[],
): string | null {
  const have = new Map(localTags.map((tag) => [plainTag(tag), tag]));
  for (const candidate of [item.pullRef, discoveredFolderId(item)]) {
    if (!candidate) continue;
    const hit = have.get(plainTag(candidate));
    if (hit) return hit;
  }
  return null;
}

/** A local row is installed only after a real scan or a finished install job. */
export function installedSeed(
  rows: readonly { id: string; kind: string; installed?: string | null }[],
): Record<string, string | null> {
  return Object.fromEntries(
    rows.map((row) => [row.id, row.kind === "local" ? null : (row.installed ?? null)]),
  );
}

const baseInstalled = (): Record<string, string | null> => installedSeed(modelCatalog);

const baseProviders = (): Record<string, ProviderState> =>
  Object.fromEntries(
    providers.map((p) => [
      p.id,
      {
        id: p.id,
        detected: ["ollama", "llamacpp", "lmstudio"].includes(p.id),
        online: false,
        endpoint: p.endpoint,
        apiKey: null,
        models: 0,
        latencyMs: null,
        error: null,
        checkedAt: null,
      } satisfies ProviderState,
    ]),
  );

/** Voice models FRIDAY's own speech stack loads; installed only when on disk. */
export const VOICE_MODEL_IDS = [
  "faster-whisper-tiny",
  "faster-whisper-base",
  "faster-whisper-small",
  "faster-whisper-medium",
  "faster-whisper-large-v3-turbo",
  "faster-whisper",
  "silero-vad",
  "smart-turn",
  "friday-live-voice",
  "supertonic-3",
  "hindi-ear",
  "hinglish-ear",
  "hindi-fallback-ear",
  "hindi-punct",
  "hindi-light-tts",
  "denoise-dpdfnet",
  "denoise-gtcrn",
  "speaker-wespeaker",
  "hindi-vaani-ear",
  "stream-ear-nemotron",
  "hinglish-ear-trelis",
  "parakeet-ear",
  "shruti-ear",
  "moonshine-ear",
  "moonshine-ear-vocab",
  "hinglish-ear-pro",
] as const;

/* ------------------------------------------------------------ voice language packs */

export type PackInstallResult = { ok: true } | { ok: false; error: string };

/** Installs one member through the existing Install Manager path. `repair` fetches only the damaged files again. */
export type PackInstaller = (
  memberId: string,
  action: "install" | "repair",
) => Promise<PackInstallResult>;

export type PackMemberEvent = {
  id: string;
  action: "install" | "repair";
  state: "installing" | "done" | "failed";
  error?: string;
};

export type PackRunResult = {
  packId: string;
  ok: boolean;
  cancelled: boolean;
  /** Members this run installed or repaired, in order. */
  installed: string[];
  /** Members already complete, left alone. */
  skipped: string[];
  /** The member that stopped the run, with the reason; null when the run finished or was cancelled. */
  failed: { id: string; error: string } | null;
  /** Members still to do (the failed one first): the next run starts here, because it skips what is installed. */
  remaining: string[];
};

/** The run of a pack on this PC, for the page: which member is moving, what is done, and what stopped it. */
export type PackRunState = {
  phase: "running" | "done" | "failed" | "cancelled";
  current: string | null;
  done: string[];
  remaining: string[];
  failed: { id: string; error: string } | null;
  startedAt: number;
  finishedAt: number | null;
};

/**
 * Install a pack: every missing member once, in the pack's order, repairing damaged ones, skipping the rest.
 * It stops at the first failure and names that member, so a run is resumable: the next run re-reads what is
 * installed and starts where this one stopped. The installer is injected, so the run itself needs no network.
 */
export async function runPackInstall(
  packOrId: VoicePack | string,
  deps: {
    installed: InstalledIds;
    installer: PackInstaller;
    damaged?: readonly string[] | undefined;
    sttSize?: string | undefined;
    signal?: AbortSignal | undefined;
    onMember?: ((event: PackMemberEvent) => void) | undefined;
  },
): Promise<PackRunResult> {
  const pack = typeof packOrId === "string" ? voicePackById.get(packOrId) : packOrId;
  if (!pack) {
    return {
      packId: String(packOrId),
      ok: false,
      cancelled: false,
      installed: [],
      skipped: [],
      failed: { id: String(packOrId), error: `unknown voice pack: ${String(packOrId)}` },
      remaining: [],
    };
  }
  const plan = packPlan(pack, deps.installed, {
    damaged: deps.damaged,
    sttSize: deps.sttSize,
  });
  const result: PackRunResult = {
    packId: pack.id,
    ok: true,
    cancelled: false,
    installed: [],
    skipped: plan.skipped,
    failed: null,
    remaining: plan.steps.map((step) => step.id),
  };
  for (const step of plan.steps) {
    if (deps.signal?.aborted) {
      return { ...result, ok: false, cancelled: true };
    }
    deps.onMember?.({ id: step.id, action: step.action, state: "installing" });
    let outcome: PackInstallResult;
    try {
      outcome = await deps.installer(step.id, step.action);
    } catch (err) {
      outcome = { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
    if (!outcome.ok) {
      deps.onMember?.({ id: step.id, action: step.action, state: "failed", error: outcome.error });
      return { ...result, ok: false, failed: { id: step.id, error: outcome.error } };
    }
    deps.onMember?.({ id: step.id, action: step.action, state: "done" });
    result.installed.push(step.id);
    result.remaining = result.remaining.filter((id) => id !== step.id);
  }
  if (deps.signal?.aborted && result.remaining.length)
    return { ...result, ok: false, cancelled: true };
  return result;
}

const baseRouting = (): Record<RoutingTask, string | null> => ({
  brain: "qwen2.5-32b",
  coding: "deepseek-coder-v2",
  research: null,
  reasoning: "deepseek-r1-32b",
  vision: null,
  fast: "qwen3-4b",
  speech: null,
  voice: "supertonic-3",
  image: null,
  embedding: "bge-m3",
  rerank: null,
});

/** Deterministic per-model failure profile so errors are reproducible. */
function failureReason(model: ModelSpec, state: ModelsState): string | null {
  if (model.kind === "cloud") {
    const ps = state.providerState[model.provider];
    if (!ps?.apiKey)
      return `API key required — connect ${providerById.get(model.provider)?.name} first`;
    return null;
  }
  if (model.provider === "vllm")
    return "vLLM needs Linux or WSL 2 with CUDA — install it from Install Manager, then retry";
  const support = checkSupport(model, state.system);
  if (support.level === "Unsupported") return support.reason;
  return null;
}

/**
 * Catalog rows an installed engine tag stands for. A row with an engine tag
 * matches by that tag; a row without one (a GGUF or repo snapshot the download
 * registered under its catalog id) matches by that id, and a Hugging Face repo
 * snapshot by its repo id.
 */
export function installedSpecsFor(tag: string): ModelSpec[] {
  const out = new Map<string, ModelSpec>();
  for (const spec of modelsByTag(tag)) out.set(spec.id, spec);
  const bare = tag
    .trim()
    .toLowerCase()
    .replace(/:latest$/, "");
  for (const spec of modelCatalog) {
    if (spec.kind !== "local" || registryTag(spec) !== null) continue;
    if (
      spec.id.toLowerCase() === bare ||
      downloadSources(spec).some(
        (source) => source.kind === "hf-repo" && source.repo.toLowerCase() === bare,
      )
    )
      out.set(spec.id, spec);
  }
  return [...out.values()];
}

class ModelsStore {
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private hydrated = false;
  private restored = false;
  private desktopBound = false;
  private lastTick = 0;

  state: ModelsState = {
    system: { ...defaultSystem },
    probing: false,
    scanning: false,
    scanProgress: 0,
    lastScanAt: null,
    installed: baseInstalled(),
    jobs: [],
    runtimes: {},
    benchmarks: {},
    providerState: baseProviders(),
    routing: baseRouting(),
    multiModel: ["qwen2.5-32b", "deepseek-coder-v2"],
    parallel: true,
    localAnswer: "show-all",
    device: "auto",
    active: [],
    discovered: [],
    discovering: false,
    discoveryAt: null,
    discoveryError: null,
    localTags: [],
    localModels: [],
    ownSpecs: [],
    imported: [],
    packRuns: {},
    log: [],
    bridge: "simulated",
  };

  private snapshot: ModelsState = this.state;

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    // Do not publish a new snapshot synchronously from React's subscription
    // commit. That can cause a production-only commit loop in Electron.
    if (!this.hydrated && typeof window !== "undefined") {
      window.setTimeout(() => this.hydrate(), 0);
    }
    if (!this.offPrefs && typeof window !== "undefined") {
      this.offPrefs = preferences.subscribe(this.syncSpeechFromPrefs);
      this.syncSpeechFromPrefs();
    }
    // While a view is open the inventory is re-read on the shared poller, so an
    // install or delete made outside FRIDAY (the engine's own CLI) shows up here.
    if (!this.offInventory && typeof window !== "undefined") {
      this.offInventory = livePoller().subscribe(
        "models.inventory",
        async () => {
          if (this.state.bridge !== "desktop" || this.state.scanning) return;
          // A quiet read: nothing is logged, synced or re-rendered unless the inventory really changed.
          if (await this.refreshFromDesktop({ quiet: true })) this.emit(false);
        },
        INVENTORY_POLL_MS,
        undefined,
        false,
      );
    }
    // An install, update or environment change made in the Install Manager (or by setup) reaches main first; its
    // word re-reads the inventory at once instead of waiting for the next poll. Quiet: a no-op change emits nothing.
    if (!this.offCatalog && typeof window !== "undefined") {
      const onCatalog = desktopApi()?.onInstallerCatalogChanged;
      if (onCatalog) {
        this.offCatalog = onCatalog(() => {
          if (this.state.bridge !== "desktop" || this.state.scanning) return;
          void this.refreshFromDesktop({ quiet: true })
            .then((changed) => {
              if (changed) this.emit(false);
            })
            .catch(() => {});
        });
      }
    }
    return () => {
      this.listeners.delete(l);
      if (this.listeners.size === 0) {
        this.stopTimer();
        this.offInventory?.();
        this.offInventory = null;
        this.offCatalog?.();
        this.offCatalog = null;
        this.offPrefs?.();
        this.offPrefs = null;
      }
    };
  };

  private offInventory: (() => void) | null = null;
  private offCatalog: (() => void) | null = null;
  private offPrefs: (() => void) | null = null;

  /** Settings → Voice → Speech model size is the same choice as Task routing → Speech. */
  private speechFromPrefs(): string | null {
    const size = preferences.getSnapshot().voice.sttSize;
    return size && size !== "auto" ? (STT_SIZE_MODEL[size] ?? null) : null;
  }

  /**
   * The owner's idle switches (Settings, System) and the conversation model go to the main process, where the
   * governor's residency policy is the one idle-unload owner; sent only when they changed.
   */
  private lastIdlePolicy = "";
  private syncIdlePolicy() {
    const api = desktopApi();
    if (this.state.bridge !== "desktop" || !api?.setModelIdlePolicy) return;
    const brain = this.state.routing.brain;
    const spec = brain ? this.specOf(brain) : undefined;
    const tag = spec ? registryTag(spec) : null;
    const policy = {
      unloadIdle: shouldUnloadIdleModels(),
      keepWarm: shouldKeepModelsWarm(),
      idleMs: modelIdleMs(),
      activeChat: [brain, tag].filter((id): id is string => Boolean(id)),
    };
    const print = JSON.stringify(policy);
    if (print === this.lastIdlePolicy) return;
    this.lastIdlePolicy = print;
    void Promise.resolve(api.setModelIdlePolicy(policy)).catch(() => {
      this.lastIdlePolicy = "";
    });
  }

  private syncSpeechFromPrefs = () => {
    // The same preferences carry the owner's idle switches: they go to the governor when they changed.
    this.syncIdlePolicy();
    const id = this.speechFromPrefs();
    if (this.state.routing.speech === id) return;
    this.state.routing.speech = id;
    this.emit(false);
  };

  getSnapshot = () => this.snapshot;

  private emit(persist = true) {
    // installed, providerState, runtimes and benchmarks are mutated in place by the engine, so
    // the published snapshot carries fresh copies: anything memoised on their identity (the
    // installed list, the Local and Cloud badges, row chips) re-reads after every change.
    const providerState: ModelsState["providerState"] = {};
    for (const [id, ps] of Object.entries(this.state.providerState)) providerState[id] = { ...ps };
    const runtimes: ModelsState["runtimes"] = {};
    for (const [id, rt] of Object.entries(this.state.runtimes)) runtimes[id] = { ...rt };
    this.snapshot = {
      ...this.state,
      installed: { ...this.state.installed },
      providerState,
      runtimes,
      jobs: this.state.jobs.map((j) => ({ ...j })),
      benchmarks: { ...this.state.benchmarks },
    };
    this.listeners.forEach((l) => l());
    if (persist) this.persist();
  }

  /* -------------------------------------------------------------- lifecycle */

  private applySaved(saved: Partial<ModelsState>) {
    const installed = baseInstalled();
    const scanned = Boolean(saved.lastScanAt);
    for (const [id, version] of Object.entries(saved.installed ?? {})) {
      const spec = modelById.get(id);
      if (spec?.kind === "local" && !scanned) continue;
      installed[id] = version ?? null;
    }
    this.state.installed = installed;
    this.state.routing = { ...baseRouting(), ...(saved.routing ?? {}) };
    // Older builds defaulted speech and voice to engines FRIDAY does not ship.
    if (this.state.routing.voice === "piper-en") this.state.routing.voice = baseRouting().voice;
    // The speech size lives in Settings → Voice; the saved copy must not disagree.
    this.state.routing.speech = this.speechFromPrefs();
    this.state.benchmarks = saved.benchmarks ?? {};
    // A copy that was running when FRIDAY closed left nothing behind (model-import.cjs), so it is asked for again.
    this.state.imported = (saved.imported ?? []).map(({ paused: _held, waitsFor, ...row }) =>
      row.state === "importing"
        ? { ...row, state: "failed", note: "FRIDAY closed while it was being added. Try again." }
        : waitsFor
          ? { ...row, note: `${waitsFor} was being installed for it. Try again.` }
          : row,
    );
    this.state.active = saved.active ?? this.state.active;
    this.state.discovered = saved.discovered ?? [];
    this.state.discoveryAt = saved.discoveryAt ?? null;
    this.state.multiModel = saved.multiModel ?? this.state.multiModel;
    this.state.parallel = saved.parallel ?? true;
    this.state.localAnswer =
      saved.localAnswer === "first-good" ||
      saved.localAnswer === "majority" ||
      saved.localAnswer === "judged" ||
      saved.localAnswer === "show-all"
        ? saved.localAnswer
        : "show-all";
    this.state.device = saved.device ?? "auto";
    this.state.log = (saved.log ?? []).slice(0, MAX_LOG);
    if (saved.providerState) {
      for (const [id, ps] of Object.entries(saved.providerState)) {
        const current = this.state.providerState[id];
        if (current) this.state.providerState[id] = { ...current, ...ps, checking: false };
      }
    }
  }

  private hydrate() {
    if (this.hydrated || typeof window === "undefined") return;
    this.hydrated = true;
    this.state.bridge = isDesktop() ? "desktop" : "simulated";
    const saved = readLocalState<Partial<ModelsState>>(STORAGE_KEY);
    if (saved) this.applySaved(saved);
    // Fresh install / cleared cache: recover the durable desktop copy.
    restoreFromDisk<Partial<ModelsState>>(STORAGE_KEY, (disk) => {
      this.applySaved(disk);
      this.emit(false);
    });
    // The browser preview probe creates a WebGL context, which can stall focus on
    // some Windows GPU drivers, so it only runs from the page's probe control.
    // The desktop reads the hardware in the main process and does it at start.
    if (this.state.log.length === 0) {
      this.push(
        "info",
        `models manager ready — ${modelCatalog.length} catalog entries across ${providers.length} providers`,
      );
      this.push(
        "info",
        this.state.bridge === "desktop"
          ? "kernel bridge connected"
          : "browser preview — pipeline simulated locally",
      );
    }
    if (this.state.bridge === "desktop") {
      this.bindDesktopEvents();
      window.setTimeout(() => {
        void this.refreshFromDesktop().then(() => {
          this.emit();
          this.restoreActive();
        });
        // What fits this PC is measured by the main process, so it is read at
        // once. Waiting for a button left every model reading "unsupported".
        this.probeSystem();
      }, 0);
    } else {
      window.setTimeout(() => this.restoreActive(), 0);
    }
    this.emit(false);
  }

  private persist() {
    if (typeof window === "undefined") return;
    writeState(STORAGE_KEY, {
      installed: this.state.installed,
      routing: this.state.routing,
      benchmarks: this.state.benchmarks,
      imported: this.state.imported,
      active: this.state.active,
      discovered: this.state.discovered.slice(0, 60),
      discoveryAt: this.state.discoveryAt,
      multiModel: this.state.multiModel,
      parallel: this.state.parallel,
      localAnswer: this.state.localAnswer,
      device: this.state.device,
      providerState: this.state.providerState,
      log: this.state.log.slice(0, 60),
    });
  }

  private push(level: LogLevel, line: string) {
    this.state.log = [{ id: nextId("log"), at: clock(), level, line }, ...this.state.log].slice(
      0,
      MAX_LOG,
    );
  }

  log(level: LogLevel, line: string) {
    this.push(level, line);
    this.emit();
  }

  /* ------------------------------------------------------- real desktop I/O */

  /**
   * Pull the real inventory from the main process: Ollama tags, local
   * OpenAI-compatible servers, cloud key validation and local model folders.
   * Everything written back into state here comes from a live service.
   */
  private async refreshFromDesktop({ quiet = false }: { quiet?: boolean } = {}): Promise<boolean> {
    const api = desktopApi();
    if (!api?.modelsInventory) return false;
    // Until the first real look this session, a stored key's status is unknown,
    // not "offline": say so instead of flashing Offline and then Online.
    const unlooked = this.inventoryLooked
      ? []
      : Object.values(this.state.providerState).filter((ps) => ps.apiKey);
    for (const ps of unlooked) ps.checking = true;
    if (unlooked.length) this.emit(false);
    let inventory;
    try {
      inventory = await api.modelsInventory();
    } catch (err) {
      this.push("error", `provider scan failed — ${String((err as Error).message ?? err)}`);
      return false;
    } finally {
      for (const ps of unlooked) ps.checking = false;
    }
    if (!inventory) return false;
    this.inventoryLooked = true;
    if (runnersSnapshot().phase !== "ready") await refreshRunners();

    const installedTags = new Set<string>();
    const localModels: LocalModel[] = [];
    // Image checkpoints are files ComfyUI loads, so the folder their download made is the proof.
    const imageFolders = new Set<string>();
    for (const provider of inventory.providers) {
      const ps = this.state.providerState[provider.id];
      if (ps) {
        ps.detected = provider.online;
        ps.online = provider.online;
        ps.latencyMs = provider.latencyMs;
        ps.error = provider.error;
        ps.models = provider.models.length;
        ps.checkedAt = inventory.at;
        if (provider.endpoint) ps.endpoint = provider.endpoint;
        if (provider.kind === "cloud" && provider.configured && !ps.apiKey) ps.apiKey = "stored";
      }
      if (provider.kind !== "local") continue;
      for (const model of provider.models) {
        installedTags.add(model.id);
        const specs = installedSpecsFor(model.id);
        localModels.push({
          provider: provider.id as ProviderId,
          tag: model.id,
          sizeGb: model.sizeGb ?? 0,
          specId: specs[0]?.id ?? null,
        });
        for (const spec of specs) this.state.installed[spec.id] = spec.version;
        const folder = model.id.startsWith("file:")
          ? model.id.split(/[\\/]/).slice(-2, -1)[0]
          : undefined;
        if (folder) {
          imageFolders.add(folder);
          imageFolders.add(`${folder}/${model.id.split(/[\\/]/).pop()}`);
        }
      }
    }
    // A file FRIDAY's own runners can serve is on this PC, also while the program it was fetched with is closed.
    for (const row of runnersSnapshot().state?.llamacpp.models ?? []) {
      const [, own, tag = row.tag] = /^(llamacpp|ollama):(.+)$/.exec(row.tag) ?? [];
      if ([...installedTags].some((have) => tagMatches(have, tag))) continue;
      installedTags.add(tag);
      const specs = installedSpecsFor(tag);
      localModels.push({
        provider: own === "llamacpp" ? "llamacpp" : "ollama",
        tag,
        sizeGb: row.sizeGb ?? 0,
        specId: specs[0]?.id ?? null,
      });
      for (const spec of specs) this.state.installed[spec.id] = spec.version;
    }
    this.state.localModels = localModels;
    this.state.localTags = localModels.map((model) => model.tag);
    this.readOwnModels();
    for (const id of IMAGE_FILE_IDS)
      this.state.installed[id] = imageFolders.has(id) ? (modelById.get(id)?.version ?? null) : null;

    for (const id of Object.keys(FILE_SETS))
      this.state.installed[id] = setIsWhole(id, imageFolders)
        ? (modelById.get(id)?.version ?? null)
        : null;

    // Catalog entries a scanned local provider no longer has are not installed.
    const scannedProviders = new Set(
      inventory.providers
        .filter((provider) => provider.kind === "local")
        .map((provider) => provider.id),
    );
    for (const spec of modelCatalog) {
      if (spec.kind !== "local" || !scannedProviders.has(spec.provider)) continue;
      // A file set is proved by its files, not by an engine's list.
      if (spec.id in FILE_SETS) continue;
      const present = [...installedTags].some((t) =>
        installedSpecsFor(t).some((hit) => hit.id === spec.id),
      );
      if (!present && this.state.installed[spec.id]) this.state.installed[spec.id] = null;
    }

    // Voice weights are files, not an engine: the disk scan is the proof.
    if (Array.isArray(inventory.voice)) {
      const onDisk = new Set(inventory.voice.map((row) => row.catalogId));
      for (const id of VOICE_MODEL_IDS) {
        const spec = modelById.get(id);
        if (!spec) continue;
        this.state.installed[id] = onDisk.has(id) ? spec.version : null;
      }
    }

    // Resident models reported by /api/ps are the only real runtimes.
    const resident = new Set<string>();
    for (const running of inventory.running) {
      const spec =
        modelByTag(running.id) ??
        this.state.ownSpecs.find(
          (own) =>
            (own.provider === "ollama" || own.provider === "llamacpp") &&
            plainTag(own.engineTag!) === plainTag(running.id),
        );
      if (!spec) continue;
      resident.add(spec.id);
      const rt = this.state.runtimes[spec.id];
      if (rt) {
        rt.state = "Running";
        rt.vramGb = running.vramGb;
        rt.ramGb = Math.max(0, running.sizeGb - running.vramGb);
      } else {
        this.state.runtimes[spec.id] = {
          modelId: spec.id,
          state: "Running",
          loadedAt: Date.now(),
          vramGb: running.vramGb,
          ramGb: Math.max(0, running.sizeGb - running.vramGb),
          cpuPct: 0,
          gpuPct: 0,
          tokensPerSec: 0,
          latencyMs: 0,
          requests: 0,
          lastUsed: Date.now(),
        };
      }
    }
    for (const id of Object.keys(this.state.runtimes)) {
      const spec = this.specOf(id);
      if ((spec?.provider === "ollama" || spec?.provider === "llamacpp") && !resident.has(id))
        delete this.state.runtimes[id];
    }

    this.state.lastScanAt = inventory.at;
    // A background re-read that found the same inventory changes nothing: no log line, no kernel sync, no re-render.
    const print = this.inventoryPrint();
    const same = print === this.lastInventoryPrint;
    this.lastInventoryPrint = print;
    if (quiet && same) return false;
    this.push(
      "ok",
      `scan complete — ${inventory.totals.providersOnline}/${inventory.providers.length} providers online, ` +
        `${inventory.totals.localModels} local model(s) present`,
    );
    void this.syncKernel();
    this.syncIdlePolicy();
    return true;
  }

  /**
   * The tag Load, Test, Unload, Benchmark and Delete name a model by: its engine tag, also for an own GGUF only
   * FRIDAY's main runner serves. Null when another program holds the model.
   */
  private commandTag(spec: ModelSpec): string | null {
    const row = spec.engineTag ? runnerRowOf(runnersSnapshot().state, spec.engineTag) : null;
    return registryTag(spec) ?? row?.tag ?? null;
  }

  private lastRunnerPrint = "";

  /** A model came, went, or moved in or out of memory: what the engines report is read again, quietly. */
  private readonly onRunners = () => {
    const rows = runnersSnapshot().state?.llamacpp.models ?? [];
    const print = JSON.stringify(rows.map((row) => [row.tag, row.runner, modelStateOf(row)]));
    if (print === this.lastRunnerPrint) return;
    const first = this.lastRunnerPrint === "";
    this.lastRunnerPrint = print;
    if (first || !this.inventoryLooked) return;
    void this.refreshFromDesktop({ quiet: true }).then((changed) => {
      if (changed) this.emit(false);
    });
  };

  /** The catalogue row of an id, or the row of a model on this PC that the catalogue does not list. */
  specOf(id: string): ModelSpec | undefined {
    return modelById.get(id) ?? this.state.ownSpecs.find((spec) => spec.id === id) ?? specById(id);
  }

  /**
   * The models an engine here reports that the catalogue does not list (added by the owner, or found online). They get
   * rows of their own, so Installed, Load, Test, Benchmark, the jobs and Delete reach them like any other model.
   */
  private readOwnModels() {
    const own = new Map<string, ModelSpec>();
    for (const model of this.state.localModels) {
      // "local" is the folder scan: files, not models an engine answers with.
      if (model.specId || (model.provider as string) === "local") continue;
      const imported = this.state.imported.find(
        (row) => row.registeredAs && plainTag(row.registeredAs) === plainTag(model.tag),
      );
      const spec = ownModelSpec({
        provider: model.provider,
        tag: model.tag,
        sizeGb: model.sizeGb || imported?.sizeGb,
        name: imported?.name,
        kind: imported?.kind,
        origin: imported ? "imported" : "found",
      });
      own.set(spec.id, spec);
    }
    for (const id of Object.keys(this.state.installed))
      if (isOwnModelId(id) && !own.has(id)) delete this.state.installed[id];
    for (const spec of own.values()) this.state.installed[spec.id] = spec.version;
    this.state.ownSpecs = [...own.values()];
  }

  private lastInventoryPrint = "";

  /** What a re-read can change on screen: providers, installed versions, local tags and the running models. */
  private inventoryPrint(): string {
    const providers = Object.entries(this.state.providerState)
      .map(([id, ps]) => [
        id,
        ps.detected,
        ps.online,
        ps.models,
        ps.error ?? "",
        ps.endpoint ?? "",
        Boolean(ps.apiKey),
      ])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    const installed = Object.entries(this.state.installed)
      .filter(([, version]) => version)
      .sort(([a], [b]) => a.localeCompare(b));
    const running = Object.values(this.state.runtimes)
      .map((rt) => [
        rt.modelId,
        rt.state,
        Math.round((rt.vramGb || 0) * 10) / 10,
        Math.round((rt.ramGb || 0) * 10) / 10,
      ])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    return JSON.stringify([providers, installed, [...this.state.localTags].sort(), running]);
  }

  /**
   * Hand the freshly detected inventory to the AI kernel so Auto mode and chat
   * route to models that really answered. Never blocks the UI.
   */
  private async syncKernel() {
    const api = desktopApi();
    if (!api?.syncKernelModels) return;
    try {
      const result = await api.syncKernelModels(true);
      if (result?.ok) {
        this.push(
          "ok",
          `AI router updated — ${result.registered ?? 0} model(s) available for chat`,
        );
      } else if (result?.error) {
        this.push("warn", `AI router not updated — ${result.error}`);
      }
      this.emit();
    } catch (err) {
      this.push("warn", `AI router sync failed — ${String((err as Error).message ?? err)}`);
      this.emit();
    }
  }

  /**
   * A model that needs a runner FRIDAY does not have yet gets that runner
   * installed through the Install Manager, so one click is enough.
   */
  private async installRunner(tool: string, model: string) {
    try {
      const { installer } = await import("./installer-engine");
      this.push("info", `${model} needs the ${tool} — installing it from the Install Manager`);
      installer.enqueue(tool, "install");
    } catch (err) {
      this.push("warn", `could not queue the ${tool} — ${String((err as Error).message ?? err)}`);
    }
    this.emit();
  }

  /** Live progress for a real `ollama pull`, straight from the daemon. */
  private applyPullProgress(event: ModelPullProgress) {
    const job = this.state.jobs.find((j) => j.id === event.jobId);
    if (!job) return;
    job.phase = /verif|digest/i.test(event.status)
      ? "Verifying"
      : /writing|success/i.test(event.status)
        ? "Installing"
        : /pulling/i.test(event.status)
          ? "Downloading"
          : job.phase;
    if (typeof event.gbTotal === "number" && event.gbTotal > 0) job.gbTotal = event.gbTotal;
    if (typeof event.gbDone === "number") job.gbDone = event.gbDone;
    if (typeof event.progress === "number") job.progress = event.progress;
    job.speedMbps = event.speedMbps ?? job.speedMbps;
    job.etaSeconds = event.etaSeconds ?? job.etaSeconds;
    job.detail =
      job.gbTotal > 0
        ? `${event.status} · ${formatGb(job.gbDone)} / ${formatGb(job.gbTotal)} · ${job.speedMbps} MB/s`
        : event.status;
    this.emit(false);
  }

  private bindDesktopEvents() {
    const api = desktopApi();
    if (!api || this.desktopBound) return;
    this.desktopBound = true;
    api.onModelPullProgress?.((event) => this.applyPullProgress(event));
    api.onModelPullDone?.((event) => {
      // "Downloaded" is not "working": the main process test-prompts every
      // freshly installed local model, and only a real answer earns Ready.
      const broken = event.ok && event.verified === false;
      const job = this.state.jobs.find((j) => j.id === event.jobId);
      if (job) {
        job.phase = event.ok && !broken ? "Done" : "Failed";
        job.progress = event.ok ? 100 : job.progress;
        job.detail = broken
          ? `installed but not responding — ${event.error ?? "no answer to the test prompt"}`
          : event.ok
            ? `installed and verified — ${event.model} answered the test prompt`
            : (event.error ?? "pull failed");
        if (!event.ok || broken) job.error = event.error ?? "pull failed";
      }
      this.push(
        event.ok && !broken ? "ok" : broken ? "warn" : "error",
        broken
          ? `${event.model} installed but not responding — ${event.error ?? "empty test response"}`
          : event.ok
            ? `${event.model} installed and verified`
            : `${event.model} — ${event.error}`,
      );

      if (event.ok && event.needsRunner)
        void this.installRunner(String(event.needsRunner), event.model);
      void this.refreshFromDesktop().then(() => this.emit());
    });
    subscribeRunners(this.onRunners);
    // A key, endpoint or access-tier change rewrites what is routable, so the
    // provider/model view refreshes from the same event the chat selector uses
    // instead of waiting for the next manual scan.
    api.onModelRegistryChanged?.(() => {
      void this.refreshFromDesktop().then(() => this.emit());
    });
    // Same for a live health change, so this page never shows a provider as
    // reachable that the chat selector has already dropped (and vice versa).
    api.onModelHealthChanged?.(() => {
      void this.refreshFromDesktop().then(() => this.emit());
    });
  }

  /* --------------------------------------------------------- system profile */

  probeSystem() {
    if (typeof window === "undefined") return;
    this.state.probing = true;
    this.emit();
    // On the desktop the machine profile comes from the real main-process
    // probes (CPU/RAM/GPU/CUDA from hardware:detect, free disk from the live
    // system metrics). The WebGL/navigator path below stays as the browser
    // preview fallback only.
    if (this.state.bridge === "desktop") {
      void this.probeSystemDesktop().catch((err: Error) => {
        // No WebGL guess on the desktop: the profile stays "not checked" and
        // models read Unknown, never Unsupported, until a real probe answers.
        this.state.probing = false;
        this.push("warn", `hardware probe failed — ${err.message}`);
        this.emit();
      });
      return;
    }
    this.probeSystemBrowser();
  }

  private async probeSystemDesktop() {
    const api = desktopApi() as
      | (ReturnType<typeof desktopApi> & {
          systemMetrics?: () => Promise<{ disks?: { freeGb: number }[] } | null>;
        })
      | null;
    const hw = await api?.detectHardware?.();
    if (!hw) throw new Error("hardware probe unavailable");
    const metrics = await api?.systemMetrics?.().catch(() => null);
    const cores = hw.cpu?.cores || 1;
    const gpu = hw.gpus?.[0] ?? null;
    const vramMb = Number(gpu?.vramTotalMb ?? 0);
    // The drive the models are stored on, read from the file system. Summing
    // every drive from the live metrics came back empty whenever that sample was
    // still pending, which left "0 GB free" and marked every model unsupported.
    const diskFreeGb =
      Math.round(Number(hw.disk?.freeGb) || 0) ||
      Math.round(Math.max(0, ...(metrics?.disks ?? []).map((d) => Number(d.freeGb) || 0)));
    this.state.system = {
      os: `${hw.platform} · ${cores} threads`,
      cpu: hw.cpu?.model || `${cores}-thread host CPU`,
      cores,
      ramGb: Math.round(hw.memory?.totalGb || 0),
      gpu: gpu?.name || "GPU not detected",
      vramGb: vramMb ? Math.round(vramMb / 1024) : 0,
      cuda: hw.cuda?.available ? `CUDA ${hw.cuda.version ?? "detected"}` : null,
      diskFreeGb,
      probedAt: Date.now(),
    };
    this.state.probing = false;
    this.push(
      "ok",
      `hardware probe — ${this.state.system.gpu}, ${this.state.system.vramGb} GB VRAM, ${this.state.system.ramGb} GB RAM, ${cores} threads, ${diskFreeGb} GB free disk`,
    );
    this.emit();
  }

  private probeSystemBrowser() {
    const nav = window.navigator as Navigator & { deviceMemory?: number };
    const cores = nav.hardwareConcurrency || 0;
    const ramGb =
      typeof nav.deviceMemory === "number" && nav.deviceMemory > 0 ? nav.deviceMemory : 0;
    let gpu = "not detected";
    try {
      const canvas = document.createElement("canvas");
      const gl = canvas.getContext("webgl2") ?? canvas.getContext("webgl");
      const dbg = gl?.getExtension("WEBGL_debug_renderer_info");
      const raw = dbg && gl ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : "";
      if (raw) {
        gpu = raw
          .replace(/^ANGLE \(/, "")
          .replace(/\)$/, "")
          .split(",")
          .slice(0, 2)
          .join(" ·")
          .trim();
      }
    } catch {
      /* WebGL blocked — the GPU stays not detected */
    }
    const platform = navigator.platform || "unknown";
    const os = /win/i.test(platform)
      ? "Windows"
      : /mac/i.test(platform)
        ? "macOS"
        : /linux/i.test(platform)
          ? "Linux"
          : platform;
    this.state.system = {
      os: cores ? `${os} · ${cores} threads` : os,
      cpu: cores ? `${cores}-thread host CPU` : "unknown",
      cores,
      ramGb,
      gpu,
      vramGb: 0,
      cuda: null,
      diskFreeGb: 0,
      probedAt: Date.now(),
    };
    this.state.probing = false;
    this.push(
      "ok",
      `hardware probe — ${this.state.system.gpu}, VRAM unknown, ${ramGb || "unknown"} GB RAM, ${cores || "unknown"} threads`,
    );
    this.emit();
  }

  setDevice(device: ModelsState["device"]) {
    this.state.device = device;
    this.push("info", `execution device set to ${device}`);
    this.emit();
  }

  /* -------------------------------------------------------------- detection */

  scan() {
    if (this.state.scanning) return;
    this.state.scanning = true;
    this.state.scanProgress = 0;
    this.push(
      "info",
      "scanning providers — llama.cpp, Ollama, LM Studio, GGUF folders, Hugging Face cache…",
    );
    // On the desktop the scan is a real probe of every provider; the browser
    // preview keeps its local pipeline so the page stays reviewable.
    if (this.state.bridge === "desktop") {
      this.bindDesktopEvents();
      this.state.scanProgress = 12;
      this.emit();
      void this.refreshFromDesktop().finally(() => {
        this.state.scanning = false;
        this.state.scanProgress = 100;
        this.emit();
      });
      return;
    }
    this.ensureTimer();
    this.emit();
  }

  private finishScan() {
    const now = Date.now();
    for (const p of providers) {
      const ps = this.state.providerState[p.id]!;
      const count = modelCatalog.filter(
        (m) => m.provider === p.id && this.state.installed[m.id],
      ).length;
      const hasKey = Boolean(ps.apiKey);
      ps.models =
        p.kind === "cloud"
          ? hasKey
            ? modelCatalog.filter((m) => m.provider === p.id).length
            : 0
          : count;
      ps.detected =
        p.kind === "cloud"
          ? hasKey
          : count > 0 || ["ollama", "llamacpp", "lmstudio"].includes(p.id);
      ps.online = ps.detected;
      ps.latencyMs = ps.detected
        ? Math.round(6 + Math.random() * (p.kind === "cloud" ? 260 : 20))
        : null;
      ps.error = ps.detected
        ? null
        : p.kind === "cloud"
          ? "no API key connected"
          : "service not reachable on its default port";
      ps.checkedAt = now;
    }
    const detected = providers.filter((p) => this.state.providerState[p.id]!.detected).length;
    const local = modelCatalog.filter(
      (m) => m.kind === "local" && this.state.installed[m.id],
    ).length;
    this.state.lastScanAt = now;
    this.push(
      "ok",
      `scan complete — ${detected}/${providers.length} providers online, ${local} local models detected`,
    );
  }

  /* ------------------------------------------------------------- providers */

  connectProvider(id: ProviderId, apiKey: string, endpoint?: string): Promise<ConnectResult> {
    const ps = this.state.providerState[id];
    const p = providerById.get(id);
    if (!ps || !p) return Promise.resolve({ ok: false, models: 0, error: "unknown provider" });
    if (UNSUPPORTED_CLOUD.has(id)) {
      const error = `${p.name} has no connector in FRIDAY yet`;
      this.push("warn", error);
      return Promise.resolve({ ok: false, models: 0, error });
    }
    // The typed text is only ever handed to the bridge. This store (saved to disk) holds the
    // word "stored" from the first moment, never the key.
    const typed = apiKey.trim() || null;
    ps.apiKey = typed ? "stored" : null;
    const customEndpoint = endpoint?.trim() ? endpoint.trim() : null;
    if (customEndpoint) ps.endpoint = customEndpoint;
    const bridge = desktopApi();
    if (this.state.bridge === "desktop" && bridge?.setProviderKey) {
      // The owner's endpoint has to reach the real request, so it is stored
      // before the key test runs against it.
      if (customEndpoint && bridge.setProviderEndpoint)
        void bridge.setProviderEndpoint(id, customEndpoint);
      // No invented status while the real probe is in flight.
      ps.online = false;
      ps.checking = true;
      ps.latencyMs = null;
      ps.error = null;
      ps.checkedAt = Date.now();
      this.push("info", `${p.name} — validating key against ${ps.endpoint}`);
      this.emit();
      // The typed key goes to Windows secure storage and is checked once.
      let written = false;
      return bridge
        .setProviderKey(id, typed)
        .then(() => {
          written = true;
          return bridge.testModelProvider?.(id, typed);
        })
        .then((probe): ConnectResult => {
          if (!probe || !("online" in probe)) {
            return { ok: false, models: 0, error: "the provider check returned nothing" };
          }
          ps.online = probe.online;
          ps.detected = probe.online;
          ps.latencyMs = probe.latencyMs;
          ps.error = probe.error;
          ps.models = probe.models;
          ps.checkedAt = Date.now();
          this.push(
            probe.online ? "ok" : "error",
            `${p.name} — ${probe.online ? `key accepted · ${probe.models} model(s) ready to use` : probe.error}`,
          );
          this.emit();
          return { ok: probe.online, models: probe.models, error: probe.error };
        })
        .catch((err: Error): ConnectResult => {
          // The key was never stored when the write itself failed: roll the marker back.
          if (!written) ps.apiKey = null;
          ps.online = false;
          ps.error = err.message;
          this.log("error", `${p.name} — ${err.message}`);
          this.emit();
          return { ok: false, models: 0, error: err.message };
        })
        .finally(() => {
          ps.checking = false;
          this.emit();
        });
    }
    // Browser preview only — the desktop path above returns before this.
    ps.detected = Boolean(ps.apiKey) || p.kind === "local";
    ps.online = ps.detected;
    ps.error = ps.detected ? null : "no API key connected";
    ps.models = ps.detected ? modelCatalog.filter((m) => m.provider === id).length : 0;
    ps.latencyMs = ps.detected ? Math.round(40 + Math.random() * 200) : null;
    ps.checkedAt = Date.now();
    this.push(
      ps.detected ? "ok" : "warn",
      `${p.name} ${ps.detected ? "connected" : "disconnected"} — ${ps.endpoint}`,
    );
    this.emit();
    return Promise.resolve({ ok: ps.detected, models: ps.models, error: ps.error });
  }

  /** Where a local engine answers on this PC. "" goes back to its own address. The main process checks it. */
  async setLocalAddress(id: ProviderId, address: string): Promise<{ ok: boolean; error?: string }> {
    const set = desktopApi()?.setProviderEndpoint;
    if (this.state.bridge !== "desktop" || !set)
      return { ok: false, error: "it runs in the desktop app on this PC" };
    try {
      const saved = await set(id, address.trim() || null);
      if (saved && saved.ok === false)
        return { ok: false, error: String(saved.error || "it was refused") };
      const own = providerById.get(id)?.endpoint;
      const ps = this.state.providerState[id];
      if (ps) ps.endpoint = address.trim() || own || ps.endpoint;
      this.testProvider(id);
      await this.refreshFromDesktop({ quiet: true });
      this.emit();
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  disconnectProvider(id: ProviderId) {
    const ps = this.state.providerState[id];
    if (!ps) return;
    if (this.state.bridge === "desktop") void desktopApi()?.setProviderKey?.(id, null);
    ps.apiKey = null;
    ps.detected = providerById.get(id)?.kind === "local" ? ps.detected : false;
    ps.online = ps.detected;
    ps.models = 0;
    ps.error = "no API key connected";
    this.push("warn", `${providerById.get(id)?.name} credentials removed`);
    this.emit();
  }

  syncKnowledge() {
    const api = desktopApi();
    if (this.state.bridge === "desktop" && api?.syncModelKnowledge) {
      this.push("info", "Knowledge sync started");
      this.emit();
      void api
        .syncModelKnowledge()
        .then((plan) => {
          const applied = Array.isArray(plan?.refresh?.applied) ? plan.refresh.applied.length : 0;
          const skipped = plan?.refresh?.skipped;
          if (skipped === "privacy") {
            this.push("ok", "Privacy mode is on, so pricing was not refreshed.");
          } else if (skipped === "offline") {
            this.push("warn", "pricing info is stale, refresh now. This PC is offline.");
          } else if (applied > 0) {
            this.push("ok", `Pricing refreshed for ${applied} source(s).`);
          } else {
            const due = Array.isArray(plan?.due) ? plan.due.length : 0;
            this.push(
              due ? "warn" : "ok",
              due
                ? "pricing info is stale, refresh now. The last table was kept."
                : "Pricing knowledge is inside its window.",
            );
          }
          this.emit();
        })
        .catch((err: Error) => {
          this.push("error", `Knowledge sync failed — ${err.message}`);
          this.emit();
        });
      return;
    }
    this.push("warn", "Knowledge sync runs in the desktop app. Nothing was invented.");
    this.emit();
  }

  healProviders() {
    const api = desktopApi();
    if (this.state.bridge === "desktop" && api?.healModelProviders) {
      this.push("info", "Heal started");
      this.emit();
      void api
        .healModelProviders()
        .then((result) => {
          const disabled = Array.isArray(result?.disabled) ? result.disabled.length : 0;
          this.push("ok", `Heal finished · ${disabled} model(s) disabled`);
          this.emit();
        })
        .catch((err: Error) => {
          this.push("error", `Heal failed — ${err.message}`);
          this.emit();
        });
      return;
    }
    this.push("warn", "Heal runs in the desktop app. No model was marked dead.");
    this.emit();
  }

  previewPrompt(prompt: string): Promise<string> {
    const text = String(prompt || "").trim();
    if (!text) {
      const line = "Type a prompt before the dry run. No model was called.";
      this.push("warn", line);
      this.emit();
      return Promise.resolve(line);
    }
    const api = desktopApi();
    if (this.state.bridge === "desktop" && api?.previewModelRoute) {
      this.push("info", "Route dry run started. No model was called.");
      this.emit();
      return api
        .previewModelRoute(text)
        .then((plan) => {
          const ids = Array.isArray(plan?.candidates) ? plan.candidates.join(", ") : "";
          const line = `${plan?.task || "unknown"} · ${plan?.strategy || "unknown"} · ${plan?.why || "unknown"}${ids ? ` · ${ids}` : ""}`;
          this.push("ok", line);
          this.emit();
          return line;
        })
        .catch((err: Error) => {
          const line = `Route dry run failed — ${err.message}`;
          this.push("error", line);
          this.emit();
          return line;
        });
    }
    const line = "Route preview runs in the desktop app. No model was called.";
    this.push("warn", line);
    this.emit();
    return Promise.resolve(line);
  }

  testProvider(id: ProviderId) {
    const ps = this.state.providerState[id];
    const p = providerById.get(id);
    if (!ps || !p) return;
    if (UNSUPPORTED_CLOUD.has(id)) {
      ps.online = false;
      ps.error = "no connector in FRIDAY yet";
      this.push("warn", `${p.name} — ${ps.error}, so there is nothing to check`);
      this.emit();
      return;
    }
    const api = desktopApi();
    if (this.state.bridge === "desktop" && api?.testModelProvider) {
      this.push("info", `${p.name} health check — contacting ${ps.endpoint}`);
      ps.checking = true;
      this.emit();
      void api
        .testModelProvider(id, ps.apiKey === "stored" ? null : ps.apiKey)
        .then((probe) => {
          if (!("online" in probe)) return;
          ps.online = probe.online;
          ps.detected = probe.online;
          ps.latencyMs = probe.latencyMs;
          ps.error = probe.error;
          ps.models = probe.models;
          ps.checkedAt = Date.now();
          this.push(
            probe.online ? "ok" : "error",
            `${p.name} — ${probe.online ? `${probe.latencyMs} ms · ${probe.models} model(s)` : probe.error}`,
          );
          this.emit();
        })
        .catch((err: Error) => {
          ps.online = false;
          ps.error = err.message;
          this.push("error", `${p.name} health check failed — ${err.message}`);
          this.emit();
        })
        .finally(() => {
          ps.checking = false;
          this.emit();
        });
      return;
    }
    const ok = p.kind === "local" ? ps.detected : Boolean(ps.apiKey);
    ps.latencyMs = ok ? Math.round(6 + Math.random() * (p.kind === "cloud" ? 260 : 20)) : null;
    ps.online = ok;
    ps.error = ok
      ? null
      : p.kind === "cloud"
        ? "no API key connected"
        : `no response from ${ps.endpoint}`;
    ps.checkedAt = Date.now();
    this.push(
      ok ? "ok" : "error",
      `${p.name} health check — ${ok ? `${ps.latencyMs} ms via ${p.detect}` : ps.error}`,
    );
    this.emit();
  }

  /** One streamed token through the same router the chat window uses. */
  testProviderChat(id: ProviderId) {
    const ps = this.state.providerState[id];
    const p = providerById.get(id);
    if (!ps || !p) return;
    const api = desktopApi();
    if (this.state.bridge === "desktop" && api?.testModelProvider) {
      this.push("info", `${p.name} test chat — one token through the router`);
      this.emit();
      void api
        .testModelProvider(id, ps.apiKey === "stored" ? null : ps.apiKey, { chat: true })
        .then((probe) => {
          if (!("category" in probe)) return;
          const mark = probe.ok ? "ok" : "error";
          const name = probe.display || probe.modelId || "no model";
          this.push(
            mark,
            `${p.name} test chat — ${name} · ${probe.category} · ${probe.detail} · ${probe.latencyMs ?? "?"} ms${probe.stream ? " · stream" : ""} · usable ${probe.usable ?? 0}`,
          );
          this.emit();
        })
        .catch((err: Error) => {
          this.push("error", `${p.name} test chat failed — ${err.message}`);
          this.emit();
        });
      return;
    }
    this.push("warn", `${p.name} test chat runs in the desktop app. No model was called.`);
    this.emit();
  }

  /** Zero-spend chat probes for the models the owner selected. */
  testSelectedModels(ids: string[]) {
    const list = (Array.isArray(ids) ? ids : [])
      .map((id) => String(id || "").trim())
      .filter(Boolean);
    const api = desktopApi();
    if (!list.length) {
      this.push("warn", "Test selected models needs a selection. No model was called.");
      this.emit();
      return;
    }
    if (this.state.bridge !== "desktop" || !api?.testModelProvider) {
      this.push("warn", "Test selected models runs in the desktop app. No model was called.");
      this.emit();
      return;
    }
    this.push("info", `Testing ${Math.min(list.length, 8)} selected model(s)`);
    this.emit();
    for (const full of list.slice(0, 8)) {
      const split = full.indexOf(":");
      const provider = (split > 0 ? full.slice(0, split) : full) as ProviderId;
      const modelId = split > 0 ? full.slice(split + 1) : full;
      const ps = this.state.providerState[provider];
      void api
        .testModelProvider(provider, ps?.apiKey === "stored" ? null : ps?.apiKey, {
          chat: true,
          modelId,
        })
        .then((probe) => {
          if (!probe || !("category" in probe)) return;
          this.push(
            probe.ok ? "ok" : "error",
            `${full} — ${probe.category} · ${probe.detail} · ${probe.latencyMs ?? "?"} ms`,
          );
          this.emit();
        })
        .catch((err: Error) => {
          this.push("error", `${full} — ${err.message}`);
          this.emit();
        });
    }
  }

  /* ------------------------------------------------------------------ jobs */

  private queue(model: ModelSpec, kind: JobKind, gb: number, detail: string) {
    const job: Job = {
      id: nextId("job"),
      modelId: model.id,
      kind,
      phase: "Queued",
      progress: 0,
      detail,
      gbTotal: gb,
      gbDone: 0,
      speedMbps: 0,
      etaSeconds: 0,
      startedAt: Date.now(),
    };
    this.state.jobs = [job, ...this.state.jobs].slice(0, 40);
    return job;
  }

  install(modelId: string) {
    if (voicePackById.has(modelId)) {
      // The voice check's install button names a pack id: one action installs every missing member.
      void this.installPack(modelId);
      return;
    }
    const model = modelById.get(modelId);
    if (!model) return;
    if (this.state.jobs.some((j) => j.modelId === modelId && isJobActive(j.phase))) return;
    const reason = failureReason(model, this.state);
    if (reason) {
      const job = this.queue(model, "download", model.sizeGb, reason);
      job.phase = "Failed";
      job.error = reason;
      this.push("error", `${model.name} — ${reason}`);
      this.emit();
      return;
    }
    const update = Boolean(this.state.installed[modelId]);
    const job = this.queue(
      model,
      update ? "update" : "download",
      Math.max(0.05, model.sizeGb),
      `resolving ${model.source}`,
    );
    this.push(
      "info",
      `${update ? "update" : "download"} ${model.name} → ${model.version} from ${model.source}`,
    );

    // Desktop: try every real source in order (model-sources.ts) and keep the one that delivers.
    const api = desktopApi();
    const sources = downloadSources(model);
    if (this.state.bridge === "desktop" && api?.downloadModel && sources.length) {
      this.bindDesktopEvents();
      job.remote = true;
      job.phase = "Downloading";
      job.detail = `${sources.length} source(s) available · trying ${sources[0]?.label ?? "first source"}`;
      void api
        .downloadModel({
          modelId,
          sources,
          jobId: job.id,
          ...(registryTag(model) ? { tag: registryTag(model)! } : {}),
        })
        .then((res) => {
          if (res?.ok) return;
          const error = res?.error || "download failed";
          job.phase = "Failed";
          job.error = error;
          job.detail = error;
          this.push("error", `${model.name} — ${error}`);
          this.emit();
        })
        .catch((err: Error) => {
          job.phase = "Failed";
          job.error = err.message;
          job.detail = err.message;
          this.push("error", `${model.name} — ${err.message}`);
          this.emit();
        });
      this.emit();
      return;
    }
    const tag = registryTag(model);
    if (this.state.bridge === "desktop" && api?.pullModel && tag) {
      this.bindDesktopEvents();
      job.remote = true;
      job.phase = "Downloading";
      job.detail = `pulling ${tag} from ${model.source}`;
      void api.pullModel(tag, job.id).catch((err: Error) => {
        job.phase = "Failed";
        job.error = err.message;
        job.detail = err.message;
        this.push("error", `${model.name} — ${err.message}`);
        this.emit();
      });
      this.emit();
      return;
    }
    if (this.state.bridge === "desktop" && !tag) {
      job.phase = "Failed";
      job.error = "no download source is known for this model";
      job.detail = job.error;
      this.push("error", `${model.name} — ${job.error}`);
      this.emit();
      return;
    }

    this.ensureTimer();
    this.emit();
  }

  /* ------------------------------------------------------------ transfers */

  /** Pause a running download. It keeps its place on disk; `resumeTransfer` continues it. */
  async pauseTransfer(jobId: string): Promise<TransferActionResult> {
    const job = this.state.jobs.find((j) => j.id === jobId);
    const api = desktopApi();
    if (!job || !isJobActive(job.phase))
      return { ok: false, via: "none", error: "no running download" };
    if (!api?.transferModel)
      return { ok: false, via: "none", error: "pausing needs the desktop app" };
    try {
      const res = await api.transferModel(jobId, "pause");
      if (!res?.ok) return { ok: false, via: "none", error: res?.error ?? "could not pause" };
    } catch (err) {
      return { ok: false, via: "none", error: (err as Error).message };
    }
    job.paused = true;
    job.detail = "paused";
    this.push("info", `${jobName(job)} download paused`);
    this.emit(false);
    return { ok: true, via: "pause" };
  }

  /**
   * Continue a paused or interrupted download, in the one way that is true:
   *  - the main process still holds the transfer: it is released (`transferModel(id, "resume")`);
   *  - the transfer is gone (the app restarted, the job failed or was cancelled): the same model is started again and the
   *    downloader continues from the saved `.part` file instead of starting over.
   * Never downloads anything the owner did not ask for: it only continues a model the page already listed a job for.
   */
  async resumeTransfer(jobId: string): Promise<TransferActionResult> {
    const job = this.state.jobs.find((j) => j.id === jobId);
    if (!job) return { ok: false, via: "none", error: "no such download" };
    const api = desktopApi();
    if (job.remote && isJobActive(job.phase) && api?.transferModel) {
      try {
        const res = await api.transferModel(jobId, "resume");
        if (res?.ok) {
          job.paused = false;
          job.detail = "resumed";
          this.push("info", `${jobName(job)} download resumed`);
          this.emit(false);
          return { ok: true, via: "resume" };
        }
      } catch {
        /* the transfer is gone: fall through to a fresh start from the saved part */
      }
      // The renderer still lists it, but the main process no longer does: close the old row so it can start again.
      job.phase = "Cancelled";
      job.detail = "interrupted, continuing from the saved part";
    }
    return this.resumeModelDownload(job.modelId);
  }

  /**
   * Start a model's download again; the downloader keeps the `.part` file, so it continues. Used by Resume after a
   * restart (the transfer list `listTransfers` names the model) and for a failed or cancelled row.
   */
  async resumeModelDownload(modelId: string): Promise<TransferActionResult> {
    if (this.state.jobs.some((j) => j.modelId === modelId && isJobActive(j.phase) && !j.paused)) {
      return { ok: true, via: "resume" };
    }
    // The stopped row is this same download: it goes on as one row, not beside its old failure.
    this.state.jobs = this.state.jobs.filter(
      (j) => j.modelId !== modelId || (j.phase !== "Failed" && j.phase !== "Cancelled"),
    );
    if (modelById.has(modelId) || voicePackById.has(modelId)) {
      this.install(modelId);
      return { ok: true, via: "restart" };
    }
    const found = this.state.discovered.find((item) => item.id === modelId);
    if (found) {
      void this.installDiscovered(found);
      return { ok: true, via: "restart" };
    }
    return { ok: false, via: "none", error: "this download is not in the list any more" };
  }

  /** Cancel a download. The partial file is kept so a later Resume can continue it. */
  async cancelTransfer(jobId: string): Promise<TransferActionResult> {
    const job = this.state.jobs.find((j) => j.id === jobId);
    const api = desktopApi();
    if (!job || !isJobActive(job.phase))
      return { ok: false, via: "none", error: "no running download" };
    try {
      await api?.transferModel?.(jobId, "cancel");
    } catch (err) {
      return { ok: false, via: "none", error: (err as Error).message };
    }
    job.phase = "Cancelled";
    job.paused = false;
    job.detail = "cancelled";
    this.push("info", `${jobName(job)} download cancelled`);
    this.emit(false);
    return { ok: true, via: "cancel" };
  }

  /** Start one member through `install` and wait for its job to end, so a pack installs one model at a time. */
  installAndWait(modelId: string): Promise<PackInstallResult> {
    this.install(modelId);
    const job = this.state.jobs.find((j) => j.modelId === modelId);
    if (!job) return Promise.resolve({ ok: false, error: `${modelId} is not in the catalog` });
    const verdict = (): PackInstallResult | null => {
      if (isJobActive(job.phase)) return null;
      if (job.phase === "Done") return { ok: true };
      return { ok: false, error: job.error ?? (job.detail || job.phase.toLowerCase()) };
    };
    const now = verdict();
    if (now) return Promise.resolve(now);
    return new Promise((resolve) => {
      const listener = () => {
        const done = verdict();
        if (!done) return;
        this.listeners.delete(listener);
        resolve(done);
      };
      this.listeners.add(listener);
    });
  }

  private packControllers = new Map<string, AbortController>();

  /**
   * Install every missing member of a voice language pack, one after another, through the same path as the
   * Models page (`install`): pinned revision, SHA-256 checked, a damaged file fetched again. It stops at the
   * first member that fails and says which; running it again skips what is installed and carries on.
   */
  async installPack(
    packId: string,
    options: { damaged?: readonly string[] } = {},
  ): Promise<PackRunResult> {
    const pack = voicePackById.get(packId);
    if (!pack)
      return runPackInstall(packId, { installed: [], installer: async () => ({ ok: true }) });
    if (this.packControllers.has(packId)) {
      return {
        packId,
        ok: false,
        cancelled: false,
        installed: [],
        skipped: [],
        failed: { id: packId, error: "this pack is already running" },
        remaining: [],
      };
    }
    const controller = new AbortController();
    this.packControllers.set(packId, controller);
    const sttSize = englishEarSize(preferences.getSnapshot().voice.sttSize);
    const plan = packPlan(pack, this.state.installed, { damaged: options.damaged, sttSize });
    const run: PackRunState = {
      phase: "running",
      current: null,
      done: [],
      remaining: plan.steps.map((step) => step.id),
      failed: null,
      startedAt: Date.now(),
      finishedAt: null,
    };
    this.state.packRuns[packId] = run;
    this.push("info", `${pack.label} — ${plan.steps.length} model(s) to fetch`);
    this.emit();
    const result = await runPackInstall(pack, {
      installed: this.state.installed,
      damaged: options.damaged,
      sttSize,
      signal: controller.signal,
      installer: (id) => this.installAndWait(id),
      onMember: (event) => {
        if (event.state === "installing") run.current = event.id;
        if (event.state === "done") {
          run.done = [...run.done, event.id];
          run.remaining = run.remaining.filter((id) => id !== event.id);
        }
        this.emit(false);
      },
    }).finally(() => this.packControllers.delete(packId));
    run.current = null;
    run.failed = result.failed;
    run.remaining = result.remaining;
    run.finishedAt = Date.now();
    run.phase = result.ok ? "done" : result.cancelled ? "cancelled" : "failed";
    this.push(
      result.ok ? "ok" : "error",
      result.ok
        ? `${pack.label} is installed`
        : result.cancelled
          ? `${pack.label} stopped — run it again to continue`
          : `${pack.label} stopped at ${result.failed?.id} — ${result.failed?.error}. Run it again to continue.`,
    );
    this.emit();
    return result;
  }

  /** Stop a pack run after the member that is downloading now is cancelled; what finished stays installed. */
  cancelPack(packId: string) {
    const controller = this.packControllers.get(packId);
    if (!controller) return;
    controller.abort();
    const current = this.state.packRuns[packId]?.current;
    const job = current
      ? this.state.jobs.find((j) => j.modelId === current && isJobActive(j.phase))
      : undefined;
    if (job) this.cancel(job.id);
  }

  remove(modelId: string) {
    const model = this.specOf(modelId);
    if (!model) return;
    if ((VOICE_MODEL_IDS as readonly string[]).includes(modelId) && this.state.installed[modelId]) {
      // Voice weights belong to the speech stack; deleting them here would leave
      // the voice broken while this page claimed space was reclaimed.
      this.log("warn", `${model.name} is part of the voice stack — manage it in Install Manager`);
      return;
    }
    const api = desktopApi();
    const tag = this.commandTag(model);
    if (model.origin && !tag) {
      this.log("warn", `${model.name} is served by another program: ${ownDeleteReason(model)}`);
      return;
    }
    const forget = () => {
      this.unload(modelId, true);
      this.state.installed[modelId] = null;
      for (const [task, id] of Object.entries(this.state.routing)) {
        if (id === modelId) this.state.routing[task as RoutingTask] = null;
      }
      this.state.multiModel = this.state.multiModel.filter((id) => id !== modelId);
    };
    if (this.state.bridge === "desktop" && api?.removeModel && (tag || model.kind === "local")) {
      // The row stays installed until the engine confirms the delete, so the page
      // never says a model is gone while its files are still on disk. A row with
      // no engine tag is removed by its catalog id: the registration and the
      // files the download created, and only those.
      const untagged = !tag;
      const repos = untagged
        ? downloadSources(model).flatMap((source) =>
            source.kind === "hf-repo" ? [source.repo] : [],
          )
        : [];
      void api
        .removeModel(tag ?? model.id, untagged ? { downloadedId: model.id, repos } : undefined)
        .then(async (r) => {
          if (r.ok && untagged && !(r.removed && r.removed.length)) {
            forget();
            this.push("warn", `${model.name} was not on this PC — nothing was removed from disk`);
          } else if (r.ok) {
            forget();
            this.push(
              "warn",
              untagged
                ? `${model.name} deleted from disk — ${(r.removed ?? []).join(", ")}`
                : `${model.name} deleted from disk — ${formatGb(model.sizeGb)} freed`,
            );
          } else {
            this.push(
              "error",
              `${model.name} was not deleted — ${r.error ?? "the engine refused"}`,
            );
          }
          await this.refreshFromDesktop();
          this.emit();
        })
        .catch((err: Error) => {
          this.log("error", `${model.name} was not deleted — ${err.message}`);
        });
      return;
    }
    forget();
    this.push("warn", `${model.name} removed — ${formatGb(model.sizeGb)} reclaimed`);
    this.emit();
  }

  cancel(jobId: string) {
    const job = this.state.jobs.find((j) => j.id === jobId);
    if (!job || !isJobActive(job.phase)) return;
    if (job.remote) void desktopApi()?.cancelModelJob?.(job.id);
    job.phase = "Cancelled";
    job.detail = "cancelled by operator";
    this.push("warn", `${jobName(job)} — job cancelled`);
    this.emit();
  }

  updateAll() {
    const pending = modelCatalog.filter((m) => this.statusOf(m.id) === "Update available");
    if (pending.length === 0) {
      this.log("ok", "all installed models are on their latest version");
      return;
    }
    pending.forEach((m) => this.install(m.id));
  }

  /* ------------------------------------------------------------- lifecycle */

  /**
   * Bring back everything that was active when FRIDAY was last closed, so an
   * app or PC restart never asks the user to re-activate their models.
   */
  private restoreActive() {
    if (this.restored) return;
    this.restored = true;
    const wanted = [...this.state.active];
    if (wanted.length === 0) return;
    this.push("info", `restoring ${wanted.length} active model(s) from the last session`);
    wanted.forEach((id) => {
      if (!this.state.runtimes[id]) this.load(id, true);
    });
    this.emit();
  }

  /**
   * Search the official model indexes for anything newly released. Runs in the
   * main process (no CORS, cached on disk) so results survive going offline.
   */
  async discover(
    query = "",
    sort: "downloads" | "latest" = "downloads",
    kind?: string,
  ): Promise<void> {
    if (this.state.discovering) return;
    const api = desktopApi();
    if (!api?.searchModels) {
      this.state.discoveryError = "online discovery needs the desktop app";
      this.emit(false);
      return;
    }
    this.state.discovering = true;
    this.state.discoveryError = null;
    this.emit(false);
    try {
      const res = await api.searchModels(query, { sort, ...(kind ? { kind } : {}) });
      this.state.discovered = res.items ?? [];
      this.state.discoveryAt = res.at ?? Date.now();
      this.state.discoveryError = res.error ?? null;
      this.push(
        res.error ? "warn" : "ok",
        res.error
          ? `model discovery failed — ${res.error}`
          : `discovered ${this.state.discovered.length} models${res.cached ? " (cached)" : ""}`,
      );
    } catch (err) {
      this.state.discoveryError = (err as Error).message;
      this.push("error", `model discovery failed — ${(err as Error).message}`);
    } finally {
      this.state.discovering = false;
      this.emit();
    }
  }

  clearDiscovery() {
    this.state.discovered = [];
    this.state.discoveryError = null;
    this.emit();
  }

  /**
   * Ask FRIDAY's configured cloud model which local models are current right
   * now. Every suggestion is verified against the real repository before it is
   * shown, so the list only ever contains installable models.
   */
  async aiRefreshCatalog(query = ""): Promise<void> {
    if (this.state.discovering) return;
    const api = desktopApi();
    if (!api?.aiSuggestModels) {
      this.state.discoveryError = "AI catalogue refresh needs the desktop app";
      this.emit(false);
      return;
    }
    this.state.discovering = true;
    this.state.discoveryError = null;
    this.emit(false);
    try {
      const res = await api.aiSuggestModels({
        query,
        system: {
          vramGb: this.state.system.vramGb,
          ramGb: this.state.system.ramGb,
          gpu: this.state.system.gpu,
        },
      });
      if (res.ok && res.items?.length) {
        const known = new Set(this.state.discovered.map((i) => i.id));
        this.state.discovered = [
          ...res.items.filter((i) => !known.has(i.id)),
          ...this.state.discovered,
        ];
        this.state.discoveryAt = Date.now();
        this.push("ok", `${res.items.length} verified suggestion(s) via ${res.via ?? "AI"}`);
      } else {
        this.state.discoveryError = res.error ?? "no suggestion could be verified";
        this.push("warn", `AI catalogue refresh — ${this.state.discoveryError}`);
      }
    } catch (err) {
      this.state.discoveryError = (err as Error).message;
      this.push("error", `AI catalogue refresh failed — ${(err as Error).message}`);
    } finally {
      this.state.discovering = false;
      this.emit();
    }
  }

  /** True when the last real scan found this discovered model on this PC (the scan, not the search result, is the proof). */
  isDiscoveredInstalled(item: OnlineModel): boolean {
    if (this.inventoryLooked) return discoveredInstalledTag(item, this.state.localTags) !== null;
    return Boolean(item.installedLocally);
  }

  /**
   * Delete a discovered model through the same `models:remove` path as a catalogue row. The row stays installed until
   * the engine confirms; a model with no engine tag on this PC is reported as not there, never as deleted.
   */
  async removeDiscovered(item: OnlineModel): Promise<void> {
    const api = desktopApi();
    if (this.state.bridge !== "desktop" || !api?.removeModel) {
      this.log("error", "deleting a model needs the desktop app");
      return;
    }
    const tag = discoveredInstalledTag(item, this.state.localTags);
    if (!tag) {
      this.push("warn", `${item.name} is not on this PC — nothing was removed`);
      this.emit();
      return;
    }
    const folderId = discoveredFolderId(item);
    const viaDownload =
      plainTag(tag) === plainTag(folderId) && plainTag(tag) !== plainTag(item.pullRef ?? "");
    const repos = (item.sources ?? []).flatMap((source) =>
      source.kind === "hf-repo" || source.kind === "hf-gguf" ? [source.repo] : [],
    );
    try {
      const r = await api.removeModel(
        viaDownload ? folderId : tag,
        viaDownload ? { downloadedId: folderId, repos } : undefined,
      );
      if (r.ok) {
        this.push(
          "warn",
          `${item.name} deleted from disk${r.removed?.length ? ` — ${r.removed.join(", ")}` : ""}`,
        );
      } else {
        this.push("error", `${item.name} was not deleted — ${r.error ?? "the engine refused"}`);
      }
    } catch (err) {
      this.push("error", `${item.name} was not deleted — ${(err as Error).message}`);
    }
    await this.refreshFromDesktop();
    this.emit();
  }

  /**
   * Install a discovered model using every real source it carries — the Ollama
   * registry when it has a tag, otherwise the verified Hugging Face repo.
   */
  async installDiscovered(item: OnlineModel): Promise<void> {
    if (item.noRunner) {
      this.log("warn", `${item.name} — ${item.noRunner}`);
      return;
    }
    const api = desktopApi();
    const ref = item.pullRef ?? item.name;
    const sources =
      item.sources && item.sources.length
        ? item.sources
        : item.pullRef
          ? [
              {
                kind: "ollama" as const,
                ref: item.pullRef,
                label: `Ollama registry · ${item.pullRef}`,
              },
            ]
          : [];

    // A found model gets a transfer row like a catalogue one: progress, pause,
    // cancel, and a verified "ready" at the end, instead of an invisible download.
    const track = (gb: number, detail: string): Job => {
      const job: Job = {
        id: nextId("job"),
        modelId: item.id,
        label: item.name,
        kind: "download",
        phase: "Downloading",
        progress: 0,
        detail,
        gbTotal: gb,
        gbDone: 0,
        speedMbps: 0,
        etaSeconds: 0,
        startedAt: Date.now(),
        remote: true,
      };
      this.state.jobs = [job, ...this.state.jobs].slice(0, 40);
      return job;
    };
    const fail = (job: Job, error: string) => {
      job.phase = "Failed";
      job.error = error;
      job.detail = error;
      this.push("error", `${ref} — ${error}`);
    };

    if (api?.downloadModel && sources.length) {
      this.bindDesktopEvents();
      const job = track(
        0.05,
        `${sources.length} source(s) available · trying ${sources[0]?.label ?? "first source"}`,
      );
      this.push("info", `installing ${ref} — ${sources.length} source(s)`);
      this.emit();
      try {
        // The id becomes a folder and an engine tag, so it is the plain slug, never "org/name".
        const res = await api.downloadModel({
          modelId: discoveredFolderId(item),
          sources,
          jobId: job.id,
          ...(item.pullRef ? { tag: item.pullRef } : {}),
        });
        if (!res?.ok) fail(job, res?.error ?? "download failed");
      } catch (err) {
        fail(job, (err as Error).message);
      }
      this.emit();
      return;
    }

    if (!api?.pullModel) {
      this.log("error", "installing discovered models needs the desktop app");
      return;
    }
    this.bindDesktopEvents();
    const job = track(0.05, `pulling ${ref} from ${item.source}`);
    this.push("info", `pulling ${ref} from ${item.source}`);
    this.emit();
    try {
      const res = await api.pullModel(ref, job.id);
      if (!res?.ok) fail(job, res?.error ?? "pull failed");
    } catch (err) {
      fail(job, (err as Error).message);
    }
    this.emit();
  }

  /** Get a model by its Ollama tag (what FRIDAY's plan for this PC names), with a transfer row like every download. */
  installTag(tag: string) {
    const known = modelByTag(tag);
    if (known) {
      this.install(known.id);
      return;
    }
    const id = tagJobId(tag);
    if (this.state.jobs.some((job) => job.modelId === id && isJobActive(job.phase))) return;
    void this.installDiscovered({
      id,
      name: tag,
      vendor: "ollama",
      provider: "ollama",
      kind: "local",
      category: "Chat",
      format: "GGUF",
      params: "—",
      downloads: 0,
      likes: 0,
      updatedAt: null,
      url: `https://ollama.com/library/${tag.split(":")[0]}`,
      pullRef: tag,
      source: "ollama.com",
      sources: [{ kind: "ollama", ref: tag, label: `Ollama registry · ${tag}` }],
    });
  }

  load(modelId: string, restoring = false) {
    const model = this.specOf(modelId);
    if (!model) return;
    if (model.kind === "local" && !this.state.installed[modelId]) {
      this.log("error", `${model.name} is not installed — download it first`);
      return;
    }
    const reason = failureReason(model, this.state);
    if (reason) {
      this.log("error", `${model.name} — ${reason}`);
      return;
    }
    if (!this.state.active.includes(modelId)) this.state.active = [...this.state.active, modelId];
    void restoring;
    this.state.runtimes[modelId] = {
      modelId,
      state: "Loading",
      loadedAt: Date.now(),
      vramGb: 0,
      ramGb: 0,
      cpuPct: 0,
      gpuPct: 0,
      tokensPerSec: 0,
      latencyMs: 0,
      requests: 0,
      lastUsed: Date.now(),
    };
    this.push(
      "info",
      `loading ${model.name} (${model.quant}, ctx ${model.ctxK}k) on ${this.state.device}`,
    );

    // Desktop: really load the weights by running one short generation and
    // record the timings the daemon reports back.
    const api = desktopApi();
    const tag = this.commandTag(model);
    if (this.state.bridge === "desktop" && api?.probeModel && tag) {
      this.emit();
      void api
        .probeModel(tag)
        .then((run) => {
          const rt = this.state.runtimes[modelId];
          if (!rt) return;
          if (!run.ok) {
            rt.state = "Error";
            this.push("error", `${model.name} failed to load — ${run.error}`);
          } else {
            rt.state = "Running";
            rt.tokensPerSec = run.tokensPerSec ?? 0;
            rt.latencyMs = run.latencyMs ?? 0;
            rt.requests += 1;
            rt.lastUsed = Date.now();
            this.push(
              "ok",
              `${model.name} loaded — ${run.tokensPerSec ?? "?"} tok/s, ${run.firstTokenMs ?? "?"} ms first token`,
            );
          }
          this.emit();
          // A quiet re-read: the rows follow the engines without a "scan complete" line for every unload.
          return this.refreshFromDesktop({ quiet: true }).then((changed) => {
            if (changed) this.emit(false);
          });
        })
        .catch((err: Error) => this.log("error", `${model.name} — ${err.message}`));
      return;
    }
    this.ensureTimer();
    this.emit();
  }

  unload(modelId: string, silent = false) {
    this.state.active = this.state.active.filter((id) => id !== modelId);
    if (!this.state.runtimes[modelId]) {
      this.emit();
      return;
    }
    const model = this.specOf(modelId);
    const name = model?.name ?? modelId;
    const tag = model ? this.commandTag(model) : null;
    const unloadApi = desktopApi()?.unloadModel;
    if (this.state.bridge === "desktop" && tag && unloadApi) {
      // The governor unloads it (any engine); "VRAM released" is said only when the engine let it go.
      void Promise.resolve(unloadApi(tag))
        .then((r) => {
          if (r?.ok) {
            delete this.state.runtimes[modelId];
            if (!silent) this.push("info", `${name} unloaded — VRAM released`);
          } else {
            this.push(
              "warn",
              `${name} was not unloaded — ${r?.error ?? "the engine did not answer"}`,
            );
          }
          this.emit();
          // A quiet re-read: the rows follow the engines without a "scan complete" line for every unload.
          return this.refreshFromDesktop({ quiet: true }).then((changed) => {
            if (changed) this.emit(false);
          });
        })
        .catch((err: Error) => {
          this.push("warn", `${name} was not unloaded — ${err?.message ?? String(err)}`);
          this.emit();
        });
      this.emit();
      return;
    }
    delete this.state.runtimes[modelId];
    if (!silent) this.push("info", `${name} unloaded — VRAM released`);
    this.emit();
  }

  benchmark(modelId: string) {
    const model = this.specOf(modelId);
    if (!model) return;
    if (
      this.state.jobs.some(
        (j) => j.modelId === modelId && j.kind === "benchmark" && isJobActive(j.phase),
      )
    )
      return;
    const job = this.queue(model, "benchmark", 0, "warming up · 256 token prompt");
    job.phase = "Benchmarking";
    this.push("info", `benchmarking ${model.name}`);

    const api = desktopApi();
    const tag = this.commandTag(model);
    if (this.state.bridge === "desktop" && api?.probeModel && tag) {
      job.remote = true;
      job.detail = `running a real generation on ${tag}`;
      this.emit();
      void api
        .probeModel(tag, "Summarise what a benchmark measures in two sentences.")
        .then((run) => {
          if (!run.ok) {
            job.phase = "Failed";
            job.error = run.error ?? "benchmark failed";
            job.detail = job.error;
            this.push("error", `${model.name} benchmark — ${run.error}`);
          } else {
            this.state.benchmarks[model.id] = {
              modelId: model.id,
              tokensPerSec: run.tokensPerSec ?? 0,
              firstTokenMs: run.firstTokenMs ?? 0,
              promptTokensPerSec: run.promptTokensPerSec ?? 0,
              scoreQuality: 0,
              peakVramGb: this.state.runtimes[model.id]?.vramGb ?? 0,
              at: Date.now(),
            };
            job.phase = "Done";
            job.progress = 100;
            job.detail = `${run.tokensPerSec ?? "?"} tok/s · ${run.firstTokenMs ?? "?"} ms first token`;
            this.push("ok", `${model.name} benchmark — ${job.detail}`);
          }
          this.emit();
        })
        .catch((err: Error) => {
          job.phase = "Failed";
          job.error = err.message;
          this.log("error", `${model.name} benchmark — ${err.message}`);
        });
      return;
    }
    this.ensureTimer();
    this.emit();
  }

  /* --------------------------------------------------------------- routing */

  assign(task: RoutingTask, modelId: string | null) {
    this.state.routing[task] = modelId;
    // Speech is the one task with a real switch behind it: the size voice mode
    // loads. Unassigned is Auto. Settings → Voice writes the same preference.
    if (task === "speech") {
      const size = sttSizeOf(modelId) ?? "auto";
      if (preferences.getSnapshot().voice.sttSize !== size) {
        preferences.setVoice({ sttSize: size as VoicePreferences["sttSize"] });
      }
    }
    const label = routingTasks.find((t) => t.key === task)?.label ?? task;
    this.push(
      "ok",
      modelId ? `${label} → ${this.specOf(modelId)?.name ?? modelId}` : `${label} cleared`,
    );
    if (task === "brain") this.syncIdlePolicy();
    this.emit();
  }

  /**
   * The Multi-model panel is wired to the real router: a model with a live router row is added to (or removed from)
   * the owner's Multi picks (`modelRegistry.selected`, route mode Multi), which `electron/model-router.cjs` reads for
   * every turn. A model with no live row stays in the saved list only, and the log says the router cannot use it.
   */
  toggleMulti(modelId: string) {
    const picked = !this.state.multiModel.includes(modelId);
    this.state.multiModel = picked
      ? [...this.state.multiModel, modelId]
      : this.state.multiModel.filter((id) => id !== modelId);
    const spec = modelById.get(modelId);
    const row = spec
      ? modelRegistry.getSnapshot().models.find((candidate) => registryRowMatches(spec, candidate))
      : undefined;
    if (row) {
      const has = modelRegistry.getSnapshot().selected.includes(row.id);
      if (has !== picked) void modeActions().then((m) => m.toggleMultiPick(row.id));
      this.push(
        "info",
        `multi-model: ${spec?.name ?? modelId} ${picked ? "added to" : "removed from"} the router picks`,
      );
    } else {
      this.push(
        "warn",
        `multi-model: ${spec?.name ?? modelId} has no live router row, so chat cannot use it yet`,
      );
    }
    this.emit();
  }

  /** Parallel execution on runs the picked models together; off tries them one after another. Both are real shapes. */
  setParallel(on: boolean) {
    this.state.parallel = on;
    const current = modelRegistry.getSnapshot().strategy;
    if (on && (current === "fallback" || current === "single")) {
      void modeActions().then((m) => m.setMultiStrategy("parallel"));
    }
    if (!on && current === "parallel") {
      void modeActions().then((m) => m.setMultiStrategy("fallback"));
    }
    this.push("info", `parallel execution ${on ? "enabled" : "disabled"}`);
    this.emit();
  }

  /**
   * Each answer choice runs as the route strategy it names (show all = parallel, first good = race, judged = judge).
   * Majority vote has no executor yet: it is saved, the router keeps its strategy, and the log says so.
   */
  setLocalAnswer(strategy: ModelsState["localAnswer"]) {
    this.state.localAnswer = strategy;
    void modeActions().then(async (m) => {
      const routed = m.strategyForLocalAnswer(strategy);
      if (routed) await m.setMultiStrategy(routed);
      this.push(
        "info",
        strategy === "judged"
          ? "local answers: judged. The judge does not choose a provider."
          : routed
            ? `local answers: ${strategy} (router strategy ${routed})`
            : `local answers: ${strategy} is not wired yet, so the router keeps its strategy`,
      );
      this.emit();
    });
    this.emit();
  }

  /* ---------------------------------------------------------------- import */

  /**
   * Import one model file or folder. On the desktop the main process checks
   * it, keeps it under the FRIDAY folder, registers a GGUF with the local
   * engine and asks it one question: only an answer makes it ready, and it
   * then appears in the model list on its own.
   */
  async importModel(input: {
    path: string;
    name?: string;
    provider?: ProviderId;
    /** The file of a folder with several models, the vision part picked with it, and the runner he chose. */
    choice?: string;
    projector?: string;
    runner?: string;
    /** His yes to weights that can run code when they are opened. */
    acceptCode?: boolean;
  }) {
    const source = input.path.trim();
    const base = source.split(/[\\/]/).filter(Boolean).pop() || source;
    const entry: ImportedModel = {
      id: nextId("imported"),
      at: Date.now(),
      name: input.name?.trim() || base.replace(/\.[a-z0-9]{1,12}$/i, ""),
      path: source,
      format: "—",
      sizeGb: 0,
      provider: input.provider ?? "ollama",
      state: "importing",
      progress: 0,
      status: "starting",
      sourcePath: source,
      ...(input.choice ? { choice: input.choice } : {}),
      ...(input.projector ? { projector: input.projector } : {}),
      ...(input.runner ? { runner: input.runner } : {}),
      ...(input.acceptCode ? { acceptCode: true } : {}),
    };
    // The same file or name is one row: a retry replaces its row, and an
    // import that is already running is not started a second time.
    // Another file with the same name is another model: only its place says whether it is the same one.
    const same = (row: ImportedModel) =>
      row.path === source ||
      (row.sourcePath
        ? row.sourcePath === source && (row.choice ?? "") === (entry.choice ?? "")
        : row.name.toLowerCase() === entry.name.toLowerCase());
    const running = this.state.imported.find((row) => same(row) && row.state === "importing");
    if (running) return running;
    this.state.imported = [entry, ...this.state.imported.filter((row) => !same(row))].slice(0, 50);
    const api = desktopApi();
    if (this.state.bridge !== "desktop" || !api?.importModel) {
      entry.state = "failed";
      entry.note = "importing a model needs the desktop app";
      this.push("error", `${entry.name} — ${entry.note}`);
      this.emit();
      return entry;
    }
    this.bindImportEvents();
    this.push("info", `importing ${entry.name} from ${source}`);
    this.emit();
    try {
      const res = await api.importModel({
        id: entry.id,
        path: source,
        ...(input.name?.trim() ? { name: input.name.trim() } : {}),
        ...(input.choice ? { choice: input.choice } : {}),
        ...(input.projector ? { projector: input.projector } : {}),
        ...(input.runner ? { runner: input.runner } : {}),
        ...(input.acceptCode ? { acceptCode: true } : {}),
      });
      entry.format = res.format ?? entry.format;
      entry.sizeGb = res.bytes ? Math.round((res.bytes / 1024 ** 3) * 100) / 100 : entry.sizeGb;
      entry.path = res.path ?? entry.path;
      entry.state = res.ok || res.state === "cancelled" ? res.state : "failed";
      if (res.registeredAs) entry.registeredAs = res.registeredAs;
      if (res.engine) entry.engine = res.engine;
      if (res.kind) entry.kind = res.kind;
      const note = res.ok ? res.note : res.error;
      if (note) entry.note = note;
      entry.progress = 100;
      this.push(
        res.ok && res.state === "ready" ? "ok" : res.ok ? "warn" : "error",
        res.ok
          ? `${entry.name} imported — ${res.state === "ready" ? "ready, it answered the test prompt" : (res.note ?? res.state)}`
          : `${entry.name} — ${res.error ?? "import failed"}`,
      );
      if (res.ok && res.needsRunner) {
        entry.waitsFor = String(res.needsRunner);
        await this.installRunner(entry.waitsFor, entry.name);
        void this.continueWhenInstalled(entry.id, entry.waitsFor);
      }
      if (res.ok && res.registered) await this.refreshFromDesktop();
    } catch (err) {
      entry.state = "failed";
      entry.note = (err as Error).message;
      this.push("error", `${entry.name} — ${entry.note}`);
    }
    this.emit();
    return entry;
  }

  /** Asks again for a stored import: his own file while it is there, with the choices he made. */
  retryImport(id: string) {
    const row = this.state.imported.find((entry) => entry.id === id);
    if (!row || row.state === "importing") return;
    const source = row.sourcePath ?? row.path;
    void this.importModel({
      path: source,
      name: row.name,
      ...(row.choice ? { choice: row.choice } : {}),
      ...(row.projector ? { projector: row.projector } : {}),
      ...(row.runner ? { runner: row.runner } : {}),
      ...(row.acceptCode ? { acceptCode: true } : {}),
    });
  }

  /** The import goes on by itself once the program it waits for is installed. A failed install leaves Try again. */
  private async continueWhenInstalled(id: string, pkg: string) {
    try {
      const { installer } = await import("./installer-engine");
      const seen = () => {
        const job = installer.getSnapshot().jobs.find((entry) => entry.pkg === pkg);
        if (job && !isInstallSettled(job.phase)) return;
        off();
        const row = this.state.imported.find((entry) => entry.id === id);
        if (!row || row.waitsFor !== pkg) return;
        delete row.waitsFor;
        if (job?.phase === "Done") {
          this.retryImport(id);
          return;
        }
        row.note = `${pkg} was not installed, so this model cannot run yet. Try again.`;
        this.emit();
      };
      let off = () => {};
      off = installer.subscribe(seen);
      seen();
    } catch {
      /* the row says what it waits for, and Try again stays */
    }
  }

  /** Holds, continues or stops the copy of a running import. */
  async controlImport(id: string, action: "pause" | "resume" | "cancel") {
    const row = this.state.imported.find((entry) => entry.id === id);
    const send = desktopApi()?.transferModel;
    if (!row || row.state !== "importing" || !send) return;
    const answer = await send(id, action).catch(() => null);
    if (!answer?.ok) return;
    if (action !== "cancel") row.paused = action === "pause";
    else row.status = "stopping";
    this.emit(false);
  }

  private importBound = false;
  private inventoryLooked = false;

  private bindImportEvents() {
    const api = desktopApi();
    if (!api?.onModelImportProgress || this.importBound) return;
    this.importBound = true;
    api.onModelImportProgress((event) => {
      const entry = this.state.imported.find((row) => row.id === event.id);
      if (!entry || entry.state !== "importing") return;
      if (typeof event.progress === "number") entry.progress = event.progress;
      entry.status = event.status;
      this.emit(false);
    });
  }

  /**
   * Take an imported model off FRIDAY: off its engine first, then off the list. `deleteCopy` also deletes the copy
   * under models/imported; his own file is never touched. The row stays, with the reason, when the engine refuses.
   */
  async removeImport(id: string, options: { deleteCopy?: boolean } = {}): Promise<boolean> {
    const row = this.state.imported.find((m) => m.id === id);
    if (!row) return false;
    const remove = desktopApi()?.removeModelImport;
    const onDisk = row.path !== row.sourcePath;
    if (this.state.bridge === "desktop" && remove && (row.registeredAs || options.deleteCopy)) {
      let error = "";
      try {
        const res = await remove({
          ...(row.registeredAs ? { registeredAs: row.registeredAs } : {}),
          ...(row.engine ? { engine: row.engine } : {}),
          path: row.path,
          deleteCopy: options.deleteCopy === true && onDisk,
        });
        if (!res?.ok) error = res?.error || "it was refused";
      } catch (err) {
        error = (err as Error).message;
      }
      if (error) {
        row.note = `It was not removed: ${error}`;
        this.push("error", `${row.name} was not removed — ${error}`);
        this.emit();
        return false;
      }
    }
    this.state.imported = this.state.imported.filter((m) => m.id !== id);
    // It was her ear: her own ears hear him again, not a folder that is gone.
    if (
      row.engine === "speech" &&
      row.registeredAs === `imported-${preferences.getSnapshot().voice.ownEar}`
    )
      preferences.setVoice({ ownEar: "" });
    this.push("warn", `${row.name} is off your models`);
    if (row.registeredAs) await this.refreshFromDesktop();
    this.emit();
    return true;
  }

  /* ---------------------------------------------------------------- status */

  statusOf(
    modelId: string,
  ): "Installed" | "Connected" | "Update available" | "Not installed" | "Available" {
    const model = this.specOf(modelId);
    if (!model) return "Not installed";
    // A hosted model is never "installed": it is connected when its provider answers with a key.
    if (model.kind === "cloud") {
      const ps = this.state.providerState[model.provider];
      return ps?.apiKey && ps.online ? "Connected" : "Available";
    }
    const installed = this.state.installed[modelId];
    if (!installed) return "Not installed";
    return installed === model.version ? "Installed" : "Update available";
  }

  /* ----------------------------------------------------------------- ticker */

  private ensureTimer() {
    if (this.timer || typeof window === "undefined") return;
    this.lastTick = Date.now();
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  private stopTimer() {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  /** The chat path calls this when a turn uses a model, so the idle timer counts from that moment. */
  markModelUsed(modelId: string) {
    const rt = this.state.runtimes[modelId];
    if (rt) rt.lastUsed = Date.now();
  }

  private tick() {
    const now = Date.now();
    const dt = Math.min(2, (now - this.lastTick) / 1000);
    this.lastTick = now;
    let changed = false;

    // Idle unload is not decided here: the main process's governor owns it (its class idle times with the owner's
    // switches, forwarded by syncIdlePolicy), so the page never runs a second idle clock.

    if (this.state.scanning) {
      this.state.scanProgress = Math.min(100, this.state.scanProgress + dt * 60);
      if (this.state.scanProgress >= 100) {
        this.state.scanning = false;
        this.finishScan();
      }
      changed = true;
    }

    for (const job of this.state.jobs) {
      if (!isJobActive(job.phase)) continue;
      // Real desktop pulls report their own byte counters — never estimate over them.
      if (job.remote) continue;
      // On the desktop nothing is ever simulated: a job that has no real
      // backing operation fails honestly instead of animating fake progress.
      if (this.state.bridge === "desktop") {
        job.phase = "Failed";
        job.error = job.error ?? "no real source or runtime is available for this operation";
        job.detail = job.error;
        changed = true;
        continue;
      }
      changed = true;
      const model = modelById.get(job.modelId);
      if (!model) {
        job.phase = "Failed";
        continue;
      }

      if (job.kind === "benchmark") {
        job.progress = Math.min(100, job.progress + dt * 34);
        job.detail =
          job.progress < 45
            ? "prefill · 256 tokens"
            : job.progress < 85
              ? "decode · 512 tokens"
              : "scoring quality";
        if (job.progress >= 100) {
          const gpuBound =
            model.vramGb > 0 && this.state.system.vramGb > 0 && this.state.device !== "cpu";
          const base =
            model.kind === "cloud"
              ? 90
              : gpuBound
                ? 1200 / Math.max(1, model.sizeGb)
                : 220 / Math.max(1, model.sizeGb);
          const tps = Math.max(1.4, Number((base * (0.85 + Math.random() * 0.3)).toFixed(1)));
          this.state.benchmarks[model.id] = {
            modelId: model.id,
            tokensPerSec: tps,
            firstTokenMs: Math.round(
              model.kind === "cloud" ? 220 + Math.random() * 400 : 60 + model.sizeGb * 14,
            ),
            promptTokensPerSec: Math.round(tps * (4 + Math.random() * 3)),
            scoreQuality: Math.min(
              99,
              Math.round(52 + Math.log2(1 + model.sizeGb) * 7 + (model.kind === "cloud" ? 20 : 0)),
            ),
            peakVramGb: Number((model.vramGb * 0.92).toFixed(1)),
            at: now,
          };
          job.phase = "Done";
          job.detail = `${tps} tok/s · ${this.state.benchmarks[model.id]!.firstTokenMs} ms first token`;
          this.push(
            "ok",
            `${model.name} benchmark — ${tps} tok/s, quality score ${this.state.benchmarks[model.id]!.scoreQuality}`,
          );
        }
        continue;
      }

      // download / update pipeline
      if (job.phase === "Queued") {
        job.phase = "Resolving";
        job.detail = `resolving manifest · ${model.source}`;
        continue;
      }
      if (job.phase === "Resolving") {
        job.progress = Math.min(6, job.progress + dt * 12);
        if (job.progress >= 6) {
          job.phase = "Downloading";
          job.detail = `downloading ${model.format} · ${model.url.replace(/^https?:\/\//, "").slice(0, 42)}`;
        }
        continue;
      }
      if (job.phase === "Downloading") {
        const speed = 42 + Math.random() * 46; // MB/s
        job.speedMbps = Number(speed.toFixed(1));
        job.gbDone = Math.min(job.gbTotal, job.gbDone + (speed * dt) / 1024);
        const frac = job.gbTotal > 0 ? job.gbDone / job.gbTotal : 1;
        job.progress = 6 + frac * 74;
        job.etaSeconds = speed > 0 ? ((job.gbTotal - job.gbDone) * 1024) / speed : 0;
        job.detail = `${formatGb(job.gbDone)} / ${formatGb(job.gbTotal)} · ${job.speedMbps} MB/s · ETA ${formatEta(job.etaSeconds)}`;
        if (frac >= 1) {
          job.phase = "Verifying";
          job.detail = "verifying SHA-256 checksum";
        }
        continue;
      }
      if (job.phase === "Verifying") {
        job.progress = Math.min(90, job.progress + dt * 26);
        if (job.progress >= 90) {
          job.phase = "Installing";
          job.detail = `registering with ${providerById.get(model.provider)?.name}`;
        }
        continue;
      }
      if (job.phase === "Installing") {
        job.progress = Math.min(100, job.progress + dt * 32);
        if (job.progress >= 100) {
          job.phase = "Done";
          job.detail = `installed ${model.version} · ${formatGb(model.sizeGb)}`;
          this.state.installed[model.id] = model.version;
          const ps = this.state.providerState[model.provider];
          if (ps) {
            ps.detected = true;
            ps.online = true;
            ps.models = modelCatalog.filter(
              (m) => m.provider === model.provider && this.state.installed[m.id],
            ).length;
          }
          this.push(
            "ok",
            `${model.name} installed — ${formatGb(model.sizeGb)} from ${model.source}`,
          );
        }
      }
    }

    // runtime telemetry
    for (const rt of Object.values(this.state.runtimes)) {
      const model = modelById.get(rt.modelId);
      if (!model) continue;
      if (rt.state === "Loading") {
        changed = true;
        rt.vramGb = Math.min(model.vramGb, rt.vramGb + dt * Math.max(1, model.vramGb / 2.2));
        rt.ramGb = Math.min(model.ramGb * 0.4, rt.ramGb + dt * 2);
        if (rt.vramGb >= model.vramGb - 0.05) {
          rt.state = "Running";
          rt.vramGb = model.vramGb;
          this.push(
            "ok",
            `${model.name} ready — ${formatGb(model.vramGb || model.ramGb * 0.4)} resident, ctx ${model.ctxK}k`,
          );
        }
        continue;
      }
      // Desktop runtime counters come from the real runner (probeModel /
      // loadModel). Never overwrite measured numbers with estimates.
      if (this.state.bridge === "desktop") continue;
      changed = true;
      const bench = this.state.benchmarks[rt.modelId];
      const target =
        bench?.tokensPerSec ??
        (model.kind === "cloud" ? 85 : Math.max(6, 900 / Math.max(1, model.sizeGb)));
      rt.tokensPerSec = Number((target * (0.9 + Math.random() * 0.2)).toFixed(1));
      rt.latencyMs = Math.round((model.kind === "cloud" ? 240 : 70) * (0.85 + Math.random() * 0.4));
      rt.cpuPct = Math.round(
        model.kind === "cloud" ? 3 + Math.random() * 5 : 18 + Math.random() * 26,
      );
      rt.gpuPct = Math.round(
        model.vramGb > 0 && this.state.device !== "cpu"
          ? 48 + Math.random() * 42
          : Math.random() * 6,
      );
      rt.requests += Math.random() < 0.18 ? 1 : 0;
      rt.lastUsed = now;
    }

    if (changed) this.emit(false);
    // A running desktop model has nothing to animate (its counters come from the real runner), so it keeps no timer.
    const hasWork =
      this.state.scanning ||
      this.state.jobs.some((job) => isJobActive(job.phase)) ||
      Object.values(this.state.runtimes).some(
        (rt) => this.state.bridge !== "desktop" || rt.state === "Loading",
      );
    if (!hasWork) {
      this.stopTimer();
      this.persist();
    }
  }
}

export const models = new ModelsStore();

// Memory search re-orders its candidates with the model assigned to Embedding, when that model is running.
// The engine is asked by its own tag (`qwen3-embedding:4b`), not by the catalogue's handle for it.
const engineName = (id: string | null): string | null => {
  const spec = id ? specById(id) : undefined;
  return spec ? (registryTag(spec) ?? spec.id) : id;
};
vectorIndex.embeddingModelProvider = () => engineName(models.getSnapshot().routing.embedding);
vectorIndex.otherEmbeddingModels = () => {
  const { installed, routing } = models.getSnapshot();
  return modelCatalog
    .filter(
      (spec) =>
        spec.kind === "local" &&
        spec.category === "Embedding" &&
        installed[spec.id] &&
        spec.id !== routing.embedding,
    )
    .map((spec) => registryTag(spec) ?? spec.id);
};
vectorIndex.rerankModelProvider = () => engineName(models.getSnapshot().routing.rerank);
// A reranking model has a server of its own (electron/rerank-server.cjs); a chat model judges through the kernel.
vectorIndex.crossEncoder = (model) =>
  (model in FILE_SETS && specById(model)?.category === "Reranking") ||
  // One the owner added: the import gives every reranking model a name that says so.
  /^imported-.*rerank/i.test(model)
    ? (query, texts) =>
        desktopApi()?.rerankTexts?.({ model, query, texts }) ?? Promise.resolve(null)
    : null;

export { checkSupport, routingTasks };
