import { HudPanel } from "@/components/friday/ui";
import { Button } from "@/components/ui/button";
import {
  QUALITY_TARGETS,
  QUALITY_TARGET_LABELS,
  ROUTE_STRATEGY_LABELS,
  modelRegistry,
  type QualityTarget,
} from "@/lib/friday/model-registry";
import { STRATEGY_CAPABILITIES, setMultiStrategy } from "@/lib/friday/model-modes";
import {
  NOT_WIRED,
  QUALITY_TARGET_HINTS,
  modeWord,
  strategyChoices,
  strategyScopeNote,
} from "@/lib/friday/models-chat";
import { SELECT_CLASS } from "./chat/chat-bits";
import { useModelsJump } from "./use-models-jump";
import { useModelsPage } from "./use-models-page";

/**
 * Block "modes" (Chat). The two settings that shape how the router scores and runs models, the cost policy as
 * a read-only line (Limits owns it) and the order the rules apply in. Quality target and Multi strategy are edited here
 * and nowhere else; Settings > AI reads them out.
 */
export function RoutingModes() {
  const { registry, summary } = useModelsPage();
  const jump = useModelsJump();
  // In Multi only what the picked models can really run is offered; elsewhere every wired shape.
  const choices = strategyChoices(registry.routeMode === "multi" ? registry.selected.length : null);
  const current = STRATEGY_CAPABILITIES[registry.strategy];
  const scope = strategyScopeNote(registry.routeMode, registry.strategy);
  return (
    <HudPanel title="Routing & Modes" hint={`${modeWord(registry.routeMode)} mode`}>
      <div className="space-y-4 @container" data-routing-modes="">
        <div className="space-y-1.5">
          <label className="flex flex-wrap items-center gap-3 text-sm">
            <span className="w-32 shrink-0 text-muted-foreground">Quality target</span>
            <select
              aria-label="Quality target"
              value={registry.qualityTarget}
              onChange={(event) =>
                void modelRegistry.setQualityTarget(event.target.value as QualityTarget)
              }
              className={SELECT_CLASS}
            >
              {QUALITY_TARGETS.map((target) => (
                <option key={target} value={target}>
                  {QUALITY_TARGET_LABELS[target]}
                </option>
              ))}
            </select>
          </label>
          <p className="pl-0 text-meta text-muted-foreground @md:pl-[8.75rem]">
            {QUALITY_TARGET_HINTS[registry.qualityTarget]} It only adjusts the score between models
            the rules already allow.
          </p>
        </div>

        <div className="space-y-1.5">
          <label className="flex flex-wrap items-center gap-3 text-sm">
            <span className="w-32 shrink-0 text-muted-foreground">Multi strategy</span>
            <select
              aria-label="Multi strategy"
              value={registry.strategy}
              onChange={(event) =>
                void setMultiStrategy(event.target.value as typeof registry.strategy)
              }
              className={SELECT_CLASS}
            >
              {choices.map((c) => (
                <option
                  key={c.id}
                  value={c.id}
                  disabled={!c.selectable && c.id !== registry.strategy}
                >
                  {ROUTE_STRATEGY_LABELS[c.id]}
                  {c.wired
                    ? c.minModels > 1
                      ? ` (needs ${c.minModels} models)`
                      : ""
                    : ` - ${NOT_WIRED}`}
                </option>
              ))}
            </select>
          </label>
          <p className="text-meta text-muted-foreground @md:pl-[8.75rem]">
            {current.description}
            {current.wiredNote ? ` ${current.wiredNote}` : ""}
            {!current.wired ? ` ${NOT_WIRED}.` : ""}
          </p>
          {scope ? (
            <p className="flex flex-wrap items-center gap-2 text-meta text-warning @md:pl-[8.75rem]">
              <span>{scope}</span>
              <Button size="sm" variant="outline" onClick={() => setMultiStrategy("auto")}>
                Set strategy to Auto
              </Button>
            </p>
          ) : null}
        </div>

        <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <span>
            Cost policy: <span className="text-foreground">{summary.policyLabel}</span>.
          </span>
          <Button
            size="sm"
            variant="link"
            className="h-auto p-0"
            onClick={() => jump({ section: "limits", open: "cost" })}
          >
            Change it in Limits
          </Button>
        </p>

        <p data-precedence="" className="text-meta text-muted-foreground">
          Order of decisions: the privacy and billing rules come first and nothing overrides them,
          then your mode and picks, then the job you gave a model, then the quality target scores
          what is left.
        </p>
      </div>
    </HudPanel>
  );
}
