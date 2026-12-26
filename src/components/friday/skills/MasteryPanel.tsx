/** How good FRIDAY is at the skills she really used, from the one run log. A level is a filter of the list. */
import { ActivitySquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, HudPanel, LoadingState, MetricBar } from "@/components/friday/ui";
import { SummaryTiles } from "@/components/friday/capability/SummaryTiles";
import type { Page } from "@/components/friday/capability/capability-config";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { relativeTime } from "@/components/friday/tools/tool-model";
import { LEVELS, skillMastery } from "./skill-model";
import type { SkillsLive } from "./use-skills-live";

const SHOWN = 8;

export function MasteryPanel({ page }: { page: Page<SkillsLive> }) {
  const rows = page.rows.map((row) => ({ row, ...skillMastery(page.usage, row.id) }));
  const used = rows.filter((one) => one.runs).sort((a, b) => b.runs - a.runs);
  const overall = used.length
    ? Math.round(used.reduce((sum, one) => sum + one.mastery, 0) / used.length)
    : 0;
  return (
    <HudPanel title="Mastery" icon={ActivitySquare} hint="from real runs">
      {!page.supported ? (
        <EmptyState
          icon={ActivitySquare}
          title="Runs are counted by the desktop app"
          hint="Open FRIDAY on your PC to see how her skills do."
        />
      ) : !page.usage ? (
        <LoadingState label="Reading the run log…" rows={2} />
      ) : (
        <div className="space-y-4">
          <SummaryTiles
            label="Skills by level"
            tiles={LEVELS.map((level) => ({
              key: level,
              label: level,
              value: rows.filter((one) => one.level === level).length,
              state: level === "Untrained" ? "never used" : "skills",
              tone: level === "Expert" ? "accent" : level === "Untrained" ? "muted" : "primary",
              does: "Show these skills",
              onPress: () => {
                page.clearFilters();
                page.setFilters({ own: { level } });
                page.setSection("skills");
              },
            }))}
          />
          <MetricBar
            label="Overall mastery"
            value={overall}
            detail={
              used.length
                ? `the average of the ${used.length} ${used.length === 1 ? "skill" : "skills"} she used`
                : "no skill has run yet"
            }
            tone="accent"
          />
          {used.length ? (
            <ul className="space-y-2">
              {used.slice(0, SHOWN).map((one) => (
                <li key={one.row.id} className="flex items-end gap-3">
                  <div className="min-w-0 flex-1">
                    <MetricBar
                      label={one.row.name}
                      value={one.mastery}
                      detail={`${one.level} · ${one.runs} ${one.runs === 1 ? "run" : "runs"} · ${relativeTime(page.usage?.toolkits[one.row.id]?.lastAt ?? null, page.now)}`}
                      tone="accent"
                    />
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    className={SMALL_BUTTON}
                    aria-label={`Details: ${one.row.name}`}
                    onClick={() => page.openItem(one.row.id)}
                  >
                    Details
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-note text-muted-foreground">
              No skill has run yet. A level comes from how often one ran and how often it worked.
            </p>
          )}
        </div>
      )}
    </HudPanel>
  );
}
