/** What a skill does: what is inside, what it needs from you, what to say, and how well it did so far. */
import { MessageSquare } from "lucide-react";
import type { ReactNode } from "react";
import { StatusPill } from "@/components/friday/ui";
import type { Page } from "@/components/friday/capability/capability-config";
import type { CapabilityView } from "@/components/friday/capability/capability-model";
import { permissionLines, relativeTime } from "@/components/friday/tools/tool-model";
import { KIND_HINT, KIND_LABEL, fieldsOf, skillMastery } from "./skill-model";
import type { SkillsLive } from "./use-skills-live";

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-1.5">
      <h3 className="label-xs text-primary">{title}</h3>
      {children}
    </section>
  );
}

export function SkillOverview({ row, page }: { row: CapabilityView; page: Page<SkillsLive> }) {
  const skill = page.extra.skillOf(row.id);
  const kind = skill?.kind;
  const done = skillMastery(page.usage, row.id);
  const lastAt = page.usage?.toolkits[row.id]?.lastAt ?? null;
  const required = new Set(skill?.params?.required ?? []);
  const fields = Object.entries(fieldsOf(skill)) as [string, { description?: string }][];
  const phrases = (row.phrases.length ? row.phrases : (skill?.phrases ?? [])).slice(0, 8);
  return (
    <div className="space-y-4 text-meta">
      {row.description && row.description !== row.summary ? (
        <p className="whitespace-pre-wrap break-words text-foreground">{row.description}</p>
      ) : null}
      {kind ? (
        <p className="flex flex-wrap items-center gap-2 text-muted-foreground">
          <StatusPill label={KIND_LABEL[kind]} tone="primary" />
          {KIND_HINT[kind]}.
        </p>
      ) : null}
      {skill?.parts?.length ? (
        <Part title={`What is inside (${skill.parts.length})`}>
          <ul className="flex flex-wrap gap-x-3 gap-y-1 text-foreground">
            {skill.parts.map((part) => (
              <li key={part.id}>{part.name}</li>
            ))}
          </ul>
        </Part>
      ) : null}
      {phrases.length ? (
        <Part title="You can say">
          <ul className="flex flex-wrap gap-1.5">
            {phrases.map((phrase) => (
              <li key={phrase}>
                <button
                  type="button"
                  title="Put it in the chat box"
                  className="friday-btn inline-flex items-center gap-1.5 rounded-ctl border border-primary/25 px-2 py-0.5 text-left text-note text-foreground transition-colors hover:border-primary/40 hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  onClick={() => page.askWords(phrase.replace(/[{}]/g, ""))}
                >
                  <MessageSquare className="size-3 shrink-0 text-primary" aria-hidden="true" />
                  {phrase.replace(/[{}]/g, "")}
                </button>
              </li>
            ))}
          </ul>
        </Part>
      ) : null}
      {fields.length ? (
        <Part title={required.size ? "What it needs from you" : "What you can tell it"}>
          <ul
            className={
              // Bare names stand beside each other; a field with words of its own has a line.
              fields.some(([, field]) => field.description)
                ? "space-y-0.5"
                : "flex flex-wrap gap-x-3 gap-y-1"
            }
          >
            {fields.map(([name, field]) => (
              <li key={name} className="break-words text-foreground">
                <span className="font-mono text-xs">{name}</span>
                {required.size && !required.has(name) ? " (if you like)" : ""}
                {field.description ? (
                  <span className="text-note text-muted-foreground"> {field.description}</span>
                ) : null}
              </li>
            ))}
          </ul>
        </Part>
      ) : null}
      <Part title="How well it does">
        <p className="text-foreground">
          {done.runs
            ? `${done.level}, ${done.mastery}% after ${done.runs} ${done.runs === 1 ? "run" : "runs"}; last used ${relativeTime(lastAt, page.now)}.`
            : "Not used yet, so there is nothing to say."}
        </p>
      </Part>
      <Part title="What it may do">
        <ul className="list-disc space-y-0.5 pl-4 text-foreground">
          {permissionLines(row).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </Part>
      {row.requires.length ? (
        <Part title="What it needs on this PC">
          <p className="text-foreground">{row.requires.join(", ")}</p>
        </Part>
      ) : null}
    </div>
  );
}
