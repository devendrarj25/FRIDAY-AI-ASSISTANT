/** Parts of FRIDAY's own desk (tasks, notes, books, sites) that answer like a skill: always there, asked in chat. */
import { MessageSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StatusPill } from "@/components/friday/ui";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { TIER_TONE } from "@/components/friday/tools/tool-model";
import type { SkillRow } from "@/lib/friday/brain/skill-router";

export function DeskSkills({
  skills,
  onAsk,
}: {
  skills: readonly SkillRow[];
  onAsk: (words: string) => void;
}) {
  if (!skills.length) return null;
  return (
    <details className="mt-3 border-t border-primary/15 pt-3 text-meta">
      <summary className="cursor-pointer rounded-ctl text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring">
        {skills.length} more are part of FRIDAY's own desk and are always there
      </summary>
      <ul className="mt-2 grid gap-x-6 md:grid-cols-2">
        {skills.map((skill) => (
          <li
            key={skill.id}
            className="flex items-center justify-between gap-3 border-b border-border/60 py-2"
          >
            <span className="min-w-0">
              <span className="flex flex-wrap items-center gap-2 text-foreground">
                {skill.name}
                <StatusPill label={skill.risk} tone={TIER_TONE[skill.risk]} />
              </span>
              <span className="block break-words text-note text-muted-foreground">
                {skill.summary}
              </span>
            </span>
            <Button
              size="sm"
              variant="outline"
              className={SMALL_BUTTON}
              aria-label={`Ask FRIDAY for ${skill.name}`}
              onClick={() => onAsk(`${skill.name}: `)}
            >
              <MessageSquare className="size-3" />
              Ask
            </Button>
          </li>
        ))}
      </ul>
    </details>
  );
}
