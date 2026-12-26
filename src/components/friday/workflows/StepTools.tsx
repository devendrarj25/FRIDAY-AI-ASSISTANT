/** What can be done with one step: move it, copy it, put it into another list, remove it. */
import { ArrowDown, ArrowUp, Copy, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { moveStep, removeStep, type WorkflowStep } from "@/lib/friday/brain/workflow-model";
import { SELECT_CLASS } from "../tools/tool-args";
import { duplicateStep, moveInto, placeOf, placesFor } from "./step-edit";

const ICON_BUTTON = "size-7 p-0";

export function StepTools({
  step,
  steps,
  first,
  last,
  only,
  places = false,
  disabled = false,
  onSteps,
}: {
  step: WorkflowStep;
  steps: readonly WorkflowStep[];
  /** It is the first or last of its own list. */
  first: boolean;
  last: boolean;
  /** The workflow has no other step, so it cannot go. */
  only: boolean;
  /** Also offers the other lists it can move to. */
  places?: boolean;
  disabled?: boolean;
  onSteps: (steps: WorkflowStep[]) => void;
}) {
  const targets = places ? placesFor(steps, step.id) : [];
  const name = step.label.trim() || step.id;
  const tool = (label: string, Icon: typeof Copy, off: boolean, run: () => WorkflowStep[]) => (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      className={ICON_BUTTON}
      title={label}
      aria-label={`${label}: ${name}`}
      disabled={disabled || off}
      onClick={() => onSteps(run())}
    >
      <Icon className="size-3.5" />
    </Button>
  );
  return (
    <span className="flex shrink-0 items-center">
      {targets.length > 1 ? (
        <select
          aria-label={`Where ${name} stands`}
          title="Move it into another list"
          value={placeOf(steps, step.id)}
          disabled={disabled}
          className={`${SELECT_CLASS} mr-1 max-w-[11rem]`}
          onChange={(event) => {
            const to = targets.find((target) => target.key === event.target.value);
            if (to) onSteps(moveInto(steps, step.id, to.place));
          }}
        >
          {targets.map((target) => (
            <option key={target.key} value={target.key}>
              {target.label}
            </option>
          ))}
        </select>
      ) : null}
      {tool("Move up", ArrowUp, first, () => moveStep(steps, step.id, -1))}
      {tool("Move down", ArrowDown, last, () => moveStep(steps, step.id, 1))}
      {tool("Copy", Copy, false, () => duplicateStep(steps, step.id))}
      {tool("Remove", Trash2, only, () => removeStep(steps, step.id))}
    </span>
  );
}
