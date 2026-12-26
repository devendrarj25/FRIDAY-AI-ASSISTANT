/** The plugins behind an event or a permission, each opening its Details; one that is off is dimmed. */
import { useState } from "react";
import type { DesktopPlugin } from "@/lib/friday/desktop";
import { cn } from "@/lib/utils";

/** Chips shown before "and N more"; the ones that are on come first. */
const SHOWN = 8;

export function PluginChips({
  plugins,
  onOpen,
  none,
}: {
  plugins: readonly DesktopPlugin[];
  onOpen: (id: string) => void;
  /** Said when there is none. */
  none: string;
}) {
  const [all, setAll] = useState(false);
  const sorted = [...plugins].sort((a, b) => Number(b.enabled) - Number(a.enabled));
  const shown = all ? sorted : sorted.slice(0, SHOWN);
  if (!plugins.length) return <span className="text-note text-muted-foreground">{none}</span>;
  return (
    <ul className="flex flex-wrap gap-1.5">
      {shown.map((plugin) => (
        <li key={plugin.id}>
          <button
            type="button"
            title={plugin.enabled ? "On. Open its Details" : "Off. Open its Details"}
            className={cn(
              "friday-btn rounded-ctl border border-primary/25 px-2 py-0.5 text-note transition-colors hover:border-primary/40 hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
              plugin.enabled ? "text-foreground" : "text-muted-foreground",
            )}
            onClick={() => onOpen(plugin.id)}
          >
            {plugin.name}
            {plugin.enabled ? "" : " (off)"}
          </button>
        </li>
      ))}
      {sorted.length > shown.length ? (
        <li>
          <button
            type="button"
            className="rounded-ctl px-1 py-0.5 text-note text-primary hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            onClick={() => setAll(true)}
          >
            and {sorted.length - shown.length} more
          </button>
        </li>
      ) : null}
    </ul>
  );
}
