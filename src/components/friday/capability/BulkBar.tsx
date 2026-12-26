/** Ticks for the rows a list shows, and what to do with the ticked ones. The page owns the work and its questions. */
import { Fragment } from "react";
import { Loader2, X, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { SMALL_BUTTON } from "../tools/tool-button";

export type BulkAction = {
  key: string;
  label: string;
  icon: LucideIcon;
  run: () => void;
  /** Works on the ticked rows, so it waits for one. */
  ticked?: boolean;
  /** Drawn filled while rows are ticked: the usual next step. */
  main?: boolean;
  /** Not now, and why. */
  waits?: string;
  title?: string;
  /** Starts a new group, after a thin line. */
  apart?: boolean;
  /** At the far end, without a border: a step back, not a step on. */
  end?: boolean;
};

export function BulkBar({
  label,
  shown,
  selected,
  hidden,
  allShownSelected,
  onSelectShown,
  onClearSelection,
  actions,
  busy,
  disabled,
}: {
  label: string;
  /** Rows the filters show now. */
  shown: number;
  /** Rows ticked, across filters. */
  selected: number;
  /** Ticked rows the filters do not show. */
  hidden: number;
  allShownSelected: boolean;
  onSelectShown: (checked: boolean) => void;
  onClearSelection: () => void;
  actions: readonly BulkAction[];
  /** The key of the action that runs now. */
  busy: string | null;
  disabled: boolean;
}) {
  const off = disabled || busy !== null;
  return (
    <div
      className="flex flex-wrap items-center gap-2 rounded-ctl border border-primary/15 bg-surface/40 px-2 py-1.5"
      role="toolbar"
      aria-label={label}
    >
      <label className="flex items-center gap-2 text-meta text-muted-foreground">
        <Checkbox
          checked={shown > 0 && allShownSelected}
          onCheckedChange={(next) => onSelectShown(next === true)}
          disabled={off || shown === 0}
          aria-label="Select all shown"
        />
        <span>
          {selected
            ? `${selected} selected${hidden ? `, ${hidden} hidden by filters` : ""}`
            : "Select all shown"}
        </span>
      </label>
      {selected ? (
        <Button
          size="sm"
          variant="ghost"
          className={SMALL_BUTTON}
          disabled={off}
          onClick={(event) => {
            // This button goes away with the ticks: the keyboard stays on the bar.
            event.currentTarget.parentElement
              ?.querySelector<HTMLElement>('[role="checkbox"]')
              ?.focus();
            onClearSelection();
          }}
        >
          <X className="size-3.5" />
          Clear selection
        </Button>
      ) : null}
      {actions.map((action, index) => {
        const variant = action.end ? "ghost" : action.main && selected ? "default" : "outline";
        return (
          <Fragment key={action.key}>
            {index === 0 || action.apart ? (
              <span className="mx-1 hidden h-4 w-px bg-border sm:block" aria-hidden="true" />
            ) : null}
            {/* A disabled button shows no tooltip, so the reason sits on its wrapper. */}
            <span
              className={action.end ? "ml-auto inline-flex" : "inline-flex"}
              title={
                action.waits ?? (action.ticked && !selected ? "Tick at least one first" : undefined)
              }
            >
              <Button
                size="sm"
                variant={variant}
                className={SMALL_BUTTON}
                disabled={off || Boolean(action.waits) || (action.ticked === true && !selected)}
                title={
                  action.waits ??
                  (action.ticked && !selected ? "Tick at least one first" : action.title)
                }
                onClick={() => action.run()}
              >
                {busy === action.key ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <action.icon className="size-3.5" />
                )}
                {action.label}
              </Button>
            </span>
          </Fragment>
        );
      })}
    </div>
  );
}
