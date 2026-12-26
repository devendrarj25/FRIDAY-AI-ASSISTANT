/** One line that becomes a to-do. What FRIDAY read in it shows under the field before it is added. */
import { useMemo, useState } from "react";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { StatusPill } from "@/components/friday/ui";
import { personalDesk, type TaskExtra } from "@/lib/friday/personal-desk";
import { whenText } from "@/lib/friday/task-view";
import { readTaskLine, repeatWords } from "@/lib/friday/task-words";

export function QuickAdd({
  now,
  defaults = {},
  onAdded,
}: {
  now: number;
  /** What the list shown now already says ("Office" is open: it goes there). */
  defaults?: TaskExtra;
  onAdded?: (id: string) => void;
}) {
  const [text, setText] = useState("");
  const read = useMemo(() => (text.trim() ? readTaskLine(text, now) : null), [text, now]);

  const add = () => {
    const line = readTaskLine(text, Date.now());
    if (!line.title) {
      toast.message("Write what needs doing first");
      return;
    }
    const { title, dueAt, ...said } = line;
    const task = personalDesk.add(title, dueAt, {
      ...defaults,
      repeat: said.repeat,
      estimateMin: said.estimateMin,
      ...(said.priority === "normal" ? {} : { priority: said.priority }),
      ...(said.list ? { list: said.list } : {}),
      ...(said.project ? { project: said.project } : {}),
      ...(said.waitingOn ? { waitingOn: said.waitingOn } : {}),
    });
    setText("");
    onAdded?.(task.id);
  };

  return (
    <div className="space-y-1.5">
      <div className="flex gap-2">
        <Input
          value={text}
          placeholder="Add a to-do, e.g. call the bank tomorrow at 5pm · kal 5 baje bill bharna #Home"
          aria-label="New to-do"
          aria-describedby="todo-add-help"
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) add();
          }}
          className="h-8 text-sm"
        />
        <Button size="sm" onClick={add}>
          <Plus className="size-3.5" /> Add
        </Button>
      </div>
      <div id="todo-add-help" className="flex min-h-6 flex-wrap items-center gap-1.5 text-note">
        {read ? (
          <>
            <span className="text-foreground">{read.title || "…"}</span>
            {read.dueAt ? <StatusPill label={whenText(read.dueAt, now)} tone="primary" /> : null}
            {read.repeat ? <StatusPill label={repeatWords(read.repeat)} tone="primary" /> : null}
            {read.priority !== "normal" ? (
              <StatusPill
                label={read.priority}
                tone={read.priority === "high" ? "warning" : "muted"}
              />
            ) : null}
            {read.list || defaults.list ? (
              <StatusPill label={`List: ${read.list || defaults.list}`} tone="muted" />
            ) : null}
            {read.project || defaults.project ? (
              <StatusPill label={`Project: ${read.project || defaults.project}`} tone="muted" />
            ) : null}
            {read.waitingOn ? (
              <StatusPill label={`Waits for ${read.waitingOn}`} tone="muted" />
            ) : null}
            {read.estimateMin ? (
              <StatusPill label={`${read.estimateMin} min`} tone="muted" />
            ) : null}
          </>
        ) : (
          <span className="text-muted-foreground">
            A time, “har somvar”, “urgent”, #List, +Project, @Name and “takes 30 min” are read from
            the line.
          </span>
        )}
      </div>
    </div>
  );
}
