/** The Ready-made tab: sets for common purposes. One press makes the set; its files are found by name and ticked. */
import { useState } from "react";
import { BookMarked, Loader2, Lock, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, HudPanel, LoadingState, StatusPill } from "@/components/friday/ui";
import type { CollectionStarter } from "@/lib/friday/collections";
import { SMALL_BUTTON } from "../tools/tool-button";
import type { CollectionsState } from "./use-collections";

/** "Bills" inside a sentence is "bills"; "GST returns" stays as it is. */
const small = (text: string) =>
  /^.[a-z]/.test(text) ? text[0]!.toLowerCase() + text.slice(1) : text;

export function ReadyPanel({
  sets,
  onOpen,
}: {
  sets: CollectionsState;
  onOpen: (id: string, tab?: string) => void;
}) {
  const [making, setMaking] = useState("");
  const make = async (starter: CollectionStarter) => {
    setMaking(starter.id);
    const row = await sets.create({ name: starter.name, starter: starter.id });
    setMaking("");
    if (row) onOpen(row.id, "find");
  };
  return (
    <HudPanel
      title="Ready-made collections"
      icon={Sparkles}
      hint={sets.starters.length ? `${sets.starters.length} for common purposes` : ""}
    >
      {!sets.supported && sets.loaded ? (
        <EmptyState
          icon={BookMarked}
          title="Collections are kept by the desktop app"
          hint="Open FRIDAY on your PC to use the ready-made ones."
        />
      ) : !sets.loaded ? (
        <LoadingState label="Reading…" />
      ) : (
        <ul className="grid gap-2 md:grid-cols-2 2xl:grid-cols-3">
          {sets.starters.map((starter) => {
            const mine = sets.items.find((row) => row.starter === starter.id);
            return (
              <li
                key={starter.id}
                className="flex flex-col gap-1.5 rounded-ctl border border-border bg-surface px-3 py-2"
              >
                <span className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium text-foreground">{starter.name}</span>
                  {starter.private ? (
                    <StatusPill label="this PC only" tone="primary" icon={Lock} />
                  ) : null}
                </span>
                <span className="text-note text-muted-foreground">{starter.about}</span>
                <span className="text-note text-muted-foreground">
                  Goes in: {starter.belongs.map(small).join(", ")}.
                </span>
                <span className="text-note text-muted-foreground">
                  Then ask: “{starter.questions[0]}”
                </span>
                <span className="mt-auto pt-1">
                  {mine ? (
                    <Button
                      size="sm"
                      variant="outline"
                      className={SMALL_BUTTON}
                      aria-label={`Open ${mine.name}`}
                      onClick={() => onOpen(mine.id)}
                    >
                      Open yours
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      className={SMALL_BUTTON}
                      disabled={sets.busy !== null}
                      aria-label={`Make ${starter.name}`}
                      onClick={() => void make(starter)}
                    >
                      {making === starter.id ? <Loader2 className="size-3.5 animate-spin" /> : null}
                      Make it
                    </Button>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </HudPanel>
  );
}
