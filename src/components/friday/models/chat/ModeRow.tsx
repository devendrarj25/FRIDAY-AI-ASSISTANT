import { TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/friday/ui";
import {
  MANUAL_FALLBACKS,
  MANUAL_FALLBACK_HINTS,
  MANUAL_FALLBACK_LABELS,
  SELECTION_MODES,
  selectionMode,
  setManualFallbackPolicy,
  setMultiStrategy,
} from "@/lib/friday/model-modes";
import { choiceOf, type ManualFallback } from "@/lib/friday/model-registry";
import {
  coolingCount,
  modeWord,
  showsManualFallback,
  strategyScopeNote,
} from "@/lib/friday/models-chat";
import { useModelRegistry } from "@/lib/friday/use-model-registry";
import { FieldRow, SELECT_CLASS, SameSetting } from "./chat-bits";
import { chooseMode, clearPicks } from "./chat-actions";
import type { ChatSelection } from "./use-chat-selection";

/**
 * Model choice: the six selection modes, drawn from `SELECTION_MODES` (never a hand-written list) and written through
 * `applySelectionMode`, which trims or clears the picks the new mode cannot use. Under it: the mode's own one-line
 * explanation, what will really happen now (`resolveSelection`, the router's preview), the manual fallback policy (only
 * in Manual) and a warning line only when something is true. Chat and Voice draw this same row, each for its own choice.
 */
export function ModeRow({ selection }: { selection: ChatSelection }) {
  const registry = useModelRegistry();
  const { resolution, validation, surface } = selection;
  const choice = choiceOf(registry, surface);
  const picks = choice.ids.length;
  const spec = selectionMode(choice.mode);
  const cooling = coolingCount(registry.models);
  const scopeNote = strategyScopeNote(choice.mode, choice.strategy);
  // Auto and Hybrid ignore picks, so a left-over pick only misleads. Local only and Cloud only read them as a narrowing
  // of the pool, and no list below can edit them there: Clear picks is the way back to the whole pool.
  const leftoverPicks = spec.picks.use === "none" && picks > 0;
  const narrowingPicks = spec.picks.use === "restrict" && picks > 0;
  const lines = resolution ? resolution.lines : [];

  return (
    <FieldRow label="Model choice">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <SegmentedControl
          label={surface === "voice" ? "Model choice for voice" : "Model choice"}
          value={choice.mode}
          options={SELECTION_MODES.map((mode) => ({ id: mode.id, label: mode.label }))}
          className="friday-seg-wrap w-fit max-w-full flex-wrap"
          onChange={(mode) => void chooseMode(mode, surface)}
        />
      </div>
      <p data-mode-description="" className="text-sm text-muted-foreground">
        {spec.description}
      </p>
      {surface === "chat" ? <SameSetting where="the chat dock menu" className="block" /> : null}
      {resolution ? (
        <div data-what-will-happen="" className="space-y-0.5">
          <p className="text-sm text-foreground">{resolution.headline}</p>
          <ul className="space-y-0.5 text-meta text-muted-foreground">
            {lines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {showsManualFallback(choice.mode) ? (
        <div data-manual-fallback="" className="space-y-1 pt-1">
          <label className="flex flex-wrap items-center gap-2 text-meta text-muted-foreground">
            <span>If the picked model cannot answer</span>
            <select
              aria-label={
                surface === "voice" ? "Manual fallback policy for voice" : "Manual fallback policy"
              }
              value={choice.manualFallback}
              onChange={(event) =>
                void setManualFallbackPolicy(event.target.value as ManualFallback, { surface })
              }
              className={SELECT_CLASS}
            >
              {MANUAL_FALLBACKS.map((policy) => (
                <option key={policy} value={policy}>
                  {MANUAL_FALLBACK_LABELS[policy]}
                </option>
              ))}
            </select>
          </label>
          <p className="text-meta-sm text-muted-foreground">
            {MANUAL_FALLBACK_HINTS[choice.manualFallback]}
          </p>
        </div>
      ) : null}

      <div className="space-y-1" role="status" data-chat-warnings="">
        {validation.problems.map((line) => (
          <p key={line} className="flex items-start gap-1.5 text-meta text-destructive">
            <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            {line}
          </p>
        ))}
        {validation.warnings.map((line) => (
          <p key={line} className="flex items-start gap-1.5 text-meta text-warning">
            <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            {line}
          </p>
        ))}
        {leftoverPicks || narrowingPicks ? (
          <p className="flex flex-wrap items-center gap-2 text-meta text-muted-foreground">
            {narrowingPicks ? (
              <span data-narrowing-picks="">
                {picks} picked {picks === 1 ? "model" : "models"} narrow {modeWord(choice.mode)} to{" "}
                {picks === 1 ? "it" : "them"}.
              </span>
            ) : null}
            <Button size="sm" variant="outline" onClick={() => clearPicks(surface)}>
              Clear picks
            </Button>
          </p>
        ) : null}
        {scopeNote ? (
          <p className="flex flex-wrap items-center gap-2 text-meta text-warning">
            <span className="flex items-start gap-1.5">
              <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              {scopeNote}
            </span>
            <Button
              size="sm"
              variant="outline"
              onClick={() => setMultiStrategy("auto", { surface })}
            >
              Set strategy to Auto
            </Button>
          </p>
        ) : null}
        {selection.privateTarget ? (
          <p className="flex items-start gap-1.5 text-meta text-warning">
            <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            The Private quality target is on: chat stays on this PC and no cloud model answers.
          </p>
        ) : null}
        {selection.killSwitch ? (
          <p className="flex items-start gap-1.5 text-meta text-destructive">
            <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            The emergency kill switch is on: no paid model can answer.
          </p>
        ) : null}
        {cooling > 0 ? (
          <p className="text-meta text-warning">
            {cooling} {cooling === 1 ? "model is" : "models are"} cooling down and skipped for now.
          </p>
        ) : null}
      </div>
    </FieldRow>
  );
}
