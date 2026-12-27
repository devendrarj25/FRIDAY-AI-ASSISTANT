/**
 * FRIDAY · what the Local tab of the Models page decides (pure).
 *
 * The Local tab owns what is on this PC and what runs it: the installed list, what is loaded now, getting models,
 * the engines that serve them, adding your own and the system facts. This file holds the plain rules behind it so the
 * components only draw and call back, and so every rule is tested without a window:
 *   - which installed models the list shows (ears, voices and the speech helpers stay in the Voice tab);
 *   - what a row's primary button and More menu offer, and the honest reason when an item cannot run;
 *   - the engine chips (Ollama, LM Studio, llama.cpp ...) and which launcher buttons make sense in each state;
 *   - the loaded-model rows of Live Runtime (size, GPU or CPU, context, idle timer);
 *   - the one-line captions that say what a button does.
 *
 * Nothing here calls the router, an engine or a firewall. A model is only "loaded" when the engine reported it, and an
 * action the desktop cannot do says so instead of looking like it worked. Local models are never blocked by a firewall.
 */
import type { ModelChip, RowChips } from "./model-chips";
import type { ModelRowData, MoreActionId, RowPrimaryKind } from "./model-row-data";
import type { ModelSpec } from "./model-catalog";
import type { ModelKind } from "./model-sections";
import type { RunnerModel } from "./desktop";
import { isProgramRow } from "./model-runners";
import { canRetryMain, placeOf, runnerChoices, runnerName } from "./runners-view";

/* ------------------------------------------------------------- installed list */

export type InstalledKind = "all" | "chat" | "vision" | "embedding" | "image" | "own";

/** The kind filter of the installed list. Ears and voices are not here: they live in the Voice tab. */
export const INSTALLED_KINDS: ReadonlyArray<{ key: InstalledKind; label: string }> = [
  { key: "all", label: "All" },
  { key: "chat", label: "Chat" },
  { key: "vision", label: "Vision" },
  { key: "embedding", label: "Embedding" },
  { key: "image", label: "Image" },
  { key: "own", label: "Your own" },
];

export const EARS_VOICES_LINE = "Ears and voices are in Voice.";

/** The Local tab does not pin an engine per model: say what really decides it. */
export const ENGINE_CHOICE_LINE =
  "FRIDAY runs each model on llama.cpp when it can, else on the next runner that fits. To pin one model for chat, use Chat, Manual.";

export type ListedKind = "chat" | "embedding" | "image" | "voice";

/** Which filter a catalogue category belongs to. Speech categories are the Voice tab's. */
export function installedKindOf(category: ModelSpec["category"]): ListedKind {
  switch (category) {
    case "Embedding":
    case "Reranking":
      return "embedding";
    case "Image":
      return "image";
    case "Speech to Text":
    case "Text to Speech":
      return "voice";
    default:
      return "chat";
  }
}

/**
 * A model of FRIDAY's own speech stack (ears, voices, the helpers around them): the Voice tab lists these. It is the
 * ids of the speech stack plus every speech-to-text or text-to-speech catalogue row, so an ear or a voice that the stack
 * list does not name (a larger Whisper, Piper, Vosk) still stays out of every Local list.
 */
export const isVoiceStackModel = (
  id: string,
  voiceIds: ReadonlySet<string>,
  category?: ModelSpec["category"],
): boolean => voiceIds.has(id) || (category !== undefined && installedKindOf(category) === "voice");

/** Whether an installed model belongs under a filter: a vision model also chats, and "Your own" is what he added. */
function inKind(spec: ModelSpec, kind: InstalledKind): boolean {
  if (kind === "all") return true;
  if (kind === "own") return spec.origin === "imported";
  if (kind === "vision") return spec.category === "Vision" || spec.caps.includes("vision");
  const listed = installedKindOf(spec.category);
  // An own speech model is no part of FRIDAY's voice stack, so it is listed here and nowhere else.
  return listed === kind;
}

