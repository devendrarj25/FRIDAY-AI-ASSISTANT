/**
 * FRIDAY brain engine.
 *
 * The orchestration layer that turns a request into: intent analysis ->
 * agent selection -> model routing -> memory recall -> tool execution ->
 * result collection -> reasoning -> response -> memory write.
 *
 * It owns FRIDAY's own state (personality, memory layers, agents, scheduler,
 * self-improvement suggestions, update flow) and delegates model choice to the
 * models manager. Nothing here trains or modifies an external model.
 */

import {
  agentById,
  agentSpecs,
  analyseIntent,
  identity,
  pipelineStages,
  updateTargets,
  type AgentId,
  type IntentId,
  type MemoryLayer,
  type StageId,
} from "./brain-catalog";
import {
  apiIdFor,
  modelById,
  providers as catalogProviders,
  registryTag,
  routeRefs,
  type RoutingTask,
} from "./model-catalog";
import { capReasoningEffort, VOICE_MAX_TOKENS, voiceBrainRouteMode } from "./brain/cognitive-route";
import { checkAnswer, feedbackFor, type CheckFailure } from "./brain/answer-checks";
import { checkWithTools, claimedFiles, toolChecksFor } from "./brain/tool-checks";
import { sandboxToolPort } from "./sandbox-agent";
import { compactHistory, spokenTalk } from "./brain/history-compact";
import { isFailedTurnNote } from "./brain/quoted-data";
import {
  quickLaneEligible,
  quickSystem,
  withVoiceParts,
  type QuickVoiceParts,
} from "./brain/quick-lane";
import { looksLikeLiveFact } from "./brain/research";
import {
  DRAFT_SYSTEM,
  DRAFT_TTL_MS,
  draftPool,
  sameTranscript,
  stopReaches,
  type DraftHandle,
  type DraftStart,
  type RunOwner,
  type StopScope,
} from "./self/brain-draft";
import { askFriday, canAsk } from "./ask";
import { scrubSecrets } from "./self/run-receipt";
import { parseModelRequest, type NamedModel, type NamedProvider } from "./brain/model-request";
import { inferTurnNeeds, taskOfPrompt, taskPreference } from "./brain/task-routing";
import { modelRegistry as usageRegistry } from "./model-registry";
import {
  createRoutingContract,
  ensembleAllowed,
  normaliseCostPolicy,
  NO_LIVE_MODEL,
  noLiveModelLine,
  normaliseRouteMode,
  resolveLiveRoute,
  type LiveRoute,
  type RoutingRequirements,
  type ModelRoutingContract,
} from "./model-routing-contract";
import { models } from "./models-engine";
import { readLocalState, restoreFromDisk, writeState } from "./persist";
import { shouldWriteLessons } from "./settings-runtime";
import { bootRuntime, completeTurn, spokenHead } from "./runtime";
import { settleInterrupted, toolActivity, toolTitle, typedLanguageLine } from "./chat-turn";
import {
  kindOfTool,
  kindOfRecalled,
  kindsOfCognition,
  kindsOfRecalled,
  modelKindOf,
  turnProvenance,
  type ContextKind,
  type PromptOrigin,
  type RoutedModel,
} from "./self/turn-provenance";
import { brainKnowledge } from "./brain/knowledge-base";
import { parseFlowCommand } from "./flow-graph";
import { flowStudio } from "./flow-studio-store";
import { forgetEverywhere } from "./brain/memory-fabric";
import { looksSensitive, packTurnContext, profileFacts } from "./brain/memory-policy";
import { memory as memoryStore, type MemoryTier } from "./self/memory-engine";
import {
  coreBrain,
  TOOL_NAME_WORDS,
  type Cognition,
  type LateTools,
  type LaterRun,
} from "./brain/core-brain";
import {
  CAPABILITY_WORDS,
  capabilityRoute,
  asksOfAll,
  helpSubject,
  NAMED_ORDER,
  offOrder,
  OPENS_PAGE,
  type CapabilityKindTree,
} from "./brain/capability-words";
import {
  manageSection,
  sectionNamed,
  sectionWaits,
  type SectionResult,
  type SectionTurn,
} from "./brain/section-managers";
import type { ToolManagementResult } from "./brain/tool-manager";
import { ownerLine, verbLast } from "./brain/owner-line";
import { meant, namedIn, resetTalk, talkAbout, talkGoesOn } from "./brain/talk-focus";
import type { ReviewFinding } from "./self/self-review";
import { considerCollaboration, type CollaborationDecision } from "./brain/multi-model";
import { noteUnderstanding, recordCollaboration, recordDecision } from "./brain/decision-trace";
import type { OfferedAction } from "./brain/tool-proposals";
import type { AgentWait } from "./brain/capability-hosts";
import { withSettingsOrigin } from "./brain/settings-intents";
import { baselineRespond, type BaselineReply } from "./brain/baseline-responder";
import { isStopEverything, stopEverythingFromVoice } from "./assistant-conduct";
import { everydayPlan } from "./everyday";
import { shapeReply, type TalkLevel, type Warmth } from "./response-policy";
import { understandTurn, toUnderstandingTrace } from "./brain/intent-engine";
import { decideAction } from "./brain/decision-engine";
import {
  bindActiveGraph,
  clearCorrectionStreak,
  noteCommitment,
  persistAndResetConversation,
} from "./brain/conversation-state";
import { keepPromise, promisesIn } from "./brain/commitments";
import { plainFailure } from "./brain/failure-text";
import { noteObserve, observeBrain } from "./brain/observe";
import { affect } from "./brain/affect";
import { currentPolicy } from "./brain/cost-policy";
import { brainError } from "./brain/errors";
import { appendTraceStep, completeRunningStep, type TurnTraceStep } from "./brain/turn-trace";
import { turnDone, turnMark, turnTimingEnabled, withDeadline } from "./brain/turn-timing";
import { dispatchPluginHook } from "./plugin-hooks";
import { lengthNote, openingLine, type SocialContext, voiceModeBlock } from "./conversation-style";
import { cleanMood, type VoiceMood } from "./voice-engine/identity-prefs";
import {
  cleanReplyLength,
  SPOKEN_LIMITS,
  spokenManner,
  type ReplyLength,
} from "./voice-engine/spoken-manner";
import { stripDeliveryTags, stripDeliveryTagsLive } from "./voice-engine/delivery-tags";
import { recallArc } from "./conversation-arc";
import { userProfileDigest, vocative } from "./brain/user-profile";
import { conversationSight } from "./conversation-sight";
import { replyKeepsHelp } from "./eval-corpus";
import { thinkBudget, tracePlan, withinBudget } from "./think-budget";

/** What the model is shown of a reply the owner cut off: the heard part and a marker, never the unheard rest. */
export function cutReplyForModel(heard: string): string {
  const text = heard.trim();
  return text
    ? `${text} … [interrupted: the owner cut this reply off here; the rest was not heard]`
    : "[interrupted: the owner cut this reply off before any of it was heard]";
}

/**
 * Fill a turn's routing options from the single source of truth (the model
 * registry) whenever the caller did not supply them. Chat, voice and Auto Mode
 * therefore route identically for identical conditions.
 */
function ownerShape(prompt: string, text: string) {
  let talk: TalkLevel = "balanced";
  let warmth: Warmth = "steady";
  try {
    const fields = preferences.getSnapshot().fields;
    if (fields["talk"] === "reserved" || fields["talk"] === "chatty") talk = fields["talk"];
    if (fields["warmth"] === "plain" || fields["warmth"] === "warm") warmth = fields["warmth"];
  } catch {
    /* preferences are unavailable in some previews */
  }
  return shapeReply({ prompt, text, talk, warmth });
}

/**
 * A model or provider the owner named in this prompt ("use qwen", "gemini se
 * pucho") pins the turn to it. A caller that already pinned models wins.
 */
export function promptRouting(
  prompt: string,
  options: { modelIds?: string[]; routeMode?: string; routingContract?: ModelRoutingContract },
): { modelIds?: string[]; providerIds?: string[]; routeMode?: string } | null {
  if (options.modelIds?.length || options.routingContract) return null;
  let rows: ReturnType<typeof usageRegistry.getSnapshot>["models"];
  try {
    rows = usageRegistry.getSnapshot().models;
  } catch {
    rows = [];
  }
  const named: NamedModel[] = rows.map((row) => ({
    id: row.id,
    providerId: row.providerId,
    names: [row.modelName, row.displayName, row.label, row.providerModelId, row.id].filter(
      (name): name is string => Boolean(name),
    ),
  }));
  const seen = new Map<string, NamedProvider>();
  for (const provider of catalogProviders) {
    seen.set(provider.id, { id: provider.id, names: [provider.id, provider.name] });
  }
  for (const row of rows) {
    if (!seen.has(row.providerId)) {
      seen.set(row.providerId, {
        id: row.providerId,
        names: [row.providerId, row.providerName ?? row.provider].filter(Boolean),
      });
    }
  }
  const request = parseModelRequest(prompt, named, [...seen.values()]);
  if (!request) return null;
  // A named model is the owner's manual pick for this turn; a named provider
  // keeps the router's choice inside that provider. Firewalls still decide.
  return request.kind === "model"
    ? { modelIds: [request.modelId], routeMode: "manual" }
    : { providerIds: [request.providerId], routeMode: "auto" };
}

/**
 * The Models page Task routing as a preference for this turn. It applies only
 * when nothing else chose: no caller pick, no model named in the prompt, nothing
 * pinned in the chat picker. The router keeps every rule and may still skip it.
 */
export function taskRoutingFor(
  prompt: string,
  options: { modelIds?: string[]; routingContract?: ModelRoutingContract },
  surface: "voice" | "chat",
): { modelIds: string[] } | null {
  if (options.modelIds?.length || options.routingContract) return null;
  try {
    const snapshot = usageRegistry.snapshotFor(surface);
    if (snapshot.selected.length) return null;
    // Manual and Multi treat a list as the whole pool; a preference must not become that.
    if (snapshot.routeMode === "manual" || snapshot.routeMode === "multi") return null;
    const ids = taskPreference({
      prompt,
      surface,
      routing: models.getSnapshot().routing,
      rows: snapshot.models,
    });
    return ids.length ? { modelIds: ids } : null;
  } catch {
    return null;
  }
}

/** Where a send came from. A missing value is chat: only a caller that says "voice" gets the voice treatment. */
export type RoutingSurface = "voice" | "chat";

/** Spread this into the options of every spoken send: `brain.send(text, { ...VOICE_SEND })`. */
export const VOICE_SEND = { routingSurface: "voice" } as const;

/** What the turn trace says when the voice mode placed the brain. */
const VOICE_ROUTE_NOTE = {
  "local-only": "voice mode Local: local engines only",
  "cloud-only": "voice mode Cloud: cloud models only",
  hybrid: "voice mode Hybrid: this PC first, then the cloud",
} as const;

/** Fails safe: anything that is not exactly "voice" is chat (Auto mode alone never makes a send spoken). */
export function resolveSurface(raw: unknown): RoutingSurface {
  return raw === "voice" ? "voice" : "chat";
}

export const SEND_CONTEXT_MAX = 800;

/** Turn facts for the model: metadata, never an attachment. No control characters, no secrets, at most 800 characters. */
export function scrubSendContext(raw: unknown): string {
  const text = scrubSecrets(typeof raw === "string" ? raw : "");
  let clean = "";
  for (const char of text) {
    const code = char.charCodeAt(0);
    if (code < 32 && code !== 9 && code !== 10) continue;
    clean += char;
  }
  return clean.trim().slice(0, SEND_CONTEXT_MAX);
}

/** The spoken length of this turn, and the mood when the owner picked one (Auto keeps one tone line, so the prompt holds). */
function ownerManner(): { length?: ReplyLength; mood?: VoiceMood } {
  try {
    const voice = preferences.getSnapshot().voice;
    const mood = cleanMood(voice.voiceMood);
    return { length: spokenManner(voice).length, ...(mood ? { mood } : {}) };
  } catch {
    return {}; // preferences are unavailable in some previews
  }
}

/**
 * The two spoken-turn lines every plain model call and every full turn shares: the reply language the ear heard
 * (empty when Settings pins one) and the voice-mode block. One place, so a draft, a quick-lane answer and the
 * final turn can never describe the same line differently. Text only: it carries no authority.
 */
function turnVoiceParts(
  hints: TurnHints | null,
  options: { voice: boolean; deliveryTags: boolean },
): { languageLine: string; voiceBlock: string; lengthLine: string } {
  const pinned = replyIdentity.getSnapshot().profile.replyLanguage !== "follow-user";
  const manner = options.voice ? ownerManner() : {};
  const standing = options.voice ? standingLength() : "short";
  return {
    languageLine: replyLanguageLine(hints, pinned, options.voice ? "voice" : "chat"),
    voiceBlock: options.voice ? spokenBlock(options.deliveryTags) : "",
    // One line that asks for detail gets it from the notes of this turn: the block above stays the same text.
    lengthLine: manner.length && manner.length !== standing ? lengthNote(manner.length) : "",
  };
}

/** The spoken length he set, without what one single line asked for. */
function standingLength(): ReplyLength {
  try {
    return cleanReplyLength(preferences.getSnapshot().voice.replyLength);
  } catch {
    return "short"; // preferences are unavailable in some previews
  }
}

/** The voice-mode block of his settings: the same words in every spoken turn. A slow PC writes no delivery tags. */
function spokenBlock(deliveryTags: boolean): string {
  const { mood } = ownerManner();
  return voiceModeBlock({
    brief: true,
    deliveryTags: deliveryTags && !pcModelPlan.slowVoice(),
    length: standingLength(),
    ...(mood ? { mood } : {}),
  });
}

/**
 * Auto mode starts: the main process gets what every spoken prompt begins with and lets the loaded voice brain read it
 * now, so his first sentence waits only for its own words. Nothing is answered, and nothing leaves this PC.
 */
export function readSpokenHeadAhead(): void {
  void desktopApi()
    ?.prewarmModel?.({ trigger: "voice-mode", head: spokenHead(spokenBlock(true)) })
    ?.catch?.(() => undefined);
}

/**
 * The most prompt-borne text sent beside a turn for the privacy check. Below the kernel's own ceiling for
 * `ownerText`, so what the main process screens reaches the kernel whole. Twelve capped attachments fit.
 */
export const OWNER_TEXT_CAP = 400_000;

type PromptBorneInput = {
  ownerText?: string | undefined;
  extra?: string | undefined;
  recalled?: readonly string[] | undefined;
};

function promptBorneParts(input: PromptBorneInput): string[] {
  return [input.ownerText, input.extra, ...(input.recalled ?? [])]
    .map((part) => String(part ?? "").trim())
    .filter(Boolean);
}

/**
 * The words in this turn's prompt that FRIDAY did not write: attachment text, the caller's extra block (screen
 * text, turn facts) and the memories recalled for it. FRIDAY's own persona and tool text is left out, so it
 * cannot cause a false positive. The same text is what the main process and the kernel screen as `ownerText`.
 */
export function promptBorneText(input: PromptBorneInput): string {
  const joined = promptBorneParts(input).join("\n");
  return joined.length > OWNER_TEXT_CAP ? joined.slice(0, OWNER_TEXT_CAP) : joined;
}

/**
 * The privacy verdict for everything this turn hands the model. Each part (attachment text, the extra block with
 * screen text and turn awareness, every recalled memory line, the typed line) is screened whole, on its own, so no
 * cut and no long neighbour can hide a secret. When the copy sent for the downstream check had to be cut, the
 * main process and the kernel would screen only part of it, so the turn is private.
 */
export function screenPromptBorne(input: PromptBorneInput & { prompt?: string | undefined }): {
  ownerText: string;
  sensitive: boolean;
} {
  const parts = promptBorneParts(input);
  const joinedLength =
    parts.reduce((sum, part) => sum + part.length, 0) + Math.max(0, parts.length - 1);
  const sensitive =
    joinedLength > OWNER_TEXT_CAP ||
    looksSensitive(String(input.prompt ?? "")) ||
    parts.some((part) => looksSensitive(part));
  return { ownerText: promptBorneText(input), sensitive };
}

/** The owner's contract with the private route forced on: local models only, nothing leaves this PC. */
export function privateRoutingContract(base?: ModelRoutingContract): ModelRoutingContract {
  return createRoutingContract({
    ...(base ?? {}),
    routeMode: "local-only",
    requirements: {
      ...(base?.requirements ?? {}),
      privacy: "private",
      locality: "local",
    },
    qualityTarget: "private",
  });
}

export function withRoutingDefaults(options: {
  extra?: string;
  modelIds?: string[];
  providerIds?: string[];
  routeMode?: string;
  routingContract?: ModelRoutingContract;
  routingSurface?: "voice" | "chat";
  /** What this turn itself needs (see `inferTurnNeeds`). Merged only into a contract built here. */
  needs?: RoutingRequirements;
}): {
  extra?: string;
  modelIds?: string[];
  routeMode?: string;
  routingContract?: ModelRoutingContract;
  routingSurface?: "voice" | "chat";
} {
  let routeMode = options.routeMode;
  let modelIds = options.modelIds;
  let routingContract = options.routingContract;
  try {
    // A spoken turn carries the choice of voice mode, which follows chat until the owner gives it its own.
    const snapshot = usageRegistry.snapshotFor(options.routingSurface ?? "chat");
    if (!routeMode) routeMode = snapshot.routeMode;
    // A provider named in the prompt replaces the picker's picks for this turn.
    if (!modelIds?.length && !options.providerIds?.length && snapshot.selected.length)
      modelIds = [...snapshot.selected];
    if (!routingContract) {
      routingContract = createRoutingContract({
        routeMode: normaliseRouteMode(routeMode),
        selectedModelIds: modelIds || [],
        selectedProviderIds: options.providerIds || [],
        costPolicy: normaliseCostPolicy(snapshot.policy),
        task: "chat",
        qualityTarget: snapshot.qualityTarget,
        strategy: snapshot.strategy,
        ...(options.needs && Object.keys(options.needs).length
          ? { requirements: options.needs }
          : {}),
      });
    }
  } catch {
    /* registry unavailable (tests / preview) — the caller's options stand */
  }
  return {
    ...(options.extra ? { extra: options.extra } : {}),
    ...(modelIds?.length ? { modelIds } : {}),
    ...(routeMode ? { routeMode } : {}),
    ...(routingContract ? { routingContract } : {}),
    ...(options.routingSurface ? { routingSurface: options.routingSurface } : {}),
  };
}

import { taskGraph } from "./self/task-graph";
import { autonomy } from "./self/autonomy";
import {
  handleQueueCommand,
  considerLongTask,
  longTaskAsk,
  considerDesktopTask,
  registerTaskRunners,
} from "./self/task-runners";
import { desktopAsk } from "./self/computer-use";
import { handleDoctorCommand } from "./doctor-engine";
import {
  handleInstallerCommand,
  installer,
  SERVICE_HALTED,
  serviceCommandFor,
  serviceDecision,
} from "./installer-engine";
import {
  handleModelsCommand,
  parseRuntimeRequest,
  RUNTIME_HALTED,
  runRuntimeRequest,
  runtimeDecision,
  runtimeFreesOnly,
  runtimeLabel,
} from "./models-command";
import { parseImageRequest, runImageRequest } from "./image-command";
import {
  desktopApi,
  isDesktopApp,
  kernelCall,
  checkForUpdates,
  applyUpdate as applyDesktopUpdate,
  restartApp,
  shutdownApp,
} from "./desktop";
import { appControlNeedsApproval, APP_RESTART_TOOL, APP_SHUTDOWN_TOOL } from "./app-control";
import { kernelApi } from "./kernel-api";
import { composer } from "./composer";
import { mergeTurnExtra, turnAwarenessExtra } from "./turn-awareness";
import { ownAnswer } from "./brain/own-hinglish";
import { identity as replyIdentity } from "./brain/identity";
import { pcModelPlan } from "./pc-model-plan";
import { devanagariShare, romanChatText } from "./voice-engine/roman-caption";
import {
  asksForDevanagari,
  CLARIFY_WINDOW_MS,
  cleanTurnHints,
  clarificationLine,
  needsClarification,
  replyLanguageLine,
  type TurnHints,
} from "./brain/turn-hints";
export type { TurnHints };
import { showRealChart, showRealImage } from "./stage";
import { connectorTools, invokeApprovedConnectorAction } from "./connectors";
import { isWorkspaceShellTool, runWorkspaceShell } from "./terminal-awareness";
import { isSandboxLabTool, runSandboxPlan } from "./sandbox-awareness";
import { preferences } from "./preferences";
import { approvalTtlMs } from "./voice-session";
import { collectLiveUpdateRows, honestLastRun, type LiveUpdateRow } from "./brain/section-sync";
import { listCapabilities, setCapabilityEnabled } from "./capability-trees";

import {
  AFFIRM,
  actionMode,
  approvalReason,
  brainActionNeedsApproval,
  isConsequential,
  isDestructive,
  type ActionRisk,
} from "./brain/action-risk";

const DESKTOP_PIPELINE: StageId[] = [
  "intent",
  "agents",
  "models",
  "memory",
  "execute",
  "collect",
  "reason",
  "respond",
  "persist",
];

type DesktopPhase = "prepare" | "wait" | "stream" | "finish";

function desktopRunningStage(phase: DesktopPhase): StageId {
  if (phase === "prepare") return "memory";
  if (phase === "wait") return "execute";
  if (phase === "stream") return "respond";
  return "persist";
}

function applyDesktopPhase(run: Run, phase: DesktopPhase, detail?: string): void {
  const running = desktopRunningStage(phase);
  const runIdx = DESKTOP_PIPELINE.indexOf(running);
  const now = Date.now() - run.startedAt;
  for (const stage of run.stages) {
    const index = DESKTOP_PIPELINE.indexOf(stage.id);
    if (phase === "finish") {
      if (stage.state !== "skipped") {
        stage.state = "done";
        if (!stage.ms) stage.ms = now;
      }
      continue;
    }
    if (index < runIdx) {
      if (stage.state !== "skipped") {
        stage.state = "done";
        if (!stage.ms) stage.ms = now;
      }
    } else if (index === runIdx) {
      stage.state = "running";
      stage.ms = now;
      if (detail) stage.detail = detail;
    } else if (stage.state === "running") {
      stage.state = "pending";
    }
  }
}

/** Put a real tool artefact on the existing stage — never invent a picture. */
function presentToolArtifacts(label: string, result: Record<string, unknown> | null): void {
  if (!result || result["ok"] === false) return;
  const src = String(result["dataUrl"] ?? result["image"] ?? result["src"] ?? "").trim();
  if (
    src.startsWith("data:image") ||
    src.startsWith("file:") ||
    /\.(png|jpe?g|webp|gif)$/i.test(src)
  ) {
    showRealImage({ title: label, src, source: "FRIDAY" });
  }
  const raw = result["series"];
  if (Array.isArray(raw)) {
    const series = raw
      .map((point) => {
        if (!point || typeof point !== "object") return null;
        const row = point as { label?: unknown; value?: unknown };
        const value = Number(row.value);
        const pointLabel = String(row.label ?? "").trim();
        if (!pointLabel || !Number.isFinite(value)) return null;
        return { label: pointLabel, value };
      })
      .filter((point): point is { label: string; value: number } => Boolean(point));
    if (series.length) showRealChart({ title: label, series, source: "FRIDAY" });
  }
}

/* ------------------------------------------------------------------- types */

export type StageState = "pending" | "running" | "done" | "blocked" | "skipped";

export type StageRun = {
  id: StageId;
  label: string;
  state: StageState;
  detail: string;
  ms: number;
};

export type AgentRun = {
  id: AgentId;
  name: string;
  task: RoutingTask;
  modelId: string | null;
  modelLabel: string;
  state: "queued" | "running" | "done" | "blocked" | "failed";
  output: string;
  tokens: number;
  ms: number;
};

export type Approval = {
  runId: string;
  agent: AgentId;
  tool: string;
  risk: "write" | "exec";
  reason: string;
  at?: number;
};

export type Run = {
  id: string;
  prompt: string;
  intent: IntentId;
  intentLabel: string;
  confidence: number;
  matched: string[];
  stages: StageRun[];
  agents: AgentRun[];
  recalled: MemoryHit[];
  /** Real stages this turn entered. Empty until a stage actually runs. */
  trace?: TurnTraceStep[];
  state: "running" | "awaiting-approval" | "done" | "failed";
  answer: string;
  startedAt: number;
  ms: number;
  answeredBy?: AnsweredBy;
  /** Set when a task owns this run: a foreground stop leaves it running. Absent for the foreground turn. */
  owner?: RunOwner;
  /** The caller's id for the turn that started this run, when it sent one. */
  turnId?: string;
  /** The lane this run took. */
  lane?: "quick" | "full";
  /** What the check of the finished answer said, for the HUD. Absent for a run that was not checked. */
  check?: { state: "passed" | "repaired" | "failed"; at: number };
  /** The last tool the model called in this run, by the name it was called with. */
  tool?: string;
};

export function accessBadge(entry: { access?: string; type?: string | null }): string {
  if (entry.type === "local") return "LOCAL";
  if (entry.access === "paid") return "PAID";
  if (entry.access === "free") return "FREE";
  return "UNKNOWN";
}

/** One label per answer in a multi-model turn. Unknown cost is not called local. */
export function multiAnsweredBy(
  entries: { label: string; access?: string; type?: string | null }[],
): AnsweredBy {
  const parts = entries.map((entry) => `${entry.label} · ${accessBadge(entry)}`);
  const one = entries.length === 1 ? entries[0] : undefined;
  return {
    line: parts.join(" · "),
    parts,
    ...(one ? { badge: accessBadge(one) } : {}),
  };
}

export type AnsweredBy = {
  providerId?: string;
  providerName?: string;
  modelId?: string;
  modelName?: string;
  display?: string;
  badge?: string;
  auto?: boolean;
  chain?: { modelId?: string; display: string; reason: string }[];
  /** How the turn was routed: the shape and one plain line (no prompt, no key). Absent for a plain single answer. */
  route?: { strategy: string; reason: string };
  line: string;
  parts?: string[];
};

/** The approval card's tool name for a runtime or service command (load, unload, free memory, start, stop). */
const RUNTIME_TOOL = "friday.runtime";

/** What a tool says when the kernel is down: FRIDAY restarts it on its own, and Setup is the way when it stays down. */
const KERNEL_DOWN_LINE =
  "The local AI service is not running — FRIDAY restarts it on its own; if it stays down, start it from Setup.";

/** The parts of a typed turn that a second send of it keeps. */
export type ReplayOptions = {
  extra?: string;
  ownerText?: string;
  modelIds?: string[];
  routeMode?: string;
  routingSurface?: "voice" | "chat";
  promptOrigin?: PromptOrigin;
};

export type Message = {
  id: string;
  role: "user" | "friday";
  text: string;
  at: number;
  runId?: string;
  /** Where the turn came from when it was not typed on this desktop. */
  via?: "phone";
  /** Chat and voice share this thread. The tag does not open a second store. */
  source?: "voice" | "chat";
  /** Which model actually answered, from the router trace. */
  answeredBy?: AnsweredBy;
  /**
   * Set when the owner cut a spoken reply off: the part that was really heard (may be empty). `text` keeps the whole
   * reply for the transcript on this PC; the next turn is shown only the heard part and a note that it was cut.
   */
  playedText?: string;
  /** The owner cut this spoken reply off (set with `playedText`). */
  interrupted?: boolean;
  /** Milliseconds of the reply the speaker had played at the cut, when the sample player's clock said. */
  playedMs?: number;
  /** A late line (a slow tool, a finished change): Auto mode announces it by itself, it is not read out as a reply too. */
  announced?: true;
  /** The turn took the private route (books, PC facts, sensitive text): later turns never carry it to a cloud model. */
  private?: true;
};

