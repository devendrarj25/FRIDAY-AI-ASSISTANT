/**
 * FRIDAY · task graph runners + intake
 *
 * The graph engine only schedules; the real work stays where it already lives.
 *  - "goal" subtasks run through the kernel task planner (tools, approvals and
 *    permission gates included) exactly like any other FRIDAY action.
 *  - "self-improve" subtasks run one autonomous-core cycle, which is her
 *    existing self-diagnosis / dev-pipeline / skill-forge backlog.
 *
 * Intake decides — conservatively — when a chat message is really a long,
 * multi-step job that belongs in the background instead of the chat turn.
 */

import kernelApi, { type KernelInFlightStep, type KernelStepResult } from "../kernel-api";
import { watchOpenAgentRuns } from "./agent-scheduler";
import { autonomousCore } from "./autonomous-core";
import { autonomy } from "./autonomy";
import { parallelParts, taskGraph, withEarlier, type RunnerResult } from "./task-graph";
import { extractDeadline, looksLikeHorizonGoal, trackGoalDeadline } from "./horizon-goals";
import { desktopAsk, planDesktop, runComputerUse } from "./computer-use";
import { learnFromDesktopRun } from "./runbooks";
import { promptAuthorOf } from "./turn-provenance";
import {
  RECONCILE_REASON,
  sideEffectRetry,
  timelineFromEvidence,
  type ToolRisk,
} from "./run-receipt";
import { ledger } from "./task-ledger";
import {
  listVoiceTasks,
  startVoiceTask,
  subscribeVoiceTasks,
  voiceTaskActions,
} from "../voice-engine/voice-tasks";

let wired = false;

/** Kernel runs still going per graph node, so a resume waits on the same run instead of starting another. */
const inflightRuns = new Map<string, Promise<KernelTaskOutcome>>();
/** Runs whose step was paused or aborted before the answer came: the answer is recorded for the resume. */
const abandonedRuns = new WeakSet<Promise<KernelTaskOutcome>>();
/** What a run answered after its step was paused, until the resume adopts it. */
const lateOutcomes = new Map<string, KernelTaskOutcome>();
const FINISHED_KERNEL_STATES = new Set(["done", "failed", "cancelled", "denied"]);
/** Kernel states of a task that can never go on: its key must not be reused. */
const DEAD_KERNEL_STATES = new Set(["interrupted", "failed", "cancelled"]);
type UnsentRun = { startedIds: Set<string>; goal: string; nodeId: string };
/** Runs whose reply has not arrived yet, per graph node: what was started before and which goal was sent. */
const unsentRuns = new Map<string, UnsentRun>();
const LIVE_UNANNOUNCED = new Set(["planning", "running", "created", "queued"]);

/** How long a background step waits for the owner's yes before it parks as "waiting" (the queue moves on). */
let approvalWaitMs = 5 * 60_000;

/** How long, and how often, a step waits for a kernel task that is still running under its key. */
const RECHECKS = 5;
let recheckDelayMs = 2000;
type RecheckWait = (ms: number, signal: AbortSignal) => Promise<void>;

/** Resolves after `ms`, or at once when the signal aborts. No timer outlives the call. */
const abortableWait: RecheckWait = (ms, signal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
let recheckWait: RecheckWait = abortableWait;

/** Test and settings seam: the wait for the owner's answer and the pause between kernel re-checks. */
export function configureTaskRunners(options: {
  approvalWaitMs?: number;
  recheckDelayMs?: number;
  recheckWait?: RecheckWait;
}): void {
  if (typeof options.approvalWaitMs === "number" && options.approvalWaitMs > 0) {
    approvalWaitMs = options.approvalWaitMs;
  }
  if (typeof options.recheckDelayMs === "number" && options.recheckDelayMs >= 0) {
    recheckDelayMs = options.recheckDelayMs;
  }
  if (options.recheckWait) recheckWait = options.recheckWait;
}

export type OwnerAnswer = "yes" | "no" | "timeout" | "aborted";

/**
 * Ask the owner about one background step. The question goes to the Tasks approvals (the on-screen Approve and
 * Deny) and to the voice desk as a task waiting for approval (the spoken yes, with its own short, bound and
 * expiring rules). The first answer wins and closes the other prompt. No answer in time, or Stop everything,
 * is never a yes.
 */
export function askOwnerToApprove(
  question: string,
  signal: AbortSignal,
  waitMs = approvalWaitMs,
): Promise<OwnerAnswer> {
  if (signal.aborted || autonomy.getSnapshot().halted) return Promise.resolve("aborted");
  return new Promise<OwnerAnswer>((resolve) => {
    let settled = false;
    let ledgerId = "";
    let voiceId = "";
    let stopListening: () => void = () => undefined;
    const finish = (answer: OwnerAnswer) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      stopListening();
      const yes = answer === "yes";
      if (ledgerId && ledger.getSnapshot().approvals.some((row) => row.taskId === ledgerId)) {
        ledger.answerApproval(ledgerId, yes);
      }
      const voice = voiceId ? listVoiceTasks().find((task) => task.id === voiceId) : undefined;
      if (voice?.state === "WAITING_FOR_APPROVAL") voiceTaskActions.approve(voiceId, yes);
      resolve(answer);
    };
    const onAbort = () => finish("aborted");
    signal.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => finish("timeout"), waitMs);
    ledgerId = ledger.run(
      { kind: "approval", title: question, key: `approval:${question}:${Date.now()}` },
      async (context) => {
        const allowed = await context.approval(question);
        finish(allowed ? "yes" : "no");
        return allowed;
      },
    ).id;
    const voice = startVoiceTask(
      question,
      async () => {
        finish("yes");
        return "approved";
      },
      "needs-approval",
    );
    if (voice.ok) {
      voiceId = voice.task.id;
      stopListening = subscribeVoiceTasks(() => {
        const task = listVoiceTasks().find((item) => item.id === voiceId);
        if (task && (task.state === "CANCELLED" || task.state === "FAILED")) finish("no");
      });
    }
  });
}

