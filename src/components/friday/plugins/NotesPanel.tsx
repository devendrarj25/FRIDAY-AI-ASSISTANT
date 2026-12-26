/** Notes and cards: what every plugin has to say now, with its buttons. */
import { useState } from "react";
import { StickyNote } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState, FilterTabs, HudPanel, LoadingState } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import type { Page } from "@/components/friday/capability/capability-config";
import { NoteCard } from "./NoteCard";
import { NOTE_LABEL, shownNotes } from "./plugin-model";
import type { PluginsLive } from "./use-plugins-live";

export function NotesPanel({ page }: { page: Page<PluginsLive> }) {
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");
  const { notes, notesError, loadNotes, press, working, answers } = page.extra;
  const all = notes ?? [];
  const shown = shownNotes(all, filter, query);
  const count = (level: string) => all.filter((note) => note.level === level).length;

  const body = () => {
    if (!page.supported)
      return (
        <EmptyState
          icon={StickyNote}
          title="Notes come from the plugins on your PC"
          hint="Open FRIDAY on your PC to read them."
        />
      );
    if (notesError && !all.length)
      return (
        <ErrorState
          title="The notes could not be read"
          error={notesError}
          onRetry={() => void loadNotes()}
        />
      );
    if (!notes) return <LoadingState label="Reading the notes…" rows={3} />;
    if (!shown.length)
      return (
        <EmptyState
          icon={StickyNote}
          title={all.length ? "No note matches this" : "No plugin has a note yet"}
          hint={
            all.length
              ? "Pick another filter or clear the search."
              : "A plugin that is on writes one when it notices something for you."
          }
          action={
            all.length ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setFilter("all");
                  setQuery("");
                }}
              >
                Show all notes
              </Button>
            ) : (
              <Button size="sm" variant="outline" onClick={() => page.showStatus("off")}>
                See the plugins that are off
              </Button>
            )
          }
        />
      );
    return (
      <ul className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
        {shown.map((note) => (
          <li key={note.id} className="min-w-0">
            <NoteCard
              note={note}
              now={page.now}
              busy={working(`card:${note.id}`)}
              answer={answers[note.id]}
              onPress={(action) => void press(note, action)}
              onOpen={() => page.openItem(note.id)}
            />
          </li>
        ))}
      </ul>
    );
  };

  return (
    <HudPanel
      title="Notes and cards"
      icon={StickyNote}
      hint={notes ? `${shown.length} shown, what needs a look first` : "what your plugins noticed"}
      actions={
        all.length ? (
          <FilterTabs
            label="Kind of note"
            value={filter}
            onChange={setFilter}
            tabs={[
              { key: "all", label: `All (${all.length})` },
              { key: "warn", label: `${NOTE_LABEL.warn} (${count("warn")})` },
              { key: "good", label: `${NOTE_LABEL.good} (${count("good")})` },
              { key: "info", label: `${NOTE_LABEL.info} (${count("info")})` },
            ]}
          />
        ) : null
      }
    >
      <div className="space-y-3">
        {all.length ? (
          <Input
            type="search"
            aria-label="Search the notes"
            placeholder="Search the notes…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="h-8 max-w-sm text-xs"
          />
        ) : null}
        {notesError && all.length ? (
          <p role="alert" className="flex flex-wrap items-center gap-2 text-xs text-destructive">
            The notes could not be read again. These are the last ones read.
            <Button size="sm" variant="outline" onClick={() => loadNotes()}>
              Retry
            </Button>
          </p>
        ) : null}
        {body()}
      </div>
    </HudPanel>
  );
}