/**
 * The installed models the list shows: what is on this PC, without the speech stack, narrowed by kind and search.
 * The order is the catalogue's, so the list does not jump while something loads.
 */
export function installedModels(
  catalog: readonly ModelSpec[],
  input: {
    installed: Readonly<Record<string, string | null>>;
    voiceIds: ReadonlySet<string>;
    kind: InstalledKind;
    query: string;
  },
): ModelSpec[] {
  const q = input.query.trim().toLowerCase();
  return catalog.filter((spec) => {
    if (spec.kind !== "local" || !input.installed[spec.id]) return false;
    if (!spec.origin && isVoiceStackModel(spec.id, input.voiceIds, spec.category)) return false;
    if (!inKind(spec, input.kind)) return false;
    if (!q) return true;
    return `${spec.name} ${spec.provider} ${spec.category} ${spec.params} ${spec.format} ${spec.license}`
      .toLowerCase()
      .includes(q);
  });
}

/** How many of the installed models (speech stack left out) belong to each kind, for the tab badge and the header. */
export function installedCounts(
  catalog: readonly ModelSpec[],
  installed: Readonly<Record<string, string | null>>,
  voiceIds: ReadonlySet<string>,
): Record<InstalledKind, number> {
  const all = installedModels(catalog, { installed, voiceIds, kind: "all", query: "" });
  const count = (kind: InstalledKind) => all.filter((spec) => inKind(spec, kind)).length;
  return {
    all: all.length,
    chat: count("chat"),
    vision: count("vision"),
    embedding: count("embedding"),
    image: count("image"),
    own: count("own"),
  };
}

/** The word chip a memory or image model carries: who reads its job, so "not used yet" is never hidden. */
export function jobWordFor(
  kind: ListedKind,
  effects: { embedding: string; image: string },
): string {
  if (kind === "embedding") return `job: ${effects.embedding}`;
  if (kind === "image") return `job: ${effects.image}`;
  return "";
}

/* ------------------------------------------------------------ row state chips */

const NOT_LOADED: ModelChip = {
  kind: "state",
  label: "Not loaded",
  detail: "",
  text: "Not loaded",
  tone: "muted",
  icon: "archive",
  reason: "It is on this PC and loads when a turn needs it.",
};

const runnerStoppedChip = (engine: string): ModelChip => ({
  kind: "state",
  label: "Runner stopped",
  detail: "",
  text: "Runner stopped",
  tone: "warning",
  icon: "plug-zap",
  reason: `${engine || "The engine"} is not running. Start it in Engines and launchers, then the model can load.`,
});

/**
 * The state chip of an installed row. The shared vocabulary says "Ready" for any installed model; on this tab the
 * difference that matters is whether it is in memory now, and whether the engine that serves it is up.
 */
export function installedStateChips(
  base: RowChips,
  input: { loaded: boolean; runnerStopped: boolean; engine: string },
): RowChips {
  const label = base.state.label;
  // Updates, downloads and failures keep the shared chip: they are what the owner has to act on.
  if (label !== "Ready" && label !== "Active" && label !== "Not installed") return base;
  if (input.runnerStopped && !input.loaded) {
    const state = runnerStoppedChip(input.engine);
    return { ...base, state, reasonLine: state.reason, usable: false };
  }
  if (label === "Not installed") return base;
  if (!input.loaded && label === "Ready") {
    return { ...base, state: NOT_LOADED, reasonLine: "", usable: true };
  }
  return base;
}

/* --------------------------------------------------------------- row actions */

export type RowActionKind = "use" | "load" | "update" | "download" | "connect";

export type PlannedPrimary = {
  kind: RowPrimaryKind;
  action: RowActionKind;
  disabled?: boolean;
  reason?: string;
};

export type PlannedMenuItem = {
  id: MoreActionId;
  disabled?: boolean;
  reason?: string;
  checked?: boolean;
  label?: string;
  /** One more line of the delete question. */
  ask?: string;
};

