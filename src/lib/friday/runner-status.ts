/**
 * The model runners (Ollama, LM Studio, llama.cpp, FRIDAY Core, the Hugging Face runner, ONNX Runtime, CTranslate2, ...) as
 * the main process reports them in `governor:status` (`runners`, from electron/runner-manager.cjs). Data and pure helpers
 * only: the existing capability store (`capability-runtime.ts`) already reads and refreshes that status, so there is no
 * second store and no timer here. The Models page and the Doctor read these rows for state, what is loaded and why a runner
 * was chosen.
 */
import type { GovernorStatus } from "./desktop";

export type RunnerState = "cold" | "warming" | "ready" | "idle" | "stopping" | "failed";
export type RunnerBreaker = "closed" | "open" | "half-open";

export type RunnerResident = {
  id: string;
  state: "loading" | "ready" | "unloading";
  sizeMb: number | null;
  lastUsedAt: number | null;
  /** Megabytes of the model held in video memory, when the runner reports it (Ollama /api/ps size_vram). */
  gpuMb?: number | null;
  /** Where the weights sit: all on the GPU, all on the CPU, or split. Null when the runner does not say. */
  placement?: "gpu" | "cpu" | "hybrid" | null;
  /** Layers offloaded to the GPU out of the model's total, when the runner reports them (llama.cpp). */
  gpuLayers?: number | null;
  totalLayers?: number | null;
};

export type RunnerRow = {
  id: string;
  name: string;
  family: "server" | "process" | "kernel";
  state: RunnerState;
  enabled: boolean;
  installed: boolean;
  running: boolean;
  refs: number;
  idleClass: "resident" | "heavy" | "light" | "kernel";
  expiresInMs: number | null;
  breaker: RunnerBreaker;
  failures: number;
  retryInMs: number;
  lastError: string | null;
  resident: RunnerResident[];
  formats: string[];
  tasks: string[];
  coldMs: number | null;
  lastProbeAt: number | null;
};

export type RunnerRoute = {
  at: number;
  task: string;
  model: string | null;
  runner: string | null;
  order: string[];
  reason: string;
  pcClass: string | null;
  ok: boolean;
  progressive: { answerWith: string; warm: string; coldMs: number } | null;
};

export type RunnerStatus = {
  ok: boolean;
  at: number;
  halted: boolean;
  runners: RunnerRow[];
  resident: Array<RunnerResident & { runner: string }>;
  loading: Array<{ runner: string; model: string }>;
  queue: Record<string, { waiting: number; active: string | null }>;
  route: RunnerRoute | null;
};

/** The live events of a runner (`runner:event`): a state change, a model load phase, a breaker, the kill switch. */
export type RunnerEvent =
  | { type: "runner-state"; id: string; state: string; from?: string; at: number }
  | {
      type: "runner-load";
      id: string;
      model: string;
      phase: "queued" | "loading" | "ready" | "failed" | "unloading" | "unloaded";
      etaMs?: number | null;
      ms?: number;
      error?: string;
      at: number;
    }
  | { type: "runner-breaker"; id: string; state: "open"; retryInMs: number; at: number }
  | { type: "runner-halt"; why: string; at: number }
  | { type: "runner-resume"; at: number };

export type GovernorStatusWithRunners = GovernorStatus & { runners?: RunnerStatus | null };

export const RUNNER_STATE_LABELS: Record<RunnerState, string> = {
  cold: "Not running",
  warming: "Starting",
  ready: "In use",
  idle: "Running, idle",
  stopping: "Stopping",
  failed: "Failed",
};

/** The runners the owner can use: installed or running, plus any that failed (so the failure is seen). */
export function visibleRunners(status: GovernorStatusWithRunners | null): RunnerRow[] {
  const rows = status?.runners?.runners ?? [];
  return rows.filter((r) => r.enabled && (r.installed || r.running || r.state === "failed"));
}

