import { useMemo } from "react";
import { taskPreference } from "@/lib/friday/brain/task-routing";
import {
  modeContextFrom,
  resolveSelection,
  validateSelection,
  type ModeContext,
  type ModeResolution,
  type ModeValidation,
} from "@/lib/friday/model-modes";
import type { RegistryState, RouteMode, RouteSurface } from "@/lib/friday/model-registry";
import type { ModelsState } from "@/lib/friday/models-engine";
import { useBilling } from "@/lib/friday/use-billing";
import { useBrain } from "@/lib/friday/use-brain";
import { useModelRegistry } from "@/lib/friday/use-model-registry";
import { useModels } from "@/lib/friday/use-models";
import { useModelsPage } from "../use-models-page";

/** What the page knows about "what will really happen" on one surface for the mode the owner has set. */
export type ChatSelection = {
  surface: RouteSurface;
  ctx: ModeContext;
  /** `resolveSelection` for a chat turn, or null until the registry was read once. */
  resolution: ModeResolution | null;
  validation: ModeValidation;
  /** Paid access is on and the kill switch is off. */
  paidOpen: boolean;
  killSwitch: boolean;
  privateTarget: boolean;
};

/**
 * The one place the page asks the router's preview what a mode means: the registry (mode, picks, strategy, manual
 * fallback, quality target), the billing record (is paid access really open), the Brain job assignment (it leads the
 * Auto order, exactly as `taskPreference` hands it to the router) and the Settings > AI multi-model switch (the role
 * strategies need it). `voice` reads the choice of spoken turns, which follows chat until he gives it its own. Nothing
 * here writes: every block reads this and writes through model-modes.ts.
 */
export function useChatSelection(surface: RouteSurface = "chat"): ChatSelection {
  const { state, registry } = useModelsPage();
  return useSelection(surface, state.routing, registry);
}

/**
 * The model that would answer a spoken turn, for a page outside Models (Settings, Voice): the same preview, with the
 * place the voice mode puts the brain in (`mode`) before the model choice.
 */
export function useVoiceBrain(mode: RouteMode | undefined, offline: boolean) {
  const registry = useModelRegistry();
  const { ctx, resolution } = useSelection("voice", useModels().routing, registry);
  return useMemo(
    () => (resolution ? resolveSelection({ ...ctx, ...(mode ? { mode } : {}), offline }) : null),
    [ctx, resolution, mode, offline],
  );
}

function useSelection(
  surface: RouteSurface,
  routing: ModelsState["routing"],
  registry: RegistryState,
): ChatSelection {
  const { billing } = useBilling();
  const brain = useBrain();
  const paidOpen = billing.paidAccess && !billing.killSwitch;
  const collaboration = brain.settings.multiModel;

  const lead = useMemo(
    () => taskPreference({ prompt: "", surface, routing, rows: registry.models }),
    [surface, routing, registry.models],
  );

  const ctx = useMemo(
    () =>
      modeContextFrom(registry, {
        surface,
        paidOpen,
        lead,
        collaborationEnabled: collaboration,
      }),
    [registry, surface, paidOpen, lead, collaboration],
  );
  const resolution = useMemo(
    () => (registry.at > 0 ? resolveSelection(ctx) : null),
    [ctx, registry.at],
  );
  const validation = useMemo(() => validateSelection(ctx), [ctx]);
  return {
    surface,
    ctx,
    resolution,
    validation,
    paidOpen,
    killSwitch: billing.killSwitch,
    privateTarget: registry.qualityTarget === "private",
  };
}