export type InstalledPlanInput = {
  spec: Pick<ModelSpec, "id" | "name" | "category" | "url" | "origin">;
  /** `models.statusOf(id)`. */
  status: "Installed" | "Connected" | "Update available" | "Not installed" | "Available";
  downloading: boolean;
  loaded: boolean;
  keptLoaded: boolean;
  /** The desktop can keep a list of models loaded. */
  keepSupported: boolean;
  /** Real desktop app, or the preview with simulated numbers. */
  bridge: "desktop" | "simulated";
  /** Its runner has a command to load and probe this model (an engine tag of the chain). */
  hasTag: boolean;
  /** The desktop exposes the probe call. */
  canProbe: boolean;
  /** The router's live row for this model, when the engine reported it. */
  chat: { usable: boolean; reason: string; inUse: boolean; known: boolean } | null;
  runnerStopped: boolean;
  hidden: boolean;
  voiceStack: boolean;
  /** Why Delete cannot run here (another program holds the model), or nothing. */
  deleteReason?: string;
  /** The model as its runner reports it (`runners:state`), when a runner of the chain serves it. */
  served?: RunnerModel | null;
};

export const NO_LOAD_COMMAND =
  "This engine loads the model when a turn needs it. There is no load command here.";
export const NEEDS_DESKTOP = "This runs in the FRIDAY desktop app on this PC.";

/** Whether Load, Test and Benchmark are real for this model: the desktop probes an engine tag, the preview simulates. */
function loadIssue(input: Pick<InstalledPlanInput, "bridge" | "hasTag" | "canProbe">): string {
  if (input.bridge === "simulated") return "";
  if (!input.canProbe) return NEEDS_DESKTOP;
  if (!input.hasTag) return NO_LOAD_COMMAND;
  return "";
}

/** The primary button of an installed row, or null when the row needs none. */
export function planInstalledPrimary(input: InstalledPlanInput): PlannedPrimary | null {
  const kind = installedKindOf(input.spec.category);
  if (input.status === "Update available") {
    return {
      kind: "update",
      action: "update",
      ...(input.downloading
        ? { disabled: true, reason: "A download is running. Open Activity to follow it." }
        : {}),
    };
  }
  if (input.downloading) {
    return {
      kind: "download",
      action: "download",
      disabled: true,
      reason: "A download is running. Open Activity to follow it.",
    };
  }
  const issue = loadIssue(input);
  if (!input.loaded) {
    if (input.runnerStopped) {
      return {
        kind: "load",
        action: "load",
        disabled: true,
        reason: "The engine is stopped. Start it in Engines and launchers first.",
      };
    }
    return { kind: "load", action: "load", ...(issue ? { disabled: true, reason: issue } : {}) };
  }
  // Loaded: a chat model can be used for chat; a memory or image model has nothing more to press.
  if (kind !== "chat") return null;
  const chat = input.chat;
  if (!chat || !chat.known) {
    return {
      kind: "use",
      action: "use",
      disabled: true,
      reason: "The router has not listed this model yet. Press Detect models.",
    };
  }
  if (!chat.usable) {
    return { kind: "use", action: "use", disabled: true, reason: chat.reason };
  }
  return { kind: "use", action: "use" };
}

