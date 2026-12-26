/** Asks the task-planner toolkit for a day around today's events. */
import { useState } from "react";
import { toast } from "sonner";
import { invokeToolPack } from "@/lib/friday/brain/tool-forge";
import { timedEvents } from "@/lib/friday/connector-watch";

type Block = {
  from: string;
  to: string;
  title: string;
  taskId?: string;
  event?: boolean;
  why?: string;
  late?: boolean;
};
export type Plan = { blocks: Block[]; unplaced: { title: string; why: string }[]; answer: string };
type Answer = {
  ok: boolean;
  error?: string;
  value?: Partial<Plan> & { ok?: boolean; error?: string };
};

const two = (n: number) => String(n).padStart(2, "0");
const clock = (at: number) => `${two(new Date(at).getHours())}:${two(new Date(at).getMinutes())}`;

export function useDayPlan(now: number) {
  const [plan, setPlan] = useState<Plan | null>(null);
  const [busy, setBusy] = useState(false);
  const make = async () => {
    setBusy(true);
    try {
      // A calendar line names only its start: an hour is kept free for it.
      const events = timedEvents(now).map((event) => ({
        title: event.title,
        start: clock(event.at),
        end: clock(event.at + 3_600_000),
      }));
      const day = new Date(now);
      const evening = day.getHours() >= 17;
      const answer = (await invokeToolPack(
        "tools/productivity/task-planner",
        {
          action: "plan_day",
          ...(events.length ? { events } : {}),
          ...(evening ? { workEnd: "22:00" } : {}),
        },
        { allowDisabled: true },
      )) as Answer;
      const value = answer.value;
      if (!answer.ok || value?.ok === false || !value?.blocks)
        toast.error(value?.error || answer.error || "The day could not be planned.");
      else
        setPlan({
          blocks: value.blocks,
          unplaced: value.unplaced ?? [],
          answer: value.answer ?? "",
        });
    } finally {
      setBusy(false);
    }
  };
  return { plan, busy, make, close: () => setPlan(null) };
}
