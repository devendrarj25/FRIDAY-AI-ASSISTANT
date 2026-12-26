/** The ready lists: what is in each, and one press that puts it on the to-do list. */
import { ClipboardList, Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { StatusPill } from "@/components/friday/ui";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import type { DeskTask } from "@/lib/friday/personal-desk";
import { READY_LISTS, missingOf, startReadyList } from "@/lib/friday/ready-lists";

export function ReadyLists({
  open,
  onClose,
  tasks,
  onStarted,
}: {
  open: boolean;
  onClose: () => void;
  tasks: readonly DeskTask[];
  /** Opens the list the tasks went to. */
  onStarted: (list: string) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Ready lists</DialogTitle>
          <DialogDescription>
            Added to your own list, with dates and repeats you can change afterwards.
          </DialogDescription>
        </DialogHeader>
        <ul className="min-h-0 space-y-2 overflow-y-auto pr-1">
          {READY_LISTS.map((entry) => {
            const missing = missingOf(entry, tasks).length;
            return (
              <li key={entry.id} className="hud-tile rounded-surface p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <ClipboardList className="size-4 shrink-0 text-primary" aria-hidden="true" />
                  <span className="min-w-0 text-sm text-foreground">{entry.name}</span>
                  <StatusPill label={`${entry.items.length} to-dos`} tone="muted" />
                  <Button
                    size="sm"
                    variant="outline"
                    className={`${SMALL_BUTTON} ml-auto`}
                    disabled={!missing}
                    title={missing ? undefined : "All of it is on your list already"}
                    aria-label={`Add ${entry.name}`}
                    onClick={() => {
                      const added = startReadyList(entry);
                      toast.success(`${added.length} to-dos added to “${entry.list}”.`);
                      onStarted(entry.list);
                    }}
                  >
                    <Plus className="size-3.5" />
                    {missing === entry.items.length
                      ? "Add"
                      : missing
                        ? `Add ${missing} missing`
                        : "Added"}
                  </Button>
                </div>
                <p className="mt-1 text-meta text-muted-foreground">{entry.about}</p>
                <p className="mt-1 text-meta-sm text-muted-foreground">
                  {entry.items.map((item) => item.title).join(" · ")}
                </p>
              </li>
            );
          })}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
