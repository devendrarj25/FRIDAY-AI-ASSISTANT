/**
 * FRIDAY · kernel API (one typed surface for the Python bridge)
 *
 * The kernel exposes its whole capability set through a single WebSocket
 * dispatch (`kernel/main.py`). Before this module every caller had to know the
 * raw method string, so most of the kernel was reachable in theory and unused
 * in practice.
 *
 * Everything the kernel can do is declared here exactly once:
 *
 *   - `KERNEL_METHODS` is the canonical list, checked against the kernel's own
 *     dispatch by `core/__tests__/connectivity.test.ts`. Add a method in
 *     Python and the test tells you to surface it here, which is what keeps
 *     FRIDAY connected to her own backend as she grows.
 *   - `kernelApi` gives every section a typed call instead of a magic string.
 *
 * Off the desktop (browser preview) every call resolves `null`; callers keep
 * their local state rather than showing a stuck placeholder.
 */

import { kernelCall } from "./desktop";

/** Every method `dispatch()` in kernel/main.py understands. */
export const KERNEL_METHODS = [
  "kernel.status",
  "model.list",
  "model.add",
  "model.sync",
  "model.remove",
  "chat.stream",
  "chat.complete",
  "chat.sessions",
  "chat.history",
  "chat.replace",
  "session.active",
  "task.run",
  "task.approve",
  "task.resume",
  "task.cancel",
  "task.steps",
  "task.pending",
  "task.list",

  "billing.get",
  "billing.set",
  "tool.list",
  "tool.exec",
  "tool.sync_state",
  "tool.sync_catalog",
  "tool.stop_running",
  "memory.search",
  "memory.rerank",
  "memory.index",
  "memory.add",
  "memory.remove",
  "memory.reindex",
  "watch.scan",
  "stt.bench",
  "memory.status",
  "memstore.status",
  "memstore.upsert",
  "memstore.remove",
  "memstore.search",
  "memstore.export",
  "memstore.rebuild",
  "memstore.verify_absent",
  "memstore.backup",
  "memstore.people.upsert",
  "memstore.people.list",
  "memstore.people.remove",
  "memstore.commitments.upsert",
  "memstore.commitments.list",
  "memstore.commitments.remove",
  "memstore.runbooks.upsert",
  "memstore.runbooks.list",
  "memstore.runbooks.remove",
  "memmirror.rebuild",
  "memmirror.status",
  "memmirror.export",
  "memmirror.edits",
  "memmirror.decide_edit",
  "memmirror.imports",
  "memmirror.decide_import",
  "memmirror.forget",
  "memmirror.runbooks",
  "memmirror.verify_absent",
  "module.list",
  "module.toggle",
  "module.sync",
  "runtime.list",
  "runtime.install",
  "project.detect",
  "project.run",
  "code.run",
  "code.languages",
  "settings.get",
  "settings.set",
  "workspace.get",
  "workspace.set",
  "workspace.scan",
  "companion.status",
  "companion.pair",
  "companion.revoke",
  "model.route_generation",
  "glossary.learn",
  "glossary.list",
  "glossary.forget",
  "privacy.classify",
] as const;

export type KernelMethod = (typeof KERNEL_METHODS)[number];

export type KernelStatusInfo = {
  connected: boolean;
  host: string;
  version: string;
  dataDir: string;
  gpu?: Record<string, unknown> | null;
};

export type KernelModel = Record<string, unknown> & { id: string };
/** A task row of task.pending and task.list; `taskId` and `idempotency_key` come with the planner rows. */
export type KernelTask = Record<string, unknown> & {
  id?: string;
  taskId?: string;
  state?: string;
  goal?: string;
  idempotency_key?: string | null;
};
/** One executed step of a task.run reply. `risk` is the kernel word (safe, write, exec) and is absent when unknown. */
export type KernelStepResult = {
  stepId?: string;
  tool?: string;
  result?: unknown;
  risk?: string | undefined;
  /** The result was cut to fit the size bound; `bytes` is the size it had. */
  truncated?: boolean;
  bytes?: number;
};
/** The step a task was inside when it stopped (only for a tool step that was running, interrupted or approved). */
export type KernelInFlightStep = { stepId?: string; tool?: string; risk?: string | undefined };
export type KernelTaskStep = {
  stepId: string;
  tool: string;
  args: Record<string, unknown>;
  modelId: string | null;
  ok: boolean;
  error: string | null;
  attempt: number;
  durationMs: number | null;
  result: Record<string, unknown>;
  createdAt: string;
};

export type KernelTool = Record<string, unknown> & { name: string };
export type KernelChatMessage = {
  role: string;
  content: string;
  model?: string | null;
  at?: number;
};

const call = <T>(method: KernelMethod, params?: Record<string, unknown>) =>
  kernelCall<T>(method, params);

const FINISHED_TASK_STATES = new Set(["done", "failed", "cancelled", "denied", "interrupted"]);
/** Kernel task ids seen in a reply and not finished yet, oldest first, at most 200. */
const startedTasks = new Set<string>();

