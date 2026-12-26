/** Work that went well the same way several times: FRIDAY can make a skill of it, after your yes. */
import { useMemo, useState } from "react";
import { Loader2, Repeat } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { EmptyState, HudPanel } from "@/components/friday/ui";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { relativeTime } from "@/components/friday/tools/tool-model";
import {
  forgeLearnedSkill,
  learnedSkillCandidates,
  type LearnedSkillCandidate,
  type SkillManifest,
} from "@/lib/friday/brain/skill-forge";
import { useLedger } from "@/lib/friday/self/use-self";

const SHOWN = 6;

export function HabitsPanel({
  installed,
  supported,
  now,
  onMade,
}: {
  installed: SkillManifest[];
  supported: boolean;
  now: number;
  onMade: (id: string) => unknown;
}) {
  const { tasks } = useLedger();
  // The habits are read again whenever a task ended.
  const habits = useMemo(
    () => (tasks ? learnedSkillCandidates(installed) : []),
    [tasks, installed],
  );
  const [making, setMaking] = useState<string | null>(null);

  const make = async (habit: LearnedSkillCandidate) => {
    setMaking(habit.approach);
    try {
      const run = await forgeLearnedSkill(habit);
      if (run.stage !== "done") {
        toast.error(run.error || "The skill could not be written.");
        return;
      }
      toast.success(run.summary || "The skill is installed.");
      await onMade(run.toolId ?? "");
    } catch (failure) {
      toast.error(failure instanceof Error ? failure.message : "The skill could not be written.");
    } finally {
      setMaking(null);
    }
  };

  return (
    <HudPanel
      title="Worth a skill"
      icon={Repeat}
      hint="work that went well the same way, again and again"
    >
      {habits.length ? (
        <ul className="divide-y divide-border/60 text-meta">
          {habits.slice(0, SHOWN).map((habit) => (
            <li
              key={habit.approach}
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2"
            >
              <span className="min-w-0 flex-1 basis-60">
                <span className="block break-words text-foreground">{habit.title}</span>
                <span className="text-note text-muted-foreground">
                  worked {habit.count} times · last {relativeTime(habit.lastAt, now)}
                </span>
              </span>
              <Button
                size="sm"
                variant="outline"
                className={SMALL_BUTTON}
                disabled={!supported || making !== null}
                aria-label={`Make a skill of ${habit.title}`}
                onClick={() => make(habit)}
              >
                {making === habit.approach ? <Loader2 className="size-3 animate-spin" /> : null}
                Make a skill
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState
          icon={Repeat}
          title="No habit yet"
          hint="When the same kind of work goes well three times in a month, it shows here."
        />
      )}
    </HudPanel>
  );
}