/** What kernel task.run, task.approve and task.resume answer (kernel/main.py `_collect_task`). */
export type KernelTaskOutcome = {
  done?: boolean;
  state?: string;
  taskId?: string | null;
  /** The executed steps; each row may carry the kernel `risk` of its tool (safe, write, exec). */
  results?: KernelStepResult[];
  /** Titles of the plan steps that ran before the task stopped (only on a reply for a task with a checkpoint). */
  executedSteps?: string[];
  /** The tool step the task was inside when it stopped (running, interrupted or approved), with its kernel risk. */
  inFlight?: KernelInFlightStep | null;
  /** The plan was cut to the step limit: how many steps were left out. */
  truncatedSteps?: number;
  error?: string;
  pendingApproval?: { stepId?: string; tool?: string; risk?: string } | null;
  /** The kernel found a task already started under the same idempotency key and answered with it. */
  existing?: boolean;
} | null;

/**
 * The one place the kernel risk words (safe, write, exec) meet the TypeScript tool risk (read, write, exec): safe
 * is read, write and exec stay, anything else is unknown and never guessed.
 */
export function toolRiskFromKernel(word: unknown): ToolRisk | undefined {
  if (word === "safe") return "read";
  if (word === "write" || word === "exec") return word;
  return undefined;
}

const RISK_ORDER: Record<ToolRisk, number> = { read: 0, write: 1, exec: 2 };

/** The highest tool risk seen across the step results, the step in flight and the step waiting on the owner. */
function highestKernelRisk(outcome: KernelTaskOutcome): ToolRisk | undefined {
  const words: unknown[] = Array.isArray(outcome?.results)
    ? outcome.results.map((row) => (row as { risk?: unknown } | null)?.risk)
    : [];
  words.push(outcome?.pendingApproval?.risk, outcome?.inFlight?.risk);
  let best: ToolRisk | undefined;
  for (const word of words) {
    const risk = toolRiskFromKernel(word);
    if (risk && (!best || RISK_ORDER[risk] > RISK_ORDER[best])) best = risk;
  }
  return best;
}

/**
 * Whether a dead kernel task may be run again under a new key. The node title and each executed step title are judged
 * one by one, never joined (a word of one title must not land in the verb position of another). A step with a kernel
 * risk word is judged by that risk only; a step with none is judged by its own title, so a risk-less step titled like
 * a side effect still waits.
 */
function deadTaskVerdict(
  title: string,
  outcome: KernelTaskOutcome,
): { retry: boolean; reason: string } {
  const own = sideEffectRetry(title, false, highestKernelRisk(outcome));
  if (!own.retry) return own;
  const rows = Array.isArray(outcome?.results) ? outcome.results : [];
  const steps = Array.isArray(outcome?.executedSteps) ? outcome.executedSteps : [];
  for (const [index, step] of steps.entries()) {
    const row = rows[index] as { risk?: unknown } | null | undefined;
    if (toolRiskFromKernel(row?.risk)) continue;
    const verdict = sideEffectRetry(String(step), false);
    if (!verdict.retry) return verdict;
  }
  return { retry: true, reason: "" };
}

/**
 * The step a parked dead task asks the owner about: the step in flight, else the last executed step, else s1 (never
 * empty, an empty id would pass for a live kernel approval). The tool and risk come from the kernel; a wording-only
 * park, or a park caused by a risk-less title, is shown as a write.
 */
function reconcileApproval(outcome: KernelTaskOutcome): {
  stepId: string;
  tool: string;
  risk: ToolRisk;
  reconcile: true;
} {
  const rows = Array.isArray(outcome?.results) ? outcome.results : [];
  const inFlight = outcome?.inFlight;
  let top: { tool?: string } | undefined;
  let topRisk: ToolRisk | undefined;
  for (const row of rows) {
    const risk = toolRiskFromKernel(row?.risk);
    if (risk && risk !== "read" && (!topRisk || RISK_ORDER[risk] > RISK_ORDER[topRisk])) {
      top = row;
      topRisk = risk;
    }
  }
  const flying =
    inFlight && toolRiskFromKernel(inFlight.risk) !== "read" ? inFlight.tool : undefined;
  const highest = highestKernelRisk(outcome);
  return {
    stepId: String(inFlight?.stepId || rows[rows.length - 1]?.stepId || "s1"),
    tool: String(flying || top?.tool || "a step"),
    risk: highest && highest !== "read" ? highest : "write",
    reconcile: true,
  };
}

const STILL_RUNNING = new Set(["running", "planning", "paused", "created", "queued"]);

/**
 * The subtask result from what the kernel task really ended as. Only a terminal `done` is ok and checked. A task
 * stopped at an approval gate waits (and keeps its task id and step, so the yes reaches the same task); failed,
 * cancelled and anything unknown are not ok.
 */