/** The More menu of an installed row: everything that manages the model on this PC, nothing that picks it for chat. */
export function planInstalledMenu(input: InstalledPlanInput): PlannedMenuItem[] {
  const issue = loadIssue(input);
  const items: PlannedMenuItem[] = [];
  items.push({ id: "test", ...(issue ? { disabled: true, reason: issue } : {}) });
  items.push({ id: "details" });
  if (input.loaded) {
    items.push({ id: "unload" });
  } else if (!input.runnerStopped) {
    items.push({ id: "load", ...(issue ? { disabled: true, reason: issue } : {}) });
  }
  if (input.keepSupported) {
    items.push({
      id: "keep-loaded",
      checked: input.keptLoaded,
      ...(input.keptLoaded ? { label: "Release after idle" } : {}),
    });
  }
  if (input.served) items.push(...planRunnerItems(input.served, input.loaded));
  items.push({ id: "benchmark", ...(issue ? { disabled: true, reason: issue } : {}) });
  // A model the owner added or found has no page of its own in the catalogue.
  if (input.spec.url) items.push({ id: "official-source" });
  items.push({
    id: "hide",
    label: input.hidden ? "Show in pickers" : "Hide from pickers",
  });
  items.push({
    id: "delete",
    ...(input.voiceStack
      ? { disabled: true, reason: "Part of the voice stack. Manage voice files in the Voice tab." }
      : input.downloading
        ? { disabled: true, reason: "A download is running for this model." }
        : input.deleteReason
          ? { disabled: true, reason: input.deleteReason }
          : input.served?.source === "ollama"
            ? { ask: "Its file lies in Ollama's folder, so it is removed from Ollama too." }
            : {}),
  });
  return items;
}

/** The runner items of a row: the next runner that can take the model, and another try on the main one after a failure. */
export function planRunnerItems(served: RunnerModel, loaded = false): PlannedMenuItem[] {
  const items: PlannedMenuItem[] = [];
  const fits = runnerChoices(served);
  const next = fits[(fits.indexOf(served.runner) + 1) % fits.length];
  if (next && next !== served.runner)
    items.push({
      id: "runner",
      label: `Run on ${runnerName(next)}`,
      ...(loaded ? { reason: "It is unloaded first and loads there when a turn needs it." } : {}),
    });
  if (canRetryMain(served)) items.push({ id: "retry-runner", label: "Try llama.cpp again" });
  return items;
}

/** The runner the "Run on ..." item moves a model to: "" when it goes back to FRIDAY's own order. */
export function nextRunnerPick(served: RunnerModel, main = "llamacpp"): string {
  const fits = runnerChoices(served);
  const next = fits[(fits.indexOf(served.runner) + 1) % fits.length] ?? main;
  return next === main ? "" : next;
}

export type CatalogPlanInput = {
  spec: Pick<ModelSpec, "id" | "name" | "kind" | "provider" | "category" | "url">;
  status: InstalledPlanInput["status"];
  downloading: boolean;
  /** Cloud rows: the provider has a stored key and answers. */
  providerConnected: boolean;
  /** Local rows: the desktop can download at all (a real source or the preview). */
  fit: "fits" | "slow" | "wont-fit" | null;
  /** Local rows: why nothing on this PC runs the model (config/model-runners.json), or nothing. */
  noRunner?: string;
};

/** The primary button of a catalogue row: Download or Update for a local model, Connect for a hosted one. */
export function planCatalogPrimary(input: CatalogPlanInput): PlannedPrimary | null {
  if (input.spec.kind === "cloud") {
    return input.providerConnected ? null : { kind: "connect", action: "connect" };
  }
  if (input.status === "Update available") {
    return {
      kind: "update",
      action: "update",
      ...(input.downloading ? { disabled: true, reason: "A download is running." } : {}),
    };
  }
  if (input.status === "Installed" || input.noRunner) return null;
  return {
    kind: "download",
    action: "download",
    ...(input.downloading ? { disabled: true, reason: "A download is running." } : {}),
  };
}

/** The catalogue row menu: facts and the official page. Managing an installed model is on the Installed list. */
export function planCatalogMenu(): PlannedMenuItem[] {
  return [{ id: "details" }, { id: "official-source" }];
}

/* ---------------------------------------------------------------- test result */

