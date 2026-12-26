import { Button } from "@/components/ui/button";
import { HudPanel, StatusPill, ToggleRow } from "@/components/friday/ui";
import { Switch } from "@/components/ui/switch";
import { normaliseLocalAnswer } from "@/lib/friday/model-sections";
import {
  LOCAL_ANSWER_CAPABILITIES,
  STRATEGY_CAPABILITIES,
  applySelectionMode,
  localAnswerForStrategy,
  setMultiStrategy,
  type LocalAnswerStrategy,
} from "@/lib/friday/model-modes";
import { modelNameOf } from "@/lib/friday/model-row-data";
import { NOT_WIRED } from "@/lib/friday/models-chat";
import { brain as brainStore } from "@/lib/friday/brain-engine";
import { models as engine } from "@/lib/friday/models-engine";
import { useBrain } from "@/lib/friday/use-brain";
import { SELECT_CLASS } from "../chat/chat-bits";
import { useModelsJump } from "../use-models-jump";
import { useModelsPage } from "../use-models-page";

/** The short word each Local answer choice has always carried on this page. */
const ANSWER_WORDS: Record<LocalAnswerStrategy, string> = {
  "show-all": "Show all",
  "first-good": "First good",
  majority: "Majority",
  judged: "Judged",
};

/** Strategies that run the picked models together: what "Parallel execution" means. */
const TOGETHER = new Set(["parallel", "race"]);

/**
 * Block "multi" (Chat): how Multi mode runs the models, with the picks shown read-only.
 *
 * It holds two settings and owns no state: "Parallel execution" and "Local answer strategy" are two views of the ONE
 * stored route strategy (the Multi strategy of Routing & Modes, which stands above this block), and
 * each reads that value back, so none of them can disagree with the router. Majority vote has no executor, so it says
 * "Not wired yet" and cannot be chosen. Which models are picked is chosen in one place only, the Chat models list
 * (checkboxes in Multi mode); here they are listed, with a link to change them.
 */
export function MultiModelMode() {
  const { registry } = useModelsPage();
  const jump = useModelsJump();
  const brain = useBrain();
  const strategy = registry.strategy;
  const together = TOGETHER.has(strategy);
  // What the stored strategy means as a Local answer choice, or null when it is another shape (Hedge, Cascade, ...).
  const stored = localAnswerForStrategy(strategy);
  const picks = registry.selected
    .map((id) => registry.models.find((m) => m.id === id))
    .filter((m): m is NonNullable<typeof m> => Boolean(m));
  const multi = registry.routeMode === "multi";
  const cap = STRATEGY_CAPABILITIES[strategy];
  const short = picks.length < cap.minModels;
  // With Auto the router races two or more picked models in Multi mode, as the chat headline says.
  const runsTogether = together || (multi && strategy === "auto" && picks.length >= 2);

  return (
    <HudPanel
      title="Multi-model mode"
      hint={`${multi ? picks.length : 0} picked`}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <span className="label-xs text-muted-foreground">parallel</span>
          <Switch
            checked={together}
            onCheckedChange={(on) => {
              engine.setParallel(on);
              void setMultiStrategy(on ? "parallel" : "fallback");
            }}
            aria-label="Parallel execution"
          />
          <select
            aria-label="Local answer strategy"
            value={stored ?? ""}
            onChange={(event) => engine.setLocalAnswer(normaliseLocalAnswer(event.target.value))}
            className={SELECT_CLASS}
          >
            {stored === null ? (
              <option value="" disabled>
                Strategy: {cap.label}
              </option>
            ) : null}
            {(Object.keys(LOCAL_ANSWER_CAPABILITIES) as LocalAnswerStrategy[]).map((key) => {
              const choice = LOCAL_ANSWER_CAPABILITIES[key];
              return (
                <option key={key} value={key} disabled={!choice.wired && key !== stored}>
                  {ANSWER_WORDS[key]}
                  {choice.wired ? "" : ` - ${NOT_WIRED}`}
                </option>
              );
            })}
          </select>
        </div>
      }
    >
      <div className="space-y-3" data-multi-mode="">
        <p className="text-note text-muted-foreground">
          These are presets of the Multi strategy in Routing &amp; Modes above. Multi mode runs the
          picked models {runsTogether ? "together" : "one after another"} ({cap.label}).{" "}
          {stored ? LOCAL_ANSWER_CAPABILITIES[stored].note : cap.description}
        </p>
        <ToggleRow
          label="Answer with multiple models and reconcile"
          hint="A hard question goes to more than one model, and one answer is made of them"
          on={brain.settings.multiModel}
          onToggle={() => brainStore.toggleSetting("multiModel")}
        />
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="label-xs text-primary/80">
              Models picked for Multi ({multi ? picks.length : 0})
            </p>
            <div className="flex flex-wrap gap-2">
              {!multi ? (
                <Button size="sm" variant="outline" onClick={() => applySelectionMode("multi")}>
                  Use Multi mode
                </Button>
              ) : null}
              <Button
                size="sm"
                variant="outline"
                onClick={() => jump({ section: "chat", open: "usable" })}
              >
                Change picks
              </Button>
            </div>
          </div>
          {!multi ? (
            <p className="text-meta text-muted-foreground">
              Chat is not in Multi mode, so picks are not used to run models together. Choose Multi
              in Answering chat now to use them.
            </p>
          ) : picks.length === 0 ? (
            <p className="text-meta text-muted-foreground">
              No models are picked. Tick the models you want in Chat models you can use.
            </p>
          ) : (
            <ul className="space-y-1" aria-label="Models picked for Multi">
              {picks.map((model) => (
                <li key={model.id} className="flex items-center gap-2 text-sm">
                  <span className="truncate">{modelNameOf(model)}</span>
                  <StatusPill
                    label={model.type === "local" ? "This PC" : "Cloud"}
                    tone={model.type === "local" ? "primary" : "magenta"}
                  />
                </li>
              ))}
            </ul>
          )}
          {multi && picks.length > 0 && short ? (
            <p className="text-meta text-warning">
              {cap.label} needs {cap.minModels} models and {picks.length}{" "}
              {picks.length === 1 ? "is" : "are"} picked, so one model answers.
            </p>
          ) : null}
        </div>
      </div>
    </HudPanel>
  );
}