/** One line for a runner: its state, what is loaded, and the failure when there is one. */
export function runnerLine(row: RunnerRow): string {
  const parts = [RUNNER_STATE_LABELS[row.state] ?? row.state];
  const ready = row.resident.filter((m) => m.state === "ready").length;
  const loading = row.resident.filter((m) => m.state === "loading").length;
  if (ready) parts.push(`${ready} ${ready === 1 ? "model" : "models"} loaded`);
  if (loading) parts.push(`loading ${loading}`);
  if (row.breaker === "open")
    parts.push(
      `paused after ${row.failures} failures${row.retryInMs ? `, retry in ${Math.ceil(row.retryInMs / 1000)} s` : ""}`,
    );
  else if (row.lastError) parts.push(row.lastError);
  return parts.join(" · ");
}

/**
 * Where a resident model runs, in plain words: "on the GPU", "on the CPU", "3.1 of 4.7 GB on the GPU" or
 * "28 of 33 layers on the GPU". "" when the runner reported nothing, so the caller never guesses.
 */
export function placementText(
  row: Pick<RunnerResident, "sizeMb" | "gpuMb" | "placement" | "gpuLayers" | "totalLayers">,
): string {
  const gpuMb = Number(row.gpuMb);
  const sizeMb = Number(row.sizeMb);
  const layers = Number(row.gpuLayers);
  const total = Number(row.totalLayers);
  const gb = (mb: number) => (mb / 1024).toFixed(1);
  let placement = row.placement ?? null;
  if (!placement && Number.isFinite(gpuMb) && row.gpuMb !== null && row.gpuMb !== undefined) {
    if (gpuMb <= 0) placement = "cpu";
    else if (sizeMb > 0 && gpuMb < sizeMb * 0.98) placement = "hybrid";
    else placement = "gpu";
  }
  if (!placement && total > 0 && row.gpuLayers !== null && row.gpuLayers !== undefined) {
    placement = layers >= total ? "gpu" : layers <= 0 ? "cpu" : "hybrid";
  }
  if (!placement) return "";
  if (placement === "gpu") return "on the GPU";
  if (placement === "cpu") return "on the CPU (nothing on the GPU)";
  if (total > 0 && layers >= 0 && row.gpuLayers !== null && row.gpuLayers !== undefined)
    return `${layers} of ${total} layers on the GPU, the rest on the CPU`;
  if (gpuMb > 0 && sizeMb > 0)
    return `${gb(gpuMb)} of ${gb(sizeMb)} GB on the GPU, the rest on the CPU`;
  return "split between the GPU and the CPU";
}

/** The model being loaded now (for the live loading line), or null. */
export function loadingNow(
  status: GovernorStatusWithRunners | null,
): { runner: string; model: string } | null {
  return status?.runners?.loading?.[0] ?? null;
}

/** Why the last task went to the runner it did, or "" when nothing was routed yet. */
export function runnerRouteLine(status: GovernorStatusWithRunners | null): string {
  const route = status?.runners?.route;
  if (!route || !route.ok || !route.runner) return route?.reason?.trim() || "";
  const name = status?.runners?.runners.find((r) => r.id === route.runner)?.name ?? route.runner;
  return `${name}: ${route.reason}`.trim();
}

/** Fold one live event into a status so a page can update without another read. Unknown events leave it as it is. */
export function applyRunnerEvent(
  status: RunnerStatus | null,
  event: RunnerEvent,
): RunnerStatus | null {
  if (!status) return status;
  if (event.type === "runner-halt") return { ...status, halted: true };
  if (event.type === "runner-resume") return { ...status, halted: false };
  if (event.type === "runner-state") {
    const state = event.state === "starting" ? "warming" : (event.state as RunnerState);
    return {
      ...status,
      runners: status.runners.map((r) => (r.id === event.id ? { ...r, state } : r)),
    };
  }
  if (event.type === "runner-load") {
    const loading = status.loading.filter(
      (l) => !(l.runner === event.id && l.model === event.model),
    );
    if (event.phase === "queued" || event.phase === "loading")
      loading.push({ runner: event.id, model: event.model });
    return { ...status, loading };
  }
  if (event.type === "runner-breaker") {
    return {
      ...status,
      runners: status.runners.map((r) =>
        r.id === event.id ? { ...r, breaker: "open", retryInMs: event.retryInMs } : r,
      ),
    };
  }
  return status;
}
