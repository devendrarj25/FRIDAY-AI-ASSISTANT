import { modelsPrefs } from "@/lib/friday/models-prefs";
import type { ModelSpec } from "@/lib/friday/model-catalog";
import type { RunnerModel } from "@/lib/friday/desktop";
import type { PlannedMenuItem, PlannedPrimary } from "@/lib/friday/models-local";
import type { RowMenuItem, RowPrimary } from "../ModelRow";
import {
  benchmarkModel,
  changeRunner,
  deleteModel,
  loadModel,
  retryRunner,
  testModel,
  unloadModel,
  updateModel,
} from "./local-actions";

/** What a planned button calls. The plan decides what is offered; these are the callbacks the row runs. */
export type LocalHandlers = {
  /** Pin the model for chat (Chat tab's own handler); only given when the router lists the model. */
  use?: () => void | Promise<unknown>;
  connect?: () => void;
  toggleKeep?: () => void | Promise<unknown>;
  /** The id Hide writes (the router's row id when there is one, else the catalogue id). */
  prefsId: string;
  hidden: boolean;
  /** The model as its runner reports it, for the runner items. */
  served?: RunnerModel | null;
};

export function toRowPrimary(
  plan: PlannedPrimary | null,
  spec: ModelSpec,
  handlers: LocalHandlers,
): RowPrimary | null {
  if (!plan) return null;
  const run = (): void | Promise<unknown> => {
    switch (plan.action) {
      case "use":
        return handlers.use?.();
      case "load":
        return loadModel(spec);
      case "update":
      case "download":
        return updateModel(spec);
      case "connect":
        return handlers.connect?.();
    }
  };
  return {
    kind: plan.kind,
    onClick: run,
    ...(plan.disabled ? { disabled: true } : {}),
    ...(plan.reason ? { reason: plan.reason } : {}),
  };
}

export function toRowMenu(
  plan: readonly PlannedMenuItem[],
  spec: ModelSpec,
  handlers: LocalHandlers,
): RowMenuItem[] {
  return plan.map((item): RowMenuItem => {
    const base: RowMenuItem = {
      id: item.id,
      ...(item.disabled ? { disabled: true } : {}),
      ...(item.reason ? { reason: item.reason } : {}),
      ...(item.label ? { label: item.label } : {}),
      ...(item.checked !== undefined ? { checked: item.checked } : {}),
      ...(item.ask ? { ask: item.ask } : {}),
    };
    switch (item.id) {
      case "test":
        return { ...base, onSelect: () => testModel(spec) };
      case "load":
        return { ...base, onSelect: () => loadModel(spec) };
      case "unload":
        return { ...base, onSelect: () => unloadModel(spec) };
      case "keep-loaded":
        return { ...base, onSelect: () => void handlers.toggleKeep?.() };
      case "runner":
        return { ...base, onSelect: () => (handlers.served ? changeRunner(handlers.served) : "") };
      case "retry-runner":
        return { ...base, onSelect: () => (handlers.served ? retryRunner(handlers.served) : "") };
      case "benchmark":
        return { ...base, onSelect: () => benchmarkModel(spec) };
      case "official-source":
        return { ...base, href: spec.url };
      case "hide":
        return {
          ...base,
          onSelect: () => modelsPrefs.setHidden(handlers.prefsId, !handlers.hidden),
        };
      case "delete":
        return { ...base, onSelect: () => deleteModel(spec) };
      default:
        return base;
    }
  });
}
