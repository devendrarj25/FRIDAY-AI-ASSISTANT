/**
 * The Tools page's bulk bar: select what is shown, then turn it on or off in one batch write
 * (`setCapabilitiesEnabled`, one IPC call, one `capabilities:changed`). The page owns the plan and the
 * confirmation; this bar only names the choices.
 */
import {
  Loader2,
  PowerOff,
  RotateCcw,
  ShieldCheck,
  ToggleLeft,
  ToggleRight,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import type { BulkKind } from "./tool-model";
import { smallButton } from "./tool-button";

export function ToolBulkBar({
  shown,
  selected,
  hidden,
  allShownSelected,
  onSelectShown,
  onClearSelection,
  onBulk,
  onRestore,
  busy,
  disabled,
  safeWaiting = false,
}: {
  /** Rows the filters show now. */
  shown: number;
  /** Rows ticked, across filters. */
  selected: number;
  /** Ticked rows the filters do not show. */
  hidden: number;
  allShownSelected: boolean;
  onSelectShown: (checked: boolean) => void;
  onClearSelection: () => void;
  onBulk: (kind: BulkKind) => void;
  onRestore: () => void;
  busy: BulkKind | "restore" | null;
  disabled: boolean;
  /** The kernel has not reported its tool tiers yet: which kernel-backed actions are safe is not known. */
  safeWaiting?: boolean;
}) {
  const spin = (kind: BulkKind | "restore") =>
    busy === kind ? <Loader2 className="size-3.5 animate-spin" /> : null;
  const off = disabled || busy !== null;
  return (
    <div
      className="flex flex-wrap items-center gap-2 rounded-ctl border border-primary/15 bg-surface/40 px-2 py-1.5"
      role="toolbar"
      aria-label="Turn tools on or off in bulk"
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
          className="h-7 px-2 text-note"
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
      <span className="mx-1 hidden h-4 w-px bg-border sm:block" aria-hidden="true" />
      <Button
        size="sm"
        variant={selected ? "default" : "outline"}
        className={smallButton(selected ? "default" : "outline")}
        disabled={off || selected === 0}
        onClick={() => onBulk("on-selected")}
      >
        {spin("on-selected") ?? <ToggleRight className="size-3.5" />}
        Turn on selected
      </Button>
      <Button
        size="sm"
        variant="outline"
        className="h-7 px-2 text-note"
        disabled={off || selected === 0}
        onClick={() => onBulk("off-selected")}
      >
        {spin("off-selected") ?? <ToggleLeft className="size-3.5" />}
        Turn off selected
      </Button>
      <span className="mx-1 hidden h-4 w-px bg-border sm:block" aria-hidden="true" />
      {/* A disabled button shows no tooltip, so the reason sits on its wrapper while the tiers are read. */}
      <span
        className="inline-flex"
        title={
          safeWaiting ? "Reading kernel tiers… Turn on all safe waits until they arrive" : undefined
        }
      >
        <Button
          size="sm"
          variant="outline"
          className="h-7 px-2 text-note"
          disabled={off || safeWaiting}
          title={
            safeWaiting
              ? "Waits until the kernel reports its tool tiers, so no safe action is missed"
              : "Turns on every safe action of every toolkit; write and exec actions are left as they are"
          }
          onClick={() => onBulk("on-safe")}
        >
          {spin("on-safe") ?? <ShieldCheck className="size-3.5" />}
          Turn on all safe
        </Button>
      </span>
      <Button
        size="sm"
        variant="outline"
        className="h-7 px-2 text-note"
        disabled={off}
        title="Turns off every action of every toolkit"
        onClick={() => onBulk("off-all")}
      >
        {spin("off-all") ?? <PowerOff className="size-3.5" />}
        Turn off all
      </Button>
      <Button
        size="sm"
        variant="ghost"
        className="ml-auto h-7 px-2 text-note"
        disabled={off}
        title="Every toolkit and action back to how FRIDAY ships it"
        onClick={() => onRestore()}
      >
        {spin("restore") ?? <RotateCcw className="size-3.5" />}
        Restore defaults
      </Button>
    </div>
  );
}
