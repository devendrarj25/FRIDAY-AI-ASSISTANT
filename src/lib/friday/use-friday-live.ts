/**
 * Derives FRIDAY's REAL live state for the main window.
 *
 * Everything here is a pure projection of the brain store, the models store,
 * the task ledger, the registries and the voice engine. There is no simulated
 * activity: a component is only "working" when something real is happening in
 * the store that owns it.
 */

import { useEffect, useMemo, useSyncExternalStore } from "react";
import { assistantMode } from "./assistant-mode";
import type { StageId } from "./brain-catalog";
import { agentSpecs } from "./brain-catalog";
import { brain, type BrainState } from "./brain-engine";
import { useCapabilities } from "./capability-trees";
import { shallowEqual, useAssistantSlice } from "./use-assistant-mode";
import { useBrain } from "./use-brain";
import { useModels } from "./use-models";
import { memoryRows } from "./memory-list";
import { ledger, type LedgerState } from "./self/task-ledger";
import { useLedger, useMemory } from "./self/use-self";
import { largeReadoutLinesAt } from "./chat-level";
import { setWorkInFlight } from "./perf-governor";
import { earIntentLine } from "./voice-health";
import { voicePhaseFromState, type VoicePhase, type VoiceState } from "./voice-state";
import { describeActivity } from "./brain/live-activity";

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
  /** Percentage position inside the graphic area (box centre). */
  x: number;
  y: number;
  active: boolean;
  /** Real per-node lifecycle state. */
  state: NodeState;
  /** Short real status shown in idle state. */
  status: string;
  /** Per-component real readouts (only facts present in the stores). */
  details: LiveDetail[];
  /** Human age of the node's last real activity, e.g. "4s ago". */
  age?: string | undefined;
  /** Monotonic-enough stamp for the age label. The label ticks without a render. */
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

/** The cards of the last derivation, so the next one can keep the unchanged ones. */
let lastComponents: LiveComponent[] | null = null;
function keepUnchangedCards(next: LiveComponent[]): LiveComponent[] {
  lastComponents = shareComponents(lastComponents, next);
  return lastComponents;
}

export type FridayLive = {
  busy: boolean;
  awaitingApproval: boolean;
  /** Real current action, e.g. "Executing tools". */
  action: string;
  /** Real emotional state derived from what FRIDAY is actually doing. */
  emotion: string;
  stageLabel: string;
  stageIndex: number;
  stageCount: number;
  progress: number;
  voice: VoicePhase;
  components: LiveComponent[];
  /** Small real session numbers for the Auto Mode HUD strip. */
  session: { runs: number; tokens: number; avgMs: number; errors: number; tasks: number };
};