export function mapKernelOutcome(
  title: string,
  outcome: KernelTaskOutcome,
): RunnerResult & {
  kernelTaskId?: string;
} {
  const taskId = outcome?.taskId ? String(outcome.taskId) : "";
  const withId = taskId ? { kernelTaskId: taskId } : {};
  const state = String(outcome?.state ?? (outcome?.done ? "done" : ""));
  const highest = highestKernelRisk(outcome);
  const withRisk = highest ? { toolRisk: highest } : {};
  if (state === "done" && outcome?.done !== false) {
    const steps = Array.isArray(outcome?.results) ? outcome.results.length : 0;
    return {
      ok: true,
      result: `kernel completed: ${title}${steps ? ` (${steps} step(s))` : ""}`,
      tools: ["kernel.task.run"],
      checked: true,
      postcondition: "kernel reported the task done",
      pendingApproval: null,
      ...withRisk,
      ...withId,
    };
  }
  if (outcome?.existing && STILL_RUNNING.has(state)) {
    // The kernel already runs this step under the same key: it is waited for, never started a second time.
    return {
      ok: false,
      waiting: true,
      result: "the kernel is still working on this step",
      tools: ["kernel.task.run"],
      checked: false,
      postcondition: "",
      pendingApproval: null,
      ...withRisk,
      ...withId,
    };
  }
  if (state === "waiting-approval") {
    const pending = outcome?.pendingApproval ?? {};
    const tool = String(pending.tool ?? "a step");
    return {
      ok: false,
      waiting: true,
      result: `waiting on your approval for ${tool}`,
      tools: ["kernel.task.run"],
      checked: false,
      postcondition: "",
      pendingApproval: {
        stepId: String(pending.stepId ?? ""),
        tool,
        // The one boundary: the kernel word safe is shown as read; a missing or unknown word keeps the safe default write.
        risk: toolRiskFromKernel(pending.risk) ?? "write",
      },
      ...withRisk,
      ...withId,
    };
  }
  const why = outcome ? `${state || "unknown"}${outcome.error ? `: ${outcome.error}` : ""}` : "";
  return {
    ok: false,
    result: outcome ? `kernel task ${why}` : "the kernel did not answer",
    tools: ["kernel.task.run"],
    checked: false,
    postcondition: "",
    pendingApproval: null,
    ...withRisk,
    ...withId,
  };
}

/** Resolves when the signal aborts, so a stopped subtask does not wait for a kernel answer that may never come. */
function untilAborted(signal: AbortSignal): Promise<"aborted"> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve("aborted");
    signal.addEventListener("abort", () => resolve("aborted"), { once: true });
  });
}

/**
 * One re-check of a kernel task that was answered as already running under its key. The task list says cheaply
 * whether it has left the running states; only then the same key is asked once for the real outcome (done, failed,
 * waiting on the owner with its step). Nothing here starts a second task: the key answers with the existing one.
 * Returns undefined while the task still runs or the list could not say.
 */
async function recheckKernelTask(
  key: string,
  goal: string,
  outcome: KernelTaskOutcome,
  signal: AbortSignal,
): Promise<KernelTaskOutcome | "aborted" | undefined> {
  const id = outcome?.taskId ? String(outcome.taskId) : "";
  if (id) {
    const listed = await Promise.race([
      kernelApi.tasks.list(50).catch(() => null),
      untilAborted(signal),
    ]);
    if (listed === "aborted" || signal.aborted) return "aborted";
    const rows = Array.isArray(listed?.tasks) ? listed.tasks : [];
    const row = rows.find((task) => String(task["taskId"] ?? task.id ?? "") === id);
    if (!row || STILL_RUNNING.has(String(row["state"] ?? ""))) return undefined;
  }
  const reply = await Promise.race([
    kernelApi.tasks.run(goal, undefined, { idempotencyKey: key }).catch(() => null),
    untilAborted(signal),
  ]);
  if (reply === "aborted" || signal.aborted) return "aborted";
  return (reply as KernelTaskOutcome) ?? undefined;
}

/**
 * A graph cancel while a kernel run has no id yet: the planning task is found in the open tasks. A row that carries an
 * idempotency key is this step's only when the key starts with the node id and attempt marker (nodeId:a), it is open
 * and was not seen before the snapshot; exactly one such row is cancelled, two rows or none cancel nothing. A row
 * without a key (an older kernel) is matched by the goal this step sent, again only when exactly one open unseen row
 * has it, so a task of another graph with the same goal is never touched.
 */
async function cancelUnannouncedRun(unsent: UnsentRun): Promise<void> {
  const answer = await kernelApi.tasks.pending().catch(() => null);
  const rows = Array.isArray(answer?.tasks) ? answer.tasks : [];
  const prefix = `${unsent.nodeId}:a`;
  const keyed: string[] = [];
  const unkeyed: string[] = [];
  for (const row of rows) {
    const id = String(row["taskId"] ?? row.id ?? "");
    if (!id || unsent.startedIds.has(id)) continue;
    if (!LIVE_UNANNOUNCED.has(String(row["state"] ?? ""))) continue;
    const key = row.idempotency_key;
    if (typeof key === "string" && key) {
      if (key.startsWith(prefix)) keyed.push(id);
    } else if (String(row["goal"] ?? "") === unsent.goal) {
      unkeyed.push(id);
    }
  }
  const found = keyed.length ? keyed : unkeyed;
  const [only] = found;
  if (found.length === 1 && only) await kernelApi.tasks.cancel(only).catch(() => undefined);
}

