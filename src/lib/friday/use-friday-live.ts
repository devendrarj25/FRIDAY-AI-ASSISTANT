/**
 * Derives FRIDAY's REAL live state for the main window.
 *
 * Everything here is a pure projection of the brain store, the models store, the task ledger, the capability list, the
 * voice engine and the three numbers of the main process (hud-facts.ts). There is no simulated activity: a card is only
 * "working" while something real is happening in the store that owns it, and a value nobody has read yet is a dash.
 *
 * One store of the page derives it (`liveStore`). What starts or ends (a run, a trace step, an approval, a voice phase)
 * is published at once; what only counts (progress, the length of an answer, totals) at most every PUBLISH_MS. Each
 * reader takes its own part, so a card that did not change draws nothing.
 */

import { createContext, useContext, useRef, useSyncExternalStore } from "react";
import { assistantLive } from "./assistant-live";
import type { StageId } from "./brain-catalog";
import { brain, type BrainState, type Run } from "./brain-engine";
import type { CapabilityCardIndex } from "./capability-feed";
import { capabilityCards } from "./capability-trees";
import { toolTitle } from "./chat-turn";
import { hudFactsStore, NO_FACTS, type HudFacts } from "./hud-facts";
import { specById } from "./model-catalog";
import { models, type ModelsState } from "./models-engine";
import { preferences } from "./preferences";
import { shallowEqual } from "./use-assistant-mode";
import { memoryRows } from "./memory-list";
import { memory } from "./self/memory-engine";
import { ledger, type LedgerState } from "./self/task-ledger";
import { setWorkInFlight } from "./perf-governor";
import { namedSpeakerLine } from "./ear-lines";
import { earIntentLine } from "./voice-health";
import { voicePhaseFromState, type VoicePhase, type VoiceState } from "./voice-state";
import { describeActivity } from "./brain/live-activity";
import type { TurnTraceStep } from "./brain/turn-trace";

export type ComponentId =
  | "brain"
  | "intent"
  | "planner"
  | "agent"
  | "skill"
  | "tool"
  | "plugin"
  | "module"
  | "model"
  | "memory"
  | "workflow"
  | "task"
  | "result"
  | "verification";

/** A single truthful readout line inside a component box. */
export type LiveDetail = { k: string; v: string };

export type NodeState = "idle" | "listening" | "working" | "speaking" | "done" | "blocked";

export type LiveComponent = {
  id: ComponentId;
  label: string;
  tone: string;
  side: "left" | "right";
  active: boolean;
  /** Real per-node lifecycle state. */
  state: NodeState;
  /** What it says at rest, in full: the wide cards and the tooltip. */
  status: string;
  /** What it says now in at most SHORT_CHARS characters (a name may be longer and ends in an ellipsis): the small cards. */
  short: string;
  /** Per-component real readouts (only facts present in the stores). */
  details: LiveDetail[];
  /** When it last really did something, for the age label. The label ticks without a render. */
  activeAt?: number | undefined;
  /** Extra lines shown only while the component is actually working. */
  action?: string | undefined;
  progress?: number | undefined;
};

export type { VoicePhase } from "./voice-state";

/** Every field of the card, so a field added later is compared too; readout lines by their text. */
function sameComponent(a: LiveComponent, b: LiveComponent): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof LiveComponent>;
  for (const key of keys) if (key !== "details" && a[key] !== b[key]) return false;
  return (
    a.details.length === b.details.length &&
    a.details.every((d, i) => d.k === b.details[i]?.k && d.v === b.details[i]?.v)
  );
}

/**
 * Structural sharing for the HUD cards. The brain emits on every tick of a run (a stage's clock moves), and each
 * emit derives every card again. A card whose fields did not change keeps its previous object, so the memoised card
 * skips its render, and when no card changed the previous array itself comes back: a progress tick touches only the
 * card that shows the progress.
 */
export function shareComponents(
  previous: readonly LiveComponent[] | null,
  next: LiveComponent[],
): LiveComponent[] {
  if (!previous) return next;
  const byId = new Map(previous.map((c) => [c.id, c]));
  let changed = previous.length !== next.length;
  const shared = next.map((c, i) => {
    const old = byId.get(c.id);
    if (old && sameComponent(old, c)) {
      if (previous[i] !== old) changed = true;
      return old;
    }
    changed = true;
    return c;
  });
  return changed ? shared : (previous as LiveComponent[]);
}

export type FridayLive = {
  busy: boolean;
  awaitingApproval: boolean;
  /** Real current action, e.g. "Reading report.pdf". */
  action: string;
  /** Real emotional state derived from what FRIDAY is actually doing. */
  emotion: string;
  /** " · step 4" while a run records its steps, else nothing. */
  step: string;
  stageLabel: string;
  progress: number;
  voice: VoicePhase;
  components: LiveComponent[];
  /** The small real numbers of the status row. */
  session: {
    runs: number;
    /** Tokens of every model today; null while the ledger was not read. */
    tokens: number | null;
    /** The median of the last finished turns, 0 before the first one. */
    avgMs: number;
    errors: number;
    tasks: number;
  };
};

/** The longest value a small card shows without cutting it. */
export const SHORT_CHARS = 16;
/** A value that was never read: never a zero. */
export const DASH = "—";

/**
 * Which cards a kind of real work uses, by the node of the trace step that runs (turn-trace.ts). The longest match
 * wins. A step that is only FRIDAY's own thinking lights the Brain alone, which is on for the whole run.
 */