/** The sentence a Test shows under the row. */
export function testResultLine(run: {
  ok: boolean;
  error?: string | undefined;
  latencyMs?: number | null | undefined;
  tokensPerSec?: number | null | undefined;
}): string {
  if (!run.ok) return `It did not answer: ${run.error || "no reason was given"}.`;
  const parts: string[] = [];
  if (typeof run.latencyMs === "number" && run.latencyMs > 0) {
    parts.push(
      `${run.latencyMs >= 1000 ? `${(run.latencyMs / 1000).toFixed(1)} s` : `${Math.round(run.latencyMs)} ms`}`,
    );
  }
  if (typeof run.tokensPerSec === "number" && run.tokensPerSec > 0) {
    parts.push(`${Math.round(run.tokensPerSec * 10) / 10} tok/s`);
  }
  return `It answered the test prompt${parts.length ? ` (${parts.join(", ")})` : ""}.`;
}

/* ------------------------------------------------------------------- engines */

export type RunnerLive = {
  id: string;
  name: string;
  running: boolean;
  /** Is the program on this PC? Null or absent when the desktop has no way to see it. */
  installed?: boolean | null;
  canStart: boolean;
  servable: number;
  models: number;
  state: "serving" | "not-loaded" | "runner-stopped" | "runner-not-installed" | "failed";
  line: string;
  /** The models it can be started with, when there are several, and whether one has to be named. */
  startModels?: readonly { path: string; name: string }[];
  needsModel?: boolean;
};

export type EngineChipTone = "accent" | "primary" | "warning" | "destructive" | "muted";

export type EngineChip = {
  id: string;
  name: string;
  /** The words on the chip: "serving", "stopped", "not running" (nobody can see whether it is installed), "not found", "no model loaded", "failed", or "unknown". */
  label: string;
  tone: EngineChipTone;
  /** A Start button belongs on it: the engine is installed, stopped and can be launched. */
  canStart: boolean;
};

/**
 * What the desktop cannot see itself (Jan, KoboldCpp: programs with no command) the Install Manager's scan knows: an
 * engine it did not find is not installed, and never "stopped".
 */
export function withInstallScan(live: RunnerLive, scan: string | null | undefined): RunnerLive {
  if (scan !== "Not installed" || live.running || live.canStart || live.installed != null)
    return live;
  return {
    ...live,
    installed: false,
    state: "runner-not-installed",
    line: `${live.name} is not installed on this PC.`,
  };
}

/** One chip per launcher in the config, from the status the desktop read. Unknown until the first read. */
export function engineChips(
  runners: ReadonlyArray<{ id: string; name: string }>,
  live: { runners: readonly RunnerLive[] } | null,
): EngineChip[] {
  return runners.map((runner) => {
    const row = live?.runners.find((entry) => entry.id === runner.id);
    if (!row) {
      return { id: runner.id, name: runner.name, label: "unknown", tone: "muted", canStart: false };
    }
    switch (row.state) {
      case "serving":
        return {
          id: runner.id,
          name: runner.name,
          label: "serving",
          tone: "accent",
          canStart: false,
        };
      case "not-loaded":
        return {
          id: runner.id,
          name: runner.name,
          label: "no model loaded",
          tone: "primary",
          canStart: false,
        };
      case "runner-stopped":
        return {
          id: runner.id,
          name: runner.name,
          label: row.canStart || row.installed ? "stopped" : "not running",
          tone: row.canStart || row.installed ? "warning" : "muted",
          canStart: row.canStart,
        };
      case "failed":
        return {
          id: runner.id,
          name: runner.name,
          label: "failed",
          tone: "destructive",
          canStart: row.canStart,
        };
      default:
        return {
          id: runner.id,
          name: runner.name,
          label: "not found",
          tone: "muted",
          canStart: false,
        };
    }
  });
}

export type RunnerActionId =
  "download" | "check" | "install" | "start" | "stop" | "open" | "uninstall";

/**
 * Which launcher buttons a tile shows. With no live status (the preview, or before the first read) nothing is known, so
 * only what is always true is offered: its page, its newest release and its install. With a status, the tile shows what makes sense: a running engine can be opened, checked and
 * stopped; a stopped one started when FRIDAY can start it; one that is not installed is installed, or downloaded from its page when FRIDAY has no
 * installer for it.
 */