const HELD = "held: Stop everything is on";
const MAX_GATES = 8;

export function registerTaskRunners(): void {
  if (wired) return;
  wired = true;
  watchOpenAgentRuns();

  // A cancelled graph cancels the kernel task its waiting step belongs to, and one whose id has not arrived yet.
  taskGraph.onCancel((graph) => {
    for (const node of graph.nodes) {
      const taskId = node.checkpoint?.kernelTaskId;
      const finished = node.state === "completed" || node.state === "verified";
      if (taskId && (node.checkpoint?.pendingApproval || !finished)) {
        void kernelApi.tasks.cancel(taskId).catch(() => undefined);
      }
      const unsent = unsentRuns.get(node.id);
      if (unsent && !finished) void cancelUnannouncedRun(unsent);
    }
  });

  taskGraph.registerRunner("goal", async ({ graph, node, signal, log, earlier, checkpoint }) => {
    if (autonomy.getSnapshot().halted) return { ok: false, waiting: true, result: HELD };
    const desktop = typeof window !== "undefined" ? window.friday : undefined;
    if (!desktop) {
      return { ok: false, result: "the kernel is only available in the desktop app" };
    }
    const paused = { ok: false, result: "paused before the result was recorded" };
    const prior = node.checkpoint;
    // One key per attempt: a pause and resume keep it, a run after a failed or cancelled kernel task gets a new one.
    const runSeq = prior?.runSeq ?? 0;
    const keyAt = (at: number) => `${node.id}:a${at + 1}`;
    // The attempt this call is on: it moves up once when the kernel says the earlier task under the key is dead.
    let seq = runSeq;
    const sentSeq = () => (seq !== runSeq ? { runSeq: seq } : {});
    const goalText = withEarlier(node.instruction, earlier);
    const launch = (at: number): Promise<KernelTaskOutcome> => {
      const key = keyAt(at);
      const startedIds =
        typeof kernelApi.tasks.startedIds === "function" ? kernelApi.tasks.startedIds() : [];
      const unsent: UnsentRun = {
        startedIds: new Set(startedIds),
        goal: goalText,
        nodeId: node.id,
      };
      unsentRuns.set(node.id, unsent);
      const started = kernelApi.tasks.run(goalText, undefined, {
        idempotencyKey: key,
      }) as Promise<KernelTaskOutcome>;
      inflightRuns.set(key, started);
      const settled = () => {
        if (unsentRuns.get(node.id) === unsent) unsentRuns.delete(node.id);
      };
      // A run that answers after this step was paused is recorded on the node (adopted on resume) or, when the
      // graph was cancelled meanwhile, cancelled in the kernel once its task id is known.
      void started
        .then((answer) => {
          settled();
          if (inflightRuns.get(key) === started) inflightRuns.delete(key);
          const id = answer?.taskId ? String(answer.taskId) : "";
          if (!id) return;
          if (taskGraph.get(graph.id)?.state === "cancelled") {
            if (!FINISHED_KERNEL_STATES.has(String(answer?.state ?? ""))) {
              void kernelApi.tasks.cancel(id).catch(() => undefined);
            }
            return;
          }
          if (!abandonedRuns.has(started)) return;
          const mapped = mapKernelOutcome(node.title, answer);
          const rotated = at !== runSeq ? { runSeq: at } : {};
          if (mapped.waiting && mapped.pendingApproval) {
            checkpoint({ kernelTaskId: id, pendingApproval: mapped.pendingApproval, ...rotated });
          } else {
            lateOutcomes.set(key, answer);
            checkpoint({ kernelTaskId: id, ...rotated });
          }
        })
        .catch(() => {
          settled();
          if (inflightRuns.get(key) === started) inflightRuns.delete(key);
        });
      return started;
    };
    /** The answer of one launched run, or "aborted" (the run is then left for the resume to adopt). */
    const awaitRun = async (running: Promise<KernelTaskOutcome>) => {
      const first = await Promise.race([running, untilAborted(signal)]);
      if (first === "aborted" || signal.aborted) {
        abandonedRuns.add(running);
        return "aborted" as const;
      }
      return first as KernelTaskOutcome;
    };
    let outcome: KernelTaskOutcome;
    // A dead kernel task that may already have written was parked for the owner: ask now, on every dial, before
    // anything else. A yes starts one new run under the next key; the old task is dead and is never approved.
    const reconcile =
      prior?.pendingApproval?.reconcile === true ? prior.pendingApproval : undefined;
    if (reconcile) {
      log(`waiting on the owner: ${reconcile.tool} (${reconcile.risk})`, "warn");
      const answer = await askOwnerToApprove(
        `Allow ${reconcile.tool} (${reconcile.risk}) for "${node.title.slice(0, 80)}"?`,
        signal,
      );
      if (answer === "aborted" || signal.aborted) return { ...paused, pendingApproval: reconcile };
      if (answer === "timeout") {
        return {
          ok: false,
          waiting: true,
          result: RECONCILE_REASON,
          tools: ["kernel.task.run"],
          checked: false,
          postcondition: "",
          pendingApproval: reconcile,
          ...(prior?.kernelTaskId ? { kernelTaskId: prior.kernelTaskId } : {}),
        };
      }
      if (answer === "no") {
        log(`the owner declined ${reconcile.tool}`, "warn");
        taskGraph.cancel(graph.id);
        return {
          ok: false,
          result: `you declined ${reconcile.tool}`,
          checked: false,
          pendingApproval: null,
          ...(prior?.kernelTaskId ? { kernelTaskId: prior.kernelTaskId } : {}),
        };
      }
      seq = runSeq + 1;
      checkpoint({ pendingApproval: null, runSeq: seq });
    }
    const late = reconcile ? undefined : lateOutcomes.get(keyAt(runSeq));
    if (late) {
      // The kernel task finished while this step was paused: adopt its answer, never run it again.
      lateOutcomes.delete(keyAt(runSeq));
      outcome = late;
    } else if (!reconcile && prior?.kernelTaskId && prior.pendingApproval?.stepId) {
      // The same kernel task is still waiting on the owner: never start a second one for this step.
      outcome = {
        done: false,
        state: "waiting-approval",
        taskId: prior.kernelTaskId,
        pendingApproval: prior.pendingApproval,
      };
    } else {
      let running = inflightRuns.get(keyAt(seq));
      if (running) abandonedRuns.delete(running);
      else {
        log(`running "${node.title}" through the kernel task planner`);
        running = launch(seq);
      }
      const first = await awaitRun(running);
      if (first === "aborted") return paused;
      outcome = first;
      let askedAgain = false;
      let rotated = false;
      let rechecks = 0;
      for (;;) {
        const state = String(outcome?.state ?? "");
        if (!outcome) {
          // No answer (the call timed out or failed): ask once more with the same key. If the first task is still
          // alive the kernel answers with it, so a second kernel task is never started blind.
          if (askedAgain) break;
          askedAgain = true;
          log("the kernel did not answer: asking once more with the same key", "warn");
          const again = launch(seq);
          const reply = await awaitRun(again);
          if (reply === "aborted") return { ...paused, ...sentSeq() };
          outcome = reply;
          continue;
        }
        if (!outcome.existing) break;
        if (DEAD_KERNEL_STATES.has(state) && !rotated) {
          // A dead task that may have done a write is never replayed under a new key: the kernel step risk decides,
          // the wording only when the kernel said nothing. The step then waits for the owner to reconcile it.
          const verdict = deadTaskVerdict(node.title, outcome);
          if (!verdict.retry) {
            log(`the earlier kernel task ended ${state}: ${verdict.reason}`, "warn");
            return {
              ...mapKernelOutcome(node.title, outcome),
              ok: false,
              waiting: true,
              result: verdict.reason,
              // The owner is asked when the graph is resumed or retried; nothing is asked or run in this call.
              pendingApproval: reconcileApproval(outcome),
              ...sentSeq(),
            };
          }
          // The task under this key is dead and safe to repeat: one new run under the next key, in this same call.
          rotated = true;
          seq += 1;
          log(`the earlier kernel task ended ${state}: starting one new run`, "warn");
          const fresh = await awaitRun(launch(seq));
          if (fresh === "aborted") return { ...paused, ...sentSeq() };
          outcome = fresh;
          continue;
        }
        if (STILL_RUNNING.has(state) && rechecks < RECHECKS) {
          rechecks += 1;
          await Promise.race([recheckWait(recheckDelayMs, signal), untilAborted(signal)]);
          if (signal.aborted) return { ...paused, ...pick(mapKernelOutcome(node.title, outcome)) };
          const next = await recheckKernelTask(keyAt(seq), goalText, outcome, signal);
          if (next === "aborted")
            return { ...paused, ...pick(mapKernelOutcome(node.title, outcome)) };
          if (next) outcome = next;
          continue;
        }
        break;
      }
    }

    for (let gate = 0; gate < MAX_GATES; gate += 1) {
      const mapped = { ...mapKernelOutcome(node.title, outcome), ...sentSeq() };
      if (!mapped.waiting || !mapped.kernelTaskId || !mapped.pendingApproval) {
        const ended = String(outcome?.state ?? "");
        const failedRun = DEAD_KERNEL_STATES.has(ended) || ended === "denied";
        return failedRun ? { ...mapped, runSeq: seq + 1 } : mapped;
      }
      const { stepId, tool, risk } = mapped.pendingApproval;
      log(`waiting on the owner: ${tool} (${risk})`, "warn");
      const answer = await askOwnerToApprove(
        `Allow ${tool} (${risk}) for "${node.title.slice(0, 80)}"?`,
        signal,
      );
      if (answer === "aborted" || signal.aborted) return { ...paused, ...pick(mapped) };
      if (answer === "timeout") return mapped;
      if (answer === "no") {
        await kernelApi.tasks.approve(mapped.kernelTaskId, stepId, false).catch(() => null);
        log(`the owner declined ${tool}`, "warn");
        taskGraph.cancel(graph.id);
        return {
          ok: false,
          result: `you declined ${tool}`,
          checked: false,
          pendingApproval: null,
          kernelTaskId: mapped.kernelTaskId,
          ...sentSeq(),
        };
      }
      const next = await Promise.race([
        kernelApi.tasks.approve(mapped.kernelTaskId, stepId, true).catch(() => null),
        untilAborted(signal),
      ]);
      if (next === "aborted" || signal.aborted) return { ...paused, ...pick(mapped) };
      if (!next) {
        // The approve call failed: the kernel task is still waiting on this step, so the next attempt adopts it.
        return { ...mapKernelOutcome(node.title, null), ...pick(mapped) };
      }
      outcome = next as KernelTaskOutcome;
    }
    return { ok: false, result: "too many approval gates in one subtask", pendingApproval: null };
  });

  taskGraph.registerRunner("desktop", async ({ graph, node, signal, log, earlier }) => {
    const settings = autonomy.getSnapshot();
    log(`desktop step "${node.title}"`);
    const report = await runComputerUse({
      request: withEarlier(node.instruction, earlier),
      source: "task",
      level: settings.approvalLevel,
      halted: settings.halted || signal.aborted,
      isHalted: () => autonomy.getSnapshot().halted || signal.aborted,
      approve: async (question) => (await askOwnerToApprove(question, signal)) === "yes",
      signal,
      budget: { timeMs: 120_000, maxSteps: 4, spend: 0, tokens: 0 },
      codeMap: (path, budget) => kernelApi.tools.exec("code.map", { path, budget }),
    });
    const evidenceId = report.evidence[0]?.evidenceId;
    const timeline = timelineFromEvidence(report.evidence);
    // A verified run of a known app can become that app's runbook (and a failed one demotes it). The run only teaches
    // when the request is the owner's own, with nothing earlier in the graph feeding it, and learning is switched on.
    if (settings.learningEnabled) {
      try {
        learnFromDesktopRun({
          request: node.instruction,
          done: report.evidence.map((item) => item.done),
          checked: report.evidence.map((item) => item.checked),
          ok: report.ok,
          needsOwner: report.needsOwner,
          // Owner only when the graph's prompt is verified as the owner's (typed or the owner's voice) and nothing
          // earlier in the graph feeds this step; an unset or unknown origin teaches no runbook.
          promptAuthor:
            !earlier.length && promptAuthorOf(graph.promptOrigin) === "owner" ? "owner" : "tool",
          planned: planDesktop(node.instruction).actions.map(
            (step) => `${step.kind} ${step.target}`,
          ),
        });
      } catch {
        /* learning never changes the outcome of a run */
      }
    }
    return {
      ok: report.ok,
      waiting: report.needsOwner,
      result: report.summary,
      tools: ["desktop"],
      checked: report.ok,
      postcondition: report.evidence[0]?.postcondition ?? "",
      ...(evidenceId ? { evidenceId } : {}),
      ...(timeline.length ? { timeline } : {}),
    };
  });

  taskGraph.registerRunner("self-improve", async ({ signal, log }) => {
    if (autonomy.getSnapshot().halted) return { ok: false, waiting: true, result: HELD };
    const cycle = await autonomousCore.cycle();
    if (signal.aborted) return { ok: false, result: "paused for the owner" };
    const note = cycle ? cycle.note : "nothing to improve right now";
    log(note, "ok");
    return { ok: true, result: note };
  });
}