const NODE_CARDS: readonly (readonly [prefix: string, cards: readonly ComponentId[]])[] = [
  ["thinking.intent", ["intent"]],
  ["thinking.understand", ["intent"]],
  ["thinking.planner", ["planner"]],
  ["thinking.prepare", ["planner"]],
  ["thinking.context", ["memory"]],
  ["memory.", ["memory"]],
  ["orchestrator.pipeline", ["planner"]],
  ["orchestrator.collaboration", ["model"]],
  ["orchestrator.report", ["result"]],
  ["router.select", ["model"]],
  ["agents.registry", ["agent"]],
  ["agents.skills", ["skill"]],
  ["agents.tools", ["tool"]],
  ["execution.", ["tool"]],
  ["verify.", ["verification"]],
];
/** The preview's timer pipeline records no trace: its stages stand for the same cards. */
const STAGE_CARDS: Record<StageId, readonly ComponentId[]> = {
  intent: ["intent"],
  agents: ["agent"],
  models: ["model"],
  memory: ["memory"],
  execute: ["tool"],
  collect: ["result"],
  reason: ["verification"],
  respond: ["model", "result"],
  persist: ["memory"],
};

const ACTION_BY_STAGE: Record<StageId, string> = {
  intent: "Analyzing request",
  agents: "Selecting agents",
  models: "Routing models",
  memory: "Recalling memory",
  execute: "Executing tools",
  collect: "Collecting results",
  reason: "Verifying answer",
  respond: "Generating response",
  persist: "Saving memory",
};

const EMOTION_BY_STAGE: Record<StageId, string> = {
  intent: "Curious",
  agents: "Focused",
  models: "Focused",
  memory: "Thoughtful",
  execute: "Concentrating",
  collect: "Attentive",
  reason: "Careful",
  respond: "Smiling",
  persist: "Content",
};

/** The cards in their order: seven down the left side, seven down the right. hud-layout.ts places them. */
const CARDS: readonly { id: ComponentId; label: string; side: "left" | "right"; tone: string }[] = [
  { id: "brain", label: "Brain", side: "left", tone: "var(--color-primary)" },
  { id: "intent", label: "Intent", side: "left", tone: "oklch(0.74 0.15 195)" },
  { id: "planner", label: "Planner", side: "left", tone: "oklch(0.72 0.16 230)" },
  { id: "agent", label: "Agent", side: "left", tone: "oklch(0.75 0.15 165)" },
  { id: "skill", label: "Skill", side: "left", tone: "oklch(0.78 0.15 140)" },
  { id: "tool", label: "Tool", side: "left", tone: "var(--color-warning)" },
  { id: "plugin", label: "Plugin", side: "left", tone: "oklch(0.72 0.17 60)" },
  { id: "verification", label: "Verification", side: "right", tone: "oklch(0.74 0.15 210)" },
  { id: "result", label: "Result", side: "right", tone: "oklch(0.78 0.16 120)" },
  { id: "task", label: "Task", side: "right", tone: "oklch(0.76 0.14 90)" },
  { id: "workflow", label: "Workflow", side: "right", tone: "oklch(0.72 0.17 330)" },
  { id: "memory", label: "Memory", side: "right", tone: "var(--color-magenta)" },
  { id: "model", label: "Model", side: "right", tone: "var(--color-accent)" },
  { id: "module", label: "Module", side: "right", tone: "oklch(0.7 0.18 300)" },
];
/** The ids of the cards, top to bottom, left side first. */
export const CARD_IDS: readonly ComponentId[] = CARDS.map((card) => card.id);

/** Real stage durations mirror the engine so progress is truthful. */
const stageDuration = (id: StageId) =>
  id === "execute" ? 1200 : id === "reason" || id === "respond" ? 700 : 400;

/**
 * Progress while a stage is still running. Streaming stages must not hit 100%
 * against the 1.2s browser-preview timer — a live model can talk for minutes.
 */
export function streamingStageProgress(stage: { id: StageId; ms: number }): number {
  if (stage.id === "execute" || stage.id === "respond") {
    const t = Math.max(0, stage.ms) / 8000;
    return Math.min(92, Math.round(12 + 80 * (1 - Math.exp(-t))));
  }
  return Math.min(100, Math.round((stage.ms / stageDuration(stage.id)) * 100));
}

/** Last time a node was genuinely doing something (module scope on purpose). */
const lastActiveAt = new Map<ComponentId, number>();

/** Remember when a node was last genuinely active. The age label reads this. */
export function rememberActive(id: ComponentId, now: number): void {
  if (now) lastActiveAt.set(id, now);
}

export const ageOf = (at: number | undefined, now: number): string | undefined => {
  if (!at) return undefined;
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 1) return "now";
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  return `${Math.round(s / 3600)}h ago`;
};