export function runnerActionsFor(live: RunnerLive | null, hasInstaller: boolean): RunnerActionId[] {
  if (!live) return hasInstaller ? ["open", "check", "install"] : ["download", "open", "check"];
  switch (live.state) {
    case "serving":
    case "not-loaded":
      return ["open", "check", "stop", "uninstall"];
    case "runner-stopped":
    case "failed":
      return live.canStart
        ? ["start", "open", "check", "uninstall"]
        : live.installed
          ? ["open", "check", "uninstall"]
          : ["open", "check"];
    default:
      return hasInstaller ? ["install", "open", "check"] : ["download", "open", "check"];
  }
}

/* -------------------------------------------------------------- live runtime */

export type ResidentRow = {
  id: string;
  role?: string | null;
  inUse?: boolean;
  pinned?: boolean;
  idleMs?: number;
  ttlMs?: number | null;
};

export type RuntimeInput = {
  modelId: string;
  state: string;
  vramGb: number;
  ramGb: number;
  tokensPerSec: number;
};

export type LoadedRow = {
  id: string;
  name: string;
  /** "4.7 GB", or "" when the engine did not say. */
  size: string;
  device: "GPU" | "CPU" | "GPU + CPU" | "";
  ctx: string;
  /** "unloads in 4 min", "kept loaded", or "". */
  idle: string;
  kept: boolean;
  tokensPerSec: number;
  /** "llama.cpp", "Ollama" ..., or "" when no runner reports it. */
  runner: string;
};

const gbText = (n: number) =>
  n > 0 ? `${n >= 10 ? Math.round(n) : Math.round(n * 10) / 10} GB` : "";

/** "unloads in 4 min" from the governor's idle and time-to-live, or "" when either is not known. */
export function unloadsInLine(
  idleMs: number | undefined,
  ttlMs: number | null | undefined,
): string {
  if (typeof ttlMs !== "number" || ttlMs <= 0 || typeof idleMs !== "number") return "";
  const left = Math.max(0, ttlMs - idleMs);
  const minutes = Math.max(1, Math.round(left / 60_000));
  return `unloads in ${minutes} min`;
}

/** Where a model sits in memory, from the split the engine reported. */
export function deviceOf(vramGb: number, ramGb: number): LoadedRow["device"] {
  if (vramGb > 0 && ramGb > 0.05) return "GPU + CPU";
  if (vramGb > 0) return "GPU";
  if (ramGb > 0) return "CPU";
  return "";
}

/**
 * The rows of Live Runtime: every model the engine reports in memory (the runtimes the page keeps) plus any the resource
 * governor holds that the page does not know by name. `nameOf` and `ctxOf` read the catalogue; `matchResident` finds the
 * governor's row for a catalogue id (it lists models by engine tag).
 */