/* ------------------------------------------------------------- intake */

const ACTION =
  /\b(build|create|make|write|generate|fix|refactor|install|import|organise|organize|reconcile|prepare|process|audit|review|scan|update|migrate|clean|export|summarise|summarize|calculate|file|send|collect)\b/i;
const LONG_HINT =
  /\b(in the background|background|take your time|long task|when you can|step by step|one by one|all of|every)\b/i;
const QUESTION =
  /^(what|who|when|where|why|how|is|are|do|does|can|could|should|will|tell me|explain)\b/i;
/** Conversational / settings talk that must never become a background job. */
const CHAT_KEEP =
  /\b(make sure|make sense|update me|remind me|remember (that|this|it)|write that down|let me know|keep (it|that) in mind|hands[- ]?free|wake word|free only|prefer free|allow paid|spoken replies|voice replies|attention window)\b/i;

export type Intake = { id: string; message: string; position: number; queued: boolean } | null;

/**
 * Returns a reply when the message was taken as a background job. Chat is never
 * blocked: a normal question or small talk always returns null and flows on to
 * the usual brain-engine path.
 */
/**
 * A desktop sentence becomes a checkpointed graph on the same engine as any
 * other long task. Ordinary chat does not match `desktopAsk`.
 */
export function considerDesktopTask(text: string): Intake {
  const message = text.trim();
  if (!desktopAsk(message)) return null;
  const planned = planDesktop(message);
  if (!planned.actions.length) return null;
  registerTaskRunners();
  const { id, position, queued } = taskGraph.submit(message, {
    kind: "desktop",
    maxAttempts: 3,
    budget: { timeMs: 120_000, maxSteps: planned.actions.length, spend: 0, tokens: 0 },
    nodes: planned.actions.map((step) => ({
      title: `${step.kind} ${step.target}`,
      instruction: instructionFor(step),
      kind: "desktop",
    })),
  });
  const count = planned.actions.length;
  return {
    id,
    position,
    queued,
    message: queued
      ? `Queued on the desktop — ${count} step(s), number ${position} in line.`
      : `Started on the desktop — ${count} step(s), checkpointed after each one.`,
  };
}