/** Which components a pipeline stage genuinely uses. */
const STAGE_COMPONENTS: Record<StageId, ComponentId[]> = {
  intent: ["brain", "intent", "planner"],
  agents: ["brain", "planner", "agent", "skill"],
  models: ["brain", "planner", "model"],
  memory: ["brain", "memory"],
  execute: ["brain", "agent", "skill", "tool", "plugin", "module", "task"],
  collect: ["brain", "task", "result"],
  reason: ["brain", "verification", "result"],
  respond: ["brain", "model", "result"],
  persist: ["brain", "memory", "workflow"],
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

/** Layout: compact boxes hugging both sides of the logo, deliberately staggered. */
const LAYOUT: Record<ComponentId, { side: "left" | "right"; x: number; y: number; tone: string }> =
  {
    brain: { side: "left", x: 17, y: 8, tone: "var(--color-primary)" },
    intent: { side: "left", x: 10, y: 21, tone: "oklch(0.74 0.15 195)" },
    planner: { side: "left", x: 16, y: 34, tone: "oklch(0.72 0.16 230)" },
    agent: { side: "left", x: 9, y: 47, tone: "oklch(0.75 0.15 165)" },
    skill: { side: "left", x: 16, y: 60, tone: "oklch(0.78 0.15 140)" },
    tool: { side: "left", x: 10, y: 73, tone: "var(--color-warning)" },
    plugin: { side: "left", x: 19, y: 86, tone: "oklch(0.72 0.17 60)" },
    module: { side: "right", x: 81, y: 86, tone: "oklch(0.7 0.18 300)" },
    model: { side: "right", x: 90, y: 73, tone: "var(--color-accent)" },
    memory: { side: "right", x: 84, y: 60, tone: "var(--color-magenta)" },
    workflow: { side: "right", x: 91, y: 47, tone: "oklch(0.72 0.17 330)" },
    task: { side: "right", x: 84, y: 34, tone: "oklch(0.76 0.14 90)" },
    result: { side: "right", x: 90, y: 21, tone: "oklch(0.78 0.16 120)" },
    verification: { side: "right", x: 83, y: 8, tone: "oklch(0.74 0.15 210)" },
  };

const LABELS: Record<ComponentId, string> = {
  brain: "Brain",
  intent: "Intent",
  planner: "Planner",
  agent: "Agent",
  skill: "Skill",
  tool: "Tool",
  plugin: "Plugin",
  module: "Module",
  model: "Model",
  memory: "Memory",
  workflow: "Workflow",
  task: "Task",
  result: "Result",
  verification: "Verification",
};

const ORDER: ComponentId[] = [
  "brain",
  "intent",
  "planner",
  "agent",
  "skill",
  "tool",
  "plugin",
  "module",
  "model",
  "memory",
  "workflow",
  "task",
  "result",
  "verification",
];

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

/**
 * The live graphic watches this key. A voice log, a caption, and a partial
 * line do not change it, so the stage does not render while someone is talking.
 */
export function voiceCueKey(state: {
  mode: string;
  voiceState: string;
  paused: boolean;
  interim?: string;
  mic?: { available?: boolean };
  stt?: { lastError?: string | null };
  download?: { stage?: string } | null;
}): string {
  const mic = state.mic?.available === false ? "0" : "1";
  // Only the fact that the speech model is being fetched: the percent never changes this key.
  const stage = state.download?.stage;
  const ear = stage === "download" || stage === "check" || stage === "install" ? "1" : "0";
  const reason = String(state.stt?.lastError || "")
    .replace(/\s+/g, " ")
    .slice(0, 80);
  return `${state.mode}\u001f${state.voiceState}\u001f${state.paused ? "1" : "0"}\u001f${mic}\u001f${reason}\u001f${ear}`;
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

function readVoiceCue(key: string): {
  mode: string;
  voiceState: string;
  paused: boolean;
  interim: string;
  micAvailable: boolean;
  sttReason: string;
  earPreparing: boolean;
} {
  const [mode = "manual", voiceState = "OFF", paused = "0", mic = "1", reason = "", ear = "0"] =
    key.split("\u001f");
  return {
    mode,
    voiceState,
    paused: paused === "1",
    interim: "",
    micAvailable: mic !== "0",
    sttReason: reason,
    earPreparing: ear === "1",
  };
}

/**
 * How many readout lines fit. A one-pixel resize keeps the previous count so
 * the boxes do not grow and shrink on a measurement jitter.
 */
/** The centre card's ACTION line while Auto cannot listen: the same facts as the Intent line, in the same order. */
export function unavailableActionLine(input: {
  paused: boolean;
  micAvailable: boolean;
  earPreparing?: boolean;
}): string {
  if (input.paused) return "Microphone paused";
  if (!input.micAvailable) return "Microphone unavailable";
  return input.earPreparing ? "Getting the speech model ready" : "Speech recognition not ready";
}

/** Pipeline card. A live microphone with a dead recogniser is not "microphone unavailable". */
export function intentStatusLine(input: {
  voice: string;
  paused: boolean;
  micAvailable: boolean;
  earPreparing?: boolean;
  sttReason?: string;
}): string {
  if (input.voice === "unavailable") {
    if (input.paused) return "microphone paused";
    if (input.micAvailable && input.earPreparing) return "getting the speech model ready";
    // The worker's raw words stay in Voice diagnostics; a normal idle worker is warming up, not "not ready".
    if (input.micAvailable) return earIntentLine(input.sttReason);
    return "microphone unavailable";
  }
  if (input.voice === "listening" || input.voice === "hearing") return "wake word armed";
  return "awaiting input";
}

/**
 * How many readout lines the large Auto cards show on a stage this tall (chat-level.ts largeReadoutLinesAt, from the
 * measured card heights), held across a few pixels of jitter so a panel settling by a pixel does not flip it.
 */
export function circuitReadoutLines(
  heightPx: number,
  large: boolean,
  previous = 3,
  rem = 16,
): number {
  if (!large) return 3;
  const next = largeReadoutLinesAt(heightPx, rem);
  if (previous < 0 || previous > 3 || next === previous) return next;
  const held = largeReadoutLinesAt(next > previous ? heightPx - 8 : heightPx + 8, rem);
  return held === previous ? previous : next;
}

type VoiceCue = ReturnType<typeof readVoiceCue>;

/** The run the pipeline is on now, if any. */
function activeRunOf(brainState: BrainState) {
  return brainState.runs.find((r) => r.id === brainState.activeRunId) ?? null;
}

/** The phase the graphic shows: in Auto mode a run in flight turns "listening" or "off" into "thinking". */
function livePhase(cue: VoiceCue, run: unknown): VoicePhase {
  const reported = voicePhaseFromState(cue.mode, cue.voiceState as VoiceState);
  return cue.mode === "auto" && run && (reported === "listening" || reported === "off")
    ? "thinking"
    : reported;
}

/** The nodes the running stage, or an approval that waits, genuinely uses. */
function pipelineIds(awaitingApproval: boolean, stage: { id: StageId } | null): ComponentId[] {
  if (awaitingApproval) return ["brain", "tool"];
  return stage ? STAGE_COMPONENTS[stage.id] : [];
}

/** The nodes a voice phase lights up. */
function voiceIds(voice: VoicePhase): ComponentId[] {
  if (voice === "listening") return ["intent"];
  if (voice === "hearing") return ["intent", "brain"];
  if (voice === "thinking") return ["brain"];
  if (voice === "speaking") return ["result", "model"];
  return [];
}

const isLiveTask = (task: LedgerState["tasks"][number]): boolean =>
  task.status === "running" || task.status === "queued" || task.status === "awaiting-approval";

/** The small real session numbers: the run that ended last, the error log and the task ledger. */
function sessionTotals(
  brainState: BrainState,
  ledgerState: LedgerState,
  run: ReturnType<typeof activeRunOf>,
): FridayLive["session"] {
  const lastRun = run ?? [...brainState.runs].sort((a, b) => b.startedAt - a.startedAt)[0] ?? null;
  return {
    runs: brainState.stats.requests,
    tokens: lastRun?.agents.reduce((sum, a) => sum + a.tokens, 0) ?? 0,
    avgMs: brainState.stats.avgMs,
    errors: brainState.log.filter((l) => l.level === "error").length,
    tasks: ledgerState.tasks.filter(isLiveTask).length,
  };
}

/**
 * What the Auto Mode HUD strip needs from the live state and nothing else: whether any node is working, the
 * label of the run in flight and the session numbers. It reads the brain, the task ledger and the voice cue,
 * not the models, the capability index or the module registry that the full graphic also reads.
 */
export type FridayHud = {
  working: boolean;
  /** The running stage, or the intent while the run has no running stage. Null with no run. */
  runLabel: string | null;
  session: FridayLive["session"];
};

export function deriveHud(
  brainState: BrainState,
  ledgerState: LedgerState,
  cueKey: string,
): FridayHud {
  const cue = readVoiceCue(cueKey);
  const run = activeRunOf(brainState);
  const stage = run?.stages.find((s) => s.state === "running") ?? null;
  const voice = livePhase(cue, run);
  const working =
    pipelineIds(Boolean(brainState.approval), stage).length > 0 || voiceIds(voice).length > 0;
  return {
    working,
    runLabel: run ? (stage?.label ?? run.intentLabel) : null,
    session: sessionTotals(brainState, ledgerState, run),
  };
}

let hudHeld: { brain: BrainState; ledger: LedgerState; cue: string; hud: FridayHud } | null = null;

/** One shared read: the same inputs give the same object, and an unchanged part keeps its identity. */
function hudSnapshot(): FridayHud {
  const brainState = brain.getSnapshot();
  const ledgerState = ledger.getSnapshot();
  const cue = voiceCueKey(assistantMode.getSnapshot());
  const held = hudHeld;
  if (held && held.brain === brainState && held.ledger === ledgerState && held.cue === cue) {
    return held.hud;
  }
  const next = deriveHud(brainState, ledgerState, cue);
  const session =
    held && shallowEqual(held.hud.session, next.session) ? held.hud.session : next.session;
  const hud =
    held &&
    held.hud.working === next.working &&
    held.hud.runLabel === next.runLabel &&
    held.hud.session === session
      ? held.hud
      : { ...next, session };
  hudHeld = { brain: brainState, ledger: ledgerState, cue, hud };
  return hud;
}

function subscribeHud(notify: () => void): () => void {
  const stops = [
    brain.subscribe(notify),
    ledger.subscribe(notify),
    assistantMode.subscribe(notify),
  ];
  return () => stops.forEach((stop) => stop());
}

/**
 * Selector-based read of the HUD numbers. The component re-renders only when what its selector returns
 * changes by Object.is, so a caption, an interim line or a log row never reaches it, and a store change that
 * leaves the selected part alone does not either. Pass a module-level selector that returns a string, a
 * boolean or one of the HUD's own objects.
 */
export function useFridayHud<T>(select: (hud: FridayHud) => T): T {
  return useSyncExternalStore(
    subscribeHud,
    () => select(hudSnapshot()),
    () => select(hudSnapshot()),
  );
}

export function useFridayLive(): FridayLive {
  const brainState = useBrain();
  const modelsState = useModels();
  const ledgerState = useLedger();
  const cueKey = useAssistantSlice((state) => voiceCueKey(state));
  const voiceState = readVoiceCue(cueKey);
  const caps = useCapabilities();
  const durable = useMemory().items;

  const run = useMemo(
    () => brainState.runs.find((r) => r.id === brainState.activeRunId) ?? null,
    [brainState.runs, brainState.activeRunId],
  );

  const voice = livePhase(voiceState, run);
  // A long task while a run is in flight is the work, not the look failing (perf-governor.ts reactToFreeze).
  const working = brainState.activeRunId !== null;
  // Cleared on unmount too: the graph is the only reader of this hook, and a run still marked in flight after the home
  // screen closed would keep the governor from ever reacting to a freeze.
  useEffect(() => {
    setWorkInFlight(working);
    return () => setWorkInFlight(false);
  }, [working]);

  return useMemo(() => {
    const heard = readVoiceCue(cueKey);
    const awaitingApproval = Boolean(brainState.approval);
    const busy = Boolean(run) && !awaitingApproval;

    const stage = run?.stages.find((s) => s.state === "running") ?? null;
    const stageIndex = stage && run ? run.stages.findIndex((s) => s.id === stage.id) : -1;
    const stageCount = run?.stages.length ?? 0;
    const stageProgress = stage ? streamingStageProgress(stage) : 0;

    const activeIds = new Set<ComponentId>(pipelineIds(awaitingApproval, stage));

    /* ---------------------------------------------------- real store facts */
    const enabledAgents = Object.values(brainState.agentsEnabled).filter(Boolean).length;
    const installedModels = Object.values(modelsState.installed).filter(Boolean).length;
    const routedTasks = Object.values(modelsState.routing).filter(Boolean).length;
    // The rows the Memory page lists.
    const memories = memoryRows(durable, brainState.memory);
    const pinnedMemories = memories.filter((m) => m.pinned).length;

    const lastRun =
      run ?? [...brainState.runs].sort((a, b) => b.startedAt - a.startedAt)[0] ?? null;

    const runningAgents = run?.agents.filter((a) => a.state === "running") ?? [];
    const doneAgents = lastRun?.agents.filter((a) => a.state === "done").length ?? 0;
    const session = sessionTotals(brainState, ledgerState, run);
    const runTokens = session.tokens;
    const nextStage = run?.stages.find((s) => s.state === "pending") ?? null;
    const activeAgent = runningAgents[0] ?? null;
    const activeModel = activeAgent?.modelLabel ?? run?.agents[0]?.modelLabel ?? "";
    const recallLayers = [...new Set((lastRun?.recalled ?? []).map((r) => r.layer))].join("/");
    const memoryByLayer = brainState.memory.reduce<Record<string, number>>((acc, m) => {
      acc[m.layer] = (acc[m.layer] ?? 0) + 1;
      return acc;
    }, {});
    const memoryTiers = Object.entries(memoryByLayer)
      .map(([k, v]) => `${k}:${v}`)
      .slice(0, 2)
      .join(" ");
    const enabledJobs = brainState.schedule.filter((j) => j.enabled);
    const errorLogs = session.errors;

    // Registries — the same live capability index the sidebar pages render.
    const skillItems = caps.items.filter((item) => item.tree === "skills");
    const pluginItems = caps.items.filter((item) => item.tree === "plugins");
    const activeSkills = skillItems.filter((s) => s.enabled).length;
    const activePlugins = pluginItems.filter((p) => p.enabled).length;
    const moduleItems = caps.items.filter((item) => item.tree === "modules");
    const enabledModules = moduleItems.filter((m) => m.enabled).length;
    // The agents of the Agents page; the Brain node counts the specialists that answer inside one turn.
    const agentItems = caps.items.filter((item) => item.tree === "agents");
    const agentsOn = `${agentItems.filter((a) => a.enabled).length}/${agentItems.length}`;
    const intentKey = (lastRun?.intentLabel ?? "").toLowerCase();
    const intentToken = intentKey.split(" ")[0] ?? "";
    const matchedSkill =
      skillItems.find(
        (s) =>
          intentToken &&
          (s.name.toLowerCase().includes(intentToken) ||
            s.category.toLowerCase().includes(intentToken) ||
            s.segment.toLowerCase().includes(intentToken)),
      ) ?? null;

    // Task ledger — real background work, independent of the chat pipeline.
    const liveTasks = ledgerState.tasks.filter(isLiveTask);
    const topTask = liveTasks[0] ?? ledgerState.tasks[0] ?? null;

    /* ------------------------------------------------------ voice activity */
    // Auto Mode is real work too: hearing, thinking and speaking light up the
    // nodes that are genuinely involved.
    const voiceActive = new Set<ComponentId>(voiceIds(voice));

    const idleStatus: Record<ComponentId, string> = {
      brain: `${enabledAgents}/${agentSpecs.length} agents ready`,
      intent: intentStatusLine({
        voice,
        paused: heard.paused,
        micAvailable: heard.micAvailable,
        earPreparing: heard.earPreparing,
        sttReason: heard.sttReason || "not verified",
      }),
      planner: `${brainState.stats.requests} runs planned`,
      agent: `${agentsOn} enabled`,
      skill: `${activeSkills}/${skillItems.length} enabled`,
      tool: `${brainState.stats.toolCalls} calls`,
      plugin: `${activePlugins}/${pluginItems.length} enabled`,
      module: `${enabledModules}/${moduleItems.length} enabled`,
      model: `${installedModels} installed · ${routedTasks} routed`,
      memory: `${memories.length} records`,
      workflow: `${enabledJobs.length} scheduled`,
      task: liveTasks.length ? `${liveTasks.length} running` : "no active task",
      result: brainState.stats.avgMs ? `avg ${brainState.stats.avgMs}ms` : "no results yet",
      verification: `${brainState.stats.lessons} lessons`,
    };

    const activeAction: Partial<Record<ComponentId, string>> = {
      brain:
        voice === "hearing"
          ? "receiving speech"
          : stage
            ? ACTION_BY_STAGE[stage.id]
            : "orchestrating",
      intent:
        voice === "hearing"
          ? "hearing you"
          : voice === "listening"
            ? "listening for “FRIDAY”"
            : run
              ? `${run.intentLabel} · ${Math.round(run.confidence * 100)}%`
              : "classifying",
      planner: stage ? `step ${stageIndex + 1}/${stageCount}` : "planning",
      agent: activeAgent ? `${activeAgent.name} · ${activeAgent.state}` : "dispatching agents",
      skill: matchedSkill ? matchedSkill.name : "matching skills",
      tool: brainState.approval ? `approval: ${brainState.approval.tool}` : "running tools",
      plugin: `${activePlugins} plugins enabled`,
      module: `${enabledModules} modules enabled`,
      model: voice === "speaking" ? "speaking reply" : activeModel || "routing",
      memory: run?.recalled.length ? `${run.recalled.length} recalled` : "searching memory",
      workflow: "recording run",
      task: topTask ? topTask.title.slice(0, 30) : run ? run.prompt.slice(0, 30) : "",
      result: voice === "speaking" ? "voicing answer" : `${doneAgents} agents merged`,
      verification: "cross-checking answer",
    };

    /* ------------------------------------------------ per-component detail */
    const finishedIds = new Set<ComponentId>();
    if (lastRun) {
      for (const s of lastRun.stages) {
        if (s.state === "done") STAGE_COMPONENTS[s.id].forEach((c) => finishedIds.add(c));
      }
    }

    const line = (k: string, v: string | number | null | undefined): LiveDetail | null =>
      v === null || v === undefined || v === "" ? null : { k, v: String(v) };

    const agentMark = (state: string) =>
      state === "done" ? "✓" : state === "running" ? "…" : state === "failed" ? "✕" : "·";

    const detailMap: Record<ComponentId, (LiveDetail | null)[]> = {
      brain: [
        line("run", lastRun ? (lastRun.id.split("-").slice(-1)[0] ?? null) : "none"),
        line("stage", stage ? `${stage.label} ${stageIndex + 1}/${stageCount}` : "waiting"),
        line("errors", errorLogs),
      ],
      intent: [
        line("intent", lastRun?.intentLabel),
        line("confidence", lastRun ? `${Math.round(lastRun.confidence * 100)}%` : null),
        line("matched", lastRun?.matched.slice(0, 3).join(", ")),
      ],
      planner: [
        line("step", stageCount ? `${stageIndex + 1}/${stageCount}` : null),
        line("next", nextStage?.label ?? (run ? "final stage" : "idle")),
        line("planned", `${brainState.stats.requests} runs`),
      ],
      agent: [
        ...(lastRun?.agents
          .slice(0, 2)
          .map((a) => line(`${agentMark(a.state)} ${a.name.replace(" Agent", "")}`, a.state)) ??
          []),
        line("enabled", agentsOn),
      ],
      skill: [
        line("registered", skillItems.length),
        line("enabled", activeSkills),
        line("matched", matchedSkill ? `${matchedSkill.name} · ${matchedSkill.category}` : null),
      ],
      tool: [
        line("calls", brainState.stats.toolCalls),
        line("approvals", brainState.stats.approvals),
        line(
          "pending",
          brainState.approval
            ? `${brainState.approval.tool} (${brainState.approval.risk})`
            : ledgerState.approvals.length
              ? `${ledgerState.approvals.length} waiting`
              : null,
        ),
      ],
      plugin: [
        line("enabled", `${activePlugins}/${pluginItems.length}`),
        line("bundled", pluginItems.filter((p) => p.origin === "app").length || null),
      ],
      module: [
        line("enabled", `${enabledModules}/${moduleItems.length}`),
        line("active", moduleItems.find((m) => m.enabled)?.name),
        line("bridge", modelsState.bridge),
      ],
      model: [
        line("routed", activeModel || `${routedTasks} tasks`),
        line("installed", installedModels),
        line("tokens", runTokens || null),
      ],
      memory: [
        line("records", `${memories.length} · ${pinnedMemories} pinned`),
        line("tiers", memoryTiers),
        line(
          "recalled",
          lastRun?.recalled.length ? `${lastRun.recalled.length} ${recallLayers}` : null,
        ),
      ],
      workflow: [
        line("scheduled", enabledJobs.length),
        line("next", enabledJobs[0]?.when),
        line("last", enabledJobs[0]?.lastRun),
      ],
      task: [
        line("id", topTask ? (topTask.id.split("-").slice(-1)[0] ?? null) : "idle"),
        line("title", topTask?.title.slice(0, 24) ?? lastRun?.prompt.slice(0, 24)),
        line(
          "status",
          topTask
            ? `${topTask.status} ${Math.round(topTask.progress)}%`
            : `${liveTasks.length} live`,
        ),
      ],
      result: [
        line("merged", `${doneAgents}/${lastRun?.agents.length ?? 0} agents`),
        line("answer", lastRun?.answer ? `${lastRun.answer.length} chars` : "pending"),
        line("avg", brainState.stats.avgMs ? `${brainState.stats.avgMs}ms` : null),
      ],
      verification: [
        line("outcome", lastRun?.state ?? "idle"),
        line("lessons", brainState.stats.lessons),
        line("requests", brainState.stats.requests),
      ],
    };

    const derived: LiveComponent[] = ORDER.map((id) => {
      const layout = LAYOUT[id];
      const pipelineActive = activeIds.has(id);
      const voiceOn = voiceActive.has(id);
      const active = pipelineActive || voiceOn;
      const blocked =
        (awaitingApproval && (id === "tool" || id === "brain")) ||
        (id === "tool" && ledgerState.approvals.length > 0);
      const nodeState: NodeState = blocked
        ? "blocked"
        : pipelineActive
          ? "working"
          : voiceOn
            ? voice === "speaking"
              ? "speaking"
              : "listening"
            : finishedIds.has(id)
              ? "done"
              : "idle";
      const activeAt = lastActiveAt.get(id);
      return {
        id,
        label: LABELS[id],
        tone: layout.tone,
        side: layout.side,
        x: layout.x,
        y: layout.y,
        active,
        state: nodeState,
        status: idleStatus[id],
        details: detailMap[id].filter((d): d is LiveDetail => d !== null).slice(0, 3),
        activeAt,
        age: active ? "now" : undefined,
        ...(active
          ? {
              action: activeAction[id],
              progress: pipelineActive ? stageProgress : undefined,
            }
          : {}),
      };
    });

    const components = keepUnchangedCards(derived);

    // Emotion reflects what is genuinely happening, including a short warm
    // window right after a completed answer.
    const lastFriday = [...brainState.messages].reverse().find((m) => m.role === "friday");
    const justAnswered = Boolean(lastFriday && lastFriday.runId && !run);

    let action = "Idle";
    let emotion = "Relaxed";
    if (awaitingApproval) {
      action = "Waiting for your approval";
      emotion = "Cautious";
    } else if (voice === "hearing") {
      action = "Hearing you";
      emotion = "Attentive";
    } else if (stage) {
      action = ACTION_BY_STAGE[stage.id];
      emotion = EMOTION_BY_STAGE[stage.id];
      // The real work names itself: the newest running trace step says "Searching
      // the web" or "Reading report.pdf", which beats one fixed line per stage.
      const running = [...(run?.trace ?? [])].reverse().find((step) => step.state === "running");
      const live = describeActivity(running, {
        streaming: stage.id === "respond" && Boolean(run?.answer),
      });
      if (live) {
        action = `${live.verb} · ${stageIndex + 1}/${stageCount}`;
        emotion = live.emotion;
      }
    } else if (voice === "speaking") {
      action = "Speaking";
      emotion = "Smiling";
    } else if (run) {
      action = "Starting up the pipeline";
      emotion = "Alert";
    } else if (voice === "unavailable") {
      action = unavailableActionLine(heard);
      emotion = "Concerned";
    } else if (justAnswered) {
      action = "Idle · answer delivered";
      emotion = "Smiling";
    } else if (voice === "listening") {
      action = "Listening for “FRIDAY”";
    }

    return {
      busy,
      awaitingApproval,
      action,
      emotion,
      stageLabel: stage?.label ?? "",
      stageIndex,
      stageCount,
      progress: stageProgress,
      voice,
      components,
      session,
    };
  }, [brainState, modelsState, ledgerState, cueKey, caps.items, durable, voice, run]);
}
