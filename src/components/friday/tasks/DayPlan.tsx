/** A proposal for the day around its events, made by the task-planner toolkit. Nothing changes until it is kept. */
import { CalendarRange, Check, Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { StatusPill } from "@/components/friday/ui";
import { isDesktopApp } from "@/lib/friday/desktop";
import { personalDesk } from "@/lib/friday/personal-desk";
import { dayKey } from "@/lib/friday/task-view";
import type { Plan } from "./use-day-plan";

export function PlanButton({
  busy,
  onPress,
  open,
}: {
  busy: boolean;
  onPress: () => void;
  open: number;
}) {
  return (
    <Button
      size="sm"
      variant="outline"
      className={SMALL_BUTTON}
      disabled={busy || !isDesktopApp() || !open}
      title={
        !isDesktopApp()
          ? "Planning needs the FRIDAY desktop app"
          : open
            ? "Fit the open to-dos around today's events"
            : "There is no open to-do to plan"
      }
      onClick={onPress}
    >
      {busy ? (
        <Loader2 className="size-3.5 animate-spin" />
      ) : (
        <CalendarRange className="size-3.5" />
      )}
      Plan my day
    </Button>
  );
}

export function DayPlanView({
  plan,
  onClose,
  now,
}: {
  plan: Plan;
  onClose: () => void;
  now: number;
}) {
  const placed = plan.blocks.filter((block) => block.taskId);
  return (
    <section
      aria-label="Plan of the day"
      className="mb-3 space-y-2 rounded-surface border border-primary/25 bg-primary/5 p-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="label-xs text-primary">A plan for today</h3>
        <span className="text-meta text-muted-foreground">a proposal, nothing is changed</span>
        <span className="ml-auto flex gap-1.5">
          {placed.length ? (
            <Button
              size="sm"
              className={SMALL_BUTTON}
              onClick={() => {
                for (const block of placed) personalDesk.edit(block.taskId!, { day: dayKey(now) });
                toast.success(`${placed.length} to-dos are planned for today.`);
                onClose();
              }}
            >
              <Check className="size-3.5" /> Keep this plan
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" className={SMALL_BUTTON} onClick={onClose}>
            <X className="size-3.5" /> Close
          </Button>
        </span>
      </div>
      {plan.blocks.length ? (
        <ol className="space-y-1 text-sm">
          {plan.blocks.map((block, index) => (
            <li key={index} className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-meta text-muted-foreground">
                {block.from}–{block.to}
              </span>
              <span className="min-w-0 break-words">{block.title}</span>
              {block.event ? <StatusPill label="event" tone="muted" /> : null}
              {block.late ? <StatusPill label="after its due time" tone="warning" /> : null}
            </li>
          ))}
        </ol>
      ) : (
        <p className="text-sm text-muted-foreground">{plan.answer}</p>
      )}
      {plan.unplaced.length ? (
        <p className="text-meta text-muted-foreground">
          Did not fit: {plan.unplaced.map((one) => `${one.title} (${one.why})`).join("; ")}
        </p>
      ) : null}
    </section>
  );
}