/** Keeps the kernel task id and the waiting step on a paused subtask, so a resume asks again instead of re-running. */
function pick(mapped: {
  kernelTaskId?: string;
  pendingApproval?: RunnerResult["pendingApproval"];
  toolRisk?: ToolRisk;
  runSeq?: number;
}) {
  return {
    ...(typeof mapped.runSeq === "number" ? { runSeq: mapped.runSeq } : {}),
    ...(mapped.toolRisk ? { toolRisk: mapped.toolRisk } : {}),
    ...(mapped.kernelTaskId ? { kernelTaskId: mapped.kernelTaskId } : {}),
    ...(mapped.pendingApproval ? { pendingApproval: mapped.pendingApproval } : {}),
  };
}

function instructionFor(step: { kind: string; target: string; payload: string }): string {
  if (step.kind === "type") return `type ${step.payload} into ${step.target}`;
  if (step.kind === "drag") return `drag ${step.target} to ${step.payload}`;
  if (step.kind === "copy") return `copy ${step.payload}`;
  if (step.kind === "file-read") return `read file ${step.target}`;
  if (step.kind === "file-write") return `write file ${step.target} ${step.payload}`;
  if (step.kind === "hotkey") return `press ${step.target}`;
  if (step.kind === "clipboard-write") return `copy ${step.payload}`;
  if (step.kind === "clipboard-read") return "paste";
  return `${step.kind} ${step.target}`.trim();
}