export function loadedRows(input: {
  runtimes: readonly RuntimeInput[];
  resident: readonly ResidentRow[];
  keptIds: readonly string[];
  nameOf: (id: string) => string;
  ctxOf: (id: string) => number;
  /** The model as its runner reports it, when one of the chain serves it. */
  servedOf?: (id: string) => RunnerModel | null;
  matchResident: (id: string, resident: readonly ResidentRow[]) => ResidentRow | null;
  isKnownResident: (resident: ResidentRow) => boolean;
}): LoadedRow[] {
  const rows: LoadedRow[] = [];
  const seen = new Set<ResidentRow>();
  for (const rt of input.runtimes) {
    if (rt.state !== "Running" && rt.state !== "Loading") continue;
    const res = input.matchResident(rt.modelId, input.resident);
    if (res) seen.add(res);
    const kept = input.keptIds.includes(rt.modelId) || res?.pinned === true;
    const ctx = input.ctxOf(rt.modelId);
    const served = input.servedOf?.(rt.modelId) ?? null;
    rows.push({
      id: rt.modelId,
      name: input.nameOf(rt.modelId),
      size: rt.state === "Loading" ? "loading" : gbText(rt.vramGb + rt.ramGb),
      device:
        rt.state === "Loading" ? "" : placeOf(served?.placement) || deviceOf(rt.vramGb, rt.ramGb),
      ctx: ctx > 0 ? `ctx ${Math.round(ctx * 1024)}` : "",
      idle: kept ? "kept loaded" : unloadsInLine(res?.idleMs, res?.ttlMs),
      kept,
      tokensPerSec: rt.tokensPerSec,
      runner: served ? runnerName(served.runner) : "",
    });
  }
  for (const res of input.resident) {
    if (seen.has(res) || input.isKnownResident(res)) continue;
    rows.push({
      id: res.id,
      name: input.nameOf(res.id),
      size: "",
      device: "",
      ctx: "",
      runner: "",
      idle: res.pinned ? "kept loaded" : unloadsInLine(res.idleMs, res.ttlMs),
      kept: res.pinned === true,
      tokensPerSec: 0,
    });
  }
  return rows;
}

/** The two bars of Live Runtime, as 0 to 100 with their detail lines. A value that is not known is not drawn as 0. */
export function memoryBars(input: {
  vramUsedGb: number;
  vramTotalGb: number;
  gpu: string;
  storageGb: number;
  diskFreeGb: number;
}): {
  vram: { percent: number; detail: string } | null;
  storage: { percent: number; detail: string } | null;
} {
  const vram =
    input.vramTotalGb > 0
      ? {
          percent: Math.min(100, Math.round((input.vramUsedGb / input.vramTotalGb) * 100)),
          detail: `${Math.round(input.vramUsedGb * 10) / 10} / ${input.vramTotalGb} GB${input.gpu ? ` on ${input.gpu}` : ""}`,
        }
      : null;
  const storage =
    input.diskFreeGb > 0
      ? {
          percent: Math.min(100, Math.round((input.storageGb / input.diskFreeGb) * 100)),
          detail: `${gbText(input.storageGb) || "0 GB"} of models, ${input.diskFreeGb} GB free disk`,
        }
      : null;
  return { vram, storage };
}

/* ------------------------------------------------------------------ captions */

/** One line under the search buttons, so each button says what it does. */
export const SEARCH_CAPTION =
  "Search online looks in the public model index. Latest lists newest releases. AI refresh asks a cloud model for current picks, each one verified.";

export const SEARCH_ONLINE_NEEDS_DESKTOP = "Search online needs the desktop app and a connection.";
export const AI_REFRESH_NEEDS_DESKTOP = "AI refresh needs the desktop app and a cloud provider.";

/** The Device note: the choice is planning only, the real graphics choice lives in Settings. */
export const DEVICE_NOTE =
  "Device note: planning only. The real graphics choice is in Settings, Performance.";

/** What "Check system" read, as the one line the page uses. */
export function systemFacts(
  system: {
    os: string;
    cpu: string;
    cores: number;
    ramGb: number;
    gpu: string;
    vramGb: number;
    cuda: string | null;
    diskFreeGb: number;
    probedAt: number | null;
  },
  device: string,
): Array<[string, string]> {
  const measured = Boolean(system.probedAt);
  return [
    ["Operating system", system.os || "unknown"],
    ["CPU", measured && system.cpu ? `${system.cpu} · ${system.cores} threads` : "unknown"],
    ["System RAM", measured && system.ramGb ? `${system.ramGb} GB` : "unknown"],
    ["GPU", system.gpu || "unknown"],
    ["VRAM", measured && system.vramGb ? `${system.vramGb} GB` : "unknown"],
    ["Accelerator", system.cuda ?? "unknown"],
    ["Free disk", measured && system.diskFreeGb ? `${system.diskFreeGb} GB` : "unknown"],
    ["Execution device", device],
    ["Probed", system.probedAt ? new Date(system.probedAt).toLocaleTimeString() : "not yet"],
  ];
}

