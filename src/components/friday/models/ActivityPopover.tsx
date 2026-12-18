import { useEffect, useMemo, useSyncExternalStore } from "react";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { StatusPill } from "@/components/friday/ui";
import { isJobActive } from "@/lib/friday/models-engine";
import { ACTIVITY_TILE_ID, activityPopover } from "@/lib/friday/models-strip";
import { ActivityLog } from "./blocks/ActivityLog";
import { TransferQueue } from "./blocks/TransferQueue";
import { useModelsPage } from "./use-models-page";

const tileElement = () =>
  typeof document === "undefined" ? null : document.getElementById(ACTIVITY_TILE_ID);

/**
 * The transfer queue and the model activity log, in one popover anchored to the strip's Activity tile. It opens
 * from the tile and from /models?open=activity, floats over the page (no layout shift) and closes with Esc or
 * a click outside. Nothing else on the page lists transfers or the log.
 */
export function ActivityPopover() {
  const open = useSyncExternalStore(
    activityPopover.subscribe,
    activityPopover.getSnapshot,
    () => false,
  );
  const { state, isOpenById, setBlockOpen } = useModelsPage();
  const deepLinked = isOpenById("activity");

  // /models?open=activity opens the popover once; the saved flag is cleared so a reload does not reopen it.
  useEffect(() => {
    if (!deepLinked) return;
    activityPopover.set(true);
    setBlockOpen("activity", false);
  }, [deepLinked, setBlockOpen]);

  const anchor = useMemo(
    () => ({
      current: {
        getBoundingClientRect: () => (tileElement() ?? document.body).getBoundingClientRect(),
      },
    }),
    [],
  );
  const running = state.jobs.filter((j) => isJobActive(j.phase)).length;

  return (
    <Popover open={open} onOpenChange={activityPopover.set}>
      <PopoverAnchor virtualRef={anchor} />
      <PopoverContent
        align="end"
        side="bottom"
        sideOffset={8}
        role="dialog"
        aria-label="Activity"
        data-models-activity=""
        className="max-h-[min(36rem,calc(100vh-8rem))] w-[26rem] max-w-[calc(100vw-2rem)] space-y-4 overflow-y-auto p-4"
        onInteractOutside={(event) => {
          // A press on the Activity tile toggles the popover itself; closing here too would reopen it.
          const target = event.target as Node | null;
          if (target && tileElement()?.contains(target)) event.preventDefault();
        }}
        onCloseAutoFocus={(event) => {
          const tile = tileElement();
          if (!tile) return;
          event.preventDefault();
          tile.focus();
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">Activity</h2>
          <StatusPill
            label={running > 0 ? `${running} running` : "idle"}
            tone={running > 0 ? "primary" : "muted"}
          />
        </div>
        <TransferQueue />
        <ActivityLog />
        <p className="text-meta-sm text-muted-foreground">Esc closes this.</p>
      </PopoverContent>
    </Popover>
  );
}