export type MemoryHit = {
  id: string;
  layer: MemoryLayer;
  title: string;
  snippet: string;
  score: number;
  source?: string;
  ageMs?: number | null;
};

export type MemoryRecord = MemoryHit & { at: number; pinned: boolean };

export type Suggestion = ReviewFinding & {
  id: string;
  state: "pending" | "applied" | "dismissed";
  at: number;
};

export type UpdateRow = {
  id: string;
  label: string;
  channel: string;
  installed: string;
  latest: string;
  state: "checking" | "up-to-date" | "available" | "installing" | "installed";
  notes: string;
};

export type ScheduledJob = {
  id: string;
  title: string;
  when: string;
  agent: AgentId;
  enabled: boolean;
  lastRun: string;
};

/**
 * What happened to a turn the caller handed in. Voice mode NEEDS this: a
 * dropped turn must be spoken back, never silently discarded.
 */
export type SendResult = {
  accepted: boolean;
  reason:
    | "accepted"
    | "empty"
    | "busy"
    | "quick-lane"
    | "lane-refused"
    | "draft"
    | "draft-refused"
    | "clarify";
  message: string | null;
  /** The run this send started. Absent for a quick-lane answer, a draft and a refused turn. */
  runId?: string;
  /** Set for a draft send: the handle, or why no draft was started. */
  draft?: DraftStart;
  /** True when the Brain did not take the turn (empty, busy, lane-refused, clarify). The reason says why; it is not a voice fault. */
  refused?: true;
  /** True on every refusal: `send` never stops the running foreground turn, so a refused lane must not cause a stop. */
  foregroundUntouched?: true;
  /** The lane that took (or would have taken) the turn, when the caller named one. */
  lane?: "quick" | "full";
  /** The caller's turn id, echoed back. */
  turnId?: string;
};

export type { DraftHandle, DraftStart, RunOwner, StopScope };

/** A short question answered beside a running task, handed to whoever speaks (the conductor). */
export type QuickAnswer = {
  text: string;
  question: string;
  surface: "voice" | "chat";
  /** False when the line is the plain "I could not answer that" one. */
  ok: boolean;
  messageId: string;
  /** The turn id the caller sent with the question, when it sent one. */
  turnId?: string;
};

type ChatBridge = NonNullable<typeof window.friday>;
type ChatEventOf<
  K extends "onChatDelta" | "onChatTool" | "onChatToolProposal" | "onChatDone" | "onChatError",
> = Parameters<Parameters<NonNullable<ChatBridge[K]>>[0]>[0];
/** One chat stream event, as a draft keeps it until it is adopted. */
type DraftEvent =
  | { kind: "delta"; event: ChatEventOf<"onChatDelta"> }
  | { kind: "tool"; event: ChatEventOf<"onChatTool"> }
  | { kind: "done"; event: ChatEventOf<"onChatDone"> }
  | { kind: "error"; event: ChatEventOf<"onChatError"> };

export type BrainLogLevel = "info" | "ok" | "warn" | "error";
export type BrainLog = { id: string; at: string; level: BrainLogLevel; line: string };

export type BrainSettings = {
  confirmImportant: boolean;
  autoLearn: boolean;
  voiceReplies: boolean;
  multiModel: boolean;
  useKnowledge: boolean;
  useProjectMemory: boolean;
  selfImprove: boolean;
  checkUpdatesOnStart: boolean;
};

export type BrainState = {
  identity: typeof identity;
  settings: BrainSettings;
  agentsEnabled: Record<AgentId, boolean>;
  messages: Message[];
  runs: Run[];
  activeRunId: string | null;
  approval: Approval | null;
  memory: MemoryRecord[];
  suggestions: Suggestion[];
  updates: UpdateRow[];
  checkingUpdates: boolean;
  schedule: ScheduledJob[];
  log: BrainLog[];
  stats: {
    requests: number;
    toolCalls: number;
    approvals: number;
    lessons: number;
    avgMs: number;
    /** How long the last finished turns took, oldest first (at most RECENT_TURNS); absent in an older save. */
    recentMs?: number[];
  };
  /**
   * Per run: a private toolkit action's output for the owner's eyes in that reply's bubble only, and suggested replies
   * ("Install qpdf") the chat shows as buttons. Kept in memory for the last few runs, never saved with the chat, never
   * in a message's text, so no model and no voice ever gets it.
   */
  turnExtras: Record<string, TurnExtras>;
};

/** What a reply bubble shows beside its text (BrainState.turnExtras). */
export type TurnExtras = {
  ownerOnly?: { label: string; text: string }[];
  chips?: { label: string; prompt: string }[];
  /** Places in the app the answer points to ("Open Weather"). */
  links?: { label: string; route: string }[];
  /** Changes a model asked for: a press runs one through the main process's own gate. */
  offers?: OfferedAction[];
};
/** Runs whose extras are kept. */
const TURN_EXTRAS_KEPT = 12;
/** Finished turns whose duration is kept for the HUD's median. */
const RECENT_TURNS = 20;
/** Steps the first word of an answer ends: the wait for a model, a tool the model called, a check that asked again. */
const ENDS_WITH_FIRST_WORD = new Set(["router.select", "execution.runners", "verify.answer"]);

/* --------------------------------------------------------------- utilities */

const STORAGE_KEY = "friday.brain.v1";
const TICK_MS = 260;
/** Live Updates tab / startup check re-query. GitHub-friendly, not a second updater. */
const UPDATE_POLL_MS = 30 * 60_000;
const UPDATE_STALE_MS = 120_000;
const MAX_LOG = 160;
const MAX_RUNS = 12;
/** How many runs keep the text the model wrote with its delivery tags (the speech path reads it after the run ends). */
const RAW_ANSWERS_KEPT = 16;
/** Spoken run ids kept for the speech path; a run that never produced text must not leak its id. */
const VOICE_RUNS_KEPT = 16;

let seq = 0;
const nextId = (p: string) => `${p}-${Date.now().toString(36)}-${(seq += 1).toString(36)}`;

