import { Button } from "@/components/ui/button";
import { STRATEGY_CAPABILITIES, setMultiStrategy } from "@/lib/friday/model-modes";
import { NOT_WIRED, strategyChoices } from "@/lib/friday/models-chat";
import { useModelRegistry } from "@/lib/friday/use-model-registry";
import { SELECT_CLASS } from "./chat-bits";
import { clearPicks } from "./chat-actions";

/**
 * The bar above the list in Multi mode: how many models are picked (live), the strategy that says how they run
 * together, and Clear. The strategy select offers only what the picks can really run: a strategy that needs more models
 * than are picked is listed apart and disabled with its number, and one no backend runs says "Not wired yet" and cannot
 * be chosen. It writes the one stored route strategy (the Routing & Modes select writes the same value).
 */
export function MultiBar() {
  const registry = useModelRegistry();
  const picks = registry.selected.length;
  const choices = strategyChoices(picks);
  const current = STRATEGY_CAPABILITIES[registry.strategy];
  const usable = choices.filter((c) => c.selectable || c.id === registry.strategy);
  const blocked = choices.filter((c) => !c.selectable && c.id !== registry.strategy);
  const overMax =
    current.fansOut && current.maxTogether > 0 && picks > current.maxTogether
      ? `${current.label} runs ${current.maxTogether} models at a time. The first ${current.maxTogether} picks are used and the rest back them up.`
      : "";
  return (
    <div
      data-multi-bar=""
      className="hud-tile flex flex-wrap items-center gap-x-3 gap-y-2 rounded-surface px-3 py-2"
    >
      <p role="status" aria-live="polite" className="text-sm font-medium">
        {picks} selected
      </p>
      <label className="flex items-center gap-2 text-meta text-muted-foreground">
        <span>Strategy</span>
        <select
          aria-label="Strategy for the picked models"
          value={registry.strategy}
          onChange={(event) =>
            void setMultiStrategy(event.target.value as typeof registry.strategy)
          }
          className={SELECT_CLASS}
        >
          {usable.map((c) => (
            <option key={c.id} value={c.id} disabled={!c.selectable}>
              {c.label}
              {c.wired ? "" : ` - ${NOT_WIRED}`}
            </option>
          ))}
          {blocked.length ? (
            <optgroup label="Needs more models">
              {blocked.map((c) => (
                <option key={c.id} value={c.id} disabled>
                  {c.label} - {c.reason}
                </option>
              ))}
            </optgroup>
          ) : null}
        </select>
      </label>
      <Button
        size="sm"
        variant="outline"
        disabled={picks === 0}
        title={picks === 0 ? "No model is picked" : undefined}
        onClick={() => clearPicks()}
      >
        Clear
      </Button>
      <p className="basis-full text-meta-sm text-muted-foreground">
        {current.description}
        {current.wiredNote ? ` ${current.wiredNote}` : ""}
        {!current.wired ? ` ${NOT_WIRED}.` : ""}
        {overMax ? ` ${overMax}` : ""}
      </p>
    </div>
  );
}
