/**
 * FRIDAY · what the model chip of the chat and of the voice window says (pure).
 *
 * One line: the routing mode and the model that answered, or the one he picked. When nothing could answer it says that
 * instead, with the page that mends it. It only reads the registry; the router in the main process decides every turn.
 */
import {
  choiceOf,
  conversationEngineLabel,
  type RegistryModel,
  type RegistryState,
  type RouteMode,
  type RouteSurface,
} from "./model-registry";
import type { EngineMode } from "./voice-engine/voice-mode";

const SHORT: Record<RouteMode, string> = {
  auto: "Auto",
  "local-only": "Local",
  "cloud-only": "Cloud",
  hybrid: "Hybrid",
  manual: "Manual",
  multi: "Multi",
};
const STAGE_MODE: Partial<Record<EngineMode, RouteMode>> = {
  local: "local-only",
  cloud: "cloud-only",
  hybrid: "hybrid",
};

export type QuickPickFault = {
  line: string;
  /** Where the press beside it leads: get a model for this PC, connect a cloud one, or choose in the menu itself. */
  repair: "get" | "connect" | "pick";
  label: string;
};

export type QuickPick = {
  /** The chip: "Auto · qwen3.5:4b". */
  text: string;
  title: string;
  mode: RouteMode;
  fault: QuickPickFault | null;
};

const usable = (model: RegistryModel) =>
  model.available &&
  model.eligible &&
  model.visibility !== "hide" &&
  model.visibility !== "disabled";

function faultOf(
  state: Pick<RegistryState, "at" | "models">,
  mode: RouteMode,
  ids: readonly string[],
): QuickPickFault | null {
  // Nothing was read yet: no claim either way.
  if (!state.at) return null;
  if ((mode === "manual" || mode === "multi") && !ids.length)
    return { line: "No model is picked for this mode.", repair: "pick", label: "Pick one" };
  const ready = state.models.filter(usable);
  if (mode === "local-only" && !ready.some((model) => model.type === "local"))
    return { line: "No model of this PC can answer.", repair: "get", label: "Get a model" };
  if (mode === "cloud-only" && !ready.some((model) => model.type === "cloud"))
    return { line: "No cloud model can answer.", repair: "connect", label: "Connect one" };
  if (!ready.length) return { line: "No model can answer.", repair: "get", label: "Get a model" };
  if (mode === "manual" && !ready.some((model) => ids.includes(model.id))) {
    const picked = state.models.find((model) => model.id === ids[0]);
    const why = picked?.disabledReason || picked?.reason || "it is not ready";
    return {
      line: `${picked?.choiceLabel || picked?.label || "Your model"} cannot answer: ${why}`,
      repair: "pick",
      label: "Pick another",
    };
  }
  return null;
}

export function quickPick(
  state: Pick<
    RegistryState,
    "at" | "models" | "routeMode" | "selected" | "strategy" | "manualFallback" | "voiceRoute"
  >,
  surface: RouteSurface,
  now: {
    /** The model that gave the last answer here ("" before the first one, or while he writes the next line). */
    used?: string;
    /** Voice only: where the brain of a spoken turn was sent (`voice.stageModes.brain`); it goes before the choice. */
    stage?: EngineMode;
  } = {},
): QuickPick {
  const choice = choiceOf(state, surface);
  const mode = (surface === "voice" && now.stage && STAGE_MODE[now.stage]) || choice.mode;
  const names = choice.ids.map((id) => {
    const model = state.models.find((row) => row.id === id);
    return model?.choiceLabel || model?.label || id;
  });
  const planned = names.length > 1 ? `${names.length} models` : (names[0] ?? "");
  const fault = faultOf(state, mode, choice.ids);
  const used = String(now.used ?? "").trim();
  const model = fault ? "no model" : used || planned;
  const same =
    surface === "voice" && state.voiceRoute.follow && mode === choice.mode ? " (same as chat)" : "";
  return {
    text: model ? `${SHORT[mode]} · ${model}` : SHORT[mode],
    title: fault
      ? fault.line
      : `Model: ${conversationEngineLabel({
          routeMode: mode,
          selected: choice.ids,
          models: state.models,
          liveLabel: used || undefined,
          phase: used ? "used" : "will",
        })}${same}. Press to change it.`,
    mode,
    fault,
  };
}
