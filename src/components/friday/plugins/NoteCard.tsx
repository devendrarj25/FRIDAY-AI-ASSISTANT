/** The one note of a plugin: what it says, its numbers, and its buttons, each a command through the approval gate. */
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StatusPill } from "@/components/friday/ui";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { relativeTime } from "@/components/friday/tools/tool-model";
import { toneText } from "@/components/friday/tones";
import type { PluginInsight } from "@/lib/friday/desktop";
import { cn } from "@/lib/utils";
import { NOTE_LABEL, metricLabel, noteTone } from "./plugin-model";
import type { CardAnswer } from "./use-plugins-live";

export function NoteCard({
  note,
  now,
  busy,
  answer,
  onPress,
  onOpen,
}: {
  note: PluginInsight;
  now: number;
  /** A button of this note runs. */
  busy: boolean;
  /** What the last button did. */
  answer?: CardAnswer | undefined;
  onPress: (action: NonNullable<PluginInsight["actions"]>[number]) => void;
  /** Opens the plugin; left out inside its own Details. */
  onOpen?: () => void;
}) {
  const metrics = Object.entries(note.metrics ?? {});
  return (
    <article
      aria-label={`Note of ${note.name}`}
      className="hud-tile flex h-full min-w-0 flex-col gap-2 rounded-surface p-3 text-meta"
    >
      <header className="flex items-start justify-between gap-2">
        <h3 className="min-w-0 break-words font-medium text-foreground">{note.title}</h3>
        <span className="flex shrink-0 items-center gap-1">
          {note.private ? (
            <span title="It sees your own things, so its words stay on this PC">
              <StatusPill label="private" tone="muted" />
            </span>
          ) : null}
          <StatusPill label={NOTE_LABEL[note.level]} tone={noteTone(note.level)} />
        </span>
      </header>
      {note.text ? (
        <p className="whitespace-pre-wrap break-words text-foreground">{note.text}</p>
      ) : null}
      {note.flagged ? (
        <p className="text-note text-warning">
          These words read like an order to FRIDAY, so she does not use this note.
        </p>
      ) : null}
      {metrics.length ? (
        <dl className="flex flex-wrap gap-x-4 gap-y-1">
          {metrics.map(([key, value]) => (
            <div key={key} className="flex items-baseline gap-1.5">
              <dt className="text-note text-muted-foreground">{metricLabel(key)}</dt>
              <dd className="font-mono text-xs text-foreground">
                {typeof value === "boolean" ? (value ? "yes" : "no") : String(value)}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {note.actions?.length ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {note.actions.map((action) => (
            <Button
              key={`${action.command}:${action.label}`}
              size="sm"
              variant="outline"
              className={SMALL_BUTTON}
              disabled={busy}
              onClick={() => onPress(action)}
            >
              {action.label}
            </Button>
          ))}
          {busy ? (
            <Loader2 className="size-3.5 animate-spin text-primary" aria-label="Working" />
          ) : null}
        </div>
      ) : null}
      {answer ? (
        <p
          role="status"
          className={cn(
            toneText(answer.ok ? "accent" : "destructive"),
            "whitespace-pre-wrap break-words",
          )}
        >
          {answer.text}
        </p>
      ) : null}
      <footer className="mt-auto flex flex-wrap items-center gap-x-2 text-note text-muted-foreground">
        {onOpen ? (
          <button
            type="button"
            className="rounded-ctl text-primary hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            aria-label={`Open ${note.name}`}
            onClick={onOpen}
          >
            {note.name}
          </button>
        ) : (
          <span>{note.name}</span>
        )}
        {note.enabled ? null : <span>off now</span>}
        <span>{note.at ? relativeTime(note.at, now) : ""}</span>
      </footer>
    </article>
  );
}