/** The line would be taken as a background job. Starts nothing. */
export function longTaskAsk(text: string): boolean {
  const message = text.trim();
  if (message.length < 24) return false;
  if (QUESTION.test(message)) return false;
  if (CHAT_KEEP.test(message)) return false;
  if (!ACTION.test(message)) return false;

  const steps = message.split(/\n\s*(?:\d+[.)]|[-*•])\s+/).length - 1;
  const busy = taskGraph.busy();
  const multiStep =
    steps >= 2 ||
    /\bthen\b/i.test(message) ||
    LONG_HINT.test(message) ||
    /\bmeanwhile\b/i.test(message) ||
    /\band (also|then)\b/i.test(message) ||
    parallelParts(message) !== null;
  // A running background job must not capture ordinary conversation. Only a
  // second real job (numbered / "then" / explicit background hint) or a long
  // action sentence queues while she is already busy.
  return multiStep || (busy && message.length >= 40);
}

export function considerLongTask(text: string): Intake {
  const message = text.trim();
  if (!longTaskAsk(message)) return null;

  const deadline = extractDeadline(message);
  // A goal with a deadline ("by friday") also becomes a to-do with that due time, so the heads-up and the
  // reminder fire for it like any other task. Once per goal.
  if (looksLikeHorizonGoal(message)) trackGoalDeadline(message);
  const { id, position, queued } = taskGraph.submit(
    message,
    looksLikeHorizonGoal(message)
      ? { horizon: { goal: message, ...(deadline ? { deadline } : {}) } }
      : {},
  );
  const graph = taskGraph.get(id);
  const count = graph?.nodes.length ?? 1;
  const running = taskGraph.running();

  const reply = queued
    ? [
        `Queued — that is ${count} subtask(s), number ${position} in line.`,
        running ? `I am still on: ${running.request.slice(0, 120)}` : "",
        "Nothing is dropped; I start it as soon as the current task is done. Say “interrupt” if you want me to switch now.",
      ]
    : [
        `Started in the background — ${count} subtask(s), checkpointed after each one.`,
        "It keeps running even if you close this view, and I will tell you when it is done. Ask me anything else meanwhile.",
      ];

  return { id, position, queued, message: reply.filter(Boolean).join("\n") };
}

/** Keeps one idle self-improvement graph available for quiet moments. */
export function ensureIdleWork(): string {
  registerTaskRunners();
  const open = taskGraph
    .list()
    .find(
      (graph) => graph.priority === "idle" && ["queued", "running", "paused"].includes(graph.state),
    );
  if (open) {
    if (open.state === "paused" && !taskGraph.busy()) taskGraph.resume(open.id);
    return open.id;
  }
  const { id } = taskGraph.submit("Self-improvement pass", {
    priority: "idle",
    kind: "self-improve",
    nodes: [
      { title: "Review my own backlog", instruction: "self-diagnosis and dev-pipeline pass" },
    ],
  });
  return id;
}

/* --------------------------------------------------------- queue commands */

const DONE_NODE = new Set(["completed", "verified"]);

/** Real progress from checkpoints — never invented percentages. */
function describeGraph(graph: ReturnType<typeof taskGraph.list>[number]): string {
  const total = graph.nodes.length;
  const done = graph.nodes.filter((node) => DONE_NODE.has(node.state)).length;
  const failed = graph.nodes.filter((node) => node.state === "failed");
  const current = graph.nodes.find((node) => node.state === "running" || node.state === "retrying");
  const checkpoint =
    current?.checkpoint ?? [...graph.nodes].reverse().find((node) => node.checkpoint)?.checkpoint;
  const label = graph.state.charAt(0).toUpperCase() + graph.state.slice(1);
  const lines = [
    `${label}: ${graph.request.slice(0, 140)}`,
    total
      ? `${done} of ${total} subtask(s) finished${current ? ` — now: ${current.title}` : ""}.`
      : "No subtasks recorded.",
  ];
  if (checkpoint?.done) lines.push(`Done: ${checkpoint.done}`);
  if (checkpoint?.remaining) lines.push(`Remaining: ${checkpoint.remaining}`);
  if (checkpoint?.nextAction) lines.push(`Next: ${checkpoint.nextAction}`);
  if (failed.length) {
    lines.push(
      `Failed: ${failed
        .map((node) => `${node.title}${node.error ? ` (${node.error})` : ""}`)
        .join("; ")}`,
    );
  }
  return lines.join("\n");
}