function noteTask(id: unknown, state: unknown): void {
  if (typeof id !== "string" || !id) return;
  startedTasks.delete(id);
  if (typeof state === "string" && FINISHED_TASK_STATES.has(state)) return;
  startedTasks.add(id);
  if (startedTasks.size > 200) startedTasks.delete(startedTasks.values().next().value as string);
}

/** Reads the task id and state out of a run, resume, approve, cancel, pending or list reply. */
function noteStarted<T>(reply: T): T {
  const row = reply as { taskId?: unknown; state?: unknown; tasks?: unknown[] } | null;
  if (!row || typeof row !== "object") return reply;
  noteTask(row.taskId, row.state);
  for (const task of Array.isArray(row.tasks) ? row.tasks : []) {
    const item = task as { id?: unknown; taskId?: unknown; state?: unknown } | null;
    if (item) noteTask(item.taskId ?? item.id, item.state);
  }
  return reply;
}

/**
 * The whole kernel, grouped the way the UI is grouped. Every entry maps to
 * exactly one dispatch method — no duplicated request logic anywhere else.
 */
export const kernelApi = {
  status: () => call<KernelStatusInfo>("kernel.status"),

  models: {
    list: () => call<{ models: KernelModel[] }>("model.list"),
    add: (model: Record<string, unknown>) => call<{ model: KernelModel }>("model.add", model),
    sync: (models: Record<string, unknown>[]) =>
      call<{ synced?: number; models?: KernelModel[] }>("model.sync", { models }),
    remove: (id: string) => call<{ removed: boolean }>("model.remove", { id }),
  },

  /** Words the owner corrected become local hotwords for the ears; every call is local and reversible. */
  glossary: {
    learn: (rows: Record<string, unknown>[], on: boolean) =>
      call<{ terms: string[] }>("glossary.learn", { rows, on }),
    list: (on: boolean) => call<{ terms: string[] }>("glossary.list", { on }),
    forget: (term: string) => call<{ removed: number }>("glossary.forget", { term }),
    forgetAll: () => call<{ removed: number }>("glossary.forget", { all: true }),
  },

  /** The one privacy classifier (kernel/privacy.py); no second classifier lives in the app. */
  privacy: {
    classify: (text: string) => call<{ level: string }>("privacy.classify", { text }),
  },

  chat: {
    /**
     * One-shot completion that does not append to the owner's chat session.
     * Used by skill forge and similar internal writers. Billing still passes
     * through the kernel router firewall.
     */
    complete: (
      messages: { role: string; content: string }[],
      modelIds?: string[],
      options?: { explicitPaid?: boolean },
    ) =>
      call<{ ok: boolean; text?: string; modelId?: string; error?: string }>("chat.complete", {
        messages,
        ...(modelIds?.length ? { modelIds } : {}),
        ...(options?.explicitPaid ? { explicitPaid: true } : {}),
      }),
    sessions: (limit = 40) =>
      call<{ sessions: { id: string; title?: string; at?: number }[] }>("chat.sessions", { limit }),
    history: (sessionId = "main", limit = 200) =>
      call<{ sessionId: string; messages: KernelChatMessage[] }>("chat.history", {
        sessionId,
        limit,
      }),
    /**
     * Replace the kernel transcript for one session (clear = empty list).
     * The phone companion replays this on reconnect and live phones get the
     * same history push, so desktop Clear / Load cannot leave a stale log.
     */
    replace: (
      sessionId: string,
      messages: { role: string; text: string; origin?: string; modelId?: string }[],
      /** The lines of a saved chat he deleted: they leave the daily copies of the database too. */
      forget?: string[],
    ) =>
      call<{ ok: boolean; sessionId: string; count: number }>("chat.replace", {
        sessionId,
        messages,
        ...(forget ? { forget } : {}),
      }),
    /** Tell the kernel which conversation is open (phone turns join it). */
    setActiveSession: (sessionId: string) =>
      call<{ sessionId: string }>("session.active", { sessionId }),
    activeSession: () => call<{ sessionId: string }>("session.active"),
  },

  tasks: {
    /** `idempotencyKey` is sent as `idempotency_key`: the same key answers with the task already started. */
    run: (
      goal: string,
      modelIds?: string[],
      options?: { priority?: number; agent?: string; idempotencyKey?: string },
    ) => {
      const { idempotencyKey, ...rest } = options ?? {};
      return call<{
        done: boolean;
        state?: string;
        taskId?: string | null;
        existing?: boolean;
        results?: KernelStepResult[];
        executedSteps?: string[];
        inFlight?: KernelInFlightStep | null;
      }>("task.run", {
        goal,
        modelIds,
        ...rest,
        ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}),
      }).then(noteStarted);
    },
    approve: (taskId: string, stepId: string, allow: boolean) =>
      call<{ ok: boolean; resumed?: boolean }>("task.approve", { taskId, stepId, allow }).then(
        noteStarted,
      ),
    resume: (taskId: string) =>
      call<{ done: boolean }>("task.resume", { taskId }).then(noteStarted),
    /** Ask a running or paused task to stop; honoured between steps. */
    cancel: (taskId: string) =>
      call<{ ok: boolean; taskId: string; state: string }>("task.cancel", { taskId }).then(
        noteStarted,
      ),
    /** Full executed-step trail for one task (tool, args, attempt, timing). */
    steps: (taskId: string) => call<{ steps: KernelTaskStep[] }>("task.steps", { taskId }),
    pending: () => call<{ tasks: KernelTask[] }>("task.pending").then(noteStarted),
    list: (limit = 50) => call<{ tasks: KernelTask[] }>("task.list", { limit }).then(noteStarted),
    /** Kernel task ids seen in a reply here and not finished (no wire call). */
    startedIds: (): string[] => [...startedTasks],
  },

  billing: {
    get: () => call<Record<string, unknown>>("billing.get"),
    set: (billing: Record<string, unknown>, policy?: string) =>
      call<Record<string, unknown>>("billing.set", { billing, policy }),
  },

  tools: {
    list: () => call<{ tools: KernelTool[] }>("tool.list"),
    /**
     * Risky tools are gated by the desktop permission broker, which mints the
     * signed authorization; the renderer cannot approve a call for itself.
     */
    exec: (name: string, args: Record<string, unknown> = {}) =>
      call<Record<string, unknown>>("tool.exec", { name, args }),
  },

  memory: {
    search: (query: string, k = 8) =>
      call<{ results: Record<string, unknown>[] }>("memory.search", { query, k }),
    index: (path: string) => call<Record<string, unknown>>("memory.index", { path }),
    add: (text: string, kind = "note", title = "note") =>
      call<{ ok: boolean; backend: string }>("memory.add", { text, kind, title }),
    remove: (ids: string[]) => call<{ ok: boolean; removed: number }>("memory.remove", { ids }),
    reindex: () => call<Record<string, unknown>>("memory.reindex"),
    status: () => call<{ backend: string; available: boolean }>("memory.status"),
  },

  /** The durable SQLite copy of memory (kernel/memory_store.py). The desktop reaches it through memory-store.ts. */
  memstore: {
    status: (check = false) => call<Record<string, unknown>>("memstore.status", { check }),
    search: (query: string, k = 8) =>
      call<{ results: Record<string, unknown>[] }>("memstore.search", { query, k }),
    backup: () => call<Record<string, unknown>>("memstore.backup"),
  },

  stt: {
    bench: (folder: string, models: string[], language = "") =>
      call<{
        ok: boolean;
        error?: string;
        files?: number;
        results?: {
          model: string;
          files: number;
          scored: number;
          failed: number;
          wer: number | null;
          cer: number | null;
          seconds_per_file: number;
        }[];
      }>("stt.bench", { folder, models, language }),
  },

  watch: {
    scan: () =>
      call<{
        ok: boolean;
        files: { folder: string; name: string; new: boolean }[];
        more: number;
        baseline: string[];
      }>("watch.scan"),
  },

  modules: {
    list: () => call<{ modules: Record<string, unknown>[] }>("module.list"),
    toggle: (name: string, enabled: boolean) =>
      call<Record<string, unknown>>("module.toggle", { name, enabled }),
    sync: (enabled: string[]) => call<Record<string, unknown>>("module.sync", { enabled }),
  },

  runtimes: {
    list: () => call<{ runtimes: Record<string, unknown>[] }>("runtime.list"),
    install: (name: string) => call<{ done: boolean }>("runtime.install", { name }),
  },

  projects: {
    detect: () => call<{ projects: Record<string, unknown>[] }>("project.detect"),
    run: (id: string, install = false, timeout = 300) =>
      call<Record<string, unknown>>("project.run", { id, install, timeout }),
  },

  code: {
    run: (language: string, code: string, timeout = 60) =>
      call<Record<string, unknown>>("code.run", { language, code, timeout }),
    languages: () => call<{ languages: string[] }>("code.languages"),
  },

  settings: {
    get: () => call<{ settings: Record<string, unknown> }>("settings.get"),
    set: (key: string, value: unknown) =>
      call<Record<string, unknown>>("settings.set", { key, value }),
  },

  workspace: {
    get: () => call<Record<string, unknown>>("workspace.get"),
    set: (root: string) => call<Record<string, unknown>>("workspace.set", { root }),
    scan: () => call<Record<string, unknown>>("workspace.scan"),
  },

  companion: {
    status: () =>
      call<{
        enabled: boolean;
        port: number;
        ip: string | null;
        url: string | null;
        phones: unknown[];
      }>("companion.status"),
    pair: () => call<Record<string, unknown>>("companion.pair"),
    revoke: (id: string) => call<{ removed: boolean }>("companion.revoke", { id }),
  },
} as const;

export default kernelApi;
