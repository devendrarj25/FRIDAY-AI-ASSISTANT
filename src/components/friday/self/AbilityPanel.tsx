/** How well FRIDAY does each kind of work, from real runs; a kind that never ran says it is only a baseline. */
import { Target } from "lucide-react";
import { relativeTime } from "@/components/friday/tools/tool-model";
import { EmptyState, HudPanel, StatTile } from "@/components/friday/ui";
import { useCapabilityMatrix } from "@/lib/friday/self/use-self";

export function AbilityPanel({ now }: { now: number }) {
  const { scores, at } = useCapabilityMatrix();
  return (
    <HudPanel
      title="Measured ability"
      icon={Target}
      hint={at ? `updated ${relativeTime(at, now)}` : "declared baselines until real runs exist"}
    >
      {scores.length ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {scores.map((score) => (
            <StatTile
              key={score.domain}
              label={score.label}
              value={`${score.score}`}
              state={
                score.provisional
                  ? "baseline — no measured runs yet"
                  : `${score.successes}/${score.runs} verified`
              }
              tone={score.provisional ? "muted" : score.score >= 70 ? "accent" : "warning"}
            />
          ))}
        </div>
      ) : (
        <EmptyState
          icon={Target}
          title="Nothing measured yet"
          hint="Scores appear once FRIDAY has finished and checked real work."
        />
      )}
    </HudPanel>
  );
}
