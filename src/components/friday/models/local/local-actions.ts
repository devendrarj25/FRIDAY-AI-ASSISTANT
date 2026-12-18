import { toast } from "sonner";
import { desktopApi } from "@/lib/friday/desktop";
import { registryTag, type ModelSpec } from "@/lib/friday/model-catalog";
import { livePoller } from "@/lib/friday/live-poll";
import { models as engine } from "@/lib/friday/models-engine";
import { NEEDS_DESKTOP, NO_LOAD_COMMAND, testResultLine } from "@/lib/friday/models-local";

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

/**
 * Send the model one short test prompt on this PC and say how it went. It loads the model like any first turn would.
 * Only an Ollama tag has this command here; a model another engine serves loads when a turn needs it.
 */
export async function testModel(spec: ModelSpec): Promise<string> {
  const api = desktopApi();
  if (!api?.probeModel) return NEEDS_DESKTOP;
  const tag = registryTag(spec);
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
