import { Button } from "@/components/ui/button";
import { STRATEGY_CAPABILITIES } from "@/lib/friday/model-modes";
import { NOT_WIRED } from "@/lib/friday/models-chat";
import { useModelRegistry } from "@/lib/friday/use-model-registry";
import { useModelsJump } from "../use-models-jump";
import { clearPicks } from "./chat-actions";

/**
 * The bar above the list in Multi mode: how many models are picked (live), how they run together, and Clear. The
 * strategy is one stored value with one editor (Several at once), so here it is only read, with the way there.
 */
export function MultiBar() {
  const registry = useModelRegistry();
  const jump = useModelsJump();
  const picks = registry.selected.length;
  const current = STRATEGY_CAPABILITIES[registry.strategy];
  const short = current.minModels > picks && picks > 0;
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
      <p className="text-meta text-muted-foreground" data-multi-strategy={registry.strategy}>
        Strategy: <span className="text-foreground">{current.label}</span>{" "}
        <Button
          size="sm"
          variant="link"
          className="h-auto p-0"
          onClick={() => jump({ section: "chat", open: "modes" })}
        >
          Change it in Several at once
        </Button>
      </p>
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
        {short ? ` It needs ${current.minModels} models, so one answers now.` : ""}
        {overMax ? ` ${overMax}` : ""}
      </p>
    </div>
  );
}