/**
 * The owner's direct control over the queue, answered by FRIDAY herself from
 * the live graph — "how much is complete?", "what failed?", "continue that
 * task", plus the original "task status" / "interrupt" / "resume task".
 * Returns null for anything else so ordinary chat is not stolen.
 */
export function handleQueueCommand(text: string): string | null {
  const message = text.trim().toLowerCase();
  const snapshot = taskGraph.getSnapshot();
  const running = taskGraph.running();
  const graphs = taskGraph.list();

  const statusAsk =
    /^(task|queue)\s*(status|list)\b/.test(message) ||
    /\bhow much (is |has )?(been )?(complete|done|finished)\b/.test(message) ||
    /\b(what(?:'s| is) the progress|progress on (the )?task|how(?:'s| is) the (current )?task)\b/.test(
      message,
    ) ||
    /^(what(?:'s| is) running|status of (the )?(task|queue))\b/.test(message);

  if (statusAsk) {
    if (!running && !snapshot.queue.length) {
      const recent = graphs.find(
        (graph) =>
          graph.state === "paused" || graph.state === "interrupted" || graph.state === "failed",
      );
      if (recent) return describeGraph(recent);
      return "No background task is running, and nothing is queued.";
    }
    const lines = [
      running ? describeGraph(running) : "Nothing running.",
      ...snapshot.queue.map((entry) => `${entry.position}. ${entry.request.slice(0, 120)}`),
    ];
    return lines.join("\n");
  }

  const failAsk =
    /\bwhat failed\b/.test(message) ||
    /\bwhich (sub)?task failed\b/.test(message) ||
    (/\bfailed\b/.test(message) && /\b(task|queue|background|subtask)\b/.test(message));
  if (failAsk) {
    const broken = graphs.filter(
      (graph) => graph.state === "failed" || graph.nodes.some((node) => node.state === "failed"),
    );
    if (!broken.length) {
      if (/\b(task|queue|background|subtask)\b/.test(message))
        return "No background task has a recorded failure.";
      return null;
    }
    return broken.map(describeGraph).join("\n\n");
  }

  if (/^(interrupt|stop the current task|switch now)\b/.test(message)) {
    if (!running) return "There is nothing running to interrupt.";
    taskGraph.interrupt(running.id);
    return `Interrupted and checkpointed: ${running.request.slice(0, 140)}\nThe next queued task starts now; say “resume task” to put it back.`;
  }

  if (
    /^(?:pause all(?: (?:the|my))?(?: tasks?)?|pause every task)(?: (?:now|please))*\W*$/.test(
      message,
    )
  ) {
    const n = taskGraph.pauseAll();
    return n ? `Paused ${n} running graph(s).` : "There is nothing running to pause.";
  }

  if (/^(pause (the )?(current )?task|pause (the )?queue)\b/.test(message)) {
    if (!running) return "There is nothing running to pause.";
    taskGraph.pause(running.id);
    return `Paused and checkpointed: ${running.request.slice(0, 140)}`;
  }

  if (/^(cancel (the )?(current )?task|drop (the )?(current )?task)\b/.test(message)) {
    if (running) {
      taskGraph.cancel(running.id);
      return `Cancelled: ${running.request.slice(0, 140)}`;
    }
    const next = snapshot.queue[0];
    if (!next) return "There is nothing to cancel.";
    taskGraph.cancel(next.id);
    return `Cancelled: ${next.request.slice(0, 140)}`;
  }

  if (/^(retry (the )?task|try (the )?task again)\b/.test(message)) {
    const failed = graphs.find((graph) => graph.state === "failed" || graph.state === "cancelled");
    if (!failed) return "Nothing failed to retry.";
    taskGraph.retry(failed.id);
    return `Retrying from the last checkpoint: ${failed.request.slice(0, 140)}`;
  }

  if (/^(run (the )?task again|run it again)\b/.test(message)) {
    const done = graphs.find(
      (graph) =>
        graph.state === "completed" || graph.state === "failed" || graph.state === "cancelled",
    );
    if (!done) return "Nothing finished to run again.";
    taskGraph.requeue(done.id);
    return `Queued again: ${done.request.slice(0, 140)}`;
  }

  if (
    /^(?:resume all(?: (?:the|my))?(?: tasks?)?|resume every task)(?: (?:now|please))*\W*$/.test(
      message,
    )
  ) {
    const n = taskGraph.resumeAllPaused();
    return n ? `Resumed ${n} held graph(s).` : "Nothing is waiting to resume.";
  }

  if (
    /^resume (the )?task\b/.test(message) ||
    /\bcontinue (that|the|this) task\b/.test(message) ||
    /^keep going\b/.test(message)
  ) {
    const held = graphs.find((graph) => graph.state === "paused" || graph.state === "interrupted");
    if (!held) return "Nothing is waiting to resume.";
    taskGraph.resume(held.id);
    const next = held.nodes.find((node) => !DONE_NODE.has(node.state));
    const from = next?.checkpoint?.nextAction || next?.title || "the last checkpoint";
    return `Resuming from ${from}: ${held.request.slice(0, 140)}`;
  }

  return null;
}
