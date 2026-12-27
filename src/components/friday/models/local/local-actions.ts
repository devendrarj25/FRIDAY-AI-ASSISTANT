import { toast } from "sonner";
import { desktopApi, type RunnerModel } from "@/lib/friday/desktop";
import { registryTag, type ModelSpec } from "@/lib/friday/model-catalog";
import { livePoller } from "@/lib/friday/live-poll";
import { models as engine } from "@/lib/friday/models-engine";
import {
  NEEDS_DESKTOP,
  NO_LOAD_COMMAND,
  nextRunnerPick,
  testResultLine,
} from "@/lib/friday/models-local";
import { runnerName, runnerRowOf } from "@/lib/friday/runners-view";
import { pickRunner, retryMainRunner, runnersSnapshot } from "@/lib/friday/use-runners";

/**
 * What the Local tab's buttons do, each through the engine that already owns it (models-engine.ts). A row calls one of
 * these; nothing here picks a model for the router or touches a firewall.
 */

/** Read what is loaded again soon after an action that changes it, instead of waiting for the next poll. */
export function refreshLoaded(): void {
  void livePoller().refresh("models.inventory");
}

export function loadModel(spec: Pick<ModelSpec, "id">): void {
  engine.load(spec.id);
}

export function unloadModel(spec: Pick<ModelSpec, "id">): void {
  engine.unload(spec.id);
}

export function updateModel(spec: Pick<ModelSpec, "id">): void {
  engine.install(spec.id);
}

export function benchmarkModel(spec: Pick<ModelSpec, "id">): void {
  engine.benchmark(spec.id);
  toast("Benchmark started. The result appears in Benchmarks & comparison.");
}

export function deleteModel(spec: Pick<ModelSpec, "id">): void {
  engine.remove(spec.id);
}

/** Move a model to the next runner that can take it. The store tells the row which one that is now. */
export async function changeRunner(served: RunnerModel): Promise<string> {
  const pick = nextRunnerPick(served);
  const why = await pickRunner(served.tag, pick);
  refreshLoaded();
  if (why) return `Not changed: ${why.replace(/[.\s]+$/, "")}.`;
  return pick
    ? `It runs on ${runnerName(pick)} from the next turn.`
    : "It runs on the main runner again from the next turn.";
}

/** Test a model again on the main runner, after it could not run there. */
export async function retryRunner(served: RunnerModel): Promise<string> {
  const why = await retryMainRunner(served.tag);
  refreshLoaded();
  return why
    ? `llama.cpp still cannot run it: ${why.replace(/[.\s]+$/, "")}.`
    : "It runs on llama.cpp now.";
}

/**
 * Send the model one short test prompt on this PC and say how it went. It loads the model like any first turn would.
 * Only a model of FRIDAY's own runners has this command here; one another program serves loads when a turn needs it.
 */
export async function testModel(spec: ModelSpec): Promise<string> {
  const api = desktopApi();
  if (!api?.probeModel) return NEEDS_DESKTOP;
  const tag =
    registryTag(spec) ?? runnerRowOf(runnersSnapshot().state, spec.engineTag)?.tag ?? null;
  if (!tag) return NO_LOAD_COMMAND;
  try {
    const run = await api.probeModel(tag, "Reply with the single word: ready.");
    refreshLoaded();
    return testResultLine(run);
  } catch (error) {
    return testResultLine({
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
