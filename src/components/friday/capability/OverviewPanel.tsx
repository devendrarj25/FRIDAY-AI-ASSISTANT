/** What an item does and how to use it: what it may do in plain words, what it needs, and how to ask for it. */
import { MessageSquare } from "lucide-react";
import { permissionLines } from "../tools/tool-model";
import type { CapabilityView } from "./capability-model";

export function OverviewPanel({
  row,
  onAsk,
}: {
  row: CapabilityView;
  /** Puts a sentence in the chat box; nothing is sent. */
  onAsk: (phrase: string) => void;
}) {
  const phrases = row.phrases.slice(0, 8);
  const parts = row.single ? [] : row.actions;
  return (
    <div className="space-y-4 text-meta">
      {row.description && row.description !== row.summary ? (
        <p className="whitespace-pre-wrap break-words text-foreground">{row.description}</p>
      ) : null}
      {phrases.length ? (
        <section className="space-y-1.5">
          <h3 className="label-xs text-primary">You can say</h3>
          <ul className="flex flex-wrap gap-1.5">
            {phrases.map((phrase) => (
              <li key={phrase}>
                <button
                  type="button"
                  title="Put it in the chat box"
                  className="friday-btn inline-flex items-center gap-1.5 rounded-ctl border border-primary/25 px-2 py-0.5 text-left text-note text-foreground transition-colors hover:border-primary/40 hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  onClick={() => onAsk(phrase)}
                >
                  <MessageSquare className="size-3 shrink-0 text-primary" aria-hidden="true" />
                  {phrase}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {parts.length ? (
        <section className="space-y-1.5">
          <h3 className="label-xs text-primary">What it does</h3>
          <ul className="divide-y divide-border/60">
            {parts.map((part) => (
              <li key={part.key} className="flex flex-wrap gap-x-3 py-1.5">
                <span className="w-40 shrink-0 break-words font-mono text-xs text-foreground">
                  {part.name}
                </span>
                <span className="min-w-0 flex-1 break-words text-note text-muted-foreground">
                  {part.summary || "—"}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <section className="space-y-1.5">
        <h3 className="label-xs text-primary">What it may do</h3>
        <ul className="list-disc space-y-0.5 pl-4 text-foreground">
          {permissionLines(row).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </section>
      {row.requires.length ? (
        <section className="space-y-1.5">
          <h3 className="label-xs text-primary">What it needs</h3>
          <p className="text-foreground">{row.requires.join(", ")}</p>
        </section>
      ) : null}
    </div>
  );
}