/* ----------------------------------------------------------- inventory phase */

export type InventoryPhase = {
  phase: "preview" | "loading" | "error" | "ready";
  /** The reason the last read failed, when it did. */
  error: string;
};

/**
 * Where the first read of what is on this PC stands, for the lists that draw from it. The preview (no desktop app) has
 * nothing to read; on the desktop the list says loading until the first read lands, and shows the failure with Retry
 * when the newest read in the activity log failed. `log` is newest first, as the engine keeps it.
 */
export function inventoryPhase(input: {
  bridge: "desktop" | "simulated";
  lastScanAt: number | null;
  log: ReadonlyArray<{ line: string }>;
}): InventoryPhase {
  if (input.bridge !== "desktop") return { phase: "preview", error: "" };
  for (const entry of input.log) {
    if (entry.line.startsWith("provider scan failed")) {
      return {
        phase: "error",
        error: entry.line.replace(/^provider scan failed\s*[—-]\s*/, "") || "the scan failed",
      };
    }
    if (entry.line.startsWith("scan complete")) return { phase: "ready", error: "" };
  }
  return { phase: input.lastScanAt ? "ready" : "loading", error: "" };
}

/* ------------------------------------------------------------ catalogue scopes */

export type CatalogPoolScope = "local" | "cloud";

/** The list a scope draws from: local models to get (without the speech stack) or the cloud catalogue. */
export function catalogPool(
  catalog: readonly ModelSpec[],
  scope: CatalogPoolScope,
  voiceIds: ReadonlySet<string>,
): ModelSpec[] {
  return catalog.filter(
    (spec) =>
      spec.kind === scope &&
      !isProgramRow(spec.id) &&
      !(scope === "local" && isVoiceStackModel(spec.id, voiceIds, spec.category)),
  );
}

/** Whether a catalogue model belongs under one of the kinds of Get models (`MODEL_KINDS`). Ears and voices have lists of their own. */
export function inModelKind(spec: ModelSpec, kind: ModelKind | "all"): boolean {
  switch (kind) {
    case "all":
      return true;
    case "chat":
      return spec.category === "Chat" || spec.category === "Multimodal";
    case "coding":
      return spec.category === "Coding" || spec.category === "Reasoning";
    case "vision":
      return (
        spec.category === "Vision" || spec.category === "Multimodal" || spec.caps.includes("vision")
      );
    case "memory":
      return spec.category === "Embedding" || spec.category === "Reranking";
    case "images":
      return spec.category === "Image";
    default:
      return false;
  }
}

/** The summary of an empty catalogue search: it points at the one next step. */
export const CATALOG_EMPTY_LINE = "No model matches. Press Enter to search online.";

/** What FRIDAY Core is doing, in one sentence: the Engines panel shows it and Settings > Brain reads it out. */
export function coreLine(input: {
  desktop: boolean;
  error: string | null | undefined;
  status: {
    installed: boolean;
    running: boolean;
    ready: boolean;
    fridayName?: string | null | undefined;
    variant?: string | null | undefined;
  } | null;
  on: boolean;
}): string {
  const { status } = input;
  if (!input.desktop)
    return "Offline: open the FRIDAY desktop app to apply this switch and see Core status.";
  if (input.error && !status) return `Core status could not be read: ${input.error}`;
  if (!status) return "Reading Core status…";
  if (!status.installed)
    return "Not installed yet. Until Core is installed, FRIDAY keeps using her current brain.";
  const name = status.fridayName || "FRIDAY Core";
  const variant = status.variant ? ` (${status.variant})` : "";
  if (status.ready) return `${name}${variant}: running and ready`;
  if (status.running) return `${name}${variant}: starting`;
  return `${name}${variant}: installed, ${input.on ? "starting soon" : "off"}`;
}
