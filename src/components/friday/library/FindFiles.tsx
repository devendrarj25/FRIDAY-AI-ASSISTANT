/** Files whose names fit the collection, from Documents, Downloads, Desktop and the Library. Nothing is read or added
 * until the owner ticks it. */
import { useEffect, useState } from "react";
import { Loader2, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { DataTable, EmptyState, LoadingState } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { collections, type Collection, type CollectionFound } from "@/lib/friday/collections";
import { deferEffect } from "@/lib/friday/defer-effect";
import type { CollectionsState } from "./use-collections";

/** The end of a folder says more than its start. */
const shortFolder = (folder: string) => {
  const parts = folder.split(/[\\/]+/).filter(Boolean);
  return parts.length > 3 ? `… / ${parts.slice(-2).join(" / ")}` : folder;
};
const keyOf = (row: CollectionFound) => row.path ?? row.library ?? row.name;

export function FindFiles({ row, sets }: { row: Collection; sets: CollectionsState }) {
  const [words, setWords] = useState("");
  const [state, setState] = useState<{
    found: CollectionFound[];
    total: number;
    error: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());

  const look = async (asked: string) => {
    setBusy(true);
    try {
      const answer = await collections.suggest({ id: row.id, ...(asked ? { words: asked } : {}) });
      setState({
        found: ("found" in answer && answer.found) || [],
        total: ("total" in answer && answer.total) || 0,
        error: answer.ok ? "" : (answer.error ?? "It could not look."),
      });
      setTicked(new Set());
    } finally {
      setBusy(false);
    }
  };
  // Opened: the words of the collection itself are the first search.
  useEffect(() => deferEffect(() => look("")), []); // eslint-disable-line react-hooks/exhaustive-deps

  const found = state?.found ?? [];
  const chosen = found.filter((item) => ticked.has(keyOf(item)));
  return (
    <div className="space-y-3">
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void look(words.trim());
        }}
      >
        <Input
          value={words}
          onChange={(event) => setWords(event.target.value)}
          aria-label="Words in the file name"
          placeholder="Words in the file name (empty: what usually belongs here)"
          className="h-8 text-sm"
        />
        <Button size="sm" type="submit" disabled={busy}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : <Search className="size-4" />} Look
        </Button>
      </form>
      <p className="text-note text-muted-foreground">
        FRIDAY looks at names only, in Documents, Downloads, Desktop and the Library. Nothing is
        read before you add it.
      </p>
      {!state ? (
        <LoadingState label="Looking at file names…" />
      ) : state.error ? (
        <ErrorState
          title="It could not look"
          error={state.error}
          onRetry={() => void look(words.trim())}
        />
      ) : !found.length ? (
        <EmptyState
          icon={Search}
          title="No file name fits"
          hint="Type other words, or add files and folders yourself under Sources."
        />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2 text-meta text-muted-foreground">
              <Checkbox
                checked={chosen.length === found.length}
                onCheckedChange={(on) => setTicked(new Set(on === true ? found.map(keyOf) : []))}
                aria-label="Tick all found files"
              />
              {chosen.length
                ? `${chosen.length} ticked`
                : `${found.length}${state.total > found.length ? ` of ${state.total}` : ""} found`}
            </label>
            <Button
              size="sm"
              disabled={!chosen.length || sets.busy !== null}
              onClick={() =>
                void sets
                  .add(
                    row,
                    chosen.map((item) =>
                      item.library
                        ? { kind: "library" as const, ref: item.library }
                        : { ref: item.path ?? "" },
                    ),
                  )
                  .then((done) => {
                    if (done) void look(words.trim());
                  })
              }
            >
              {sets.busy ? <Loader2 className="size-4 animate-spin" /> : null}
              Add {chosen.length || "ticked"}
            </Button>
          </div>
          <DataTable
            step={20}
            rowKey={(at) => (found[at] ? keyOf(found[at]) : at)}
            columns={["", "File", "Folder"]}
            rows={found.map((item) => [
              <Checkbox
                key="t"
                checked={ticked.has(keyOf(item))}
                onCheckedChange={(on) =>
                  setTicked((was) => {
                    const next = new Set(was);
                    if (on === true) next.add(keyOf(item));
                    else next.delete(keyOf(item));
                    return next;
                  })
                }
                aria-label={`Tick ${item.name}`}
              />,
              <span key="n" className="block max-w-[20rem] truncate" title={item.name}>
                {item.name}
              </span>,
              <span
                key="f"
                className="block max-w-[18rem] truncate text-note text-muted-foreground"
                title={item.folder}
              >
                {shortFolder(item.folder)}
              </span>,
            ])}
          />
        </>
      )}
    </div>
  );
}