/** One field of the cue key: the separator can never come in with a wake word or a reason. */
const cueText = (value: unknown, max: number): string =>
  String(value ?? "")
    .split("\u001f")
    .join(" ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

/**
 * The live graphic watches this key. A voice log, a caption, and a partial
 * line do not change it, so the stage does not render while someone is talking.
 */
export function voiceCueKey(
  state: {
    mode: string;
    voiceState: string;
    paused: boolean;
    muted?: boolean;
    interim?: string;
    mic?: { available?: boolean };
    stt?: { lastError?: string | null };
    download?: { stage?: string } | null;
    handsFree?: boolean;
    awake?: boolean;
    tts?: { engine?: string | null; voice?: string | null };
  },
  wakeWord = "",
): string {
  const mic = state.mic?.available === false ? "0" : "1";
  // Only the fact that the speech model is being fetched: the percent never changes this key.
  const stage = state.download?.stage;
  const ear = stage === "download" || stage === "check" || stage === "install" ? "1" : "0";
  // How she is woken now: talking is enough, she is already awake, or the wake word is needed.
  const wake = state.handsFree ? "free" : state.awake ? "awake" : "word";
  return [
    state.mode,
    state.voiceState,
    state.paused ? "1" : "0",
    mic,
    cueText(state.stt?.lastError, 80),
    ear,
    wake,
    cueText(wakeWord, 40),
    cueText(state.tts?.engine, 40),
    cueText(state.tts?.voice, 60),
    state.muted ? "1" : "0",
  ].join("\u001f");
}

/** Identity of the drawing. An age label is not part of it. */
export function liveGraphicKey(input: {
  voice: string;
  action: string;
  emotion: string;
  nodes: {
    id: string;
    active: boolean;
    state: string;
    status: string;
    action?: string | undefined;
  }[];
}): string {
  const nodes = input.nodes
    .map(
      (node) =>
        `${node.id}:${node.active ? 1 : 0}:${node.state}:${node.status}:${node.action ?? ""}`,
    )
    .join(",");
  return `${input.voice}|${input.action}|${input.emotion}|${nodes}`;
}

type VoiceCue = {
  mode: string;
  voiceState: string;
  paused: boolean;
  micAvailable: boolean;
  sttReason: string;
  earPreparing: boolean;
  wake: WakeNeed;
  wakeWord: string;
  engine: string;
  engineVoice: string;
  muted: boolean;
};
type WakeNeed = "free" | "awake" | "word";

function readVoiceCue(key: string): VoiceCue {
  const [
    mode = "manual",
    voiceState = "OFF",
    paused = "0",
    mic = "1",
    reason = "",
    ear = "0",
    wake = "word",
    wakeWord = "",
    engine = "",
    engineVoice = "",
    muted = "0",
  ] = key.split("\u001f");
  return {
    mode,
    voiceState,
    paused: paused === "1",
    micAvailable: mic !== "0",
    sttReason: reason,
    earPreparing: ear === "1",
    wake: wake === "free" || wake === "awake" ? wake : "word",
    wakeWord: wakeWord || "friday",
    engine,
    engineVoice,
    muted: muted === "1",
  };
}

/** What the owner does to be heard: the real wake word, or that none is needed. */
export function wakeLine(cue: { wake: WakeNeed; wakeWord: string }): string {
  if (cue.wake === "free") return "just talk";
  return cue.wake === "awake" ? "go ahead" : `say “${cue.wakeWord}”`;
}

/** The centre card's ACTION line while Auto cannot listen: the same facts as the Intent line, in the same order. */
export function unavailableActionLine(input: {
  paused: boolean;
  muted?: boolean;
  micAvailable: boolean;
  earPreparing?: boolean;
}): string {
  if (input.paused) return "Microphone paused";
  if (input.muted) return "Microphone muted";
  if (!input.micAvailable) return "Microphone unavailable";
  return input.earPreparing ? "Getting the speech model ready" : "Speech recognition not ready";
}

/** Pipeline card. A live microphone with a dead recogniser is not "microphone unavailable". */
export function intentStatusLine(input: {
  voice: string;
  paused: boolean;
  muted?: boolean;
  micAvailable: boolean;
  earPreparing?: boolean;
  sttReason?: string;
  wake?: string;
}): string {
  if (input.voice === "unavailable") {
    if (input.paused) return "microphone paused";
    if (input.muted) return "microphone muted";
    if (input.micAvailable && input.earPreparing) return "getting the speech model ready";
    // The worker's raw words stay in Voice diagnostics; a normal idle worker is warming up, not "not ready".
    if (input.micAvailable) return earIntentLine(input.sttReason);
    return "microphone unavailable";
  }
  if (input.voice === "listening" || input.voice === "hearing") return input.wake ?? "listening";
  return "awaiting input";
}

/** The run the pipeline is on now, if any. */
function activeRunOf(brainState: BrainState): Run | null {
  return brainState.runs.find((r) => r.id === brainState.activeRunId) ?? null;
}

/**
 * The phase the graphic shows: in Auto mode a run in flight turns "listening" or "off" into "thinking". Muted, the
 * microphone is closed while the session itself still stands on "listening": nobody is being heard then.
 */
function livePhase(cue: VoiceCue, run: unknown): VoicePhase {
  const reported = voicePhaseFromState(cue.mode, cue.voiceState as VoiceState);
  if (cue.mode === "auto" && run && (reported === "listening" || reported === "off"))
    return "thinking";
  return cue.muted && (reported === "listening" || reported === "hearing")
    ? "unavailable"
    : reported;
}

/** The trace step a run is in now. */
function runningStep(run: Pick<Run, "trace"> | null): TurnTraceStep | null {
  const trace = run?.trace ?? [];
  for (let i = trace.length - 1; i >= 0; i -= 1) {
    const step = trace[i] as TurnTraceStep;
    if (step.state === "running") return step;
  }
  return null;
}

/** The cards one trace step uses. A tool of a plugin or a module lights its own card, by the id it ran under. */
function cardsOfStep(step: Pick<TurnTraceStep, "nodeId" | "detail">): readonly ComponentId[] {
  if (step.nodeId.startsWith("execution.") || step.nodeId === "agents.tools") {
    const tree = /\b(plugins|modules|skills)\//.exec(step.detail)?.[1];
    if (tree) return [tree.slice(0, -1) as ComponentId];
  }
  return NODE_CARDS.find(([prefix]) => step.nodeId.startsWith(prefix))?.[1] ?? [];
}

/**
 * The cards a run genuinely uses at this moment, from its real trace. A step that runs lights its own card; between two
 * steps, with words arriving, FRIDAY is writing. The Brain is on for the whole run. A run that records no trace (the
 * browser preview's simulator) is read from its running stage.
 */
export function activeNodesOf(
  run: Pick<Run, "trace" | "stages" | "answer"> | null,
  awaitingApproval = false,
): ComponentId[] {
  if (awaitingApproval) return ["brain", "tool"];
  if (!run) return [];
  const step = runningStep(run);
  if (step) return ["brain", ...cardsOfStep(step)];
  if (run.trace?.length) return run.answer ? ["brain", "model", "result"] : ["brain"];
  const stage = run.stages.find((s) => s.state === "running");
  return stage ? ["brain", ...STAGE_CARDS[stage.id]] : ["brain"];
}

/** The nodes a voice phase lights up. */
function voiceIds(voice: VoicePhase): ComponentId[] {
  if (voice === "listening") return ["intent"];
  if (voice === "hearing") return ["intent", "brain"];
  if (voice === "thinking") return ["brain"];
  if (voice === "speaking") return ["result", "model"];
  return [];
}

const isRunning = (task: LedgerState["tasks"][number]): boolean => task.status === "running";
const isLiveTask = (task: LedgerState["tasks"][number]): boolean =>
  isRunning(task) || task.status === "queued" || task.status === "awaiting-approval";
const isWorkflow = (task: LedgerState["tasks"][number]): boolean =>
  /workflow|automation/i.test(task.kind);

/** The ledger's running work: background tasks and workflows, independent of the chat. */
function ledgerIds(ledgerState: LedgerState): ComponentId[] {
  const running = ledgerState.tasks.filter(isRunning);
  return [
    ...(running.some((task) => !isWorkflow(task)) ? (["task"] as const) : []),
    ...(running.some(isWorkflow) ? (["workflow"] as const) : []),
  ];
}

/** The middle of the last finished turns: one slow or stopped turn does not move it. */
export function medianMs(values: readonly number[] | undefined): number {
  const sorted = (values ?? []).filter((v) => v > 0).sort((a, b) => a - b);
  if (!sorted.length) return 0;
  const mid = sorted.length >> 1;
  return sorted.length % 2
    ? (sorted[mid] as number)
    : Math.round(((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2);
}

const lastRunOf = (brainState: BrainState): Run | null =>
  brainState.runs.reduce<Run | null>(
    (newest, r) => (newest && newest.startedAt >= r.startedAt ? newest : r),
    null,
  );

/** The small real session numbers: finished turns, the usage ledger, the error log and the task ledger. */
function sessionTotals(
  brainState: BrainState,
  ledgerState: LedgerState,
  facts: HudFacts,
): FridayLive["session"] {
  // The preview's own runs carry their count; a run of the desktop does not, and a missing number is not zero.
  const ofRun = lastRunOf(brainState)?.agents.reduce((sum, a) => sum + a.tokens, 0) || null;
  return {
    runs: brainState.stats.requests,
    tokens: facts.tokensToday ?? ofRun,
    avgMs: medianMs(brainState.stats.recentMs) || brainState.stats.avgMs,
    errors: brainState.log.reduce((n, l) => (l.level === "error" ? n + 1 : n), 0),
    tasks: ledgerState.tasks.filter(isLiveTask).length,
  };
}

/** What the status row needs: whether anything works, the label of the run in flight and the session numbers. */
export type FridayHud = {
  working: boolean;
  /** What the run in flight does now. Null with no run. */
  runLabel: string | null;
  session: FridayLive["session"];
};

export function deriveHud(
  brainState: BrainState,
  ledgerState: LedgerState,
  cueKey: string,
  facts: HudFacts = NO_FACTS,
): FridayHud {
  const run = activeRunOf(brainState);
  const voice = livePhase(readVoiceCue(cueKey), run);
  const working =
    activeNodesOf(run, Boolean(brainState.approval)).length > 0 ||
    voiceIds(voice).length > 0 ||
    ledgerIds(ledgerState).length > 0;
  const stage = run?.stages.find((s) => s.state === "running");
  const runLabel = !run
    ? null
    : // The run stands still until he answers: it waits for him, not for a model.
      brainState.approval
      ? APPROVAL_LINE
      : run.trace?.length
        ? runAction(run).action
        : (stage?.label ?? run.intentLabel);
  return { working, runLabel, session: sessionTotals(brainState, ledgerState, facts) };
}

const APPROVAL_LINE = "Waiting for your approval";

/** What a run does now, in words, and the mood that fits it. */
function runAction(run: Run): { action: string; emotion: string } {
  const step = runningStep(run);
  const loading = run.stages.find((s) => s.id === "execute")?.detail ?? "";
  if (step?.nodeId === "router.select" && /^loading /i.test(loading))
    return { action: loading, emotion: "Focused" };
  const live = describeActivity(step, { streaming: !step && Boolean(run.answer) });
  if (live) return { action: live.verb, emotion: live.emotion };
  if (run.trace?.length) return { action: "Waiting for the model", emotion: "Focused" };
  const stage = run.stages.find((s) => s.state === "running");
  if (!stage) return { action: "Starting up the pipeline", emotion: "Alert" };
  return { action: ACTION_BY_STAGE[stage.id], emotion: EMOTION_BY_STAGE[stage.id] };
}

const clockOf = (at: number): string => {
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
};
/** "850 ms", "1.8 s", "2 min": short enough for a small card. */
export const spanOf = (ms: number): string =>
  ms < 1000
    ? `${Math.round(ms)} ms`
    : ms < 99_500
      ? `${(ms / 1000).toFixed(ms < 9950 ? 1 : 0)} s`
      : `${Math.round(ms / 60_000)} min`;
const countOf = (n: number): string =>
  n < 10_000 ? String(n) : n < 1_000_000 ? `${Math.round(n / 1000)}k` : `${(n / 1e6).toFixed(1)}M`;

type TreeCount = { on: number; all: number; names: ReadonlyMap<string, string> };
export type CapabilityCounts = Record<
  "agents" | "skills" | "plugins" | "modules" | "tools",
  TreeCount
>;
/** On and all of each kind, with the names; null while the list was never read. */
export function capabilityCounts(index: CapabilityCardIndex | null): CapabilityCounts | null {
  if (!index) return null;
  const count = (tree: string): TreeCount => {
    const items = index.items.filter((item) => item.tree === tree);
    return {
      on: items.filter((item) => item.enabled).length,
      all: items.length,
      names: new Map(items.map((item) => [item.id, item.name])),
    };
  };
  return {
    agents: count("agents"),
    skills: count("skills"),
    plugins: count("plugins"),
    modules: count("modules"),
    tools: count("tools"),
  };
}

export type MemoryCounts = { records: number; pinned: number; tiers: string };
export function memoryCounts(
  durable: Parameters<typeof memoryRows>[0],
  quick: BrainState["memory"],
): MemoryCounts {
  const rows = memoryRows(durable, quick);
  const byLayer = new Map<string, number>();
  for (const row of quick) byLayer.set(row.layer, (byLayer.get(row.layer) ?? 0) + 1);
  return {
    records: rows.length,
    pinned: rows.filter((row) => row.pinned).length,
    tiers: [...byLayer]
      .slice(0, 2)
      .map(([k, v]) => `${k}:${v}`)
      .join(" "),
  };
}

/** The local model that answered or was loaded last, and where its weights sit. */
function residentModel(modelsState: Pick<ModelsState, "runtimes">): string | null {
  const running = Object.values(modelsState.runtimes)
    .filter((rt) => rt.state === "Running")
    .sort((a, b) => Math.max(b.lastUsed, b.loadedAt) - Math.max(a.lastUsed, a.loadedAt))[0];
  if (!running) return null;
  // A model of the plan or his own is not in the catalogue: its id still names it.
  const name = specById(running.modelId)?.name ?? running.modelId;
  const where =
    running.vramGb > 0 ? (running.ramGb > running.vramGb * 0.1 ? "GPU + CPU" : "GPU") : "CPU";
  return `${name} · ${where}`;
}

export type HudInputs = {
  brain: BrainState;
  models: Pick<ModelsState, "runtimes" | "installed">;
  ledger: LedgerState;
  /** voiceCueKey of the voice state. */
  cue: string;
  memory: MemoryCounts;
  capabilities: CapabilityCounts | null;
  facts: HudFacts;
};

type CardText = {
  status: string;
  short: string;
  /** What it says while it works; `now` is the short form. */
  action?: string | undefined;
  now?: string | undefined;
  details: (LiveDetail | null)[];
  at?: number | undefined;
};

/**
 * Every value of the HUD, from plain inputs: the cards and the status row read this one answer. Each card says what its
 * name asks: at rest the state of the thing, at work the name of what really runs. A value nobody read is a dash.
 */
export function hudFacts(input: HudInputs): FridayLive {
  const { brain: brainState, ledger: ledgerState, memory: memories, facts } = input;
  const caps = input.capabilities;
  const cue = readVoiceCue(input.cue);
  const run = activeRunOf(brainState);
  const voice = livePhase(cue, run);
  const awaitingApproval = Boolean(brainState.approval);
  const stage = run?.stages.find((s) => s.state === "running") ?? null;
  const stageProgress = stage ? streamingStageProgress(stage) : 0;
  const lastRun = run ?? lastRunOf(brainState);
  const session = sessionTotals(brainState, ledgerState, facts);
  const step = runningStep(run);
  const steps = run?.trace?.length ?? 0;

  const pipeline = new Set<ComponentId>(activeNodesOf(run, awaitingApproval));
  const spoken = new Set<ComponentId>(voiceIds(voice));
  const working = new Set<ComponentId>(ledgerIds(ledgerState));
  const finished = new Set<ComponentId>(
    (lastRun?.trace ?? []).filter((s) => s.state === "done").flatMap((s) => cardsOfStep(s)),
  );
  if (lastRun && lastRun.state === "done") finished.add("brain").add("result");

  const { action, emotion } = lineOf();
  function lineOf(): { action: string; emotion: string } {
    if (awaitingApproval) return { action: APPROVAL_LINE, emotion: "Cautious" };
    if (voice === "hearing") return { action: "Hearing you", emotion: "Attentive" };
    if (run && (step || stage || steps)) return runAction(run);
    if (voice === "speaking") return { action: "Speaking", emotion: "Smiling" };
    if (run) return runAction(run);
    if (voice === "unavailable")
      return { action: unavailableActionLine(cue), emotion: "Concerned" };
    let last: BrainState["messages"][number] | null = null;
    for (let i = brainState.messages.length - 1; i >= 0 && !last; i -= 1)
      if (brainState.messages[i]?.role === "friday") last = brainState.messages[i] ?? null;
    if (voice === "listening")
      return {
        action: `Listening · ${wakeLine(cue)}`,
        emotion: last?.runId ? "Smiling" : "Relaxed",
      };
    return last?.runId
      ? { action: "Idle · answer delivered", emotion: "Smiling" }
      : { action: "Idle", emotion: "Relaxed" };
  }

  const line = (k: string, v: string | number | null | undefined): LiveDetail | null =>
    v === null || v === undefined || v === "" ? null : { k, v: String(v) };

  /** "4 of 6 on" of one kind, and what of it ran last. */
  const kindCard = (tree: keyof CapabilityCounts, now: string): CardText => {
    const count = caps?.[tree];
    const used = facts.lastUsed[tree];
    const status = count ? `${count.on} of ${count.all} on` : DASH;
    const usedName = used
      ? (count?.names.get(used.id) ?? used.id.split("/").slice(-1)[0] ?? used.id)
      : null;
    return {
      status,
      short: status,
      action: now,
      now,
      details: [line("on", count && `${count.on} of ${count.all}`), line("last", usedName)],
      at: used?.at,
    };
  };

  const resident = residentModel(input.models);
  const installed = Object.values(input.models.installed).filter(Boolean).length;
  const by = lastRun?.answeredBy;
  const answered =
    by?.modelName ||
    by?.display ||
    by?.modelId ||
    (lastRun?.answer ? lastRun.agents[0]?.modelLabel : "");
  const planned = run?.agents.find((a) => a.state === "running")?.modelLabel ?? "";
  const speaker = (namedSpeakerLine({ engine: cue.engine, voice: cue.engineVoice }) ?? "").replace(
    /^Voice: /,
    "",
  );
  const loading = run?.stages
    .find((s) => s.id === "execute")
    ?.detail?.match(/^loading (.+?)(?:, |$)/i);
  const modelNow =
    voice === "speaking" && !step
      ? speaker || "speaking"
      : loading && !run?.answer
        ? `loading ${loading[1]}`
        : run?.answer && !step
          ? `writing · ${planned || answered || "model"}`
          : `waiting · ${planned || "choosing"}`;

  const live = ledgerState.tasks.filter((task) => isLiveTask(task) && !isWorkflow(task));
  const runningTasks = live.filter(isRunning);
  const topTask = runningTasks[0] ?? null;
  const queued = live.length - runningTasks.length;
  const flow = ledgerState.tasks.find((task) => isRunning(task) && isWorkflow(task)) ?? null;
  const auto = facts.automations;
  const median = session.avgMs;
  const check = brainState.runs.find((r) => r.check)?.check ?? null;
  const checked = lastRun && !lastRun.check && lastRun.state === "done" ? "not checked" : null;
  const checkWord = !lastRun
    ? "no check"
    : (checked ??
      (check
        ? { passed: "passed", repaired: "repaired", failed: "not passed" }[check.state]
        : "no check"));
  const agentNow =
    run?.agents.find((a) => a.state === "running")?.name ?? step?.detail ?? "asking an agent";
  const toolNow = brainState.approval
    ? `approval: ${brainState.approval.tool}`
    : step?.nodeId.startsWith("execution.") && run?.tool
      ? toolTitle(run.tool)
      : (step?.detail.replace(/^(?:running|connector)\s+/i, "") ?? "choosing a tool");
  const calls =
    facts.callsToday === null
      ? brainState.stats.toolCalls
        ? `${countOf(brainState.stats.toolCalls)} calls`
        : DASH
      : `${countOf(facts.callsToday)} calls today`;
  const lastTool = facts.lastUsed["tools"];
  const approvals = (brainState.approval ? 1 : 0) + ledgerState.approvals.length;

  const intentIdle = intentStatusLine({
    voice,
    paused: cue.paused,
    muted: cue.muted,
    micAvailable: cue.micAvailable,
    earPreparing: cue.earPreparing,
    sttReason: cue.sttReason || "not verified",
    wake: wakeLine(cue),
  });
  const intentShort =
    voice !== "unavailable"
      ? intentIdle
      : cue.paused
        ? "mic paused"
        : cue.muted
          ? "muted"
          : !cue.micAvailable
            ? "no microphone"
            : cue.earPreparing
              ? "getting ready"
              : "not ready";
  const intentNow =
    voice === "hearing"
      ? "hearing you"
      : run
        ? `${run.intentLabel} · ${Math.round(run.confidence * 100)}%`
        : voice === "listening"
          ? wakeLine(cue)
          : "reading it";

  const text: Record<ComponentId, CardText> = {
    brain: {
      status: resident ?? "ready",
      short: "ready",
      action,
      now: action,
      details: [
        line("model", resident ?? "none loaded"),
        line("now", run ? action : "waiting"),
        line("errors", session.errors),
      ],
    },
    intent: {
      status: intentIdle,
      short: intentShort,
      action: intentNow,
      now: intentNow,
      details: [
        line("intent", lastRun?.intentLabel),
        line("confidence", lastRun ? `${Math.round(lastRun.confidence * 100)}%` : null),
        line("matched", lastRun?.matched.slice(0, 3).join(", ")),
      ],
    },
    planner: {
      status: `${countOf(session.runs)} turns`,
      short: `${countOf(session.runs)} turns`,
      action: step?.label ?? "planning",
      now: step?.label ?? "planning",
      details: [
        line("step", steps || null),
        line("last", lastRun?.trace?.slice(-1)[0]?.label ?? null),
        line("turns", countOf(session.runs)),
      ],
    },
    agent: kindCard("agents", agentNow),
    skill: kindCard("skills", step?.detail.replace(/^running\s+/i, "") || "choosing a skill"),
    tool: {
      status: calls,
      short: calls,
      action: toolNow,
      now: brainState.approval ? "needs your yes" : toolNow,
      details: [
        line("today", facts.callsToday === null ? DASH : countOf(facts.callsToday)),
        line(
          "last",
          lastTool
            ? (caps?.tools.names.get(lastTool.id) ?? lastTool.id.split("/").slice(-1)[0])
            : null,
        ),
        line("waiting", approvals ? `${approvals} for your yes` : null),
      ],
      at: lastTool?.at,
    },
    plugin: kindCard("plugins", step?.detail ?? "running a plugin"),
    module: kindCard("modules", step?.detail ?? "running a module"),
    model: {
      status: answered || (installed ? `${installed} installed` : DASH),
      short: answered || (installed ? `${installed} installed` : DASH),
      action: modelNow,
      now: modelNow,
      details: [
        line("answered", answered || null),
        line("installed", installed),
        line("tokens", session.tokens === null ? DASH : `${countOf(session.tokens)} today`),
      ],
    },
    memory: {
      status: `${countOf(memories.records)} records`,
      short: `${countOf(memories.records)} records`,
      action: run?.recalled.length ? `${run.recalled.length} recalled` : "searching memory",
      now: run?.recalled.length ? `${run.recalled.length} recalled` : "searching",
      details: [
        line("records", `${countOf(memories.records)} · ${memories.pinned} pinned`),
        line("tiers", memories.tiers),
        line("recalled", lastRun?.recalled.length || null),
      ],
    },
    workflow: {
      status: auto
        ? `${auto.on} on${auto.next ? ` · ${auto.next.name} ${clockOf(auto.next.at)}` : ""}`
        : DASH,
      short: auto ? `${auto.on} on` : DASH,
      action: flow?.title ?? "running",
      now: flow?.title ?? "running",
      details: [
        line("on", auto?.on),
        line("next", auto?.next ? `${clockOf(auto.next.at)} ${auto.next.name}` : null),
        line("last", auto?.last ? `${auto.last.name} ${auto.last.ok ? "✓" : "✕"}` : null),
      ],
      at: auto?.last?.at,
    },
    task: {
      status: queued ? `none running · ${queued} queued` : "none",
      short: queued ? `${queued} queued` : "none",
      action: topTask
        ? `${topTask.title.slice(0, 40)} · ${Math.round(topTask.progress)}%`
        : undefined,
      now:
        runningTasks.length > 1
          ? `${runningTasks.length} running`
          : topTask
            ? `${Math.round(topTask.progress)}% ${topTask.title}`
            : undefined,
      details: [
        line("running", runningTasks.length),
        line("queued", queued),
        line("title", topTask?.title.slice(0, 40)),
      ],
    },
    result: {
      status: median ? `median ${spanOf(median)}` : "no results yet",
      short: median ? `median ${spanOf(median)}` : "no results yet",
      action:
        voice === "speaking" && !run
          ? "speaking the answer"
          : `writing · ${countOf(run?.answer.length ?? 0)} characters`,
      now: voice === "speaking" && !run ? "speaking" : `${countOf(run?.answer.length ?? 0)} chars`,
      details: [
        line("answer", lastRun?.answer ? `${countOf(lastRun.answer.length)} characters` : null),
        line("took", lastRun?.ms ? spanOf(lastRun.ms) : null),
        line("median", median ? spanOf(median) : null),
      ],
    },
    verification: {
      status: checkWord,
      short: checkWord,
      action: step?.detail || "checking the answer",
      now: "checking",
      details: [
        line("last", check && checkWord),
        line(
          "said",
          lastRun?.trace?.filter((s) => s.nodeId.startsWith("verify.")).slice(-1)[0]?.detail,
        ),
      ],
      at: check?.at,
    },
  };

  const components: LiveComponent[] = CARDS.map((card) => {
    const { id } = card;
    const card_ = text[id];
    const pipelineOn = pipeline.has(id);
    const voiceOn = spoken.has(id);
    const active = pipelineOn || voiceOn || working.has(id);
    const blocked =
      (awaitingApproval && (id === "tool" || id === "brain")) ||
      (id === "tool" && ledgerState.approvals.length > 0);
    const state: NodeState = blocked
      ? "blocked"
      : pipelineOn || working.has(id)
        ? "working"
        : voiceOn
          ? voice === "speaking"
            ? "speaking"
            : "listening"
          : finished.has(id)
            ? "done"
            : "idle";
    return {
      ...card,
      active,
      state,
      status: card_.status,
      short: (active ? card_.now : undefined) ?? card_.short,
      details: card_.details.filter((d): d is LiveDetail => d !== null).slice(0, 3),
      activeAt: card_.at ?? lastActiveAt.get(id),
      ...(active
        ? {
            action: card_.action,
            progress:
              id === "task" && topTask
                ? topTask.progress
                : pipelineOn && run
                  ? stageProgress
                  : undefined,
          }
        : {}),
    };
  });

  return {
    busy: Boolean(run) && !awaitingApproval,
    awaitingApproval,
    action,
    emotion,
    step: run && steps && !awaitingApproval ? ` · step ${steps}` : "",
    stageLabel: stage?.label ?? "",
    progress: stageProgress,
    voice,
    components,
    session,
  };
}

/* ------------------------------------------------------------- the store */

/** Counts, progress and lengths reach the screen at most this often; a start or an end at once. */
export const PUBLISH_MS = 250;

export type LiveWire = Pick<LiveComponent, "id" | "active" | "tone">;
type LiveView = {
  live: FridayLive;
  hud: FridayHud;
  /** Whether a card is active and in which colour: what the wires draw. */
  wires: readonly LiveWire[];
  caption: { action: string; emotion: string; step: string };
};

/** One answer for the same inputs, so an emit that changed something else derives nothing again. */
function held<A extends readonly unknown[], T>(make: (...args: A) => T): (...args: A) => T {
  let last: { args: A; value: T } | null = null;
  return (...args: A) => {
    if (last && last.args.every((arg, i) => Object.is(arg, args[i]))) return last.value;
    last = { args, value: make(...args) };
    return last.value;
  };
}
const heldMemory = held(memoryCounts);
const heldCapabilities = held(capabilityCounts);
const keepEqual = <T>(previous: T | undefined, next: T): T =>
  previous !== undefined && shallowEqual(previous, next) ? previous : next;

const liveStore = (() => {
  const listeners = new Set<() => void>();
  let view: LiveView | null = null;
  let key = "";
  let publishedAt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stops: Array<() => void> = [];
  let inputs: readonly unknown[] = [];

  const read = () =>
    [
      brain.getSnapshot(),
      models.getSnapshot(),
      ledger.getSnapshot(),
      voiceCueKey(assistantLive.getSnapshot(), preferences.getSnapshot().voice.wakeWord),
      memory.getSnapshot(),
      capabilityCards.getSnapshot(),
      hudFactsStore.getSnapshot(),
    ] as const;
  type Inputs = ReturnType<typeof read>;

  /** What starts or ends: any change of it is shown at once. */
  const fastKey = ([brainState, , ledgerState, cue]: Inputs): string => {
    const run = activeRunOf(brainState);
    const stage = run?.stages.find((s) => s.state === "running");
    return [
      brainState.activeRunId,
      runningStep(run)?.id,
      stage?.id,
      run?.answer ? "text" : "",
      brainState.approval ? `${brainState.approval.runId}:${brainState.approval.tool}` : "",
      ledgerIds(ledgerState).join(),
      cue,
    ].join("|");
  };

  const derive = (now: Inputs): LiveView => {
    const [brainState, modelsState, ledgerState, cue, memoryState, capabilities, facts] = now;
    const next = hudFacts({
      brain: brainState,
      models: modelsState,
      ledger: ledgerState,
      cue,
      memory: heldMemory(memoryState.items, brainState.memory),
      capabilities: heldCapabilities(capabilities.index),
      facts,
    });
    const before = view;
    const session = keepEqual(before?.live.session, next.session);
    const live: FridayLive = keepEqual(before?.live, {
      ...next,
      session,
      components: shareComponents(before?.live.components ?? null, next.components),
    });
    const hud = keepEqual(before?.hud, {
      ...deriveHud(brainState, ledgerState, cue, facts),
      session,
    });
    const wires = live.components.map((c, i): LiveWire =>
      keepEqual(before?.wires[i], { id: c.id, active: c.active, tone: c.tone }),
    );
    return keepEqual(before ?? undefined, {
      live,
      hud,
      wires:
        before &&
        before.wires.length === wires.length &&
        wires.every((w, i) => w === before.wires[i])
          ? before.wires
          : wires,
      caption: keepEqual(before?.caption, {
        action: live.action,
        emotion: live.emotion,
        step: live.step,
      }),
    });
  };

  const publish = (now: Inputs) => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    publishedAt = Date.now();
    key = fastKey(now);
    inputs = now;
    const next = derive(now);
    if (next === view) return;
    view = next;
    for (const listener of [...listeners]) listener();
  };

  const onChange = () => {
    const now = read();
    // A long task while a run is in flight is the work, not the look failing (perf-governor.ts).
    setWorkInFlight(now[0].activeRunId !== null);
    if (fastKey(now) !== key) {
      publish(now);
      return;
    }
    if (timer !== null || now.every((value, i) => Object.is(value, inputs[i]))) return;
    const wait = PUBLISH_MS - (Date.now() - publishedAt);
    if (wait <= 0) publish(now);
    else timer = setTimeout(() => publish(read()), wait);
  };

  return {
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      if (listeners.size === 1) {
        stops = [
          brain.subscribe(onChange),
          models.subscribe(onChange),
          ledger.subscribe(onChange),
          assistantLive.subscribe(onChange),
          preferences.subscribe(onChange),
          memory.subscribe(onChange),
          capabilityCards.subscribe(onChange),
          hudFactsStore.subscribe(onChange),
        ];
        onChange();
      }
      return () => {
        if (!listeners.delete(listener) || listeners.size > 0) return;
        for (const stop of stops) stop();
        stops = [];
        if (timer !== null) clearTimeout(timer);
        timer = null;
        // The last reader left: a run still marked in flight would keep the governor from ever reacting to a freeze.
        setWorkInFlight(false);
      };
    },
    getSnapshot(): LiveView {
      // With a reader the store publishes; without one a first look derives from what the stores hold now.
      if (view && listeners.size > 0) return view;
      const now = read();
      if (!view || !now.every((value, i) => Object.is(value, inputs[i]))) {
        inputs = now;
        key = fastKey(now);
        view = derive(now);
      }
      return view;
    },
  };
})();

/** Keeps the store (and the run flag it sets) going while the HUD is parked and none of its parts reads. */
export const holdLiveStore = (): (() => void) => liveStore.subscribe(() => undefined);

/** True under a HUD that is parked (the full chat covers it): its readers hold what they show and draw nothing. */
export const HudParked = createContext(false);
const noSubscription = () => () => undefined;

/** One part of the live view. The reader draws again only when its part changed. */
function useLivePart<T>(select: (view: LiveView) => T): T {
  const parked = useContext(HudParked);
  const kept = useRef<{ value: T } | null>(null);
  const read = (): T => {
    if (parked && kept.current) return kept.current.value;
    const value = select(liveStore.getSnapshot());
    kept.current = { value };
    return value;
  };
  return useSyncExternalStore(parked ? noSubscription : liveStore.subscribe, read, read);
}

const selectLive = (view: LiveView) => view.live;
const selectWires = (view: LiveView) => view.wires;
const selectCaption = (view: LiveView) => view.caption;
const selectWorking = (view: LiveView) => view.hud.working;

/** The whole live state (the desktop companion reads it all). A screen takes its own part below. */
export const useFridayLive = (): FridayLive => useLivePart(selectLive);
/** One card. Its object stays the same until one of its own fields changes. */
export const useLiveCard = (id: ComponentId): LiveComponent =>
  useLivePart((view) => view.live.components.find((c) => c.id === id) as LiveComponent);
/** Which wires carry the bright current. */
export const useLiveWires = (): readonly LiveWire[] => useLivePart(selectWires);
/** ACTION, EMOTION and the step, for the line under the mark or on the status row. */
export const useLiveCaption = (): LiveView["caption"] => useLivePart(selectCaption);
/** Whether anything works now (the WORKING / IDLE badge). */
export const useAnyActive = (): boolean => useLivePart(selectWorking);

/**
 * The status row's numbers. The component re-renders only when what its selector returns changes by Object.is. Pass a
 * module-level selector that returns a string, a boolean or one of the HUD's own objects.
 */
export function useFridayHud<T>(select: (hud: FridayHud) => T): T {
  return useLivePart((view) => select(view.hud));
}