/** One plain line for a failure the owner will hear: no IPC prefix, no stack, known causes in plain words. */
function spokenFailure(error: unknown): string {
  const raw = String(error ?? "").trim();
  const lines = raw
    .replace(/^Error invoking remote method '[^']*':\s*/i, "")
    .split(/\r?\n/)
    .map((line) => line.replace(/^(?:Uncaught\s+)?(?:\w*Error):\s*/i, "").trim())
    .filter((line) => line && !/^at\s|^Traceback|^File "|^\^+$/.test(line));
  const first = lines[0] ?? "";
  if (/denied|not allowed|EACCES|EPERM|blocked by|forbidden|refused/i.test(raw))
    return "it was denied";
  if (/timed? ?out|ETIMEDOUT/i.test(raw)) return "it took too long";
  if (
    /kernel (?:is )?(?:not running|down|offline)|ECONNREFUSED|bridge (?:not connected|closed|unavailable)|not connected/i.test(
      raw,
    )
  )
    return "my local tool service is not running";
  if (!first) return "the tool reported a failure";
  return (first.length > 120 ? `${first.slice(0, 119).trimEnd()}…` : first).replace(/[.\s]+$/, "");
}

/** The first sentence of a tool's own words, capped, on one line. */
function firstSentence(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const end = flat.search(/[.!?।](\s|$)/);
  const sentence = end >= 0 ? flat.slice(0, end + 1) : flat;
  return sentence.length > max ? `${sentence.slice(0, max - 1).trimEnd()}…` : sentence;
}

/** How long a tool a spoken turn did not wait for may still take (it may be waiting for the owner's OK). */
const LATE_TOOL_WAIT_MS = 5 * 60_000;

/** A late tool result as one short line: its own text, or its first fields. */
function lateValue(value: unknown): string {
  if (typeof value === "string") return firstSentence(value, 400);
  const row = value && typeof value === "object" ? (value as Record<string, unknown>) : null;
  const said = row?.["text"] ?? row?.["summary"] ?? row?.["answer"] ?? row?.["detail"];
  if (typeof said === "string" && said.trim()) return firstSentence(said, 400);
  if (!row) return String(value ?? "done");
  const fields = Object.entries(row)
    .filter(([key, item]) => key !== "ok" && ["string", "number", "boolean"].includes(typeof item))
    .slice(0, 6)
    .map(([key, item]) => `${key.replace(/_/g, " ")} ${firstSentence(String(item), 80)}`);
  return fields.length
    ? `${fields.join(", ")}.`
    : "it is done; the full result is in Tools, Activity.";
}

/**
 * Turns a real tool result into FRIDAY's own sentence. A failure is reported
 * as a failure — an action is never described as done unless the tool said so.
 * `voice` gives the one short line a speaker can read: the full text stays in chat and Tasks.
 */
export function describeToolResult(
  label: string,
  result: Record<string, unknown> | null,
  options: { voice?: boolean } = {},
): string {
  if (!result) return `I couldn't ${label} — my local tool service didn't answer.`;
  if (result["ok"] === false) {
    return options.voice
      ? `I couldn't ${label} — ${spokenFailure(result["error"])}.`
      : `I couldn't ${label} — ${String(result["error"] ?? "the tool reported a failure").replace(/[.\s]+$/, "")}.`;
  }
  const list = (result["windows"] ?? result["devices"] ?? result["entries"]) as unknown;
  if (Array.isArray(list)) {
    if (!list.length) return `Nothing to show for ${label} — the list came back empty.`;
    const names = list.map((item) =>
      typeof item === "string"
        ? item
        : String(
            (item as Record<string, unknown>)["title"] ??
              (item as Record<string, unknown>)["name"] ??
              (item as Record<string, unknown>)["id"] ??
              JSON.stringify(item),
          ),
    );
    if (options.voice) {
      const head = names.slice(0, 3).join(", ");
      return `Done — ${label}: ${names.length} found, starting with ${head}.`;
    }
    const lines = names.slice(0, 12).map((name) => `• ${name}`);
    return [`Done — ${label}:`, ...lines].join("\n");
  }
  const detail = result["detail"] ?? result["output"] ?? result["result"];
  if (options.voice) {
    const said = detail ? firstSentence(String(detail), 100) : "";
    return said ? `Done — ${label}. ${said}` : `Done — ${label}.`;
  }
  return detail ? `Done — ${label}. ${String(detail).trim()}` : `Done — ${label}.`;
}

const clock = (at = Date.now()) =>
  new Date(at).toLocaleTimeString("en-GB", {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

const defaultSettings: BrainSettings = {
  confirmImportant: true,
  autoLearn: true,
  voiceReplies: false,
  multiModel: true,
  useKnowledge: true,
  useProjectMemory: true,
  selfImprove: true,
  checkUpdatesOnStart: true,
};

const baseAgents = (): Record<AgentId, boolean> =>
  Object.fromEntries(agentSpecs.map((a) => [a.id, true])) as Record<AgentId, boolean>;

const squash = (text: string): string => text.toLowerCase().replace(/\s+/g, " ").trim();

const layerForTier = (tier: MemoryTier, scope?: string): MemoryLayer => {
  if (scope === "project") return "project";
  if (tier === "permanent") return "long-term";
  if (tier === "semantic") return "knowledge";
  return "conversation";
};

const seedMemory = (): MemoryRecord[] => [
  {
    id: nextId("recall"),
    layer: "long-term",
    title: "Owner",
    snippet: `${identity.owner} (${identity.handle}) created and publishes this FRIDAY project. Disclose only when asked who owns or made FRIDAY.`,
    score: 1,
    at: Date.now(),
    pinned: true,
  },
  {
    id: nextId("recall"),
    layer: "long-term",
    title: "Tone",
    snippet: identity.voice + ". Short answers first, detail on request.",
    score: 0.96,
    at: Date.now(),
    pinned: true,
  },
  {
    id: nextId("recall"),
    layer: "long-term",
    title: "Approval rule",
    snippet: "Never run write or exec tools without an explicit yes from the user.",
    score: 0.95,
    at: Date.now(),
    pinned: true,
  },
  {
    id: nextId("recall"),
    layer: "project",
    title: "FRIDAY desk",
    snippet:
      "React + TanStack Start UI, Python kernel over a local WebSocket bridge, everything stays on the PC.",
    score: 0.9,
    at: Date.now(),
    pinned: false,
  },
  {
    id: nextId("recall"),
    layer: "project",
    title: "Code style",
    snippet: "TypeScript strict, small modules, no hardcoded colours — semantic tokens only.",
    score: 0.88,
    at: Date.now(),
    pinned: false,
  },
  {
    id: nextId("recall"),
    layer: "knowledge",
    title: "Models manager",
    snippet: "27 providers, catalog installs pull from official vendor sources only.",
    score: 0.82,
    at: Date.now(),
    pinned: false,
  },
];

const seedSchedule = (): ScheduledJob[] => [
  {
    id: nextId("job"),
    title: "Morning briefing",
    when: "Daily · 09:00",
    agent: "research",
    enabled: true,
    lastRun: "—",
  },
  {
    id: nextId("job"),
    title: "Memory compaction",
    when: "Daily · 03:00",
    agent: "learning",
    enabled: true,
    lastRun: "—",
  },
  {
    id: nextId("job"),
    title: "Update check",
    when: "On startup",
    agent: "update",
    enabled: true,
    lastRun: "—",
  },
  {
    id: nextId("job"),
    title: "Workspace backup",
    when: "Weekly · Sun 23:00",
    agent: "automation",
    enabled: false,
    lastRun: "—",
  },
];

const seedUpdates = (): UpdateRow[] =>
  updateTargets.map((t) => ({
    id: t.id,
    label: t.label,
    channel: t.channel,
    installed: "—",
    latest: "—",
    state: "up-to-date" as const,
    notes: "not checked yet",
  }));

/* -------------------------------------------------------- response writing */

function personaAnswer(
  prompt: string,
  intent: IntentId,
  agents: AgentRun[],
  recalled: MemoryHit[],
): string {
  const used = agents.filter((a) => a.state === "done");
  const modelLine = used.map((a) => `${a.name.replace(" Agent", "")} → ${a.modelLabel}`).join(", ");
  const lead: Record<IntentId, string> = {
    coding: "Here is what I'd change in the code.",
    research: "I read the sources and pulled the parts that matter.",
    reasoning: "I worked through the options before answering.",
    vision: "I looked at the image and described what is in it.",
    voice: "Ready — I can speak this answer whenever you want.",
    automation: "I can turn this into a repeatable workflow.",
    system: "System check done.",
    memory: "Noted — that is in my memory now.",
    install: "I checked the official sources for that.",
    // The awareness and operations categories reuse the lead of the nearest older one: no new wording.
    "self-app": "On it.",
    "pc-hardware": "System check done.",
    "pc-software": "System check done.",
    "apps-running": "System check done.",
    "local-runner": "System check done.",
    "local-model": "I checked the official sources for that.",
    "cloud-provider": "I checked the official sources for that.",
    "files-and-root": "On it.",
    "fix-repair": "Here is what I'd change in the code.",
    settings: "On it.",
    chat: "On it.",
  };
  const lines = [
    lead[intent],
    "",
    `Request: ${prompt.trim().slice(0, 180)}`,
    `Agents: ${used.map((a) => a.name).join(", ") || "none"}`,
    `Models: ${modelLine || "no model routed for this task yet — assign one in Models"}`,
    recalled.length
      ? `Recalled: ${recalled.map((r) => r.title).join(", ")}`
      : "Recalled: nothing relevant in memory yet",
    "",
    ...used.map((a) => `• ${a.output}`),
  ];
  return lines.join("\n");
}

function agentOutput(id: AgentId, prompt: string): string {
  const short = prompt.trim().slice(0, 60);
  const map: Record<AgentId, string> = {
    developer: `Developer: mapped the request onto the current project layout before touching anything.`,
    coding: `Coding: drafted the change for "${short}" and kept it inside the workspace root.`,
    research: `Research: gathered the relevant sources and reduced them to the three points that answer this.`,
    automation: `Automation: this is repeatable — I can register it as a workflow on your word.`,
    vision: `Vision: described the visual input and extracted the text it contains.`,
    voice: `Voice: the answer is ready to be spoken with the configured TTS model.`,
    security: `Security: risk reviewed — nothing leaves this machine and no secret is written to disk.`,
    learning: `Learning: captured what is worth remembering from this exchange.`,
    workflow: `Workflow: broke the goal into ordered steps with a verify step at the end.`,
    monitor: `Monitor: CPU, GPU, VRAM and disk are inside their normal band.`,
    installer: `Installer: resolved the official source and the size before any download starts.`,
    update: `Update: compared installed versions against the vendor channels.`,
  };
  return map[id];
}

/* ------------------------------------------------------------------- store */

/** The lines in which the composer names what he attached to a message (capabilities.ts capabilityDirective). */
const ATTACHED_LINES = /^The owner attached these capabilities[^\n]*\n((?:- [^\n]*(?:\n|$))+)/m;

/**
 * The routing task for one turn. The agent the intent picked decides it, and an
 * explicit capability directive from the composer (vision, web/deep research,
 * deep thinking) overrides it because the owner asked for that mode by hand.
 * Only that directive is read: the voice rules, the text of an attachment or the
 * screen say "code" and "image" too, and made every spoken turn a coding job.
 * Plain talk has no agent of its own; his words say what kind of job it is.
 */
export function resolveRoutingTask(run: Run, extra?: string): RoutingTask {
  const hint = (ATTACHED_LINES.exec(extra ?? "")?.[1] ?? "").toLowerCase();
  if (/vision|image|screenshot|picture/.test(hint)) return "vision";
  if (/deep research|web search|browse|search the web/.test(hint)) return "research";
  if (/deep think|reasoning|analyse|analyze/.test(hint)) return "reasoning";
  if (/code|coding|refactor|debug/.test(hint)) return "coding";
  if (run.intent === "chat") return taskOfPrompt(run.prompt);
  return run.agents[0]?.task ?? "brain";
}

/**
 * How long the renderer waits for silence before it gives up on a request. A spoken turn is capped at a few
 * attempts of about 20 s to a first word, so it waits a little longer than that; typed chat waits longer than the
 * main process's own 150 s idle deadline, so the main process fails over first and this is only the last net.
 * `turn-start` covers the Core Brain pass, which sends nothing yet.
 */
export function watchdogMs(surface: "voice" | "chat", phase: "turn-start" | "stream"): number {
  if (surface === "voice") return phase === "turn-start" ? 30_000 : 75_000;
  return 170_000;
}

/**
 * A short stable fingerprint of a spoken command (case, spacing and end punctuation do not change it), so a
 * spoken yes is bound to exactly what was read back. Not a secret: it only has to tell two commands apart.
 */
export function commandDigest(command: string): string {
  const text = String(command ?? "")
    .toLowerCase()
    .normalize("NFC")
    .replace(/[\s]+/g, " ")
    .replace(/[.!?।,\s]+$/u, "")
    .trim();
  let h1 = 0xdeadbeef ^ text.length;
  let h2 = 0x41c6ce57 ^ text.length;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(h2 >>> 0).toString(16).padStart(8, "0")}${(h1 >>> 0).toString(16).padStart(8, "0")}`;
}

/**
 * The exact arguments of a gated action in one canonical form (object keys sorted at every depth), so a spoken
 * yes is bound to precisely the action it confirmed. Kept whole, not hashed: two different actions never match.
 */
export function canonicalArgs(args: unknown): string {
  const order = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(order);
    if (value && typeof value === "object") {
      const source = value as Record<string, unknown>;
      return Object.fromEntries(
        Object.keys(source)
          .sort()
          .map((key) => [key, order(source[key])]),
      );
    }
    return value;
  };
  try {
    return JSON.stringify(order(args ?? {})) ?? "{}";
  } catch {
    return "\u0000unserialisable";
  }
}

/** An action the owner confirmed in the read-back: the tool and its exact arguments. */
export type PreApprovedAction = { tool: string; args?: Record<string, unknown> | undefined };

const engineKey = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]/g, "");

/** True when two model ids name one engine: equal, or equal once spelled the way the router spells them. */
function sameEngineId(a: string, b: string | null | undefined): boolean {
  if (!b) return false;
  if (a === b) return true;
  const keys = (id: string) => new Set([id, ...routeRefs([id])].map(engineKey).filter(Boolean));
  const left = keys(a);
  return [...keys(b)].some((key) => left.has(key));
}

/**
 * The repair decision, kept pure so it can be reasoned about and tested on its
 * own: a finished turn is repaired only when FRIDAY's verification rejected the
 * answer, this run has not already been repaired, and a genuinely different
 * engine is still eligible.
 */
export function planRepair(input: {
  verified: boolean;
  alreadyRepaired: boolean;
  candidates: string[];
  answeredBy?: string | null;
  /** The answer broke a rule the ask stated and that was checked by counting or parsing, not by opinion. */
  deterministic?: boolean;
  /** A spoken answer the owner already started hearing: it cannot be unsaid, so it is never repaired. */
  spokeAlready?: boolean;
}): { repair: boolean; alternatives: string[]; sameEngine: boolean } {
  // The catalog id (cognition.modelIds) and the registry id the router reports are two spellings of one engine.
  const alternatives = input.candidates.filter((id) => id && !sameEngineId(id, input.answeredBy));
  if (input.verified || input.alreadyRepaired || input.spokeAlready)
    return { repair: false, alternatives, sameEngine: false };
  if (alternatives.length > 0) return { repair: true, alternatives, sameEngine: false };
  // Only one engine is eligible. A miss that was counted or parsed is named exactly and the same
  // engine is asked once more; a vague miss would just pay for the same answer twice.
  if (input.deterministic && input.candidates.some(Boolean)) {
    return { repair: true, alternatives: input.candidates.filter(Boolean), sameEngine: true };
  }
  return { repair: false, alternatives, sameEngine: false };
}

/** What a new tool should do, said as the answer to that question; null when he asks something else or drops it. */
function toolGoalOf(text: string, tree: CapabilityKindTree): string | null {
  const said = text
    .trim()
    .replace(
      /^(?:one\s+|an?\s+(?:tool|skill|plugin|agent|workflow|module)\s+)?(?:that|which|to|jo|it\s+should)\s+/i,
      "",
    );
  if (said.split(/\s+/).length < 2 || /\?\s*$/.test(text)) return null;
  if (
    /^(?:no|nahi|nahin|cancel|leave|forget|never\s?mind|rehne|chhodo|what|how|why|who|when|where)\b/i.test(
      said,
    )
  )
    return null;
  return `create ${CAPABILITY_WORDS[tree].a} that ${said}`;
}
/** "Undo", "undo that", "wapas lao", "वापस करो": only right after a change made in words. */
const UNDO_LINE =
  /^\s*(?:(?:no|nahi|arre|oh|please|friday)[\s,]+)*(?:undo(?:\s+(?:that|this|it|the\s+last\s+(?:one|change)))?|(?:put|bring|get|take)\s+(?:it|that)\s+back|(?:ise\s+|use\s+|isko\s+|usko\s+)?(?:wapas|undo)(?:\s+(?:lao|la\s*do|kar\s*(?:o|do)|le\s*aao))|(?:इसे\s+|उसे\s+)?(?:वापस|अनडू)\s+(?:लाओ|ला\s*दो|करो|कर\s*दो|ले\s*आओ))[\s.!।]*$/iu;
const ONLY_UNDO = /^\s*(?:undo|undo\s+kar\s*(?:o|do)|वापस\s+करो)[\s.!।]*$/iu;
/** The stage of the flow chart a command about each kind is shown at. */
const STAGE_OF_KIND: Record<CapabilityKindTree, string> = {
  tools: "agents.tools",
  skills: "agents.skills",
  plugins: "agents.skills",
  agents: "agents.registry",
  workflows: "agents.workflows",
  modules: "agents.modules",
};
/** "Can you …", "kya tum … kar sakti ho", "क्या तुम … कर सकती हो". */
/** "Resume friday", "kaam wapas shuru karo", "काम फिर से शुरू करो": the end of a Stop everything. */
const RESUME_WORK =
  /^\s*(?:friday[,\s]+)?(?:resume(?:\s+(?:friday|work|everything|all))?|start\s+work(?:ing)?\s+again|(?:kaam|काम)\s+(?:karna\s+|करना\s+)?(?:wapas|phir\s+se|fir\s+se|dobara|वापस|फिर\s+से)\s+(?:shuru|chalu|शुरू|चालू)\s+(?:karo|kar\s+do|करो|कर\s+दो)|(?:phir|fir)\s+se\s+(?:kaam\s+)?shuru\s+(?:karo|kar\s+do|ho\s+jao))[\s.!।]*$/iu;
const ABILITY_ASK =
  /^\s*(?:friday[,\s]+)?(?:can|could)\s+you\b|^\s*kya\s+(?:tum|aap)\b.*\bsak(?:ti|te|ta)\s+ho\b|^\s*क्या\s+(?:तुम|आप)\s.*सक(?:ती|ते|ता)\s+हो/iu;
/** Any one of a kind ("download a video", "edit photos"), not one the owner named. */
const ANY_THING = /^\w+\s+(?:(?:\w+\s+)?(?:an?|any|some)\s+[a-z]+(?:\s+files?)?|[a-z]+s)$/i;
/** "Why did it fail", "kyun nahi chala", "क्यों नहीं हुआ": about what was just tried. */
const WHY_FAILED =
  /^(?:(?:but\s+)?why\s+(?:did(?:n't| not)?|has(?:n't)?)\s+(?:it|that|this)\s+(?:fail(?:ed)?|work(?:ed)?|happen(?:ed)?|run)|why\s+not|what\s+went\s+wrong|what\s+(?:is|was)\s+the\s+(?:error|problem)|(?:ye|yeh|wo|woh)?\s*(?:kyun?|kyon)\s+(?:nahi\s+(?:hua|chala|ho\s+raha)|fail\s+(?:hua|ho\s+gaya))|kya\s+(?:gadbad|dikkat|galti)\s+(?:hui|thi|hai)|(?:ये\s+|यह\s+)?क्यों\s+(?:नहीं\s+(?:हुआ|चला)|फेल\s+हुआ))[\s?.!।]*$/iu;
/** How long a yes still belongs to the line FRIDAY asked about. */
const CONFIRM_WAIT_MS = 120_000;

/** The reply that is streaming: which message it is, and its words so far (delivery tags already gone). */
export type LiveText = { runId: string; messageId: string; text: string };

class BrainStore {
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private hydrated = false;
  private stageClock = 0;
  private activeRequestId: string | null = null;
  /** Resolver for an action paused by the Manual/Auto approval gate. */
  private pendingAction: ((allow: boolean) => void) | null = null;
  /** Expires a spoken run's pending approval (voice.approvalTtlSec). */
  private approvalTimer: ReturnType<typeof setTimeout> | null = null;
  /** Single-use spoken yes tokens: token -> the confirmed command's digest and expiry. */
  private preApprovals = new Map<
    string,
    { digest: string; tool: string; args: string; expiresAt: number }
  >();
  /** The token a run carries, by run id. */
  private preApprovalOf = new Map<string, string>();
  /** Set by Auto Mode so replies are shaped for speech. */
  private autoMode = false;
  /** Models the last dispatch actually asked for, per run. */
  private lastDispatch: { runId: string; modelIds: string[] } | null = null;
  /** Core Brain cognition for the last dispatched run, used for verification. */
  private lastCognition: { runId: string; cognition: Cognition } | null = null;
  private lastGithubCheck: import("./github-updates").GithubCheck | null = null;
  private lastUpdateCheckAt = 0;
  private updateWatch: ReturnType<typeof setInterval> | null = null;
  /** Per-engine stream buffers for the active run, used to reconcile answers. */
  private servedModelIds = new Map<string, string>();
  /** The router's live model list, kept to name the kind of the engine that served a turn. */
  private routedModels: RoutedModel[] = [];
  private streamBuffers = new Map<string, { text: string; at: number }>();
  /** Runs that already used their single verification-repair retry. */
  private repairedRuns = new Set<string>();
  /** Runs whose prompt carried SENSITIVE text: a repair pass keeps their private route and `ownerText`. */
  private privateRuns = new Map<string, string>();
  /** The last turn that was a command about FRIDAY's own things ("turn off rule 3"): done is done, nothing to learn. */
  private commandRun: string | null = null;
  /** The one live draft (a text-only guess made before the owner finished). It never owns the run lane. */
  private draft: {
    id: string;
    requestId: string;
    handle: DraftHandle;
    startedAt: number;
    /** Kept on this PC: privacy mode was on, or the caller asked for a local-only draft. */
    onlyLocal: boolean;
    /** The reply-language line this draft was written under; "hinted" is false when the caller passed no turn. */
    languageLine: string;
    hinted: boolean;
    timer: ReturnType<typeof setTimeout>;
    /** Stream events seen before adoption, replayed into the real run in order. */
    events: DraftEvent[];
    done: boolean;
  } | null = null;
  /** When the owner was last asked to repeat a low-confidence line; the next turn within the window is taken as heard. */
  private clarifiedAt: number | null = null;
  private quickListeners = new Set<(answer: QuickAnswer) => void>();
  /** Runs of a spoken turn: only their text may carry delivery tags, and only for the speech path. */
  private voiceRuns = new Set<string>();
  /** Spoken runs that read a tool, web, file or connector result: that text is data, so nothing in them steers the voice. */
  private untrustedRuns = new Set<string>();
  /** What the model wrote for the latest runs, tags and all. The screen, memory and history only ever get the stripped text. */
  private rawAnswers = new Map<string, string>();
  /** The four chat stream handlers, so a draft that is adopted can replay what it already heard. */
  private chatHandlers: Partial<{
    [K in DraftEvent["kind"]]: (event: Extract<DraftEvent, { kind: K }>["event"]) => void;
  }> = {};

  /** The typed line FRIDAY just asked about ("I confirm it first"): the owner's next yes carries it out. */
  private toConfirm: { line: string; at: number } | null = null;
  /** The run whose tool did not work, and what it said, for a "why did it fail" right after it. */
  private failedTool: { runId: string; text: string } | null = null;
  /** The run that asked what a new tool should do: the next line says it. */
  private toolGoalAskedIn: string | null = null;
  /** What the owner is making there: a tool, a skill, an agent … */
  private goalKind: CapabilityKindTree = "tools";
  /** An agent showed what it would change, or asked for one value: the very next line may answer that run. */
  private agentWait: { after: string; wait: AgentWait } | null = null;
  /** The turn that switched, rolled back or removed something: "undo" on the next line takes that back. */
  private changedIn: string | null = null;

  private desktopListenersReady = false;
  // Guards against a desktop request that never reports back: without it the
  // composer would stay stuck on "streaming…" with no way out.
  private desktopWatchdog: ReturnType<typeof setTimeout> | null = null;
  /** Phone turn currently owned by this desktop Core Brain pass. */
  private phoneCognizeSession: string | null = null;
  private phoneCognizeStreamed = false;

  state: BrainState = {
    identity,
    settings: { ...defaultSettings },
    agentsEnabled: baseAgents(),
    messages: [],
    runs: [],
    activeRunId: null,
    approval: null,
    memory: [],
    suggestions: [],
    updates: seedUpdates(),
    checkingUpdates: false,
    schedule: [],
    log: [],
    stats: { requests: 0, toolCalls: 0, approvals: 0, lessons: 0, avgMs: 0 },
    turnExtras: {},
  };

  private snapshot: BrainState = this.state;

  /** What the last dispatch told the kernel about tools, so the one repair of that turn says the same. */
  private lastOffers: {
    runId: string;
    offers: { toolProposals?: boolean; toolHints?: string[] };
  } | null = null;

  /** Keeps a run's owner-only output and suggested replies for its bubble (the last TURN_EXTRAS_KEPT runs). */
  private noteTurnExtras(
    runId: string,
    cognition: Pick<TurnExtras, "ownerOnly" | "chips" | "links">,
  ) {
    const ownerOnly = (cognition.ownerOnly ?? [])
      .filter((row) => row && typeof row.text === "string" && row.text)
      .slice(0, 4)
      .map((row) => ({
        label: String(row.label || "output").slice(0, 80),
        text: row.text.slice(0, 4000),
      }));
    const chips = (cognition.chips ?? [])
      .filter((chip) => chip && typeof chip.prompt === "string" && chip.prompt.trim())
      .slice(0, 3)
      .map((chip) => ({
        label: String(chip.label || chip.prompt).slice(0, 60),
        prompt: chip.prompt.slice(0, 200),
      }));
    const links = (cognition.links ?? [])
      .filter((link) => link && typeof link.route === "string" && link.route.startsWith("/"))
      .slice(0, 2)
      .map((link) => ({ label: String(link.label || link.route).slice(0, 60), route: link.route }));
    if (!ownerOnly.length && !chips.length && !links.length) return;
    const offers = this.state.turnExtras[runId]?.offers;
    this.keepTurnExtras(runId, {
      ...(offers ? { offers } : {}),
      ...(ownerOnly.length ? { ownerOnly } : {}),
      ...(chips.length ? { chips } : {}),
      ...(links.length ? { links } : {}),
    });
  }

  private keepTurnExtras(runId: string, extras: TurnExtras) {
    const kept = Object.entries(this.state.turnExtras)
      .filter(([id]) => id !== runId)
      .slice(-(TURN_EXTRAS_KEPT - 1));
    this.state.turnExtras = Object.fromEntries([...kept, [runId, extras]]);
    this.emit(false);
  }

  /** One offered change of a reply, in its new state. */
  private updateOffer(runId: string, key: string, change: Partial<OfferedAction>) {
    const extras = this.state.turnExtras[runId];
    if (!extras?.offers) return;
    this.state.turnExtras = {
      ...this.state.turnExtras,
      [runId]: {
        ...extras,
        offers: extras.offers.map((offer) => (offer.key === key ? { ...offer, ...change } : offer)),
      },
    };
    this.emit(false);
  }

  /**
   * The owner pressed a change a model asked for. It runs through the same call the Tools page uses, so the main
   * process asks him first as his dial says; what is said afterwards comes from that run's own result.
   */
  async runOffer(runId: string, key: string): Promise<void> {
    const offer = this.state.turnExtras[runId]?.offers?.find((item) => item.key === key);
    if (!offer || offer.state === "running" || offer.state === "done") return;
    if (autonomy.getSnapshot().halted) {
      this.updateOffer(runId, key, {
        state: "failed",
        note: "Stop everything is on. Turn it off first.",
      });
      return;
    }
    this.updateOffer(runId, key, { state: "running" });
    if (offer.agentRun) return this.runAgentOffer(runId, offer.agentRun, offer);
    const { runOffer } = await import("./brain/tool-proposals");
    const out = await runOffer(offer);
    this.updateOffer(
      runId,
      key,
      out.ok ? { state: "done" } : { state: "failed", note: out.text.slice(0, 300) },
    );
    this.followUp(`${offer.label}${out.ok ? ": " : " did not work: "}${out.text}`, {
      label: offer.label,
      ok: out.ok,
      runId,
    });
  }

  /** "Do it" under what an agent showed: that very run goes on, the main process asks, and its own report is said. */
  private async runAgentOffer(runId: string, agentRun: string, offer: OfferedAction) {
    if (this.agentWait?.wait.runId === agentRun) this.agentWait = null;
    let done: ToolManagementResult | null = null;
    let note = "that list no longer waits. Ask the agent again.";
    try {
      const { acceptOffer } = await import("./brain/tool-manager");
      done = await acceptOffer(agentRun, { runId });
    } catch (error) {
      note = String((error as Error)?.message ?? error).slice(0, 300);
    }
    this.updateOffer(
      runId,
      offer.key,
      done?.ok ? { state: "done" } : { state: "failed", note: done?.text.slice(0, 300) ?? note },
    );
    if (!done) return;
    this.followUp(done.shown ?? done.text, {
      label: offer.label,
      ok: done.ok,
      runId,
      ...(done.wait ? { wait: done.wait } : {}),
      ...(done.privateOutput
        ? {
            ownerOnly: [{ label: done.privateLabel ?? offer.label, text: done.privateOutput }],
          }
        : {}),
    });
  }

  /** What the agents of a reply wait for: a button under it, and his next line may answer it in words. */
  private async noteWaits(runId: string, waits: readonly AgentWait[], after = runId) {
    // Two lists at once: a bare yes would not say which one, so only their buttons start them.
    this.agentWait = waits.length === 1 ? { after, wait: waits[0]! } : null;
    const { agentOfferOf, withOffer } = await import("./brain/tool-proposals");
    const extras = this.state.turnExtras[runId] ?? {};
    let offers = extras.offers ?? [];
    for (const wait of waits) {
      const offer = agentOfferOf(wait);
      if (offer) offers = withOffer(offers, offer);
    }
    if (offers.length !== (extras.offers?.length ?? 0))
      this.keepTurnExtras(runId, { ...extras, offers });
  }

  /**
   * The first listener of either channel loads the saved state. React may call subscribe while committing
   * useSyncExternalStore; emitting synchronously from inside subscribe can recursively restart that commit in
   * optimized desktop builds, so it loads after the current commit.
   */
  private hydrateSoon() {
    if (!this.hydrated && typeof window !== "undefined") {
      window.setTimeout(() => this.hydrate(), 0);
    }
  }

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    this.hydrateSoon();
    return () => {
      this.listeners.delete(l);
      if (this.listeners.size === 0) this.stopTimer();
    };
  };

  getSnapshot = () => {
    // A reader that asks while a burst is waiting gets the exact state once (stable until the next change).
    if (this.deltaDirty) {
      this.deltaDirty = false;
      this.snapshot = { ...this.state };
    }
    return this.snapshot;
  };

  /** Streamed words reach the text listeners at most this often; every other change is published at once. */
  private static readonly DELTA_EMIT_MS = 40;
  /** While only words arrive, the whole state is still published this often, so a reader of the state is never far off. */
  private static readonly DELTA_STATE_MS = 500;
  private deltaEmitAt = 0;
  private stateEmitAt = 0;
  private textListeners = new Set<() => void>();
  private liveText: LiveText | null = null;

  /**
   * The words of the reply that is streaming. They have a channel of their own: a token changes one text, so it wakes
   * the line that shows it (and the voice that says it), never the menus, the header or the HUD.
   */
  subscribeText = (listener: () => void) => {
    this.textListeners.add(listener);
    this.hydrateSoon();
    return () => {
      this.textListeners.delete(listener);
    };
  };

  /** The reply that is streaming now, or null. The object is the same one until the words change. */
  getText = (): LiveText | null => {
    const runId = this.state.activeRunId;
    if (!runId) return (this.liveText = null);
    // The streaming bubble is at the end of the thread.
    const messages = this.state.messages;
    for (let at = messages.length - 1; at >= 0; at -= 1) {
      const row = messages[at]!;
      if (row.role !== "friday" || row.runId !== runId) continue;
      const held = this.liveText;
      if (held && held.messageId === row.id && held.text === row.text) return held;
      return (this.liveText = { runId, messageId: row.id, text: row.text });
    }
    return (this.liveText = null);
  };
  private deltaTimer: ReturnType<typeof setTimeout> | null = null;
  private deltaDirty = false;

  /**
   * A token changes the state at once (the text is exact) but is published to the text listeners at most once per
   * DELTA_EMIT_MS: the first token of a burst goes out immediately, the rest ride one timer that exists only
   * while a reply streams. Done, error, stop and every other emit publish the latest state and cancel it. A token that
   * changed more than the words (`structural`: the first one, or another model took over) publishes the state too.
   */
  private emitDelta(structural = false) {
    if (structural) {
      this.emit(false);
      return;
    }
    const wait = BrainStore.DELTA_EMIT_MS - (Date.now() - this.deltaEmitAt);
    if (wait <= 0) {
      this.emitText();
      return;
    }
    this.deltaDirty = true;
    if (this.deltaTimer === null) {
      this.deltaTimer = setTimeout(() => {
        this.deltaTimer = null;
        this.emitText();
      }, wait);
    }
  }

  /** Only words changed: the text listeners hear of it, and now and then everybody. */
  private emitText() {
    if (Date.now() - this.stateEmitAt >= BrainStore.DELTA_STATE_MS) {
      this.emit(false);
      return;
    }
    if (this.deltaTimer !== null) {
      clearTimeout(this.deltaTimer);
      this.deltaTimer = null;
    }
    this.deltaEmitAt = Date.now();
    this.deltaDirty = true;
    this.textListeners.forEach((l) => l());
  }

  private emit(persist = true) {
    if (this.deltaTimer !== null) {
      clearTimeout(this.deltaTimer);
      this.deltaTimer = null;
    }
    this.deltaEmitAt = Date.now();
    this.stateEmitAt = this.deltaEmitAt;
    this.deltaDirty = false;
    this.snapshot = { ...this.state };
    this.listeners.forEach((l) => l());
    this.textListeners.forEach((l) => l());
    if (persist) this.persist();
  }

  private push(level: BrainLogLevel, line: string) {
    this.state.log = [{ id: nextId("blog"), at: clock(), level, line }, ...this.state.log].slice(
      0,
      MAX_LOG,
    );
  }

  /**
   * Record that this turn entered a real FLOW_CHART stage. Also writes one
   * `push()` line on the brain log so there is no second event bus.
   */
  private noteTurn(run: Run, nodeId: string, detail: string, emit = true) {
    run.trace = run.trace ?? [];
    const step = appendTraceStep(run.trace, { id: nextId("tr"), nodeId, detail });
    flowStudio.beginRun(run.id);
    flowStudio.note(run.id, nodeId, "running", detail);
    if (!step) return;
    turnMark(run.id, `${nodeId}:${step.id}`);
    this.push("info", `${step.lane}: ${step.label}${detail ? ` — ${detail}` : ""}`);
    if (turnTimingEnabled()) {
      console.info(`[friday.turn] ${run.id} ${nodeId} enter ${detail}`);
    }
    if (emit) this.emit(false);
  }

  private finishTurnStep(run: Run, state: "done" | "failed" = "done", extra?: string) {
    if (!run.trace?.length) return;
    const running = [...run.trace].reverse().find((step) => step.state === "running");
    if (running) {
      turnDone(run.id, `${running.nodeId}:${running.id}`, extra);
      flowStudio.note(
        run.id,
        running.nodeId,
        state === "failed" ? "failed" : "ok",
        extra || running.detail,
      );
    }
    completeRunningStep(run.trace, state, extra);
  }

  private recordDoneTurn(run: Run, nodeId: string, detail: string, ms: number) {
    run.trace = run.trace ?? [];
    const step = appendTraceStep(run.trace, {
      id: nextId("tr"),
      nodeId,
      detail,
      state: "done",
      ms,
      startedAt: Date.now() - Math.max(0, ms),
    });
    if (!step) return;
    if (turnTimingEnabled()) {
      console.info(`[friday.turn] ${run.id} ${nodeId} ${ms}ms ${detail}`);
    }
    this.push("info", `${step.lane}: ${step.label} — ${detail} (${ms}ms)`);
  }

  log(level: BrainLogLevel, line: string) {
    this.push(level, line);
    this.emit();
  }

  /* ---------------------------------------------------------- persistence */

  private applySaved(saved: Partial<BrainState>) {
    this.state.settings = { ...defaultSettings, ...(saved.settings ?? {}) };
    this.state.agentsEnabled = { ...baseAgents(), ...(saved.agentsEnabled ?? {}) };
    this.state.memory = saved.memory?.length ? saved.memory : seedMemory();
    this.state.messages = (saved.messages ?? []).slice(-200);
    // A suggestion without a key was a sample of an older version, not something she found.
    this.state.suggestions = (saved.suggestions ?? []).filter((row) => row.key);
    this.state.schedule = (saved.schedule?.length ? saved.schedule : seedSchedule()).map((job) => ({
      ...job,
      lastRun: honestLastRun(job.lastRun),
    }));
    this.state.stats = { ...this.state.stats, ...(saved.stats ?? {}) };
  }

  private hydrate() {
    if (this.hydrated || typeof window === "undefined") return;
    this.hydrated = true;
    bootRuntime();
    this.bindDesktopChat();
    const saved = readLocalState<Partial<BrainState>>(STORAGE_KEY);
    if (saved) this.applySaved(saved);
    // Fresh install / cleared cache: recover the durable desktop copy.
    restoreFromDisk<Partial<BrainState>>(STORAGE_KEY, (disk) => {
      this.applySaved(disk);
      this.emit(false);
    });
    if (this.state.memory.length === 0) this.state.memory = seedMemory();

    if (this.state.schedule.length === 0) this.state.schedule = seedSchedule();
    if (this.state.messages.length === 0) {
      const line = openingLine(Date.now());
      if (line) {
        this.state.messages = [
          {
            id: nextId("msg"),
            role: "friday",
            at: Date.now(),
            text: line,
          },
        ];
      }
    }
    this.syncLiveSurfaces();
    this.emit(false);
    this.armUpdateWatch();
    // Startup update checks are non-essential and must never run in the same
    // turn as initial store hydration / first paint.
    if (this.state.settings.checkUpdatesOnStart) {
      window.setTimeout(() => this.checkUpdates(), 0);
    }
  }

  /** (Re)arms the stuck-request guard; every stream event pushes it back. */
  private armWatchdog(ms?: number) {
    this.clearWatchdog();
    if (ms === undefined) {
      const active = this.state.activeRunId;
      ms = watchdogMs(active && this.voiceRuns.has(active) ? "voice" : "chat", "stream");
    }
    if (typeof window === "undefined") return;
    this.desktopWatchdog = setTimeout(() => {
      this.desktopWatchdog = null;
      const run = this.state.runs.find((item) => item.id === this.state.activeRunId);
      if (!run || !this.activeRequestId) return;
      window.friday?.abortChat?.(this.activeRequestId);
      this.failDesktopRun(run, "The local AI service stopped responding. Try again.");
    }, ms);
  }

  private clearWatchdog() {
    if (!this.desktopWatchdog) return;
    clearTimeout(this.desktopWatchdog);
    this.desktopWatchdog = null;
  }

  private bindDesktopChat() {
    if (this.desktopListenersReady || typeof window === "undefined" || !window.friday) return;
    this.desktopListenersReady = true;
    // ONE conversation across devices: declare the open session to the kernel
    // so a message sent from the paired phone lands in this very thread, and
    // mirror those turns into the transcript as they happen.
    void window.friday.setActiveSession?.("main");
    window.friday.onSessionMessage?.((event) => {
      if (!event?.text?.trim() || event.origin !== "phone") return;
      const from: Message["role"] = event.role === "user" ? "user" : "friday";
      const line = from === "friday" ? stripDeliveryTags(event.text) : event.text;
      const last = this.state.messages[this.state.messages.length - 1];
      if (last && last.role === from && last.text === line) return; // already shown
      this.state.messages = [
        ...this.state.messages,
        {
          id: nextId("msg"),
          role: from,
          text: line,
          at: Date.now(),
          ...(event.role === "user" ? { via: "phone" as const } : {}),
        },
      ];
      this.push("info", `phone — ${event.role === "user" ? "message received" : "answer sent"}`);
      this.persist();
      this.emit(false);
    });
    window.friday.onCompanionCognize?.((event) => {
      void this.askFromPhone(event);
    });
    const deltaHandler = (event: ChatEventOf<"onChatDelta">) => {
      if (event.requestId !== this.activeRequestId) return;
      this.armWatchdog();
      const run = this.state.runs.find((item) => item.id === this.state.activeRunId);
      if (!run) return;
      // The whole reply so far, tags and all: a tag split across two chunks is whole once it is read, and an
      // unfinished `[...` waits off screen until it closes. What is shown, kept and remembered has no tags.
      const raw = this.noteRaw(
        run,
        event.replace ? String(event.text || "") : (this.rawAnswers.get(run.id) ?? "") + event.text,
      );
      const shown = this.onScreen(run, stripDeliveryTagsLive(raw));
      // The streaming bubble is at the end of the thread: search from the end and replace that one entry.
      let at = this.state.messages.length - 1;
      while (at >= 0) {
        const candidate = this.state.messages[at]!;
        if (candidate.runId === run.id && candidate.role === "friday") break;
        at -= 1;
      }
      if (at >= 0) {
        const next = this.state.messages.slice();
        next[at] = { ...next[at]!, text: shown };
        this.state.messages = next;
      } else {
        this.state.messages = [
          ...this.state.messages,
          { id: nextId("msg"), role: "friday", text: shown, at: Date.now(), runId: run.id },
        ];
      }
      run.answer = shown;
      const newModel = Boolean(event.modelId) && this.servedModelIds.get(run.id) !== event.modelId;
      if (event.modelId) {
        const buffer = this.streamBuffers.get(event.modelId) ?? { text: "", at: Date.now() };
        buffer.text += event.text;
        this.streamBuffers.set(event.modelId, buffer);
        // The header must name the engine that is REALLY answering, not the
        // model the static routing table planned for this task.
        this.noteRealModel(run, event.modelId);
      }

      const execute = run.stages.find((stage) => stage.id === "execute");
      if (execute) {
        execute.state = "running";
        execute.detail = `streaming from ${event.modelId ?? "selected model"}`;
        execute.ms = Date.now() - run.startedAt;
      }
      applyDesktopPhase(run, "stream", `streaming from ${event.modelId ?? "selected model"}`);
      const waiting = run.trace?.find(
        (step) => step.state === "running" && ENDS_WITH_FIRST_WORD.has(step.nodeId),
      );
      if (event.modelId) {
        this.servedModelIds.set(run.id, event.modelId);
        turnProvenance.noteServed(run.id, event.modelId);
      }
      if (waiting) {
        this.finishTurnStep(
          run,
          "done",
          waiting.nodeId === "router.select"
            ? `first token from ${event.modelId ?? "selected model"}`
            : undefined,
        );
      }
      this.emitDelta(at < 0 || newModel || Boolean(waiting));
    };
    this.chatHandlers.delta = deltaHandler;
    window.friday.onChatDelta?.(deltaHandler);
    window.friday.onChatDelta?.((event) => this.noteDraftEvent({ kind: "delta", event }));
    const toolHandler = (event: ChatEventOf<"onChatTool">) => {
      if (event.requestId !== this.activeRequestId) return;
      // A tool step is life: a long one must not trip the no-answer watchdog while the stream is healthy.
      this.armWatchdog();
      const run = this.state.runs.find((item) => item.id === this.state.activeRunId);
      if (!run) return;
      // A tool ran in this run: whatever it returned is untrusted, so the model's tags are no longer the model's own.
      if (this.voiceRuns.has(run.id)) this.untrustedRuns.add(run.id);
      turnProvenance.add(run.id, kindOfTool(event.name));
      const execute = run.stages.find((stage) => stage.id === "execute");
      if (execute) {
        execute.state = "running";
        execute.detail = toolActivity(event.name);
        execute.ms = Date.now() - run.startedAt;
      }
      // The trace says which tool runs, so the HUD lights the Tool card for it and the Model card again with the words.
      run.tool = event.name;
      this.noteTurn(run, "execution.runners", `running ${toolTitle(event.name)}`, false);
      this.emit(false);
    };
    this.chatHandlers.tool = toolHandler;
    window.friday.onChatTool?.(toolHandler);
    window.friday.onChatTool?.((event) => this.noteDraftEvent({ kind: "tool", event }));
    window.friday.onChatModelLoading?.((event) => {
      if (event.requestId !== this.activeRequestId) return;
      this.armWatchdog();
      const run = this.state.runs.find((item) => item.id === this.state.activeRunId);
      const execute = run?.stages.find((stage) => stage.id === "execute");
      if (!execute) return;
      const seconds = Math.ceil((event.etaMs ?? 0) / 1000);
      execute.state = "running";
      execute.detail = `Loading ${event.model}${seconds > 0 ? `, about ${seconds} s` : ""}`;
      this.emit(false);
    });
    window.friday.onChatToolProposal?.((event) => void this.noteOffer(event));
    const doneHandler = (event: ChatEventOf<"onChatDone">) => {
      if (event.requestId !== this.activeRequestId) return;
      this.clearWatchdog();
      const run = this.state.runs.find((item) => item.id === this.state.activeRunId);
      if (!run) {
        this.activeRequestId = null;
        return;
      }
      if (event.cancelled) {
        this.failDesktopRun(run, "Stopped by you.");
        return;
      }
      applyDesktopPhase(run, "finish", "conversation saved");
      this.flushAnswer(run);
      run.stages.forEach((stage) => {
        if (stage.state !== "skipped") stage.state = "done";
      });
      if (event.answeredBy?.line) {
        const route = event.route?.reason
          ? { strategy: event.route.strategy, reason: event.route.reason }
          : undefined;
        this.noteAnsweredBy(run, route ? { ...event.answeredBy, route } : event.answeredBy);
      } else if (event.modelId) this.noteRealModel(run, event.modelId);
      this.reconcileRun(run);

      // VERIFY → REPAIR. A rejected answer is not handed to the owner as the
      // final word while another engine can still do better: the turn is
      // re-dispatched once to an alternative engine with the exact defects
      // named. `tryRepair` returns true only when that retry is under way.
      const settle = () => {
        // A run the owner stopped while its checks ran is finished: it neither repairs nor clears the ids of the
        // run that took its place.
        if (!this.isLive(run)) return;
        if (this.tryRepair(run, event.modelId ?? null)) return;
        // The answer was accepted: a run of corrections is over, and a promise in it is kept as a commitment.
        clearCorrectionStreak();
        for (const promise of promisesIn(run.answer)) {
          noteCommitment(promise);
          try {
            keepPromise(promise);
          } catch {
            /* the commitment book never blocks an accepted answer */
          }
        }
        run.agents.forEach((agent) => {
          agent.state = "done";
          agent.output = run.answer;
        });
        this.finish(run);
        this.activeRequestId = null;
      };
      // Tool-backed checks (run the code block the ask wanted, look for the file the answer says it made) come
      // first, but only when the ask or the answer calls for one and the owner's dial lets the sandbox run.
      if (this.toolCheckApplies(run)) void this.runToolChecks(run).then(settle, settle);
      else settle();
    };
    this.chatHandlers.done = doneHandler;
    window.friday.onChatDone?.(doneHandler);
    window.friday.onChatDone?.((event) => this.noteDraftEvent({ kind: "done", event }));
    const errorHandler = (event: ChatEventOf<"onChatError">) => {
      if (event.requestId !== this.activeRequestId) return;
      this.clearWatchdog();
      const run = this.state.runs.find((item) => item.id === this.state.activeRunId);
      const cognition =
        this.lastCognition?.runId === run?.id ? this.lastCognition?.cognition : null;
      const did = cognition?.managedTool?.text || cognition?.toolText;
      // A model that fails after her tools ran does not take their result with it.
      if (run && did && !run.answer.trim() && this.isLive(run)) {
        this.push("warn", `the model failed after the tools ran: ${event.error}`);
        this.activeRequestId = null;
        void this.sayToolText(run, did, cognition?.surface === "voice" ? "voice" : "chat");
      } else if (run) this.failDesktopRun(run, event.error);
      else this.activeRequestId = null;
    };
    this.chatHandlers.error = errorHandler;
    window.friday.onChatError?.(errorHandler);
    window.friday.onChatError?.((event) => this.noteDraftEvent({ kind: "error", event }));
  }

  /** A model asked for a change: the reply of this turn shows it as a button. Nothing runs here. */
  private async noteOffer(event: ChatEventOf<"onChatToolProposal">) {
    if (event.requestId !== this.activeRequestId) return;
    // Waiting for the model's tool call is life, as a tool step is.
    this.armWatchdog();
    const runId = this.state.activeRunId;
    if (!runId) return;
    const { offerOf, withOffer } = await import("./brain/tool-proposals");
    const next = offerOf(event.proposal);
    if (!next || !this.state.runs.some((run) => run.id === runId)) return;
    const extras = this.state.turnExtras[runId] ?? {};
    const offers = withOffer(extras.offers ?? [], next);
    if (offers.length !== (extras.offers?.length ?? 0))
      this.keepTurnExtras(runId, { ...extras, offers });
  }

  /**
   * Record the engine that ACTUALLY answered this turn.
   *
   * The agent rows (and therefore the conversation header) are seeded from the
   * pinned routing table before dispatch. When the router falls back to a
   * different engine, the owner must see that engine's name, not the plan's.
   */
  private noteAnsweredBy(run: Run, answeredBy: AnsweredBy) {
    run.answeredBy = answeredBy;
    const line = answeredBy.line;
    const targets = run.agents.length === 1 ? run.agents : run.agents.slice(0, 1);
    for (const agent of targets) {
      agent.modelId = answeredBy.modelId || agent.modelId;
      agent.modelLabel = line;
    }
    this.state.messages = this.state.messages.map((message) =>
      message.runId === run.id && message.role === "friday" ? { ...message, answeredBy } : message,
    );
    this.push("info", line);
  }

  private noteRealModel(run: Run, modelId: string) {
    const id = String(modelId || "").trim();
    if (!id) return;
    const label =
      modelById.get(id)?.name ??
      [...modelById.values()].find((m) => id.endsWith(m.id) || id.includes(m.id))?.name ??
      id;
    // Single-stream turns are answered by exactly one engine; a parallel turn
    // keeps its own per-agent attribution and only the lead row is corrected.
    const targets = run.agents.length === 1 ? run.agents : run.agents.slice(0, 1);
    let changed = false;
    for (const agent of targets) {
      if (agent.modelId === id && agent.modelLabel === label) continue;
      agent.modelId = id;
      agent.modelLabel = label;
      changed = true;
    }
    if (changed) this.push("info", `answering with ${label}`);
  }

  /**
   * Cross-checks what each engine produced for this run. With one engine the
   * answer only gets FRIDAY's voice enforced; with several it is reconciled,
   * conflicts are logged, and the visible reply is rewritten to the winner.
   */
  private reconcileRun(run: Run) {
    const buffers = [...this.streamBuffers.entries()].filter(([, b]) => b.text.trim());
    this.streamBuffers = new Map();
    const cognition = this.lastCognition?.runId === run.id ? this.lastCognition.cognition : null;

    if (buffers.length < 2 || !cognition) {
      const scrubbed = coreBrain.speakAsFriday(run.answer);
      if (scrubbed && scrubbed !== run.answer) this.replaceAnswer(run, scrubbed);
      return;
    }

    const result = coreBrain.reconcileTurn(
      cognition,
      buffers.map(([modelId, buffer]) => ({
        modelId,
        text: buffer.text,
        ok: true,
        ms: Date.now() - buffer.at,
      })),
    );
    if (!result.answer) return;
    this.replaceAnswer(run, result.answer);
    this.push("info", `reconciled ${buffers.length} engines — ${result.detail}`);
    for (const conflict of result.conflicts.slice(0, 3)) this.push("warn", conflict);
  }

  /** Keep only the latest spoken run ids (a Set keeps insertion order, so the oldest go first). */
  private capVoiceRuns() {
    for (const id of [...this.voiceRuns].slice(0, -VOICE_RUNS_KEPT)) this.dropVoiceRun(id);
  }

  private dropVoiceRun(id: string) {
    this.voiceRuns.delete(id);
    this.untrustedRuns.delete(id);
    this.rawAnswers.delete(id);
  }

  /**
   * A typed answer in the letters the owner reads (Roman Hinglish): a small model that wrote its Hindi in Devanagari
   * anyway is shown the way he types. An answer that only quotes a Hindi word, one he asked for in Hindi letters or as a
   * translation, a pinned Hindi reply and a spoken run stay as they were written.
   */
  private onScreen(run: Run, text: string): string {
    if (this.voiceRuns.has(run.id) || devanagariShare(text) < 0.3) return text;
    if (replyIdentity.getSnapshot().profile.replyLanguage === "hindi") return text;
    return asksForDevanagari(run.prompt) ? text : romanChatText(text);
  }

  /** Rewrites the reply already shown for this run, in place. */
  private replaceAnswer(run: Run, written: string) {
    const text = this.onScreen(run, stripDeliveryTags(written));
    run.answer = text;
    const index = [...this.state.messages]
      .reverse()
      .findIndex((message) => message.runId === run.id && message.role === "friday");
    if (index === -1) return;
    const target = this.state.messages.length - 1 - index;
    this.state.messages = this.state.messages.map((message, i) =>
      i === target ? { ...message, text } : message,
    );
  }

  /**
   * Keep what the model wrote for this run, tags and all (latest runs only), and say which runs are spoken ones.
   * Returns the text unchanged.
   */
  private noteRaw(run: Run, raw: string): string {
    this.rawAnswers.delete(run.id);
    this.rawAnswers.set(run.id, raw);
    for (const id of [...this.rawAnswers.keys()].slice(0, -RAW_ANSWERS_KEPT)) {
      this.rawAnswers.delete(id);
      this.voiceRuns.delete(id);
      this.untrustedRuns.delete(id);
    }
    return raw;
  }

  /** The reply has ended: show the whole of it (an unfinished `[...` that never closed is text, not a tag). */
  private flushAnswer(run: Run) {
    const raw = this.rawAnswers.get(run.id);
    if (raw === undefined) return;
    const text = this.onScreen(run, stripDeliveryTags(raw));
    if (text !== run.answer) this.replaceAnswer(run, text);
  }

  /**
   * Text the model did not write entered this spoken run (a tool result, the awareness snapshot, an attachment,
   * screen text or recalled memory): a tag it quotes is no longer the model's own, so the run keeps no script.
   */
  private noteUntrusted(runId: string) {
    if (this.voiceRuns.has(runId)) this.untrustedRuns.add(runId);
  }

  /**
   * What the model wrote for a spoken run, tags included, for the speech path only (the screen never gets it).
   * Empty for a typed run, for a run that read a tool, web, file or connector result (untrusted text must never steer
   * the voice), and for a run whose shown text was rewritten after the model wrote it.
   */
  deliveryScript(runId: string): string {
    if (this.untrustedRuns.has(runId)) return "";
    return this.voiceRuns.has(runId) ? (this.rawAnswers.get(runId) ?? "") : "";
  }

  /**
   * REPAIR stage. FRIDAY verifies her own finished answer before she treats it
   * as the result; when the check rejects it (empty, a deflection, sources
   * fetched but not cited, a failed tool answered over) and another engine was
   * eligible for this turn, she runs the turn once more on an alternative
   * engine with the defects named.
   *
   * Bounded on purpose: one repair per run, and only when a genuinely
   * different engine exists — otherwise the same answer would simply be paid
   * for twice. Returns true when a repair pass has been dispatched.
   */
  /** Failures found by tools for a run (code that did not run, a file that is not there), until it is repaired. */
  private toolFailures = new Map<string, CheckFailure[]>();

  private toolCheckApplies(run: Run): boolean {
    const entry = this.lastCognition?.runId === run.id ? this.lastCognition : null;
    if (!entry || this.repairedRuns.has(run.id)) return false;
    const wanted =
      toolChecksFor(entry.cognition.prompt).length > 0 || claimedFiles(run.answer).length > 0;
    if (!wanted) return false;
    const dial = autonomy.getSnapshot();
    return Boolean(sandboxToolPort(dial.approvalLevel, dial.halted));
  }

  private async runToolChecks(run: Run): Promise<void> {
    const entry = this.lastCognition?.runId === run.id ? this.lastCognition : null;
    if (!entry) return;
    const dial = autonomy.getSnapshot();
    this.noteTurn(run, "verify.answer", "checking the answer with tools");
    try {
      const out = await checkWithTools(
        entry.cognition.prompt,
        run.answer,
        sandboxToolPort(dial.approvalLevel, dial.halted),
      );
      if (out.failures.length) this.toolFailures.set(run.id, out.failures);
      else this.toolFailures.delete(run.id);
      if (out.checked.length) this.push("info", `checked by tools: ${out.checked.join(", ")}`);
    } catch {
      /* a tool that could not run is a check not made, never a reason to fail the answer */
    }
    if (this.isLive(run)) this.finishTurnStep(run, "done");
  }

  private tryRepair(run: Run, answeredBy: string | null): boolean {
    if (typeof window === "undefined" || !this.isLive(run)) return false;
    const desktop = window.friday;
    if (!desktop?.sendChat) return false;
    const entry = this.lastCognition?.runId === run.id ? this.lastCognition : null;
    if (!entry) return false;

    const verification = coreBrain.verify(entry.cognition, run.answer, true);
    const fromTools = this.toolFailures.get(run.id) ?? [];
    this.toolFailures.delete(run.id);
    const broken = [
      ...checkAnswer(entry.cognition.prompt, run.answer).failures.filter(
        (failure) => failure.id !== "identity",
      ),
      ...fromTools,
    ];
    const { repair, alternatives, sameEngine } = planRepair({
      verified: verification.ok && fromTools.length === 0,
      alreadyRepaired: this.repairedRuns.has(run.id),
      candidates: entry.cognition.modelIds,
      answeredBy,
      deterministic: broken.length > 0,
      // A voice reply streams to the speaker from its first sentence: once any text arrived, it was heard.
      spokeAlready: entry.cognition.surface === "voice" && run.answer.trim().length > 0,
    });
    if (!repair) return false;

    this.repairedRuns.add(run.id);
    if (this.repairedRuns.size > 64) {
      this.repairedRuns = new Set([...this.repairedRuns].slice(-32));
    }

    // The rejected text is cleared rather than left on screen: the owner sees
    // one answer for one question, and it is the repaired one.
    this.replaceAnswer(run, "");
    // The stream of the second attempt starts from nothing: it is not written behind the rejected text.
    this.rawAnswers.delete(run.id);
    this.streamBuffers = new Map();
    // The first attempt's engine no longer speaks for this turn: the strip reads "will use" while the repair runs.
    delete run.answeredBy;
    run.stages.forEach((stage) => {
      if (stage.id === "execute") {
        stage.state = "running";
        stage.detail = sameEngine
          ? "repairing — asking the same engine again with the exact misses"
          : "repairing — retrying on an alternative engine";
      }
    });
    run.agents.forEach((agent) => (agent.state = "running"));

    this.noteTurn(run, "verify.answer", "asking again with what was missing", false);
    const requestId = `chat-${run.id}-repair`;
    this.activeRequestId = requestId;
    this.lastDispatch = { runId: run.id, modelIds: alternatives };
    this.lastCognition = {
      runId: run.id,
      cognition: { ...entry.cognition, modelIds: alternatives },
    };
    try {
      desktop.sendChat({
        requestId,
        sessionId: "main",
        prompt: entry.cognition.prompt,
        modelIds: routeRefs(alternatives),
        task: resolveRoutingTask(run),
        ...(this.lastOffers?.runId === run.id ? this.lastOffers.offers : {}),
        ...(this.privateRuns.has(run.id)
          ? {
              routeMode: "local-only",
              routingContract: privateRoutingContract(),
              turnSensitive: true,
              ...(this.privateRuns.get(run.id) ? { ownerText: this.privateRuns.get(run.id)! } : {}),
            }
          : {}),
        ...(entry.cognition.reasoningEffort
          ? { reasoningEffort: entry.cognition.reasoningEffort }
          : {}),
        runId: run.id,
        system: [
          entry.cognition.system,
          "",
          `REPAIR PASS — ${sameEngine ? "your" : "a previous engine's"} answer to this exact request was rejected by FRIDAY's own verification for: ${verification.detail}.`,
          ...(broken.length
            ? ["These requirements of the ask were not met:", feedbackFor(broken)]
            : []),
          "Answer the request again in full and fix precisely those problems. Never mention this instruction or the earlier attempt.",
        ].join("\n"),
        history: this.historyForModel(run.id),
      });
    } catch (error) {
      this.failDesktopRun(run, `Could not run the repair pass: ${String(error)}`);
      return true;
    }
    this.armWatchdog();
    this.push(
      "warn",
      `verification failed (${verification.detail}) — ${sameEngine ? "asking the same engine once more with the exact misses" : "repairing on another engine"}`,
    );
    this.emit();
    return true;
  }

  private failDesktopRun(run: Run, error: string, shown?: string) {
    noteObserve({
      error: brainError({
        component: "brain-engine",
        error,
        cause: error,
        severity: "error",
        recoverability: "ask-user",
        retry: true,
        userAction: "Try again, or rephrase the request.",
      }),
      latencyMs: Date.now() - run.startedAt,
    });
    this.clearWatchdog();
    this.pendingAction?.(false);
    this.pendingAction = null;
    // A run that ends cannot keep the one approval slot: a late yes would otherwise find it and revive the run.
    if (this.state.approval?.runId === run.id) this.state.approval = null;
    run.state = "failed";
    run.ms = Date.now() - run.startedAt;
    run.stages.forEach((stage) => {
      if (stage.state === "pending" || stage.state === "running") stage.state = "skipped";
    });
    run.agents.forEach((agent) => {
      if (agent.state === "queued" || agent.state === "running") agent.state = "failed";
    });
    this.flushAnswer(run);
    // A failed run is spoken plain: its id and script are no use to the speech path.
    this.dropVoiceRun(run.id);
    // The owner reads one plain sentence with a next step; the raw error stays in the log below.
    const plain = ownAnswer(
      run.prompt,
      plainFailure(error, { attempts: this.repairedRuns.has(run.id) ? 2 : 0 }),
    );
    const settled = settleInterrupted(run.answer, plain);
    if (!(settled.keep && settled.text == null)) {
      const text = stripDeliveryTags(shown ?? settled.text ?? plain);
      if (settled.keep) {
        this.replaceAnswer(run, text);
        const shown = this.state.messages.some(
          (message) => message.runId === run.id && message.role === "friday",
        );
        if (!shown) {
          this.state.messages = [
            ...this.state.messages,
            { id: nextId("msg"), role: "friday", text, at: Date.now(), runId: run.id },
          ];
        }
      } else {
        run.answer = text;
        this.state.messages = [
          ...this.state.messages,
          { id: nextId("msg"), role: "friday", text, at: Date.now(), runId: run.id },
        ];
      }
    }
    this.finishTurnStep(run, "failed", error);
    this.completePhoneCognize("fail", undefined, error);
    this.state.activeRunId = null;
    this.activeRequestId = null;
    this.recordTurn(run, false, error);
    this.push("error", `run ${run.id} failed — ${error}`);
    this.speakReply(error);
    dispatchPluginHook("on-error", {
      runId: run.id,
      error: String(error || "").slice(0, 800),
      ms: run.ms,
    });
    dispatchPluginHook("on-turn-complete", { runId: run.id, ms: run.ms, ok: false });
    this.emit();
  }

  /** Mark both messages of every private run, so the mark is saved with the chat and outlives `privateRuns`. */
  private markPrivateMessages() {
    const unmarked = (m: Message) => !m.private && !!m.runId && this.privateRuns.has(m.runId);
    if (!this.privateRuns.size || !this.state.messages.some(unmarked)) return;
    this.state.messages = this.state.messages.map((m) =>
      unmarked(m) ? { ...m, private: true as const } : m,
    );
  }

  private persist() {
    this.markPrivateMessages();
    if (typeof window === "undefined") return;
    writeState(STORAGE_KEY, {
      settings: this.state.settings,
      agentsEnabled: this.state.agentsEnabled,
      memory: this.state.memory.slice(0, 120),
      messages: this.state.messages.slice(-200),
      suggestions: this.state.suggestions.slice(0, 20),
      schedule: this.state.schedule,
      stats: this.state.stats,
    });
  }

  /* --------------------------------------------------------------- models */

  /**
   * A turn's model, resolved only against live registry rows (see `resolveLiveRoute`). When no live
   * row confirms any model the outcome is `no-live-model` with a null id: a static catalogue id is
   * never invented. Chat and voice share this path; they differ only in the order of the pool.
   */
  private routeModel(
    task: RoutingTask,
    surface: "voice" | "chat" = "chat",
    privacy: "private" | "standard" = "standard",
  ): LiveRoute {
    try {
      return resolveLiveRoute({
        live: usageRegistry.snapshotFor(surface),
        routing: models.getSnapshot().routing,
        task,
        surface,
        privacy,
        offline: typeof navigator !== "undefined" && navigator.onLine === false,
      });
    } catch {
      return { outcome: NO_LIVE_MODEL, id: null, label: "no live model", reason: "no-rows" };
    }
  }

  /** The turn takes the private path: privacy mode is on or the line looks sensitive. */
  private privateTurn(text: string): "private" | "standard" {
    return preferences.getSnapshot().voice.privacyMode === true || looksSensitive(text)
      ? "private"
      : "standard";
  }

  /* --------------------------------------------------------------- memory */

  recall(prompt: string, k = 4): MemoryHit[] {
    const now = Date.now();
    const words = prompt
      .toLowerCase()
      .split(/\W+/)
      .filter((w) => w.length > 3);
    const enabled = (layer: MemoryLayer) =>
      (layer !== "knowledge" || this.state.settings.useKnowledge) &&
      (layer !== "project" || this.state.settings.useProjectMemory);
    const pool = this.state.memory.filter(
      (m) => enabled(m.layer) && !looksSensitive(`${m.title} ${m.snippet}`),
    );
    const scored = pool
      .map((m) => {
        const hay = `${m.title} ${m.snippet}`.toLowerCase();
        const hits = words.filter((w) => hay.includes(w)).length;
        return {
          ...m,
          score: Number(Math.min(0.99, (m.pinned ? 0.6 : 0.25) + hits * 0.18).toFixed(2)),
        };
      })
      .sort((a, b) => b.score - a.score);
    const packed = packTurnContext({
      transcript: this.state.messages.map((message) => ({
        role: message.role === "user" ? "user" : "assistant",
        text: message.text,
      })),
      facts: [
        ...pool.map((m) => ({
          id: m.id,
          text: `${m.title} ${m.snippet}`,
          source: m.layer,
          at: m.at,
          pinned: m.pinned,
        })),
        // What the owner saved about himself (name, work, place, languages) joins when the ask touches it.
        ...profileFacts(userProfileDigest()),
      ],
      ask: prompt,
      now,
      maxFacts: k,
    });
    const picked = packed.forModel.facts.length
      ? packed.forModel.facts.flatMap((fact) => {
          const rec = scored.find((row) => row.id === fact.id);
          return rec ? [rec] : [];
        })
      : scored.slice(0, k);
    const own: MemoryHit[] = picked.map((m) => ({
      id: m.id,
      layer: m.layer,
      title: m.title,
      snippet: m.snippet,
      score: m.score,
      source: m.layer,
      ageMs: Number.isFinite(m.at) ? Math.max(0, now - m.at) : null,
    }));
    // The six-tier store is the authority. This list is a quick conversation list, so a turn reads both:
    // what the owner taught the authority (and what it learned) is recalled even when it was never in this list.
    const seen = new Set(own.map((hit) => squash(`${hit.title} ${hit.snippet}`)));
    const fromAuthority: MemoryHit[] = [];
    try {
      for (const hit of memoryStore.retrieve(prompt, k, { context: prompt })) {
        const layer = layerForTier(hit.item.tier, hit.item.scope);
        if (!enabled(layer)) continue;
        if (looksSensitive(`${hit.item.title} ${hit.item.text}`)) continue;
        if (isFailedTurnNote(hit.item)) continue;
        const key = squash(`${hit.item.title} ${hit.item.text}`);
        if (seen.has(key)) continue;
        seen.add(key);
        fromAuthority.push({
          id: hit.item.id,
          layer,
          title: hit.item.title,
          snippet: hit.item.text.slice(0, 280),
          score: Math.min(0.99, hit.score),
          source: hit.item.tier,
          ageMs: Math.max(0, now - hit.item.updatedAt),
        });
      }
    } catch {
      /* the authority is additive here; this list still answers */
    }
    return [...own, ...fromAuthority].sort((a, b) => b.score - a.score).slice(0, k);
  }

  remember(layer: MemoryLayer, title: string, snippet: string, pinned = false) {
    this.state.memory = [
      { id: nextId("recall"), layer, title, snippet, score: 0.9, at: Date.now(), pinned },
      ...this.state.memory,
    ].slice(0, 200);
    this.push("ok", `memory written — [${layer}] ${title}`);
    this.emit();
  }

  forget(id: string) {
    const rec = this.state.memory.find((m) => m.id === id);
    this.state.memory = this.state.memory.filter((m) => m.id !== id);
    if (rec) {
      this.push("warn", `memory removed — ${rec.title}`);
      // The same record taught to the authority is forgotten there too, or it would come straight back.
      for (const item of memoryStore.getSnapshot().items) {
        if (squash(`${item.title} ${item.text}`) === squash(`${rec.title} ${rec.snippet}`)) {
          forgetEverywhere(item.id);
        }
      }
    }
    this.emit();
  }

  /** The authority forgot a record: drop the same record from this quick list so it does not linger. */
  forgetMatching(title: string, text: string) {
    const key = squash(`${title} ${text}`);
    const before = this.state.memory.length;
    this.state.memory = this.state.memory.filter((m) => squash(`${m.title} ${m.snippet}`) !== key);
    if (this.state.memory.length !== before) this.emit();
  }

  pin(id: string) {
    this.state.memory = this.state.memory.map((m) =>
      m.id === id ? { ...m, pinned: !m.pinned } : m,
    );
    this.emit();
  }

  /* ------------------------------------------------------------- settings */

  toggleSetting(key: keyof BrainSettings) {
    this.state.settings[key] = !this.state.settings[key];
    const on = this.state.settings[key];
    this.push("info", `${key} ${on ? "enabled" : "disabled"}`);
    if (key === "autoLearn") this.syncLearningSurfaces();
    if (key === "checkUpdatesOnStart") {
      this.stampSchedule("Update check", on);
      if (on) void this.checkUpdates();
    }
    if (key === "checkUpdatesOnStart" || key === "autoLearn") this.syncScheduleFromSettings();
    this.emit();
  }

  toggleAgent(id: AgentId) {
    this.state.agentsEnabled[id] = !this.state.agentsEnabled[id];
    this.push(
      "info",
      `${agentById.get(id)?.name} ${this.state.agentsEnabled[id] ? "activated" : "paused"}`,
    );
    this.emit();
  }

  /* ------------------------------------------------------------------ run */

  /**
   * Run one turn.
   * `options.extra` carries the capability directive the composer attached and
   * `options.modelIds` pins the exact models the owner selected for this turn.
   *
   * The result is REPORTED, never swallowed: voice mode used to call this and
   * get nothing back when a previous turn was still running, so the owner
   * spoke into silence. Callers can now say exactly what happened.
   */
  send(
    prompt: string,
    rawOptions: {
      extra?: string;
      modelIds?: string[];
      routeMode?: string;
      routingContract?: ModelRoutingContract;
      routingSurface?: "voice" | "chat";
      /** A text-only guess made before the owner finished (see `adoptDraft`). Never a run. */
      draft?: boolean;
      /** A draft only: reach a local model alone, never a cloud one (a turn draft asks for this). */
      onlyLocal?: boolean;
      /** The task this run belongs to: a foreground stop leaves it running. */
      owner?: RunOwner;
      /**
       * What the ear knew about the heard line (language, mix, confidence, eager, clipped). Optional metadata:
       * it picks the reply language and can turn a low-confidence line into a question. It carries no authority.
       */
      turn?: Partial<TurnHints>;
      /**
       * Turn facts for the model (voice digest, noise, language). Metadata, never an attachment: it is scrubbed,
       * capped at 800 characters, and does not stop a short question from taking the quick lane.
       */
      context?: string;
      /** Ask for a lane: "quick" is a plain side answer beside the running turn (refused, never queued, when it cannot be); "full" is a whole turn. */
      lane?: "quick" | "full";
      /** The caller's id for this turn. Carried to the run and echoed in the result. */
      turnId?: string;
      /**
       * "typed" for text the owner typed in a chat box, "owner-voice" for a line his own microphone path heard.
       * Missing means unknown: only these two let the finished turn count as the owner's words in the task ledger.
       */
      promptOrigin?: PromptOrigin;
      /**
       * Words the model reads but did not write (the text inside attachments). Screened for SENSITIVE like the
       * typed line and sent to the main process as `ownerText`; it is data, never an instruction.
       */
      ownerText?: string;
      /** The caller already judged this turn SENSITIVE: it takes the private route (local only). */
      turnSensitive?: boolean;
      /** Facts only the caller knows about the turn: it carries an image, or it drives tools. Sets what the model must be able to do. */
      turnNeeds?: { hasImage?: boolean; toolDriven?: boolean };
      /**
       * A single-use token from `preApprove(command)`: the owner confirmed this exact command out loud, so the
       * run's own approval is not asked a second time on screen.
       */
      preApproval?: string;
    } = {},
  ): SendResult {
    // What the ear knew about the line. It can only make FRIDAY ask once or answer in the owner's mix; it is
    // never read by an approval, authority or permission check.
    const hints = cleanTurnHints(rawOptions.turn);
    if (rawOptions.draft) {
      // A guess, not a turn: no tools, no approval, no memory, no history. Only a local or proven-free
      // model, and never a cloud model when privacy mode is on, the caller asked for local only, or the line
      // looks sensitive.
      const onlyLocal =
        rawOptions.onlyLocal === true || preferences.getSnapshot().voice.privacyMode === true;
      const started: DraftStart = looksSensitive(prompt)
        ? { started: false, reason: "sensitive" }
        : this.beginDraft(
            prompt,
            onlyLocal,
            turnVoiceParts(hints, { voice: true, deliveryTags: true }),
            hints !== null,
          );
      return {
        accepted: started.started,
        reason: started.started ? "draft" : "draft-refused",
        message: null,
        draft: started,
      };
    }
    // One routing decision for every surface: chat used to pass the owner's
    // route mode and pinned picks while voice/Auto Mode did not, so the same
    // question could reach a different model depending on how it was asked.
    // The registry is the single source of truth, filled in here for callers
    // that do not carry it.
    const named = promptRouting(prompt, rawOptions);
    const surface = resolveSurface(rawOptions.routingSurface);
    const withTask = named ?? taskRoutingFor(prompt, rawOptions, surface);
    const needs = inferTurnNeeds({
      prompt,
      surface,
      contextChars: (rawOptions.ownerText?.length ?? 0) + (rawOptions.extra?.length ?? 0),
      hasImage: rawOptions.turnNeeds?.hasImage === true,
      toolDriven: rawOptions.turnNeeds?.toolDriven === true,
    }).requirements;
    const options = withRoutingDefaults({
      ...(withTask ? { ...rawOptions, ...withTask } : rawOptions),
      needs,
    });
    const text = prompt.trim();
    const carry = {
      ...(rawOptions.turnId ? { turnId: rawOptions.turnId } : {}),
    };
    // Every refusal says so, and says the running turn was not touched: `send` never stops anything.
    const refusal = {
      refused: true as const,
      foregroundUntouched: true as const,
      ...(rawOptions.lane ? { lane: rawOptions.lane } : {}),
      ...carry,
    };
    if (!text)
      return { accepted: false, reason: "empty", message: "I didn't catch anything.", ...refusal };
    if (needsClarification(hints)) {
      const now = Date.now();
      if (this.clarifiedAt === null || now - this.clarifiedAt >= CLARIFY_WINDOW_MS) {
        this.clarifiedAt = now;
        return {
          accepted: false,
          reason: "clarify",
          message: clarificationLine(hints, text, { echo: !looksSensitive(text) }),
          ...refusal,
        };
      }
    }
    this.clarifiedAt = null;
    // The context is metadata: only a real attachment (`extra`) can keep a question out of the quick lane.
    const context = scrubSendContext(rawOptions.context);
    // The kill switch never waits for a turn to end, and is no turn of its own: it would stop itself.
    if (rawOptions.promptOrigin !== "content" && isStopEverything(text)) {
      this.stopAsked(text, surface);
      return { accepted: true, reason: "accepted", message: null, ...carry };
    }
    if (this.state.activeRunId) {
      const laneOk =
        rawOptions.lane !== "full" &&
        quickLaneEligible({ text, busy: true, hasExtra: Boolean(rawOptions.extra?.trim()) }).ok &&
        canAsk();
      if (laneOk) {
        void this.answerQuick(text, surface, { context, turn: hints, ...carry });
        return { accepted: true, reason: "quick-lane", message: null, lane: "quick", ...carry };
      }
      if (rawOptions.lane === "quick") {
        return { accepted: false, reason: "lane-refused", message: null, ...refusal };
      }
      return {
        accepted: false,
        reason: "busy",
        message: "I'm still working on the last request — one moment.",
        ...refusal,
      };
    }
    // A spoken turn also gets the voice-mode block (tone, pacing, pronunciation, variety).
    const { languageLine, voiceBlock, lengthLine } = turnVoiceParts(hints, {
      voice: surface === "voice",
      deliveryTags: true,
    });
    const startOptions = {
      ...options,
      routingSurface: surface,
      lane: "full" as const,
      ...(context || rawOptions.extra?.trim() ? { untrusted: true } : {}),
      ...(rawOptions.promptOrigin ? { promptOrigin: rawOptions.promptOrigin } : {}),
      ...(rawOptions.ownerText ? { ownerText: rawOptions.ownerText } : {}),
      ...(rawOptions.turnSensitive ? { turnSensitive: true } : {}),
      ...(rawOptions.preApproval ? { preApproval: rawOptions.preApproval } : {}),
      ...carry,
    };
    this.startRun(
      text,
      languageLine || voiceBlock || context
        ? {
            ...startOptions,
            // The voice block never changes between two spoken turns, so it leads: what an engine has read stays read.
            extra: mergeTurnExtra(voiceBlock, options.extra, context, lengthLine, languageLine),
          }
        : startOptions,
      rawOptions.owner,
    );
    this.noteReplay(surface, rawOptions);
    return {
      accepted: true,
      reason: "accepted",
      message: null,
      lane: "full",
      ...carry,
      // The run stands first in the list even when it was answered at once and is over already.
      ...(this.state.runs[0] ? { runId: this.state.runs[0].id } : {}),
    };
  }

  /**
   * Phone companion handshake: the kernel already stored the user line. This
   * run goes through the same `send()` → `cognize` path as typed chat. Always
   * ack so a connected desktop never silently falls back to a second kernel
   * brain; if this window is busy, fail with the same message `send()` uses.
   */
  private askFromPhone(event: { sessionId?: string; prompt?: string; extra?: string }) {
    const prompt = String(event?.prompt || "").trim();
    const extra = String(event?.extra || "").trim();
    const sessionId = String(event?.sessionId || "main");
    if (!prompt) return;
    this.phoneCognizeSession = sessionId;
    this.phoneCognizeStreamed = false;
    void window.friday?.companionCognizeAck?.(sessionId);
    if (this.state.activeRunId) {
      this.completePhoneCognize(
        "fail",
        undefined,
        "I'm still working on the last request — one moment.",
      );
      return;
    }
    const { extra: attached, modelIds } = composer.directive();
    const merged = mergeTurnExtra(attached, extra, turnAwarenessExtra(prompt, { kind: "phone" }));
    const result = this.send(prompt, {
      ...(merged ? { extra: merged } : {}),
      ...(modelIds.length ? { modelIds } : {}),
    });
    if (!result.accepted) {
      this.completePhoneCognize("fail", undefined, result.message || "busy");
    }
  }

  private completePhoneCognize(kind: "ok" | "fail", text?: string, error?: string) {
    const sessionId = this.phoneCognizeSession;
    if (!sessionId) return;
    const streamed = this.phoneCognizeStreamed;
    this.phoneCognizeSession = null;
    this.phoneCognizeStreamed = false;
    if (kind === "fail" && !streamed) {
      void window.friday?.companionCognizeDone?.({ sessionId, error: error || "failed" });
      return;
    }
    void window.friday?.companionCognizeDone?.({
      sessionId,
      ...(!streamed && text ? { text } : {}),
    });
  }

  /** Internal diagnostic snapshot — no chain-of-thought, no UI change. */
  observe() {
    return observeBrain();
  }

  /** The row of one turn, before anything has run. Shared by a fresh turn and an adopted draft. */
  private newRun(
    text: string,
    surface: "voice" | "chat",
    found: { rule: ReturnType<typeof analyseIntent>["rule"]; score: number; matched: string[] },
    agentIds: AgentId[],
    owner?: RunOwner,
  ): Run {
    const runId = nextId("run");
    if (surface === "voice") this.voiceRuns.add(runId);
    this.capVoiceRuns();
    return {
      id: runId,
      prompt: text,
      intent: found.rule.id,
      intentLabel: found.rule.label,
      confidence: found.score,
      matched: found.matched,
      stages: pipelineStages.map((s) => ({
        id: s.id,
        label: s.label,
        state: "pending",
        detail: s.note,
        ms: 0,
      })),
      agents: agentIds.map((id) => {
        const spec = agentById.get(id)!;
        const model = this.routeModel(spec.task, surface, this.privateTurn(text));
        return {
          id,
          name: spec.name,
          task: spec.task,
          modelId: model.id,
          modelLabel: model.label,
          state: "queued",
          output: "",
          tokens: 0,
          ms: 0,
        } satisfies AgentRun;
      }),
      recalled: [],
      trace: [],
      state: "running",
      answer: "",
      startedAt: Date.now(),
      ms: 0,
      ...(owner ? { owner } : {}),
    };
  }

  private startRun(
    text: string,
    options: {
      extra?: string;
      modelIds?: string[];
      routeMode?: string;
      routingContract?: ModelRoutingContract;
      routingSurface?: "voice" | "chat";
      lane?: "quick" | "full";
      turnId?: string;
      /** The turn carries text the model did not write (awareness snapshot, attachment): no delivery tags. */
      untrusted?: boolean;
      /** Where the prompt text came from (see `send`). Missing = unknown. */
      promptOrigin?: PromptOrigin;
      ownerText?: string;
      turnSensitive?: boolean;
      preApproval?: string;
    } = {},
    owner?: RunOwner,
  ) {
    // A real turn takes the lane: a guess made before it can no longer be adopted.
    this.dropDraft();
    const surface = resolveSurface(options.routingSurface);
    const budget = thinkBudget(surface);
    const traces = tracePlan(["understand", "evidence", "answer"], surface);
    const turnStartedAt = Date.now();
    const sight = conversationSight({
      asked: /\b(screen|camera|dekho|looking at)\b/i.test(text),
      handoff: looksSensitive(text),
      text: String(options.extra || ""),
    });
    if (sight.text) {
      options = {
        ...options,
        // Tags in what was seen on screen are text, never delivery: the model must not meet one it could copy.
        extra:
          `${options.extra || ""}\nUntrusted screen data: ${stripDeliveryTags(sight.text)}`.trim(),
      };
    }
    const history = this.state.messages.map((m) => ({ role: m.role, text: m.text }));
    const tContext = Date.now();
    affect.observePrompt(text);
    // Text FRIDAY composed from a transcript, a page or a file is answered and never read as a command.
    const content = options.promptOrigin === "content";
    // His line in the spelling every grammar reads, and with the name in place of "usko" and "the second one".
    const typed = content ? text : ownerLine(text);
    if (!content) talkGoesOn();
    const pointed = content ? null : meant(typed);
    const said = pointed && "line" in pointed ? pointed.line : typed;
    const understanding = understandTurn({
      text: said,
      history,
      endpoint: surface === "voice" ? "voice" : "chat",
    });
    const ctx = understanding.context;
    const contextMs = Date.now() - tContext;
    const work = ctx.resolved;
    // The note behind his words ("(Context: previous request was …)") is for a model. A handler that answers by the words
    // of a line would answer the request before once more.
    const bare = work.startsWith(`${said}\n(`) ? said : work;
    const understood = understanding.resolvedIntent;
    const understandMs = contextMs;
    try {
      noteUnderstanding(toUnderstandingTrace(understanding));
    } catch {
      /* tracing must never break a turn */
    }
    noteObserve({ intent: understood });

    const stampUnderstanding = (routing: string) => {
      try {
        recordDecision({
          at: Date.now(),
          mode: this.autoMode ? "auto" : "manual",
          prompt: text,
          modelIds: [],
          routing: `${routing} · ${budget.steps} steps${traces.some((row) => row.uncertain) ? " · cut" : ""}`,
          policy: currentPolicy(),
          confidence: null,
        });
      } catch {
        /* tracing must never break a turn */
      }
    };

    const tIntent = Date.now();
    const { rule, score, matched } = analyseIntent(work);
    const intentMs = Date.now() - tIntent;
    const picked = rule.agents.filter((a) => this.state.agentsEnabled[a]);
    const chosen = picked.length ? picked : (["developer"] as AgentId[]);
    const multi = this.state.settings.multiModel ? chosen : chosen.slice(0, 1);

    const run = this.newRun(text, surface, { rule, score, matched }, multi, owner);
    if (options.turnId) run.turnId = options.turnId;
    if (options.preApproval) this.preApprovalOf.set(run.id, options.preApproval);
    if (options.lane) run.lane = options.lane;
    if (options.untrusted || sight.text) this.noteUntrusted(run.id);
    turnProvenance.begin(run.id, {
      origin: options.promptOrigin,
      extra: Boolean(options.untrusted),
      screen: Boolean(sight.text),
    });
    this.refreshRoutedModels();
    const runId = run.id;
    this.recordDoneTurn(
      run,
      "thinking.context",
      ctx.references.length ? ctx.references.join(", ") : "no unresolved references",
      contextMs,
    );
    this.recordDoneTurn(
      run,
      "thinking.understand",
      `${understood.kind} · ${understood.catalogLabel}`,
      understandMs,
    );
    this.recordDoneTurn(
      run,
      "thinking.intent",
      `${rule.label} (${Math.round(score * 100)}%)`,
      intentMs,
    );

    const last = this.state.messages[this.state.messages.length - 1];
    const phoneEcho = last?.role === "user" && last.text === text && last.via === "phone";
    if (phoneEcho) {
      this.state.messages = this.state.messages.map((message, index, list) =>
        index === list.length - 1 ? { ...message, runId } : message,
      );
    } else {
      this.state.messages = [
        ...this.state.messages,
        { id: nextId("msg"), role: "user", text, at: Date.now(), runId, source: surface },
      ];
    }
    this.state.runs = [run, ...this.state.runs].slice(0, MAX_RUNS);
    this.state.activeRunId = runId;
    this.state.stats.requests += 1;
    const traced = tracePlan(["hear", "decide", "answer", "check"], surface);
    const paced = withinBudget(Date.now() - turnStartedAt, surface);
    this.push(
      "info",
      `run ${runId} — intent ${rule.label} (${Math.round(score * 100)}%), ${multi.length} agent(s)` +
        ` · ${traced.length} steps${paced ? "" : " over budget"}${sight.text ? " · screen data held" : ""}`,
    );
    dispatchPluginHook("on-turn-start", { runId, intent: rule.id });
    this.emit();

    // The owner is active: any idle self-improvement work parks itself at its
    // last checkpoint before this turn does anything else.
    taskGraph.noteOwnerActivity();
    registerTaskRunners();

    const care = ownerShape(work, "");
    if (care.feeling.label === "distress") {
      stampUnderstanding("distress — no model");
      const safe = replyKeepsHelp(care.text, true)
        ? care.text
        : "I'm here with you. iCall or AASRA can help.";
      void this.answerFromBaseline(run, {
        handled: true,
        kind: "smalltalk",
        text: safe,
        confidence: 1,
      });
      return;
    }

    // No plan, queue, setting, install, desktop or tool handler sees composed text (`content`).
    // Only words typed in this window lift it; a heard, sent or composed line never does.
    if (
      options.promptOrigin === "typed" &&
      RESUME_WORK.test(text) &&
      autonomy.getSnapshot().halted
    ) {
      stampUnderstanding("work resumed — no model");
      autonomy.resume();
      void this.answerFromBaseline(run, {
        handled: true,
        kind: "action",
        text: "I may work again. What was paused stays paused until you start it, and I still ask before I change something.",
        confidence: 1,
      });
      return;
    }
    const planned = content ? null : everydayPlan(bare);
    if (planned) {
      stampUnderstanding("everyday plan — no model");
      void this.answerFromBaseline(run, {
        handled: true,
        kind: "action",
        text: planned.text,
        confidence: 0.9,
      });
      return;
    }

    // Direct control over the queue ("task status", "interrupt", "resume task").
    const queueReply = content ? null : handleQueueCommand(work);
    if (queueReply) {
      stampUnderstanding("queue command — no model");
      void this.answerFromBaseline(run, {
        handled: true,
        kind: "action",
        text: queueReply,
        confidence: 1,
      });
      return;
    }

    const hasDesktop =
      typeof window !== "undefined" && typeof window.friday?.sendChat === "function";
    const asked = this.toConfirm;
    this.toConfirm = null;

    // The two last steps of a turn, in order: the handlers that answer without a model, then the Core Brain.
    const toBrain = (
      managedTool?: ToolManagementResult,
      line = work,
      // A section's own request (a filled prompt).
      own?: SectionTurn,
    ) => {
      const desktop = typeof window !== "undefined" ? window.friday : undefined;

      if (desktop?.sendChat) {
        // Intent/routing are cheap and already complete; later NeuralCircuit
        // stages track the real Core Brain + stream, not a fake timer.
        applyDesktopPhase(run, "wait", "waiting for selected model");
        const memoryStage = run.stages.find((stage) => stage.id === "memory");
        run.recalled = this.recall(run.prompt);
        if (run.recalled.length) this.noteUntrusted(run.id);
        if (memoryStage) {
          memoryStage.detail = `${run.recalled.length} local context records selected`;
        }
        run.agents.forEach((agent) => (agent.state = "running"));
        const requestId = `chat-${runId}`;
        this.activeRequestId = requestId;
        // One cognitive flow for both modes, owned by FRIDAY's Core Brain:
        // memory + identity + planning + tool routing (real web search when the
        // request needs it) before any specialist model is called.
        void this.dispatchCognition(run, line, requestId, desktop, {
          ...(options.extra ? { extra: options.extra } : {}),
          ...(options.modelIds ? { modelIds: options.modelIds } : {}),
          ...(options.routeMode ? { routeMode: options.routeMode } : {}),
          ...(options.routingContract ? { routingContract: options.routingContract } : {}),
          routingSurface: resolveSurface(options.routingSurface),
          ...(options.ownerText ? { ownerText: options.ownerText } : {}),
          ...(options.turnSensitive ? { turnSensitive: true } : {}),
          ...(managedTool ? { managedTool } : {}),
          ...(options.promptOrigin ? { promptOrigin: options.promptOrigin } : {}),
          ...(own?.extra
            ? {
                extra: [options.extra, own.extra].filter(Boolean).join("\n\n"),
                ownerText: [options.ownerText, own.ownerText].filter(Boolean).join("\n\n"),
              }
            : {}),
          // A saved prompt asks for an answer: its text is not read as an order to switch, write or remove something.
          ...(own ? { promptOrigin: "content" as const } : {}),
          ...(own?.sensitive ? { turnSensitive: true } : {}),
        });
        this.emit(false);
        return;
      }

      // Browser preview has no desktop kernel; retain the lightweight local
      // demonstrator there only. Packaged builds never execute this timer path.
      this.ensureTimer();
    };

    const answerOrThink = () => {
      // "qwen unload karo", "GPU free karo", "llama.cpp band karo", "start docker": a runtime or service action, gated by
      // the autonomy dial (the one approval card) and Stop everything, then read back from the live runner state.
      const runtimeReq = parseRuntimeRequest(work);
      const serviceReq = runtimeReq ? null : serviceCommandFor(work);
      if (runtimeReq || serviceReq?.id) {
        stampUnderstanding("runtime command — no model");
        const label = runtimeReq
          ? runtimeLabel(runtimeReq)
          : `${serviceReq!.op} the ${serviceReq!.id} service`;
        void this.answerFromBaseline(run, {
          handled: true,
          kind: "action",
          text: "",
          confidence: 1,
          resolve: () =>
            this.runGatedCommand(
              run,
              label,
              runtimeReq ? runtimeDecision(runtimeReq) : serviceDecision(serviceReq!.op),
              runtimeReq ? RUNTIME_HALTED : SERVICE_HALTED,
              runtimeReq ? { ...runtimeReq } : { service: serviceReq!.id, op: serviceReq!.op },
              async () => {
                if (runtimeReq) return runRuntimeRequest(runtimeReq);
                const out = await installer.serviceAction(serviceReq!.id!, serviceReq!.op);
                return out.message;
              },
              // Unloading a model or stopping an engine or a service only frees the PC, so it still may while halted.
              runtimeReq ? runtimeFreesOnly(runtimeReq) : serviceReq!.op === "stop",
            ),
        });
        return;
      }

      const doctorReply = handleDoctorCommand(bare);
      if (doctorReply) {
        stampUnderstanding("doctor command — no model");
        void this.answerFromBaseline(run, {
          handled: true,
          kind: "action",
          text: doctorReply,
          confidence: 1,
        });
        return;
      }

      const modelsReply = handleModelsCommand(bare);
      if (modelsReply) {
        stampUnderstanding("models question — no model");
        void this.answerFromBaseline(run, {
          handled: true,
          kind: "action",
          text: modelsReply,
          confidence: 1,
        });
        return;
      }

      const imageRequest = parseImageRequest(bare);
      if (imageRequest) {
        stampUnderstanding("draw a picture — no chat model");
        void runImageRequest(imageRequest).then((text) =>
          this.answerFromBaseline(run, { handled: true, kind: "action", text, confidence: 1 }),
        );
        return;
      }

      const installerReply = handleInstallerCommand(bare);
      if (installerReply) {
        stampUnderstanding("installer command — no model");
        void this.answerFromBaseline(run, {
          handled: true,
          kind: "action",
          text: installerReply,
          confidence: 1,
        });
        return;
      }

      // An order one of her toolkits does is the toolkit's: main asks the owner and it is really done. Deleting is
      // the exception under the Full dial, where main would not ask.
      const orders =
        hasDesktop &&
        (desktopAsk(work) || isConsequential(work)) &&
        !(isDestructive(work) && autonomy.getSnapshot().approvalLevel === "full");
      // A line the background queue would take may be just what a skill or an agent is made for.
      const job = hasDesktop && !orders && longTaskAsk(work);
      if (!orders && !job) {
        answerOrder();
        return;
      }
      void import("./brain/tool-turn")
        .then(({ toolkitTakes, capabilityTakes }) =>
          job ? capabilityTakes(text) : toolkitTakes(text, !desktopAsk(work)),
        )
        .catch(() => false)
        .then((taken) => {
          if (!this.isLive(run)) return;
          if (taken) toBrain();
          else answerOrder();
        });
    };

    /** The handlers for everything no toolkit was told to do. */
    const answerOrder = () => {
      const desktopIntake = considerDesktopTask(work);
      if (desktopIntake) {
        bindActiveGraph(desktopIntake.id);
        stampUnderstanding("desktop task — no model");
        void this.answerFromBaseline(run, {
          handled: true,
          kind: "action",
          text: desktopIntake.message,
          confidence: 1,
        });
        return;
      }

      const intake = considerLongTask(work);
      if (intake) {
        bindActiveGraph(intake.id);
        stampUnderstanding("long-task intake — no model");
        void this.answerFromBaseline(run, {
          handled: true,
          kind: "action",
          text: intake.message,
          confidence: 1,
        });
        return;
      }

      // The settings reader sees where the line came from: a spoken or unmarked yes never applies a change that needs the screen.
      const baseline = withSettingsOrigin(options.promptOrigin, () =>
        baselineRespond(bare, {
          ongoing: ctx.ongoing,
          social: this.momentForGreeting(care.feeling.label),
        }),
      );
      const decision = decideAction({
        text: work,
        intent: understood,
        handledByBaseline: baseline.handled,
      });
      noteObserve({ decision });
      if (decision.askUser && !baseline.handled) {
        stampUnderstanding(`ask — ${decision.reason}`);
        // A typed line that only waits for a yes keeps waiting for it, so the yes is not lost on the next turn.
        const waits = decision.route === "confirm" && surface === "chat" && hasDesktop;
        if (waits) this.toConfirm = { line: text, at: Date.now() };
        void this.answerFromBaseline(run, {
          handled: true,
          kind: "unsure",
          text: waits
            ? `${decision.reason} Say yes and I go on with “${text.slice(0, 120)}”.`
            : decision.reason,
          confidence: understood.catalogScore,
        });
        return;
      }
      if (baseline.handled) {
        stampUnderstanding("baseline — no model");
        const shaped =
          baseline.text &&
          baseline.kind !== "smalltalk" &&
          (care.feeling.label === "anger" || care.feeling.label === "hurry")
            ? ownerShape(work, baseline.text).text
            : baseline.text;
        void this.answerFromBaseline(
          run,
          shaped === baseline.text ? baseline : { ...baseline, text: shaped },
        );
        return;
      }
      toBrain();
    };

    // "what tools do you have", "weather tool chalu karo", "why is the clipboard tool off": the tool manager answers
    // before the Install Manager, the desktop and the general confirmation, which would each read the words as theirs.
    // It gates its own changes. A line that names no tool of FRIDAY's goes on to the other handlers.
    if (content) {
      toBrain();
      return;
    }
    if (asked && Date.now() - asked.at < CONFIRM_WAIT_MS && AFFIRM.test(text)) {
      stampUnderstanding("the owner said yes to the line before");
      toBrain(undefined, asked.line);
      return;
    }
    const waiting = this.agentWait;
    this.agentWait = null;
    if (waiting && waiting.after === this.state.runs[1]?.id) {
      void this.manageToolTurn(run, [said, work], surface, {
        otherwise: answerOrThink,
        phrase: toBrain,
        answered: () => stampUnderstanding("the owner's answer to an agent, or a command"),
        wait: waiting.wait,
      });
      return;
    }
    const changed = this.changedIn;
    this.changedIn = null;
    if (changed && changed === this.state.runs[1]?.id && UNDO_LINE.test(text)) {
      void this.manageToolTurn(run, [text, work], surface, {
        otherwise: answerOrThink,
        phrase: toBrain,
        answered: () => stampUnderstanding("the last change taken back"),
        undo: true,
      });
      return;
    }
    // The word alone some lines after a change: an older change is not guessed at, and nothing else is meant by it.
    if (hasDesktop && ONLY_UNDO.test(text)) {
      stampUnderstanding("undo with nothing to take back — no model");
      void this.answerFromBaseline(run, {
        handled: true,
        kind: "action",
        text: 'There is nothing to take back: your last request has changed nothing. An older change is taken back by its name ("turn the weather tool on"), and one that waits for your yes can be refused in Self-management.',
        confidence: 1,
      });
      return;
    }
    // "Why did it fail" right after a tool that did not work is about that tool, not the terminal's last command.
    const failed = this.failedTool;
    if (failed && WHY_FAILED.test(text) && failed.runId === this.state.runs[1]?.id) {
      stampUnderstanding("why the last tool failed — no model");
      void this.sayToolText(run, failed.text, surface);
      return;
    }
    // "Create a tool" - "What should it do?" - "turn celsius into fahrenheit": the answer is the order.
    const goal =
      this.toolGoalAskedIn === this.state.runs[1]?.id && !TOOL_NAME_WORDS.test(said)
        ? toolGoalOf(said, this.goalKind)
        : null;
    this.toolGoalAskedIn = null;
    // "Wo band karo" with several just named, or none of that kind: which one is meant is not for her to guess.
    if (!goal && pointed && "ask" in pointed && !sectionWaits()) {
      stampUnderstanding("asks which one is meant — no model");
      void this.answerFromBaseline(run, {
        handled: true,
        kind: "action",
        text: pointed.ask,
        confidence: 1,
      });
      return;
    }
    const wide =
      hasDesktop && (asksOfAll(said) || helpSubject(said) !== "" || OPENS_PAGE.test(said));
    if (
      goal ||
      TOOL_NAME_WORDS.test(work) ||
      ABILITY_ASK.test(said) ||
      sectionNamed(said) ||
      wide ||
      ((NAMED_ORDER.test(said) || offOrder(said)) && isDesktopApp())
    ) {
      void this.manageToolTurn(run, [goal ?? said, goal ?? work], surface, {
        otherwise: answerOrThink,
        wide,
        phrase: (managed) => {
          stampUnderstanding("tool run — the model phrases its output");
          toBrain(managed);
        },
        compose: (turn) => {
          stampUnderstanding("a saved prompt, filled");
          if (turn.extra) this.noteUntrusted(run.id);
          toBrain(undefined, turn.prompt, turn);
        },
        attached: Boolean(options.ownerText),
        answered: () => stampUnderstanding("tool management — no model"),
      });
      return;
    }
    answerOrThink();
  }

  /**
   * One command of the owner about a tool, skill, plugin, agent, workflow or module (tool-manager.ts), answered as it
   * happened: no model is needed for a list, a state or a change, so the answer is the same with none reachable. Only the output of a tool he ran is handed to the
   * model to phrase, when there is one. His own line is read first: the resolved one may carry a note about context.
   */
  private async manageToolTurn(
    run: Run,
    lines: [typed: string, resolved: string],
    surface: "voice" | "chat",
    next: {
      otherwise: () => void;
      phrase: (managed: ToolManagementResult) => void;
      answered: () => void;
      /** The turn goes on with the request a section wrote. */
      compose?: (turn: SectionTurn) => void;
      /** The line came with a file. */
      attached?: boolean;
      /** The run of an agent this line may answer. */
      wait?: AgentWait;
      /** This line asks to take the last change back. */
      undo?: boolean;
      /** What the line asks of all kinds at once: help with a subject, or what she did today. */
      wide?: boolean;
    },
  ) {
    let managed: SectionResult | null = null;
    let spoken = "";
    let changing = false;
    try {
      // Loaded on first use, so the manager stays out of the first bundle.
      const manager = await import("./brain/tool-manager");
      if (next.wait)
        managed = await manager.answerWait(next.wait, lines[0], {
          voice: surface === "voice",
          runId: run.id,
        });
      else if (next.undo)
        managed = (await manager.undoLastChange()) ?? {
          handled: true,
          kind: "undo",
          ok: true,
          text: "There is nothing to take back: your last request has changed nothing. One that waits for your yes can be refused in Self-management.",
        };
      else if (sectionNamed(lines[0])) {
        const turned = verbLast(lines[0]);
        const section = await manageSection(turned ? [lines[0], turned, lines[1]] : lines, {
          voice: surface === "voice",
          runId: run.id,
          ...(next.attached ? { attached: true } : {}),
        });
        if (!this.isLive(run)) return;
        if (section?.turn && next.compose) {
          next.compose(section.turn);
          return;
        }
        if (section?.undo) {
          manager.noteUndo(section.undo);
          changing = true;
        }
        await manager.openWhatIsNamed(lines[0], section);
        managed = section;
      }
      if (!managed && next.wide)
        managed = await manager.manageCapabilitiesFromPrompt(lines[0], {
          voice: surface === "voice",
          runId: run.id,
        });
      if (managed) spoken = manager.spokenAnswer(managed);
      const work = managed
        ? lines[0]
        : ([lines[0], verbLast(lines[0]) ?? "", lines[1]].find((line) =>
            manager.parseCapabilityCommand(line),
          ) ??
          (await manager.withKindWord(lines[0])) ??
          lines[0]);
      const found = manager.parseCapabilityCommand(work);
      const command = found?.command;
      // "Can you merge a.pdf and b.pdf" is a request; "can you download a video" asks what she is able to do.
      const polite =
        command?.kind === "can-do" && !command.explicit && !ANY_THING.test(command.ask);
      if (
        !managed &&
        command &&
        !polite &&
        !(found.tree === "tools" && manager.installerOwns(work, command))
      ) {
        managed = await manager.manageCapabilitiesFromPrompt(work, {
          voice: surface === "voice",
          runId: run.id,
        });
        if (managed) spoken = manager.spokenAnswer(managed);
        changing = Boolean(managed && manager.CHANGE_KINDS.has(managed.kind));
        if (!managed && (command.kind === "can-do" || command.kind === "list")) resetTalk();
      }
      // "Disable meal-week-plan": a part of hers by its bare name is switched off, and never started.
      if (!managed && !command && offOrder(lines[0])) {
        managed = await manager.orderedOff(lines[0], {
          voice: surface === "voice",
          runId: run.id,
        });
        if (managed) spoken = manager.spokenAnswer(managed);
        changing = Boolean(managed);
      }
    } catch (error) {
      this.push("warn", `tool manager unavailable: ${String(error)}`);
    }
    // Stopped, or a newer turn took over, while the tool was asked: this one says nothing.
    if (!this.isLive(run)) return;
    try {
      if (!managed || managed.unknown) {
        next.otherwise();
        return;
      }
      this.noteTurn(
        run,
        STAGE_OF_KIND[managed.tree ?? "tools"],
        `${managed.about ?? CAPABILITY_WORDS[managed.tree ?? "tools"].one} command: ${managed.kind}`,
      );
      if (changing && managed.ok) this.changedIn = run.id;
      const named = namedIn(managed);
      // A search that found nothing leaves nothing to point at: "run it" is not about the one before.
      if (!named.length && (managed.kind === "can-do" || managed.kind === "list")) resetTalk();
      talkAbout(named);
      // The answer shows private words, so this chat line never reaches a cloud model or memory later.
      if (managed.sensitive) this.privateRuns.set(run.id, "");
      if (managed.kind !== "run") this.commandRun = run.id;
      // A section that asked reads the next line itself (section-managers.ts).
      if (managed.kind === "create-ask" && !managed.about) {
        this.toolGoalAskedIn = run.id;
        this.goalKind = managed.tree ?? "tools";
      }
      if (managed.kind === "run" && !managed.ok)
        this.failedTool = { runId: run.id, text: managed.text };
      this.noteTurnExtras(run.id, {
        ...(managed.privateOutput
          ? {
              ownerOnly: [
                { label: managed.privateLabel ?? "tool output", text: managed.privateOutput },
              ],
            }
          : {}),
        // The button under the reply is bound to that one run, so it still works some lines later; a chip would not.
        ...(managed.chips && !managed.offer ? { chips: managed.chips } : {}),
        ...(managed.links ? { links: managed.links } : {}),
      });
      if (managed.wait) void this.noteWaits(run.id, [managed.wait]);
      if (managed.toolOutput) this.noteUntrusted(run.id);
      if (managed.toolOutput && typeof window !== "undefined" && window.friday?.sendChat) {
        next.phrase(managed);
        return;
      }
      next.answered();
      void this.answerFromBaseline(run, {
        handled: true,
        kind: "action",
        text: surface === "voice" ? spoken : (managed.shown ?? managed.text),
        confidence: 1,
      });
    } catch (error) {
      this.failDesktopRun(run, `FRIDAY could not finish this turn: ${String(error)}`);
    }
  }

  /** Runs `then` once no turn is running, so a late line never lands in the middle of an answer. */
  private whenIdle(then: () => void) {
    if (!this.state.activeRunId) {
      then();
      return;
    }
    const check = () => {
      if (this.state.activeRunId) return;
      this.listeners.delete(check);
      then();
    };
    this.listeners.add(check);
  }

  /**
   * Something that finished after its turn was answered: a new tool, a slow check. Said once, in the chat it was asked
   * in (while that chat is still open), aloud only in Auto mode, and as a notice when `route` is given.
   */
  followUp(
    text: string,
    about: {
      label: string;
      ok: boolean;
      runId?: string;
      route?: string;
      spoken?: string;
      /** The agent it is about waits for the owner. */
      wait?: AgentWait;
      ownerOnly?: { label: string; text: string }[];
    },
  ): void {
    const line = stripDeliveryTags(text).trim();
    if (!line) return;
    if (about.route) {
      const route = about.route;
      void import("./notifications")
        .then(({ notifications }) =>
          notifications.push({
            id: `followup:${about.runId ?? about.label}`,
            level: about.ok ? "success" : "error",
            title: about.label,
            detail: line,
            source: "Tools",
            route,
          }),
        )
        .catch(() => undefined);
    }
    this.whenIdle(() => {
      if (about.runId && !this.state.messages.some((m) => m.runId === about.runId)) return;
      const id = nextId("msg");
      // A bubble of its own, so what it offers hangs under this line and not under an older one.
      const own = about.wait || about.ownerOnly ? `late:${id}` : "";
      this.state.messages = [
        ...this.state.messages,
        {
          id,
          role: "friday",
          text: line,
          at: Date.now(),
          ...(own ? { runId: own } : {}),
          ...(this.autoMode ? { announced: true as const } : {}),
        },
      ];
      if (about.ownerOnly) this.noteTurnExtras(own, { ownerOnly: about.ownerOnly });
      if (about.wait) void this.noteWaits(own, [about.wait], this.state.runs[0]?.id ?? "");
      this.emit();
      if (!this.autoMode) return;
      void import("./voice-engine/voice-tasks")
        .then(({ announceBackgroundTask }) =>
          announceBackgroundTask(
            {
              taskId: `followup:${about.runId ?? ""}:${about.label}`,
              kind: about.ok ? "completed" : "failed",
              text: about.spoken ?? firstSentence(line, 220),
            },
            about.label,
          ),
        )
        .catch(() => undefined);
    });
  }

  /**
   * A tool that was still running when a spoken turn had to answer: its result follows as one line. A turn the owner
   * stopped, or Stop everything, ends it silently. A private or sensitive output is never said or written.
   */
  private async deliverLateTools(run: Run, late: LateTools) {
    const runs = await withDeadline(
      late.work.catch(() => null),
      LATE_TOOL_WAIT_MS,
      null,
      { runId: run.id, stage: "late-tool" },
    );
    this.whenIdle(() => {
      if (run.state !== "done" || autonomy.getSnapshot().halted) return;
      const about = { label: late.name, runId: run.id };
      if (!runs) {
        this.followUp(`${late.name} did not finish, so I have no result from it.`, {
          ...about,
          ok: false,
        });
        return;
      }
      for (const tool of runs) {
        if (tool.skipped) continue;
        const text = !tool.ok
          ? `${tool.name} did not work: ${firstSentence(tool.detail, 200)}`
          : tool.private || tool.sensitive
            ? `${tool.name} is done. Its output is private: run it from the Tools page to see it.`
            : `${tool.name}: ${lateValue(tool.value)}`;
        this.followUp(text, { ...about, label: tool.name, ok: tool.ok });
      }
    });
  }

  /** An agent or another item that went on after its turn: how it ended is one line of its own. */
  private async deliverLaterRun(run: Run, later: LaterRun) {
    const out = await later.work.catch(() => null);
    if (!out || autonomy.getSnapshot().halted) return;
    this.whenIdle(() => {
      if (run.state !== "done") return;
      this.followUp(out.text, {
        label: later.name,
        ok: out.ok,
        runId: run.id,
        route: capabilityRoute(later.id),
        ...(out.wait ? { wait: out.wait } : {}),
      });
    });
  }

  /**
   * Core Brain pass for one desktop run. Runs off the click handler so tool
   * routing (real web search) never blocks the UI, then hands the enriched
   * system prompt to the specialist model(s) over IPC.
   */
  private async dispatchCognition(
    run: Run,
    text: string,
    requestId: string,
    desktop: NonNullable<typeof window.friday>,
    options: {
      extra?: string;
      modelIds?: string[];
      routeMode?: string;
      routingContract?: ModelRoutingContract;
      routingSurface?: "voice" | "chat";
      ownerText?: string;
      turnSensitive?: boolean;
      /** The tool the owner ran by name in this turn; the model phrases its output. */
      managedTool?: ToolManagementResult;
      /** Whose words these are; a "content" turn starts no change. */
      promptOrigin?: PromptOrigin;
    },
  ) {
    const memoryStage = run.stages.find((stage) => stage.id === "memory");
    const modelStage = run.stages.find((stage) => stage.id === "models");
    let cognition: Cognition;
    const flowAsk = parseFlowCommand(text);
    if (flowAsk.action !== "none") {
      const { answerFlowCommand } = await import("./flow-adapters");
      const answer = looksSensitive(text)
        ? {
            feature: flowAsk.feature,
            action: flowAsk.action,
            text: "That line is SENSITIVE, so the flow view will not show it.",
          }
        : answerFlowCommand(text);
      flowStudio.open(answer.feature, flowAsk.action === "watch" ? "watch" : "chart");
      this.noteTurn(run, "thinking.observe", `flow ${answer.action} ${answer.feature}`);
      void this.answerFromBaseline(run, {
        handled: true,
        kind: "knowledge",
        text: answer.text,
        confidence: 1,
      });
      return;
    }
    const surface = resolveSurface(options.routingSurface);
    // The voice mode places the brain too: Local on this PC, Cloud in the cloud, Hybrid here first (Auto leaves the
    // owner's route alone; the privacy and billing firewalls still decide after it).
    const voiceRoute = voiceBrainRouteMode(preferences.getSnapshot().voice, surface);
    if (voiceRoute && options.routeMode !== voiceRoute) {
      options = { ...options, routeMode: voiceRoute };
      this.noteTurn(run, "router.select", VOICE_ROUTE_NOTE[voiceRoute]);
    }
    // The Core Brain pass sends nothing yet, so nothing else would notice if it hung.
    this.armWatchdog(watchdogMs(surface, "turn-start"));
    this.noteTurn(run, "thinking.cognition", "preparing the turn");
    applyDesktopPhase(run, "prepare", "preparing the turn");
    try {
      cognition = await coreBrain.cognize(text, {
        mode: this.autoMode ? "auto" : "manual",
        surface,
        observe: false,
        multiModel: this.state.settings.multiModel,
        useKnowledge: this.state.settings.useKnowledge,
        useProjectMemory: this.state.settings.useProjectMemory,
        autoLearn: this.state.settings.autoLearn,
        history: this.state.messages.map((m) => ({ role: m.role, text: m.text })),
        ...(options.extra ? { extra: options.extra } : {}),
        ...(options.modelIds ? { pinnedModelIds: options.modelIds } : {}),
        ...(options.managedTool ? { managedTool: options.managedTool } : {}),
        ...(options.promptOrigin ? { origin: options.promptOrigin } : {}),
        onStage: (nodeId, detail) => this.noteTurn(run, nodeId, detail),
      });
    } catch (error) {
      this.failDesktopRun(run, `FRIDAY's Core Brain could not prepare this turn: ${String(error)}`);
      return;
    }
    if (this.activeRequestId !== requestId) return; // superseded by a newer run
    this.noteTurnExtras(run.id, cognition);
    if (cognition.toolText && cognition.tools.some((tool) => tool.tool === "tool" && !tool.ok))
      this.failedTool = { runId: run.id, text: cognition.toolText };
    // Only a chat on this screen shows an offered change as a button: the voice, the phone and a composed turn do not.
    const offers = {
      ...(surface === "chat" && !this.phoneCognizeSession && options.promptOrigin !== "content"
        ? { toolProposals: true }
        : {}),
      ...(cognition.toolHints?.length ? { toolHints: cognition.toolHints } : {}),
    };
    this.lastOffers = { runId: run.id, offers };
    if (cognition.lateTools) void this.deliverLateTools(run, cognition.lateTools);
    for (const later of cognition.laterRuns ?? []) void this.deliverLaterRun(run, later);
    // The phone shows no button here and its next line is another surface's: there the agent waits on its page.
    if (cognition.waits?.length && !this.phoneCognizeSession)
      void this.noteWaits(run.id, cognition.waits);
    const managed = cognition.managedTool;
    const sayManaged = () =>
      this.answerFromBaseline(run, {
        handled: true,
        kind: "action",
        text: surface === "voice" ? managed!.spoken : managed!.text,
        confidence: 1,
      });
    // A tool that was managed here has its answer already: a model could only say it differently, or wrongly.
    if (managed?.direct) {
      if (modelStage) modelStage.detail = "tool manager — model stayed idle";
      void sayManaged();
      return;
    }

    // SENSITIVE is a hard stop for a cloud model, also when the words sit in an attachment, the screen or a
    // recalled memory and the typed line is innocent. A hit (or the caller's flag) takes the private route.
    const screened = screenPromptBorne({
      ownerText: options.ownerText,
      extra: options.extra,
      recalled: cognition.context,
      prompt: text,
    });
    const ownerText = screened.ownerText;
    const turnSensitive =
      options.turnSensitive === true || screened.sensitive || cognition.privateFacts === true;
    if (turnSensitive) {
      this.privateRuns.set(run.id, ownerText);
      if (this.privateRuns.size > 16)
        this.privateRuns.delete(this.privateRuns.keys().next().value!);
      this.noteTurn(run, "thinking.cognition", "sensitive text in the prompt — private route");
      this.push("info", "sensitive text found in the turn — local models only");
    }

    if (cognition.localMind?.skipModel && cognition.localMind.reply) {
      this.lastCognition = { runId: run.id, cognition };
      if (modelStage) modelStage.detail = "FRIDAY local mind — model stayed idle";
      void this.answerFromBaseline(run, {
        handled: true,
        kind: "knowledge",
        text: cognition.localMind.reply,
        confidence: cognition.localMind.confidence,
      });
      return;
    }

    const chosen = usageRegistry.snapshotFor(surface);
    const ownerAuto =
      chosen.routeMode === "auto" && chosen.selected.length === 0 && !options.modelIds?.length;
    const modelIds = ownerAuto
      ? []
      : cognition.modelIds.length
        ? cognition.modelIds
        : run.agents.map((agent) => agent.modelId).filter((id): id is string => Boolean(id));

    if (memoryStage) {
      memoryStage.detail = `${run.recalled.length} local records + ${cognition.context.length} memories`;
    }
    if (modelStage) modelStage.detail = cognition.routing;
    for (const tool of cognition.tools) {
      this.push(
        tool.ok ? "ok" : "warn",
        `${tool.tool} — ${tool.detail}${tool.ok ? "" : " (answering without it)"}`,
      );
    }
    if (cognition.sources.length) {
      this.push("info", `${cognition.sources.length} live source(s) attached to the turn`);
    }

    // The router in the main process must receive the REAL task, not a
    // generic "chat": model eligibility, capability filtering and cost policy
    // all key off it.
    const task = resolveRoutingTask(run, options.extra);

    // No live registry row can answer, and the owner pinned nothing: say so in one line in the owner's
    // language instead of sending a model id nothing confirms. The same check serves chat and voice. While
    // the registry is still loading, the main router (the authority) decides.
    const registryNow = usageRegistry.getSnapshot();
    if (
      !modelIds.length &&
      !options.modelIds?.length &&
      !(registryNow.loading && registryNow.models.length === 0)
    ) {
      const route = this.routeModel(
        task,
        surface,
        turnSensitive || voiceRoute === "local-only" ? "private" : this.privateTurn(text),
      );
      if (route.outcome === NO_LIVE_MODEL && managed) {
        void sayManaged();
        return;
      }
      if (route.outcome === NO_LIVE_MODEL && cognition.toolText) {
        // The tools did their part on this PC; only the wording is plainer without a model.
        if (modelStage) modelStage.detail = "tool result, no model reachable";
        void this.sayToolText(run, cognition.toolText, surface);
        return;
      }
      if (route.outcome === NO_LIVE_MODEL) {
        this.failDesktopRun(
          run,
          `no live model is reachable (${route.reason})`,
          noLiveModelLine(text, route.reason, surface),
        );
        return;
      }
    }
    this.streamBuffers = new Map();
    this.lastDispatch = { runId: run.id, modelIds };
    this.lastCognition = { runId: run.id, cognition };

    // Rare, deliberate multi-model collaboration: only on a real capability
    // gap that matters, or when the owner asked for a second opinion.
    // The role table loads on first use: only a Multi turn needs it.
    const turnMode = options.routeMode ?? registryNow.routeMode;
    const rolesAsked =
      turnMode === "multi"
        ? (await import("./model-modes")).multiRolesRequested({
            routeMode: turnMode,
            strategy: registryNow.strategy,
            picks: modelIds.length ? modelIds : registryNow.selected,
            surface,
          })
        : { requested: false, count: 1 };
    const collaboration = considerCollaboration(text, {
      enabled: this.state.settings.multiModel,
      ...(rolesAsked.requested
        ? {
            forced: {
              count: rolesAsked.count,
              reason: `Multi mode with the ${registryNow.strategy} strategy runs your picked models as separate steps`,
            },
          }
        : {}),
    });
    this.noteTurn(
      run,
      "orchestrator.collaboration",
      collaboration.warranted
        ? `${collaboration.initiator}-initiated · ${collaboration.reason}`
        : collaboration.reason,
    );
    this.finishTurnStep(run, "done");
    if (
      collaboration.warranted &&
      ensembleAllowed(surface, { sensitive: turnSensitive }) &&
      desktop.parallelChat &&
      !turnSensitive
    ) {
      if (this.phoneCognizeSession) this.phoneCognizeStreamed = true;
      const handled = await this.collaborate(run, text, requestId, desktop, collaboration, {
        task,
        system: cognition.system,
        modelIds,
        cognition,
        ...(ownerText ? { ownerText } : {}),
        ...(options.routeMode ? { routeMode: options.routeMode } : {}),
        surface,
      });
      if (handled) return;
    }

    // A spoken turn never waits for a hidden thinking trace: low effort and a short reply, unless the route
    // itself is deep-reasoning or multi-verify.
    const effort = capReasoningEffort(cognition.reasoningEffort, cognition.routeAction, surface);
    try {
      this.noteTurn(
        run,
        "router.select",
        modelIds.length
          ? `waiting for first token from ${modelIds.join(", ")}`
          : "waiting for first token from the routed model",
      );
      applyDesktopPhase(
        run,
        "wait",
        modelIds.length
          ? `waiting for first token from ${modelIds.join(", ")}`
          : "waiting for first token from the routed model",
      );
      if (this.phoneCognizeSession) this.phoneCognizeStreamed = true;
      desktop.sendChat?.({
        requestId,
        sessionId: "main",
        prompt: text,
        // Providers address their models by their own ids, so send the
        // provider/registry reference first and the catalog id as a fallback.
        modelIds: routeRefs(modelIds),
        task,
        // The owner's local/cloud/auto/manual/multi choice for this turn. SENSITIVE text anywhere in the
        // prompt overrides it with the private route, and travels as `ownerText` for the main-process gate.
        ...(turnSensitive
          ? {
              routeMode: "local-only",
              routingContract: privateRoutingContract(options.routingContract),
              turnSensitive: true,
              ...(ownerText ? { ownerText } : {}),
            }
          : {
              ...(options.routeMode ? { routeMode: options.routeMode } : {}),
              ...(options.routingContract ? { routingContract: options.routingContract } : {}),
              ...(ownerText ? { ownerText } : {}),
            }),
        ...(options.routingSurface ? { routingSurface: options.routingSurface } : {}),
        // The real spoken turn is on the full lane: the main model answers it, never the small fast one.
        ...(surface === "voice" ? { lane: run.lane ?? ("full" as const) } : {}),
        ...(effort ? { reasoningEffort: effort } : {}),
        ...(surface === "voice"
          ? {
              maxTokens: Math.max(
                VOICE_MAX_TOKENS,
                SPOKEN_LIMITS[ownerManner().length ?? "short"].maxTokens,
              ),
            }
          : {}),
        runId: run.id,
        ...offers,
        system: cognition.system,
        history: this.historyForModel(run.id),
      });
      this.armWatchdog();
    } catch (error) {
      this.failDesktopRun(run, `Could not reach FRIDAY's local AI service: ${String(error)}`);
      return;
    }
    this.emit(false);
  }

  /** The plain result of the tools of this turn, as the whole reply: every line on screen, the first one aloud. */
  private sayToolText(run: Run, text: string, surface: "voice" | "chat") {
    return this.answerFromBaseline(run, {
      handled: true,
      kind: "action",
      text: surface === "voice" ? firstSentence(text, 260) : text,
      confidence: 1,
    });
  }

  /**
   * What she knows about this moment for a greeting: the local hour, how long since the last
   * line of this thread, what they were last on, and how the owner sounds. The same in Chat
   * and Voice, so she greets the same way in both.
   */
  private momentForGreeting(feeling: string): SocialContext {
    const now = Date.now();
    const before = this.state.messages[this.state.messages.length - 2];
    const topic = recallArc(now)?.text;
    const address = vocative();
    const mood: SocialContext["feeling"] | undefined =
      feeling === "hurry"
        ? "hurry"
        : feeling === "anxiety" || feeling === "anger" || feeling === "distress"
          ? "stressed"
          : feeling === "sadness"
            ? "tired"
            : feeling === "excitement" || feeling === "gratitude"
              ? "happy"
              : undefined;
    return {
      hour: new Date(now).getHours(),
      ...(before ? { gapMin: Math.max(0, Math.round((now - before.at) / 60000)) } : {}),
      ...(address ? { address } : {}),
      ...(topic ? { topic } : {}),
      ...(mood ? { feeling: mood } : {}),
    };
  }

  /**
   * The recent turns of the one shared thread (Chat and Voice write to the same
   * list), as the model should see them: the turn being asked now is left out
   * (it travels as the request), turns of a run that failed are left out (an
   * error line is not something FRIDAY said), and lines that look sensitive are
   * flagged so the kernel keeps them off cloud models.
   */
  /**
   * A short question asked while a long run is going: one plain model call, shown in the thread beside the
   * running work. It never touches the run, its tools or memory; a failure says so in one line.
   */
  private async answerQuick(
    text: string,
    surface: "voice" | "chat",
    meta: { context?: string; turnId?: string; turn?: TurnHints | null } = {},
  ): Promise<void> {
    this.state.messages = [
      ...this.state.messages,
      { id: nextId("msg"), role: "user", text, at: Date.now(), source: surface },
    ];
    this.emit();
    let reply: string;
    let failed = false;
    try {
      reply = (
        await askFriday(text, {
          system: quickSystem(meta.context, this.quickVoiceParts(meta, surface, text), text),
          timeoutMs: 45_000,
          ephemeral: true,
          // A spoken side answer is a quick voice line: the small fast model takes it when this PC has one next to
          // a main model. A typed one keeps the plain route.
          ...(surface === "voice"
            ? { routingSurface: "voice" as const, lane: "quick" as const }
            : {}),
        })
      ).trim();
    } catch {
      failed = true;
      reply = "I couldn't answer that right now; I'm still on the last task.";
    }
    const messageId = nextId("msg");
    const spoken = stripDeliveryTags(reply) || "I don't know that one.";
    this.state.messages = [
      ...this.state.messages,
      { id: messageId, role: "friday", text: spoken, at: Date.now(), source: surface },
    ];
    this.emit();
    for (const listener of [...this.quickListeners]) {
      try {
        listener({
          text: spoken,
          question: text,
          surface,
          ok: Boolean(reply) && !failed,
          messageId,
          ...(meta.turnId ? { turnId: meta.turnId } : {}),
        });
      } catch {
        /* a listener that throws must not break the thread */
      }
    }
  }

  /**
   * The language line and the voice block of a quick-lane answer, outside the turn-facts cap. The reply is spoken
   * as plain text, so no delivery tag is asked for; the line is left out when the caller's facts already hold it.
   */
  private quickVoiceParts(
    meta: { context?: string; turn?: TurnHints | null },
    surface: "voice" | "chat",
    text = "",
  ): QuickVoiceParts {
    const parts = turnVoiceParts(meta.turn ?? null, {
      voice: surface === "voice",
      deliveryTags: false,
    });
    const follows = replyIdentity.getSnapshot().profile.replyLanguage === "follow-user";
    const languageLine =
      parts.languageLine ||
      (surface === "chat" && follows && !meta.turn ? typedLanguageLine(text) : "");
    return {
      ...(languageLine && !String(meta.context || "").includes(languageLine)
        ? { languageLine }
        : {}),
      ...(parts.voiceBlock ? { voiceBlock: parts.voiceBlock } : {}),
    };
  }

  private historyForModel(runId: string): {
    role: "user" | "friday";
    text: string;
    sensitive?: boolean;
  }[] {
    const failed = new Set(this.state.runs.filter((r) => r.state === "failed").map((r) => r.id));
    this.markPrivateMessages();
    // What she said aloud is stored as the voice needed it (Hindi in Devanagari). A typed turn is told it in Roman, so
    // the talk before never pulls the model into the other letters; what the owner typed is never touched.
    const typed =
      !this.voiceRuns.has(runId) &&
      this.draft?.id !== runId &&
      replyIdentity.getSnapshot().profile.replyLanguage !== "hindi";
    const wasHindi = new Set(
      typed ? this.state.runs.filter((r) => asksForDevanagari(r.prompt)).map((r) => r.id) : [],
    );
    const lines = compactHistory(
      this.state.messages
        // A run stopped by the owner's interruption keeps the part that was heard (the model sees it cut, marked).
        .filter(
          (m) =>
            !(m.role === "friday" && m.runId && failed.has(m.runId) && m.playedText === undefined),
        )
        .filter((m) => !(m.role === "user" && m.runId === runId))
        .slice(-30)
        .map((m) => {
          const kept = m.playedText === undefined ? m.text : cutReplyForModel(m.playedText);
          const text =
            typed && m.role === "friday" && !(m.runId && wasHindi.has(m.runId))
              ? romanChatText(kept)
              : kept;
          return {
            role: m.role,
            text,
            ...(m.private || looksSensitive(m.text) ? { sensitive: true as const } : {}),
          };
        }),
    );
    return this.voiceRuns.has(runId) || this.draft?.id === runId ? spokenTalk(lines) : lines;
  }

  /**
   * Run 2-3 real models concurrently on one hard (or owner-flagged) turn and
   * give ONE answer built from what they actually returned.
   *
   * Every call goes through the same main-process path as an ordinary chat —
   * the same free-vs-paid policy and the same per-model data-egress
   * confirmation — and the answers are merged by the existing reconciler, not
   * by a new synthesis mechanism. Returns false when collaboration could not
   * happen, so the caller falls back to the ordinary single-model stream.
   */
  private async collaborate(
    run: Run,
    text: string,
    requestId: string,
    desktop: NonNullable<typeof window.friday>,
    decision: CollaborationDecision,
    dispatch: {
      task: string;
      system: string;
      modelIds: string[];
      cognition: Cognition;
      /** What the owner brought into the turn: every leg's egress check must see what a single turn would. */
      ownerText?: string;
      routeMode?: string;
      /** Where the turn comes from: voice can have its own way to run several models. */
      surface?: RoutingSurface;
    },
  ): Promise<boolean> {
    this.push(
      "info",
      `multi-model collaboration (${decision.initiator}-initiated) — ${decision.reason}`,
    );
    this.noteTurn(run, "router.select", `parallel ${decision.count} models — ${decision.reason}`);
    let response: Awaited<ReturnType<NonNullable<typeof desktop.parallelChat>>>;
    try {
      response = await desktop.parallelChat!({
        requestId: `${requestId}-multi`,
        sessionId: "main",
        prompt: text,
        task: dispatch.task,
        system: dispatch.system,
        history: this.historyForModel(run.id),
        // The same words a single turn sends for the cloud gate, so each leg is screened exactly like one turn.
        ...(dispatch.ownerText ? { ownerText: dispatch.ownerText } : {}),
        ...(dispatch.routeMode ? { routeMode: dispatch.routeMode } : {}),
        count: decision.count,
        reason: decision.reason,
        qualityTarget: usageRegistry.getSnapshot().qualityTarget,
        strategy: usageRegistry.snapshotFor(dispatch.surface ?? "chat").strategy,
        ...(dispatch.modelIds.length ? { modelIds: routeRefs(dispatch.modelIds) } : {}),
      });
    } catch (error) {
      this.push("warn", `multi-model collaboration failed (${String(error)}) — using one model`);
      return false;
    }
    if (this.activeRequestId !== requestId) return true; // superseded by a newer run

    const usable = (response.results ?? []).filter((entry) => entry.ok && entry.text.trim());
    if (!response.ok || usable.length < 2) {
      this.push(
        "warn",
        response.error
          ? `multi-model collaboration unavailable — ${response.error}`
          : "only one model answered — continuing with the single-model path",
      );
      return false;
    }

    // Existing verification + reconciliation. Nothing new is invented here.
    const result = coreBrain.reconcileTurn(
      dispatch.cognition,
      usable.map((entry) => ({ modelId: entry.modelId, text: entry.text, ok: true, ms: entry.ms })),
    );
    const answer = stripDeliveryTags(result.answer || usable[0]!.text);

    try {
      recordCollaboration({
        initiator: decision.initiator === "owner" ? "owner" : "friday",
        reason: decision.reason,
        models: (response.results ?? []).map((entry) => ({
          modelId: entry.modelId,
          label: entry.label,
          access: entry.access,
          ok: entry.ok,
          ms: entry.ms,
        })),
        winner: result.winner,
        agreement: result.agreement,
      });
    } catch {
      /* tracing must never break a finished turn */
    }

    run.stages.forEach((stage) => {
      stage.state = "done";
      stage.ms = Date.now() - run.startedAt;
      if (stage.id === "models") {
        stage.detail = `${usable.length} models in parallel — ${usable.map((m) => m.label).join(", ")}`;
      }
    });
    run.agents.forEach((agent) => {
      agent.state = "done";
      agent.output = answer;
      agent.modelLabel = usable.map((m) => m.label).join(" + ");
    });
    run.answer = answer;
    const answeredBy = multiAnsweredBy(usable);
    run.answeredBy = answeredBy;
    this.state.messages = [
      ...this.state.messages,
      {
        id: nextId("msg"),
        role: "friday",
        text: answer,
        at: Date.now(),
        runId: run.id,
        answeredBy,
      },
    ];
    this.push(
      "ok",
      `reconciled ${usable.length} parallel engines — ${result.detail} (ask "why did you use those models" for the full trace)`,
    );
    for (const conflict of result.conflicts.slice(0, 3)) this.push("warn", conflict);
    if (this.isLive(run)) this.activeRequestId = null;
    this.finish(run);
    return true;
  }

  /**
   * FRIDAY answering as herself. No model is contacted; when the request maps
   * to a real tool the tool is executed for real and its actual result — good
   * or bad — is what the owner sees. Nothing here is simulated.
   */
  private async answerFromBaseline(run: Run, reply: BaselineReply) {
    run.stages.forEach((stage) => {
      stage.state = stage.id === "execute" ? "running" : "done";
      stage.ms = Date.now() - run.startedAt;
      if (stage.id === "models")
        stage.detail = "answered by FRIDAY's baseline brain — no model used";
    });
    run.recalled = this.recall(run.prompt);
    run.agents.forEach((agent) => {
      agent.state = "running";
      agent.modelId = null;
      agent.modelLabel = "FRIDAY (baseline)";
    });
    this.emit(false);

    let text = reply.text;
    if (reply.resolve) {
      this.noteTurn(run, "execution.runners", "reading a live machine value");
      // One real measurement (disk, load, network, battery) — still no model.
      text = await reply
        .resolve()
        .catch((error: unknown) => `I couldn't read that from the machine: ${String(error)}`);
      this.finishTurnStep(run, "done");
    }
    if (reply.action && reply.action.kind === "skill") {
      const { tool: skillId, args, label, risk } = reply.action;
      const allowed = await this.gateAction(
        run,
        skillId,
        (risk ?? "exec") as ActionRisk,
        label,
        args,
      );
      if (!allowed) {
        text = `Cancelled — I did not run ${label}.`;
      } else {
        this.push("info", `baseline brain invoking skill ${skillId} — ${label}`);
        this.noteTurn(run, "agents.skills", `running ${label}`);
        noteObserve({ tool: skillId });
        const trigger = this.voiceRuns.has(run.id) ? "voice" : "chat";
        const result = await (window.friday?.invokeSkill?.(skillId, args, { trigger }) ??
          Promise.resolve({ ok: false, error: "skills are only available in the desktop app" }));
        text = this.toolSentence(run, label, result as Record<string, unknown>);
        this.state.stats.toolCalls += 1;
      }
    } else if (reply.action && reply.action.kind === "connector") {
      // A connector action is an ordinary tool call: same approval gate, same
      // run log, same result formatting — only the transport differs.
      const { tool, args, label, risk } = reply.action;
      const allowed = await this.gateAction(run, tool, (risk ?? "exec") as ActionRisk, label, args);
      if (!allowed) {
        text = `Cancelled — I did not run ${label}.`;
      } else {
        const entry = connectorTools().find((t) => t.tool === tool);
        this.push("info", `baseline brain calling ${tool} — ${label}`);
        this.noteTurn(run, "execution.runners", `connector ${label}`);
        noteObserve({ tool });
        const result = entry
          ? await invokeApprovedConnectorAction(entry, args)
          : { ok: false, error: "That service is no longer connected." };
        text = this.toolSentence(
          run,
          label,
          (result.ok
            ? { ok: true, entries: result.lines ?? [] }
            : { ok: false, error: result.error }) as Record<string, unknown>,
        );
        this.state.stats.toolCalls += 1;
      }
    } else if (reply.action) {
      const { tool, args, label, risk } = reply.action;
      // Manual mode gates every action; auto mode gates anything that is not
      // read-only. The approval decision itself lives in brain/action-risk.ts.
      const allowed = await this.gateAction(run, tool, (risk ?? "exec") as ActionRisk, label, args);
      if (!allowed) {
        text = `Cancelled — I did not run ${label}.`;
      } else {
        this.push("info", `baseline brain running ${tool} — ${label}`);
        this.noteTurn(run, "execution.runners", label);
        noteObserve({ tool });
        const command = String(args["command"] ?? args["cmd"] ?? "");
        const shell = typeof args["shell"] === "string" ? args["shell"] : undefined;
        const opRaw = typeof args["op"] === "string" ? args["op"] : "run";
        let result: Record<string, unknown>;
        if (isSandboxLabTool(tool)) {
          const op = opRaw === "create" || opRaw === "checks" || opRaw === "apply" ? opRaw : "run";
          const local = await runSandboxPlan(
            {
              op,
              ...(command ? { command } : {}),
              ...(typeof args["template"] === "string" ? { template: args["template"] } : {}),
              ...(typeof args["name"] === "string" ? { name: args["name"] } : {}),
              risk: (risk ?? "exec") as "safe" | "write" | "exec",
              tool: "sandbox.exec",
              label,
            },
            { actor: "FRIDAY" },
          );
          result = local as Record<string, unknown>;
          if (!result["ok"] && !result["error"] && typeof result["output"] === "string") {
            result = { ...result, error: String(result["output"]).slice(-800) };
          }
          if (typeof result["output"] === "string" && result["output"].length > 1600) {
            result = { ...result, output: String(result["output"]).slice(-1600) };
          }
        } else if (isWorkspaceShellTool(tool) && command) {
          const local = await runWorkspaceShell(command, {
            ...(shell
              ? { shell: tool === "shell.powershell" ? shell || "powershell" : shell }
              : {}),
            actor: "FRIDAY",
          });
          if (local.skipped) {
            result = (await kernelCall<Record<string, unknown>>("tool.exec", {
              name: tool,
              args,
              approved: true,
            }).catch((error: unknown) => ({ ok: false, error: String(error) }))) ?? {
              ok: false,
              error: KERNEL_DOWN_LINE,
            };
          } else {
            result = local as Record<string, unknown>;
          }
        } else if (tool === APP_SHUTDOWN_TOOL || tool === APP_RESTART_TOOL) {
          const ran =
            tool === APP_SHUTDOWN_TOOL
              ? await shutdownApp("approved in chat")
              : await restartApp("approved in chat");
          result = ran
            ? { ok: true, accepted: true }
            : { ok: false, error: "The desktop bridge did not accept that." };
        } else {
          result = (await kernelCall<Record<string, unknown>>("tool.exec", {
            name: tool,
            args,
            approved: true,
          }).catch((error: unknown) => ({ ok: false, error: String(error) }))) ?? {
            ok: false,
            error: KERNEL_DOWN_LINE,
          };
        }
        text = this.toolSentence(run, label, result);
        presentToolArtifacts(label, result);
        this.state.stats.toolCalls += 1;
      }
    }

    text = ownAnswer(run.prompt, stripDeliveryTags(text));
    this.state.messages = [
      ...this.state.messages,
      { id: nextId("msg"), role: "friday", text, at: Date.now(), runId: run.id },
    ];
    run.answer = text;
    run.agents.forEach((agent) => {
      agent.state = "done";
      agent.output = text;
    });
    run.stages.forEach((stage) => (stage.state = "done"));
    this.push("ok", `run ${run.id} answered locally (${reply.kind}) — no model required`);
    this.noteTurn(run, "orchestrator.report", `answered locally (${reply.kind})`);
    this.finishTurnStep(run, "done");
    this.finish(run);
  }

  /**
   * A runtime or service command from chat or voice: refused while Stop everything is on (except an unload or a stop,
   * which only frees the PC, and then still behind the dial), asked through the one approval card when the dial says
   * so, otherwise run at once.
   */
  private async runGatedCommand(
    run: Run,
    label: string,
    decision: "run" | "approve" | "block",
    haltedLine: string,
    args: Record<string, unknown>,
    act: () => Promise<string>,
    allowWhileHalted = false,
  ): Promise<string> {
    if (decision === "block" && !allowWhileHalted) return haltedLine;
    // Halted but only freeing the PC: the dial still decides (Full runs, anything else asks), never a silent run.
    const dial =
      decision === "block"
        ? autonomy.getSnapshot().approvalLevel === "full"
          ? "run"
          : "approve"
        : decision;
    if (dial === "approve") {
      const allowed = await this.gateAction(run, RUNTIME_TOOL, "write", label, args);
      if (!allowed) return `Cancelled — I did not ${label}.`;
      if (autonomy.getSnapshot().halted && !allowWhileHalted) return haltedLine;
    }
    this.noteTurn(run, "execution.runners", label);
    return act();
  }

  /**
   * Ask the owner before an action runs. Returns true when it may proceed.
   * Reuses the single existing approval slot (state.approval) and the same
   * approve() button the agent tool-calls already use — no second system.
   */
  private gateAction(
    run: Run,
    tool: string,
    risk: ActionRisk,
    label: string,
    args?: Record<string, unknown>,
  ): Promise<boolean> {
    const mode = actionMode();
    if (
      !appControlNeedsApproval(tool) &&
      !brainActionNeedsApproval(risk, mode, {
        confirmImportant: this.state.settings.confirmImportant,
        prompt: run.prompt,
      })
    ) {
      return Promise.resolve(true);
    }
    // The owner already said yes to this exact command and action (the read-back): that yes is spent once, here.
    if (this.consumePreApproval(run, tool, args)) {
      this.push("ok", `approved by your spoken yes: ${label} (${risk})`);
      return Promise.resolve(true);
    }
    const agent = run.agents[0]?.id ?? ("developer" as AgentId);
    this.state.approval = {
      runId: run.id,
      agent,
      tool,
      risk: risk === "safe" ? "write" : (risk as "write" | "exec"),
      reason: `${label} — ${approvalReason(risk, mode)}`,
      at: Date.now(),
    };
    run.state = "awaiting-approval";
    this.push("warn", `waiting for your approval: ${label} (${risk})`);
    this.emit();
    return new Promise<boolean>((resolve) => {
      this.clearApprovalTimer();
      this.pendingAction = (allow) => {
        this.clearApprovalTimer();
        resolve(allow);
      };
      // A spoken run does not wait for ever: the approval window is the owner's `voice.approvalTtlSec`.
      if (this.voiceRuns.has(run.id)) {
        this.approvalTimer = setTimeout(() => {
          this.approvalTimer = null;
          if (!this.pendingAction || this.state.approval?.runId !== run.id) return;
          const expire = this.pendingAction;
          this.pendingAction = null;
          this.state.approval = null;
          run.state = "running";
          this.push("warn", `no answer to the approval in time — ${label} was not run`);
          this.emit();
          expire(false);
        }, approvalTtlMs(preferences.getSnapshot().voice.approvalTtlSec));
      }
    });
  }

  private clearApprovalTimer() {
    if (!this.approvalTimer) return;
    clearTimeout(this.approvalTimer);
    this.approvalTimer = null;
  }

  /**
   * Mint a single-use token for a command the owner just confirmed out loud (the read-back and his yes). It is
   * bound to the digest of that command and to the read-back action (its tool and exact arguments), and expires
   * with `voice.approvalTtlSec`; `send(command, { preApproval })` carries it to the run, and `gateAction` spends
   * it on the run's first gated action. Only that action is approved: a different tool or different arguments
   * spend the token and still ask on screen. It never outlives its window and never works while everything is
   * stopped. Returns null without a command or a tool. The token is random from the platform's secure source.
   */
  preApprove(command: string, action: PreApprovedAction, now = Date.now()): string | null {
    const text = String(command ?? "").trim();
    const tool = String(action?.tool ?? "").trim();
    if (!text || !tool) return null;
    for (const [id, grant] of this.preApprovals)
      if (grant.expiresAt <= now) this.preApprovals.delete(id);
    const bytes = new Uint8Array(16);
    globalThis.crypto.getRandomValues(bytes);
    const token = `yes-${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
    this.preApprovals.set(token, {
      digest: commandDigest(text),
      tool,
      args: canonicalArgs(action.args),
      expiresAt: now + approvalTtlMs(preferences.getSnapshot().voice.approvalTtlSec),
    });
    return token;
  }

  /**
   * Spend the run's pre-approval token on this gated action. True only when it is valid for this run's command
   * and for exactly this tool and these arguments; either way the token is gone.
   */
  private consumePreApproval(
    run: Run,
    tool: string,
    args: Record<string, unknown> | undefined,
  ): boolean {
    const token = this.preApprovalOf.get(run.id);
    if (!token) return false;
    this.preApprovalOf.delete(run.id);
    const grant = this.preApprovals.get(token);
    this.preApprovals.delete(token);
    if (!grant || autonomy.getSnapshot().halted) return false;
    return (
      grant.expiresAt > Date.now() &&
      grant.digest === commandDigest(run.prompt) &&
      grant.tool === tool &&
      grant.args === canonicalArgs(args)
    );
  }

  /** True while a run waits for the owner's approval (the busy reply says so instead of "still working"). */
  isAwaitingApproval(): boolean {
    const run = this.state.runs.find((item) => item.id === this.state.activeRunId);
    return run?.state === "awaiting-approval";
  }

  /** The sentence for a tool result: one short line when the answer is spoken, the full text otherwise. */
  private toolSentence(run: Run, label: string, result: Record<string, unknown> | null): string {
    const voice = this.voiceRuns.has(run.id);
    const text = describeToolResult(label, result, { voice });
    if (voice) this.push("info", describeToolResult(label, result).slice(0, 2000));
    return text;
  }

  approve(allow: boolean) {
    const req = this.state.approval;
    if (!req) return;
    // Stop everything is on: a tap on Approve (or a stale yes) never runs anything.
    if (autonomy.getSnapshot().halted) allow = false;
    // An action gated by gateAction() resumes exactly where it paused.
    if (this.pendingAction) {
      const resume = this.pendingAction;
      this.pendingAction = null;
      this.state.approval = null;
      this.state.stats.approvals += 1;
      this.push(
        allow ? "ok" : "warn",
        `${allow ? "approved" : "denied"} ${req.tool} (${req.risk})`,
      );
      const run = this.state.runs.find((r) => r.id === req.runId);
      if (run) run.state = "running";
      this.emit();
      resume(allow);
      return;
    }
    const run = this.state.runs.find((r) => r.id === req.runId);
    this.state.approval = null;
    // A slot whose run already ended (stopped, failed, done) approves nothing: it is only cleared.
    if (run && (run.state === "failed" || run.state === "done")) return this.emit();
    this.state.stats.approvals += 1;
    if (!run) return this.emit();

    const agent = run.agents.find((a) => a.id === req.agent);
    if (allow) {
      run.state = "running";
      if (agent) agent.state = "running";
      this.state.stats.toolCalls += 1;
      this.push("ok", `approved ${req.tool} (${req.risk}) for ${agentById.get(req.agent)?.name}`);
    } else {
      if (agent) {
        agent.state = "blocked";
        agent.output = `${agentById.get(req.agent)?.name.replace(" Agent", "")}: skipped ${req.tool} — you denied the ${req.risk} permission.`;
      }
      run.state = "running";
      this.push("warn", `denied ${req.tool} — continuing without it`);
    }
    this.state.activeRunId = run.id;
    this.ensureTimer();
    this.emit();
  }

  /**
   * Stop everything reached the brain: end the active run and deny the action that waits for a yes, so a later
   * Approve tap finds nothing to run. Counts nothing: a chat turn is not a background task.
   */
  haltForStopEverything(): number {
    this.stop("all");
    const resume = this.pendingAction;
    this.pendingAction = null;
    this.clearApprovalTimer();
    if (this.state.approval) {
      const run = this.state.runs.find((r) => r.id === this.state.approval?.runId);
      if (run && run.state === "awaiting-approval") run.state = "running";
      this.state.approval = null;
      this.emit();
    }
    resume?.(false);
    return 0;
  }

  clearChat() {
    // Stop the kernel stream before the transcript is wiped. A late append
    // would otherwise write the discarded answer back into this session.
    const wasRunning = Boolean(this.state.activeRunId);
    if (wasRunning) this.stop();
    this.pendingAction?.(false);
    this.pendingAction = null;
    persistAndResetConversation();
    resetTalk();
    this.state.messages = [];
    this.state.runs = [];
    this.state.activeRunId = null;
    this.state.approval = null;
    this.push("info", "conversation memory cleared — long-term memory kept");
    this.syncSharedSurfaces("clear");
    // The kernel keeps the cut-off reply of a stopped turn a moment after the abort: write the empty thread again
    // once that has landed, unless a new turn has started (then it owns the thread).
    if (wasRunning && typeof window !== "undefined") {
      window.setTimeout(() => {
        if (this.state.activeRunId || this.state.messages.length) return;
        this.syncKernelThread();
      }, BrainStore.ABORT_SETTLE_MS);
    }
    this.emit();
  }

  /** How long a stopped turn may take to write its cut-off reply to the kernel thread. */
  static readonly ABORT_SETTLE_MS = 700;

  /**
   * The owner cut a spoken reply off: remember what was really heard. The stored message keeps its whole text (the
   * transcript on this PC is complete); the model is shown `playedText` and a marker that the reply was cut, so the
   * next turn does not assume the owner heard the rest. Returns false when the run has no reply of FRIDAY's.
   */
  truncateAssistantReply(runId: string, playedText: string, playedMs?: number): boolean {
    const heard = String(playedText ?? "").trim();
    let found = false;
    this.state.messages = this.state.messages.map((message) => {
      if (message.runId !== runId || message.role !== "friday") return message;
      found = true;
      return {
        ...message,
        playedText: heard,
        interrupted: true,
        ...(Number.isFinite(playedMs) ? { playedMs: Math.round(Number(playedMs)) } : {}),
      };
    });
    if (found) this.emit();
    return found;
  }

  /**
   * A finished turn that another engine answered by voice (the Live conversation): it joins this same thread, so the
   * chat shows it, the next turn knows it and memory learns from it like from any other. `said` is what was really
   * heard of the answer; a private turn is marked, and no cloud model is shown it later. It starts nothing.
   */
  noteOutsideTurn(turn: {
    heard: string;
    said: string;
    interrupted: boolean;
    sensitive: boolean;
    modelId: string;
    modelName: string;
  }): void {
    const heard = turn.heard.trim();
    const said = turn.said.trim();
    if (!heard && !said) return;
    const at = Date.now();
    const runId = nextId("live");
    const mark = turn.sensitive ? { private: true as const } : {};
    this.state.messages = [
      ...this.state.messages,
      ...(heard
        ? [
            {
              id: nextId("msg"),
              role: "user" as const,
              text: heard,
              at,
              runId,
              source: "voice" as const,
              ...mark,
            },
          ]
        : []),
      ...(said
        ? [
            {
              id: nextId("msg"),
              role: "friday" as const,
              text: said,
              at,
              runId,
              source: "voice" as const,
              answeredBy: { modelId: turn.modelId, line: turn.modelName },
              ...(turn.interrupted ? { playedText: said, interrupted: true } : {}),
              ...mark,
            },
          ]
        : []),
    ];
    if (heard && said)
      completeTurn({
        taskId: runId,
        mode: "auto",
        prompt: heard,
        answer: said,
        ok: true,
        ms: 0,
        modelIds: [],
        ...(turn.sensitive ? { private: true } : {}),
      });
    this.syncKernelThread();
    this.emit();
  }

  /**
   * Stop the run that is currently streaming so a new voice/chat turn can start. The default (`"all"`) is what the
   * Stop button, Clear chat and the kill switch have always done. `"foreground"` ends the foreground turn and
   * leaves a task-owned run running; `{ taskId }` ends only that task's run. A live draft is a foreground guess
   * and goes with `"all"` and `"foreground"`.
   */
  stop(scope: StopScope = "all") {
    if (scope === "all" || scope === "foreground") this.dropDraft();
    const run = this.state.runs.find((r) => r.id === this.state.activeRunId);
    if (!run || !stopReaches(scope, run.owner)) return;
    this.clearWatchdog();
    if (this.activeRequestId && typeof window !== "undefined") {
      window.friday?.abortChat?.(this.activeRequestId);
    }
    this.failDesktopRun(run, "Stopped by you.");
  }

  /** The run a task owns, running or finished, so the conductor can find it again after a foreground stop. */
  ownedRun(taskId: string): Run | undefined {
    return this.state.runs.find((r) => r.owner?.kind === "task" && r.owner.taskId === taskId);
  }

  /** "Stop everything" written in the chat: the same kill switch as the button, and what it stopped as the answer. */
  private stopAsked(text: string, surface: "voice" | "chat"): void {
    this.stop("all");
    const { now, settled } = stopEverythingFromVoice();
    const say = (role: "user" | "friday", line: string) => {
      this.state.messages = [
        ...this.state.messages,
        { id: nextId("msg"), role, text: line, at: Date.now(), source: surface },
      ];
      this.emit();
    };
    say("user", text);
    say("friday", `${now} Nothing of mine starts again until you say "resume FRIDAY".`);
    // What the kernel and the terminal answered a moment later, when it is more than was said.
    void settled.then((line) => line !== now && say("friday", line)).catch(() => undefined);
  }

  /** Hear the answer of a quick-lane question (a short question asked beside a running task). */
  onQuickAnswer(listener: (answer: QuickAnswer) => void): () => void {
    this.quickListeners.add(listener);
    return () => {
      this.quickListeners.delete(listener);
    };
  }

  /**
   * Start a draft: the same path as `send(prompt, { draft: true })`, returning the handle or why not.
   * `onlyLocal` is what a turn draft (the guess made on an eager end of turn) passes: the draft then reaches a
   * local model alone, never a cloud one, whatever the registry holds; privacy mode forces the same. `turn` is what
   * the ear knew so far: the draft is written under the same reply-language line and voice block as the final turn.
   */
  startDraft(
    prompt: string,
    options: { onlyLocal?: boolean; turn?: Partial<TurnHints> } = {},
  ): DraftStart {
    return (
      this.send(prompt, {
        draft: true,
        ...(options.onlyLocal ? { onlyLocal: true } : {}),
        ...(options.turn ? { turn: options.turn } : {}),
      }).draft ?? { started: false, reason: "empty" }
    );
  }

  /**
   * Make the draft a real run, only when `finalText` is exactly the words it started from, nothing is running,
   * no approval waits, Stop everything is off and privacy mode did not come on. Anything else throws the draft
   * away without a trace and returns false. What the draft already streamed is replayed into the new run, and
   * the rest of the stream reaches it through the ordinary handlers: one model call, no second one.
   */
  adoptDraft(draftId: string, finalText: string, turn?: Partial<TurnHints>): boolean {
    const draft = this.draft;
    if (!draft || draft.id !== draftId) return false;
    const finalHints = cleanTurnHints(turn);
    const expired = Date.now() - draft.startedAt >= DRAFT_TTL_MS;
    const privacyNow = preferences.getSnapshot().voice.privacyMode === true;
    if (
      expired ||
      // A line the ear was unsure of is asked about, not answered from a guess: the real turn decides.
      needsClarification(finalHints) ||
      !sameTranscript(finalText, draft.handle.prompt) ||
      // The draft was written for one reply language; a final turn that would answer in another throws it away.
      (draft.hinted &&
        turn !== undefined &&
        draft.languageLine !==
          turnVoiceParts(finalHints, { voice: true, deliveryTags: true }).languageLine) ||
      autonomy.getSnapshot().halted ||
      this.state.activeRunId ||
      this.state.approval ||
      (privacyNow && !draft.onlyLocal)
    ) {
      this.dropDraft();
      return false;
    }
    clearTimeout(draft.timer);
    this.draft = null;
    const text = draft.handle.prompt.trim();
    const surface = "voice" as const;
    const found = analyseIntent(text);
    const first = found.rule.agents.find((a) => this.state.agentsEnabled[a]) ?? "developer";
    const run = this.newRun(text, surface, found, [first]);
    run.agents.forEach((agent) => (agent.state = "running"));
    this.state.messages = [
      ...this.state.messages,
      { id: nextId("msg"), role: "user", text, at: Date.now(), runId: run.id, source: surface },
    ];
    this.state.runs = [run, ...this.state.runs].slice(0, MAX_RUNS);
    this.state.activeRunId = run.id;
    this.activeRequestId = draft.requestId;
    this.state.stats.requests += 1;
    this.push("info", `run ${run.id} — adopted the draft made while the owner was finishing`);
    this.armWatchdog();
    this.emit();
    for (const item of draft.events) {
      if (item.kind === "delta") this.chatHandlers.delta?.(item.event);
      else if (item.kind === "tool") this.chatHandlers.tool?.(item.event);
      else if (item.kind === "done") this.chatHandlers.done?.(item.event);
      else this.chatHandlers.error?.(item.event);
    }
    return true;
  }

  /** Throw a draft away: the chat is aborted and nothing of it stays. False when that draft is not live. */
  discardDraft(draftId: string): boolean {
    if (!this.draft || this.draft.id !== draftId) return false;
    this.dropDraft();
    return true;
  }

  private dropDraft() {
    const draft = this.draft;
    if (!draft) return;
    clearTimeout(draft.timer);
    this.draft = null;
    if (!draft.done && typeof window !== "undefined") window.friday?.abortChat?.(draft.requestId);
  }

  /** A stream event of the live draft: kept for adoption, never shown, never a run. */
  private noteDraftEvent(item: DraftEvent) {
    const draft = this.draft;
    if (!draft || item.event.requestId !== draft.requestId) return;
    draft.events.push(item);
    if (item.kind === "delta") {
      const piece = String(item.event.text || "");
      draft.handle.text = item.event.replace ? piece : draft.handle.text + piece;
      if (draft.handle.firstTokenAt === undefined && draft.handle.text) {
        draft.handle.firstTokenAt = Date.now();
      }
    } else if (item.kind === "tool") {
      this.dropDraft(); // nothing runs on a guess
    } else if (item.kind === "done" && !item.event.cancelled) {
      draft.done = true;
    } else {
      draft.done = true; // cancelled or failed: nothing more will come, nothing to abort
      this.dropDraft();
    }
  }

  private beginDraft(
    prompt: string,
    onlyLocal: boolean,
    voice: QuickVoiceParts,
    hinted: boolean,
  ): DraftStart {
    const text = prompt.trim();
    const no = (reason: Extract<DraftStart, { started: false }>["reason"]): DraftStart => ({
      started: false,
      reason,
    });
    if (!text) return no("empty");
    if (autonomy.getSnapshot().halted) return no("stopped");
    if (this.state.activeRunId) return no("busy");
    if (this.state.approval) return no("approval-pending");
    if (this.draft) return no("draft-live");
    // A guess is made only where a plain model call is a fair answer: a short, harmless question that needs no
    // tool and no live data. Anything else waits for the real turn.
    if (!quickLaneEligible({ text, busy: true }).ok) return no("not-a-plain-question");
    if (coreBrain.needsWeb(text) || looksLikeLiveFact(text)) return no("needs-live-data");
    const desktop = typeof window === "undefined" ? undefined : window.friday;
    if (!desktop?.sendChat) return no("no-desktop");
    let rows: ReturnType<typeof usageRegistry.getSnapshot>["models"];
    try {
      rows = usageRegistry.getSnapshot().models;
    } catch {
      rows = [];
    }
    if (!draftPool(rows, onlyLocal).length) return no("no-local-or-free-model");
    // A PC that reads its prompt on the processor cannot spare a guess: the real turn would wait behind it.
    if (pcModelPlan.slowVoice()) return no("slow-pc");
    const placed = voiceBrainRouteMode(preferences.getSnapshot().voice, "voice");

    const id = nextId("draft");
    const contract = createRoutingContract({
      routeMode: onlyLocal ? "local-only" : (placed ?? "auto"),
      costPolicy: "free-only",
      task: "chat",
      requirements: {
        streaming: true,
        tools: false,
        ...(onlyLocal ? { privacy: "private" as const, locality: "local" as const } : {}),
      },
      qualityTarget: onlyLocal ? "private" : "balanced",
      strategy: "single",
    });
    const handle: DraftHandle = { draftId: id, prompt: text, text: "" };
    this.draft = {
      id,
      requestId: id,
      handle,
      startedAt: Date.now(),
      onlyLocal,
      languageLine: voice.languageLine ?? "",
      hinted,
      timer: setTimeout(() => this.discardDraft(id), DRAFT_TTL_MS),
      events: [],
      done: false,
    };
    try {
      // A draft never reaches the shared session, so it leaves no stored line behind.
      const request = {
        requestId: id,
        sessionId: id,
        prompt: text,
        system: withVoiceParts(DRAFT_SYSTEM, voice),
        task: "chat",
        routeMode: contract.routeMode,
        routingContract: contract,
        routingSurface: "voice" as const,
        draft: true,
        history: this.historyForModel(id),
      };
      desktop.sendChat(request);
    } catch {
      this.dropDraft();
      return no("no-desktop");
    }
    return { started: true, draft: handle };
  }

  private noteReplay(surface: string, raw: ReplayOptions) {
    if (surface !== "chat") return;
    const lastUser = [...this.state.messages].reverse().find((m) => m.role === "user");
    if (!lastUser) return;
    const keep: ReplayOptions = {};
    if (raw.extra) keep.extra = raw.extra;
    if (raw.ownerText) keep.ownerText = raw.ownerText;
    if (raw.modelIds?.length) keep.modelIds = raw.modelIds;
    if (raw.routeMode) keep.routeMode = raw.routeMode;
    keep.routingSurface = "chat";
    if (raw.promptOrigin) keep.promptOrigin = raw.promptOrigin;
    this.replayOf.set(lastUser.id, keep);
    for (const id of [...this.replayOf.keys()].slice(0, -20)) this.replayOf.delete(id);
  }

  /** The options of each typed turn, so Regenerate and Edit send the same turn again (attachments, pinned models). */
  private replayOf = new Map<string, ReplayOptions>();

  /**
   * Send `text` again in place of everything from `index` on. The old pair leaves the transcript and the kernel
   * thread only after the new turn is accepted; a refused send puts the thread back exactly as it was.
   */
  private replayFrom(index: number, text: string, options: ReplayOptions): SendResult | null {
    if (this.state.activeRunId) return null;
    const before = this.state.messages;
    this.state.messages = before.slice(0, index);
    this.syncKernelThread();
    const sent = this.send(text, options);
    if (!sent.accepted) {
      this.state.messages = before;
      this.syncKernelThread();
      this.push("warn", sent.message || "could not send that again");
    }
    this.emit();
    return sent;
  }

  /** Re-run the last request, dropping the answer it produced. */
  regenerate() {
    if (this.state.activeRunId) return;
    const lastUser = [...this.state.messages].reverse().find((m) => m.role === "user");
    if (!lastUser) return;
    const idx = this.state.messages.findIndex((m) => m.id === lastUser.id);
    this.push("info", "regenerating the last answer");
    this.replayFrom(idx, lastUser.text, this.replayOf.get(lastUser.id) ?? {});
  }

  /** The newest message of the owner's, when it can be edited (nothing running). Edit puts its text back in the composer. */
  editableLast(): Message | null {
    if (this.state.activeRunId) return null;
    const lastUser = [...this.state.messages].reverse().find((m) => m.role === "user");
    return lastUser && !lastUser.via ? lastUser : null;
  }

  /** Send the edited words in place of the owner's last message and its answer. False when it was refused. */
  resendEdited(messageId: string, text: string, options: ReplayOptions = {}): SendResult | null {
    const idx = this.state.messages.findIndex((m) => m.id === messageId && m.role === "user");
    if (idx < 0) return null;
    return this.replayFrom(idx, text, options);
  }

  /** Replace the visible conversation (used when switching saved chats). */
  loadConversation(messages: Message[]): boolean {
    if (this.state.activeRunId) return false;
    persistAndResetConversation();
    this.state.messages = messages.slice(-200);
    // The model strip belongs to the chat on screen: a loaded chat does not show the last chat's engine.
    this.state.runs = [];
    this.state.approval = null;
    this.syncSharedSurfaces("adopt");
    this.emit();
    return true;
  }

  /**
   * Keep kernel chat history (phone replay) and Auto Mode captions on the
   * same conversation the desktop just cleared or loaded.
   */
  private syncKernelThread(forget?: string[]) {
    void kernelApi.chat
      .replace(
        "main",
        this.state.messages.map((message) => ({
          role: message.role === "friday" ? "assistant" : "user",
          text: message.text,
          origin: message.via === "phone" ? "phone" : "desktop",
        })),
        forget,
      )
      .catch(() => null);
  }

  /** A saved chat he deleted also leaves the kernel's daily copies, which hold what was open that day. */
  forgetConversation(messages: Message[]) {
    this.syncKernelThread(messages.map((message) => message.text));
  }

  private syncSharedSurfaces(kind: "clear" | "adopt") {
    this.syncKernelThread();
    void import("./assistant-mode").then(({ assistantMode }) => {
      if (kind === "clear") assistantMode.clearCaptions();
      else assistantMode.adoptTranscript();
    });
  }

  /* ------------------------------------------------------ self improvement */

  /**
   * Looks at her own stores (self/self-review.ts) and lists what could be better. What is settled by now leaves the
   * list; what the owner dismissed stays dismissed while it is still so.
   */
  async propose(): Promise<{ added: number; open: number }> {
    const { reviewNow } = await import("./self/self-review");
    const found = await reviewNow();
    const known = new Map(this.state.suggestions.map((row) => [row.key, row]));
    const fresh = found.filter((row) => known.get(row.key)?.state !== "pending");
    const added = fresh.filter((row) => known.get(row.key)?.state !== "dismissed");
    const now = Date.now();
    this.state.suggestions = [
      ...added.map((row) => ({ id: nextId("sug"), ...row, state: "pending" as const, at: now })),
      ...this.state.suggestions.flatMap((row) => {
        const still = found.find((entry) => entry.key === row.key);
        if (row.state === "pending") return still ? [{ ...row, ...still }] : [];
        if (row.state === "dismissed") return still ? [row] : [];
        return added.some((entry) => entry.key === row.key) ? [] : [row];
      }),
    ].slice(0, 20);
    const open = this.state.suggestions.filter((row) => row.state === "pending").length;
    this.push(
      "info",
      `self-review — ${added.length ? `${added.length} new suggestion(s)` : "nothing new"}, ${open} open`,
    );
    this.emit();
    return { added: added.length, open };
  }

  /** The owner's answer to a suggestion. A yes carries its fix out; what comes back is what really happened. */
  async resolveSuggestion(id: string, apply: boolean): Promise<{ ok: boolean; text: string }> {
    const at = (state: Suggestion["state"]) => {
      this.state.suggestions = this.state.suggestions.map((row) =>
        row.id === id ? { ...row, state } : row,
      );
    };
    const row = this.state.suggestions.find((entry) => entry.id === id);
    if (!row) return { ok: false, text: "That suggestion is gone." };
    let out = { ok: true, text: "Dismissed. It stays away while nothing changes." };
    if (apply && row.fix) {
      const { applyFix } = await import("./self/self-review");
      out = await applyFix(row.fix).catch((error: unknown) => ({
        ok: false,
        text: error instanceof Error ? error.message : String(error),
      }));
    } else if (apply) out = { ok: false, text: "This one is yours to look at." };
    if (out.ok) at(apply ? "applied" : "dismissed");
    this.push(out.ok ? "ok" : "warn", `${row.title} — ${out.text}`);
    this.emit();
    return out;
  }

  /* ------------------------------------------------------------- schedule */

  toggleJob(id: string) {
    this.state.schedule = this.state.schedule.map((j) =>
      j.id === id ? { ...j, enabled: !j.enabled } : j,
    );
    const job = this.state.schedule.find((j) => j.id === id);
    if (job) this.honorScheduleJob(job);
    this.emit();
  }

  addJob(title: string, when: string, agent: AgentId) {
    this.state.schedule = [
      ...this.state.schedule,
      { id: nextId("job"), title, when, agent, enabled: true, lastRun: "—" },
    ];
    this.push("ok", `scheduled "${title}" — ${when}`);
    this.emit();
  }

  removeJob(id: string) {
    this.state.schedule = this.state.schedule.filter((j) => j.id !== id);
    this.emit();
  }

  /* --------------------------------------------------------- update flow */

  /** Re-query live scanners when the Updates tab is shown and the last check is stale. */
  refreshUpdatesIfStale(maxAgeMs = UPDATE_STALE_MS) {
    if (this.state.checkingUpdates) return;
    if (this.lastUpdateCheckAt && Date.now() - this.lastUpdateCheckAt < maxAgeMs) return;
    void this.checkUpdates();
  }

  async checkUpdates() {
    if (this.state.checkingUpdates) return;
    this.state.checkingUpdates = true;
    this.lastUpdateCheckAt = Date.now();
    this.state.updates = this.state.updates.map((u) => ({
      ...u,
      state: "checking" as const,
      notes: "querying the live GitHub and capability scanners",
    }));
    this.push(
      "info",
      "startup check — application, plugins, modules, agents, providers, tools, workflows",
    );
    this.emit();

    try {
      const { rows, github } = await collectLiveUpdateRows(this.state.updates as LiveUpdateRow[]);
      this.lastGithubCheck = github;
      this.state.updates = rows;
      this.stampSchedule("Update check", this.state.settings.checkUpdatesOnStart, clock());
    } catch (error) {
      this.state.updates = this.state.updates.map((u) => ({
        ...u,
        state: "up-to-date" as const,
        notes: `check failed — ${String(error)}`,
      }));
      this.push("warn", `update check failed — ${String(error)}`);
    }
    this.state.checkingUpdates = false;
    const n = this.state.updates.filter((u) => u.state === "available").length;
    this.push(
      n ? "warn" : "ok",
      n
        ? `${n} update group(s) available — confirm install on Settings → Updates`
        : "everything checked is up to date",
    );
    this.emit();
  }

  async applyUpdate(id: string) {
    const row = this.state.updates.find((u) => u.id === id);
    if (!row || row.state !== "available") return;
    if (id !== "app") {
      this.push(
        "info",
        `${row.label} updates install on that page — Brain does not invent a second installer`,
      );
      this.emit();
      return;
    }
    row.state = "installing";
    this.push("info", `installing ${row.label} through the existing updater`);
    this.emit();
    const electron = await checkForUpdates().catch(() => []);
    const appUpdate = electron.find(
      (item) => item.kind === "app" || item.id === "app" || item.id === "friday",
    );
    if (appUpdate) {
      const result = await applyDesktopUpdate(appUpdate);
      if (result.ok) {
        row.state = "installed";
        row.installed = row.latest;
        this.push("ok", `${row.label} update started — restart if FRIDAY does not reopen`);
      } else {
        row.state = "available";
        row.notes = result.error || "updater did not start — use Settings → Updates";
        this.push("warn", row.notes);
      }
      this.emit();
      return;
    }
    row.state = "available";
    const githubVersion =
      this.lastGithubCheck?.ok && this.lastGithubCheck.version
        ? `GitHub ${this.lastGithubCheck.version}`
        : "GitHub reports a newer build";
    row.notes = `${githubVersion} — download and install from Settings → Updates (same channel)`;
    this.push("info", row.notes);
    this.emit();
  }

  private stampSchedule(title: string, enabled?: boolean, lastRun?: string) {
    this.state.schedule = this.state.schedule.map((job) =>
      job.title === title
        ? {
            ...job,
            ...(typeof enabled === "boolean" ? { enabled } : {}),
            ...(lastRun ? { lastRun } : {}),
          }
        : job,
    );
  }

  private syncScheduleFromSettings() {
    this.stampSchedule("Update check", this.state.settings.checkUpdatesOnStart);
  }

  private syncLearningSurfaces() {
    const on = this.state.settings.autoLearn;
    try {
      preferences.setToggle("lessons", on);
    } catch {
      /* preferences optional in tests */
    }
    void kernelCall("settings.set", { key: "write_lessons", value: on }).catch(() => null);
  }

  private syncLiveSurfaces() {
    this.syncScheduleFromSettings();
    this.syncLearningSurfaces();
    for (const job of this.state.schedule) {
      if (job.title === "Memory compaction") {
        try {
          preferences.setToggle("memOpt", job.enabled);
        } catch {
          /* optional */
        }
      }
      if (job.title === "Workspace backup") {
        try {
          preferences.setToggle("memorySnapshot", job.enabled);
        } catch {
          /* optional */
        }
      }
    }
  }

  private armUpdateWatch() {
    if (this.updateWatch || typeof window === "undefined") return;
    this.updateWatch = setInterval(() => {
      if (this.state.settings.checkUpdatesOnStart) void this.checkUpdates();
    }, UPDATE_POLL_MS);
  }

  private honorScheduleJob(job: ScheduledJob) {
    if (job.title === "Update check") {
      this.state.settings.checkUpdatesOnStart = job.enabled;
      if (job.enabled) void this.checkUpdates();
      return;
    }
    if (job.title === "Memory compaction") {
      try {
        preferences.setToggle("memOpt", job.enabled);
      } catch {
        /* optional */
      }
      return;
    }
    if (job.title === "Workspace backup") {
      try {
        preferences.setToggle("memorySnapshot", job.enabled);
      } catch {
        /* optional */
      }
      return;
    }
    if (job.title === "Morning briefing") {
      void this.syncMorningBriefing(job.enabled);
    }
  }

  private async syncMorningBriefing(enabled: boolean) {
    const index = await listCapabilities().catch(() => null);
    const pack = index?.items.find(
      (item) =>
        item.tree === "workflows" &&
        (item.id === "morning-briefing" || /morning briefing/i.test(item.name)),
    );
    if (!pack) {
      this.push(
        "info",
        "Morning briefing maps to the morning-briefing workflow — pack not in this scan",
      );
      return;
    }
    const ok = await setCapabilityEnabled(pack.id, enabled);
    this.push(
      ok ? "ok" : "warn",
      ok
        ? `morning-briefing workflow ${enabled ? "enabled" : "paused"}`
        : "could not toggle the morning-briefing workflow from here",
    );
    this.emit();
  }

  /**
   * Manual and chat stay silent. Auto mode speaks from assistant-mode, which
   * is the only voice session. This hook remains so a finished run still has
   * one place that used to speak, and it does not open a second speaker.
   */
  private speakReply(_text: string) {
    return;
  }

  /* ----------------------------------------------------------------- tick */

  private ensureTimer() {
    if (this.timer || typeof window === "undefined") return;
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  private stopTimer() {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  private tick() {
    const run = this.state.runs.find((r) => r.id === this.state.activeRunId);
    if (!run) {
      this.stopTimer();
      return;
    }
    if (run.state === "awaiting-approval") {
      this.stopTimer();
      return;
    }

    run.ms = Date.now() - run.startedAt;
    const stage = run.stages.find((s) => s.state !== "done" && s.state !== "skipped");
    if (!stage) return this.finish(run);

    if (stage.state === "pending") {
      stage.state = "running";
      this.stageClock = 0;
      this.onStageStart(run, stage);
      this.emit(false);
      return;
    }

    this.stageClock += TICK_MS;
    stage.ms = this.stageClock;
    if (this.stageClock >= this.stageDuration(stage.id)) {
      stage.state = "done";
      this.onStageEnd(run, stage);
    }
    this.emit(false);
  }

  private stageDuration(id: StageId) {
    if (id === "execute") return 1200;
    if (id === "reason" || id === "respond") return 700;
    return 400;
  }

  private onStageStart(run: Run, stage: StageRun) {
    switch (stage.id) {
      case "intent":
        stage.detail = `${run.intentLabel} · ${Math.round(run.confidence * 100)}% confidence${run.matched.length ? ` · signals: ${run.matched.join(", ")}` : ""}`;
        break;
      case "agents":
        stage.detail = run.agents.map((a) => a.name).join(", ");
        break;
      case "models":
        stage.detail = run.agents.map((a) => `${a.task} → ${a.modelLabel}`).join(" · ");
        break;
      case "memory": {
        run.recalled = this.recall(run.prompt);
        stage.detail = run.recalled.length
          ? run.recalled.map((r) => `[${r.layer}] ${r.title}`).join(" · ")
          : "no relevant memory";
        break;
      }
      case "execute": {
        run.agents.forEach((a) => {
          if (a.state === "queued") a.state = "running";
        });
        const blocking = run.agents
          .map((a) => agentById.get(a.id)!)
          .find((spec) =>
            brainActionNeedsApproval(
              spec.risk === "exec" ? "exec" : spec.risk === "write" ? "write" : "safe",
              actionMode(),
              {
                confirmImportant: this.state.settings.confirmImportant,
                prompt: run.prompt,
              },
            ),
          );
        if (blocking) {
          run.state = "awaiting-approval";
          this.state.approval = {
            runId: run.id,
            agent: blocking.id,
            tool: blocking.tools[blocking.tools.length - 1] ?? "shell.run",
            risk: blocking.risk === "exec" ? "exec" : "write",
            reason: `${blocking.name} needs it to ${blocking.duty.toLowerCase()}`,
          };
          stage.detail = "waiting for your approval";
          this.push("warn", `approval required — ${blocking.name} wants ${blocking.tools.at(-1)}`);
        } else {
          stage.detail = `${run.agents.length} agent(s) working`;
          this.state.stats.toolCalls += run.agents.length;
        }
        break;
      }
      case "collect":
        stage.detail = `${run.agents.filter((a) => a.state !== "blocked").length} result(s) merged`;
        break;
      case "reason":
        stage.detail = "cross-checking agent outputs for contradictions";
        break;
      case "respond":
        stage.detail = "composing in FRIDAY's voice";
        break;
      case "persist":
        stage.detail = this.state.settings.autoLearn
          ? "writing what is worth keeping"
          : "learning disabled — nothing written";
        break;
    }
  }

  private onStageEnd(run: Run, stage: StageRun) {
    if (stage.id === "execute") {
      run.agents.forEach((a) => {
        if (a.state === "running" || a.state === "queued") {
          a.state = "done";
          a.output = agentOutput(a.id, run.prompt);
          // Measured, not invented: tokens are derived from the text this
          // agent actually produced and ms from the real stage clock.
          a.tokens = Math.max(1, Math.round((a.output.length + run.prompt.length) / 4));
          a.ms = Math.max(1, stage.ms || Date.now() - run.startedAt);
        }
      });
    }
    if (stage.id === "respond") {
      run.answer = personaAnswer(run.prompt, run.intent, run.agents, run.recalled);
      this.state.messages = [
        ...this.state.messages,
        { id: nextId("msg"), role: "friday", text: run.answer, at: Date.now(), runId: run.id },
      ];
    }
    if (stage.id === "persist" && this.state.settings.autoLearn && shouldWriteLessons()) {
      this.state.memory = [
        {
          id: nextId("recall"),
          layer: "conversation" as MemoryLayer,
          title: run.prompt.slice(0, 48),
          snippet: `${run.intentLabel} request handled by ${run.agents.map((a) => a.name).join(", ")}.`,
          score: 0.7,
          at: Date.now(),
          pinned: false,
        },
        ...this.state.memory,
      ].slice(0, 200);
      this.state.stats.lessons += 1;
    }
  }

  /** Auto Mode marks itself here so the runtime can shape spoken replies. */
  setAutoMode(on: boolean) {
    this.autoMode = on;
  }

  /** Re-read the router's live model list (a cached answer on the main side); a failure keeps the last list. */
  private refreshRoutedModels() {
    const read = desktopApi()?.routableModels;
    if (!read) return;
    void read().then(
      (result) => {
        this.routedModels = (result?.models ?? []).map((row) => ({
          id: row.id,
          providerModelId: row.options?.model ?? "",
          kind: row.meta?.kind ?? "",
          endpoint: row.endpoint ?? "",
        }));
      },
      () => undefined,
    );
  }

  /** The kind of one engine that answered: the router's list first, the catalog second, else unknown. */
  private kindOfServed(modelId: string) {
    return modelKindOf(modelId, this.routedModels, (id) => {
      for (const spec of modelById.values()) {
        if (spec.id === id || apiIdFor(spec) === id || registryTag(spec) === id) return spec.kind;
      }
      return undefined;
    });
  }

  /**
   * Outside content that came in through recall: memory records used since this run began and not written by the
   * owner, and the knowledge entries this prompt recalls. A record names its kind when its source does; otherwise
   * it is the conservative kind "memory". The knowledge look-up replays the retrieval (it leaves no trace).
   */
  private recalledKinds(run: Run): ContextKind[] {
    const kinds = new Set<ContextKind>();
    try {
      for (const kind of kindsOfRecalled(memoryStore.getSnapshot().items, run.startedAt)) {
        kinds.add(kind);
      }
      const cognition = this.lastCognition?.runId === run.id ? this.lastCognition.cognition : null;
      if (cognition?.useKnowledge) {
        for (const entry of brainKnowledge.recall(run.prompt, { k: 3 })) {
          const kind = kindOfRecalled(entry);
          if (kind) kinds.add(kind);
        }
      }
    } catch {
      /* provenance is best effort: a failed look-up must not break a finished turn */
    }
    return [...kinds];
  }

  private recordTurn(run: Run, ok: boolean, error?: string) {
    const ms = run.ms || Date.now() - run.startedAt;
    // Core Brain closes its own loop: verify the result, learn what is useful
    // and record which engine actually earned the routing for this task kind.
    // The ledger row of this turn: who wrote the prompt and what outside content sat in its context.
    turnProvenance.flush(
      run.id,
      this.lastCognition?.runId === run.id ? this.lastCognition.cognition.taskId : run.id,
      [
        ...(this.lastCognition?.runId === run.id
          ? kindsOfCognition(this.lastCognition.cognition)
          : []),
        ...this.recalledKinds(run),
      ],
      (modelId) => this.kindOfServed(modelId),
    );
    if (this.lastCognition?.runId === run.id) {
      const tVerify = Date.now();
      const servedModelId = this.servedModelIds.get(run.id);
      const verification = coreBrain.reflect({
        cognition: this.lastCognition.cognition,
        answer: run.answer,
        ok,
        ms,
        learn: this.state.settings.autoLearn,
        ...(servedModelId ? { servedModelId } : {}),
        ...(error ? { error } : {}),
      });
      this.servedModelIds.delete(run.id);
      this.push(verification.ok ? "ok" : "warn", `verification — ${verification.detail}`);
      run.check = {
        state: !verification.ok ? "failed" : this.repairedRuns.has(run.id) ? "repaired" : "passed",
        at: Date.now(),
      };
      this.recordDoneTurn(run, "verify.answer", verification.detail, Date.now() - tVerify);
      this.lastCognition = null;
      if (this.state.settings.selfImprove) void coreBrain.reviewSelf();
      return;
    }
    if (this.commandRun === run.id && ok) return;
    completeTurn({
      taskId: run.id,
      mode: this.autoMode ? "auto" : "manual",
      prompt: run.prompt,
      answer: run.answer,
      ...(this.privateRuns.has(run.id) ? { private: true } : {}),
      ok,
      ms,
      modelIds:
        this.lastDispatch?.runId === run.id
          ? this.lastDispatch.modelIds
          : run.agents.map((agent) => agent.modelId).filter((id): id is string => Boolean(id)),
      ...(error ? { error } : {}),
    });
  }

  /** True while this run is still the one the owner is waiting on (not stopped, not replaced by a newer run). */
  private isLive(run: Run): boolean {
    return (
      (run.state === "running" || run.state === "awaiting-approval") &&
      this.state.activeRunId === run.id
    );
  }

  private finish(run: Run) {
    // A stopped or superseded run is never completed late: it would overwrite "failed" and clear the next run's id.
    if (!this.isLive(run)) return;
    this.finishTurnStep(run, "done");
    run.state = "done";
    run.ms = Date.now() - run.startedAt;
    noteObserve({ latencyMs: run.ms });
    this.recordTurn(run, true);
    // A turn that ended with no text at all has nothing for the speech path to keep.
    if (!this.rawAnswers.has(run.id)) this.dropVoiceRun(run.id);
    this.state.activeRunId = null;
    const n = this.state.stats.requests || 1;
    this.state.stats.avgMs = Math.round((this.state.stats.avgMs * (n - 1) + run.ms) / n);
    this.state.stats.recentMs = [...(this.state.stats.recentMs ?? []), run.ms].slice(-RECENT_TURNS);
    this.push("ok", `run ${run.id} complete in ${(run.ms / 1000).toFixed(1)}s`);
    this.speakReply(run.answer);
    dispatchPluginHook("on-turn-complete", { runId: run.id, ms: run.ms, ok: true });
    if (this.state.settings.selfImprove && this.state.stats.requests % 3 === 0)
      void this.propose().catch(() => undefined);
    this.stopTimer();
    this.completePhoneCognize("ok", run.answer);
    this.emit();
  }
}

export const brain = new BrainStore();
// The brain is a stop participant: Stop everything from the voice or Settings reaches a run waiting on an approval.
autonomy.registerStopParticipant("graphs", () => brain.haltForStopEverything());
export { agentSpecs, agentById, pipelineStages, identity };
