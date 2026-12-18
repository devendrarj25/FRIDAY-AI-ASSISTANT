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
import { useBilling } from "@/lib/friday/use-billing";
import { useBrain } from "@/lib/friday/use-brain";
import { useModelsPage } from "../use-models-page";

/** What the Chat tab knows about "what will really happen" for the mode the owner has set. */
export type ChatSelection = {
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
 * The one place the Chat tab asks the router's preview what a mode means: the registry (mode, picks, strategy, manual
 * fallback, quality target), the billing record (is paid access really open), the Brain job assignment (it leads the
 * Auto order, exactly as `taskPreference` hands it to the router) and the Settings > AI multi-model switch (the role
 * strategies need it). Nothing here writes: every block reads this and writes through model-modes.ts.
 */
export function useChatSelection(): ChatSelection {
  const { state, registry } = useModelsPage();
  const { billing } = useBilling();
  const brain = useBrain();
  const paidOpen = billing.paidAccess && !billing.killSwitch;
  const collaboration = brain.settings.multiModel;
  const routing = state.routing;

  const lead = useMemo(
    () => taskPreference({ prompt: "", surface: "chat", routing, rows: registry.models }),
    [routing, registry.models],
  );

  const ctx = useMemo(
    () =>
      modeContextFrom(registry, {
        surface: "chat",
        paidOpen,
        lead,
        collaborationEnabled: collaboration,
      }),
    [registry, paidOpen, lead, collaboration],
  );
  const resolution = useMemo(
    () => (registry.at > 0 ? resolveSelection(ctx) : null),
    [ctx, registry.at],
  );
  const validation = useMemo(() => validateSelection(ctx), [ctx]);
  return {
    ctx,
    resolution,
    validation,
    paidOpen,
    killSwitch: billing.killSwitch,
    privateTarget: registry.qualityTarget === "private",
  };
}
