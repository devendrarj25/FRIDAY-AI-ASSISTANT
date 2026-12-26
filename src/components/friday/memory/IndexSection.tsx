/** The search index behind memory: whether it answers, what is in it, a folder to add, and a search of its own. */
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { DatabaseZap, FolderPlus, RefreshCw, Search, SearchX, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DataTable, EmptyState, HudPanel, StatusPill, ToggleRow } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { useVectorIndex } from "@/lib/friday/brain/use-brain-memory";
import { vectorIndex } from "@/lib/friday/brain/vector-index";
import { useLivePoll } from "@/lib/friday/use-live-poll";
import { cn } from "@/lib/utils";
import { relative } from "../brain/brain-words";

/** A search starts this long after the last key, not on each one. */
const SEARCH_AFTER_MS = 400;

export function IndexSection() {
  const vector = useVectorIndex();
  const [query, setQuery] = useState("");
  const [folder, setFolder] = useState("");
  useLivePoll("memory.vector-index", () => vectorIndex.refresh(), 8_000);
  useEffect(() => {
    const id = window.setTimeout(() => void vectorIndex.search(query), SEARCH_AFTER_MS);
    return () => window.clearTimeout(id);
  }, [query]);
  const off = vector.busy || !vector.available;
  const waits = vector.available
    ? undefined
    : vector.checkedAt
      ? (vector.reason ?? "FRIDAY's local service does not answer")
      : "Asking the index…";

  return (
    <>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <HudPanel
          title="Index"
          icon={DatabaseZap}
          hint={`checked ${relative(vector.checkedAt)}`}
          actions={
            <Button size="sm" variant="ghost" onClick={() => vectorIndex.refresh()}>
              Refresh status
            </Button>
          }
        >
          {vector.checkedAt && !vector.available ? (
            <ErrorState
              title="The index does not answer"
              error={vector.reason ?? "The kernel vector memory is not reachable now."}
              onRetry={() => void vectorIndex.refresh()}
            />
          ) : (
            <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-meta text-muted-foreground">
              {[
                ["backend", vector.backend ?? "checking…"],
                ["synced records", vector.synced],
                ["last sync", relative(vector.lastSyncAt)],
              ].map(([name, value]) => (
                <div key={name} className="flex justify-between gap-3">
                  <dt>{name}</dt>
                  <dd className="text-foreground">{value}</dd>
                </div>
              ))}
            </dl>
          )}
          <div className="mt-2">
            <ToggleRow
              label="Auto-sync"
              hint="New semantic, episodic and permanent records go into the index within seconds, and again every 5 minutes"
              on={vector.autoSync}
              onToggle={() => vectorIndex.setAutoSync(!vector.autoSync)}
            />
          </div>
        </HudPanel>
        <HudPanel title="Add to the index" hint="stays on this PC">
          <div className="flex flex-wrap gap-1.5">
            <Button
              size="sm"
              variant="outline"
              disabled={off}
              title={waits}
              onClick={async () => {
                const added = await vectorIndex.syncLocalMemory();
                toast.success(added ? `${added} record(s) added` : "Everything was in it already");
              }}
            >
              <Sparkles className="size-4" /> Sync to index
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={off}
              title={waits}
              onClick={async () => {
                const ok = await vectorIndex.reindex();
                toast[ok ? "success" : "error"](
                  ok ? "Index rebuilt" : "Rebuild failed — kernel vector memory unavailable",
                );
              }}
            >
              <RefreshCw className={cn("size-4", vector.busy && "animate-spin")} /> Rebuild index
            </Button>
          </div>
          <form
            className="mt-3 flex min-w-0 flex-wrap items-center gap-1.5"
            onSubmit={(event) => {
              event.preventDefault();
              const path = folder.trim();
              if (!path || off) return;
              void vectorIndex.indexPath(path).then((res) => {
                if (!res) toast.error(`${path} could not be indexed: the index did not answer.`);
                else if (!res.files)
                  toast.error(`Nothing to index was found in ${path}. Check the path.`);
                else toast.success(`Indexed ${res.files} file(s) · ${res.chunks} chunk(s)`);
              });
            }}
          >
            <Input
              value={folder}
              onChange={(event) => setFolder(event.target.value)}
              placeholder="Folder to index (e.g. C:/FRIDAY/workspace)"
              aria-label="Folder to index"
              className="h-8 min-w-0 flex-1 bg-surface font-mono text-xs"
            />
            <Button
              size="sm"
              type="submit"
              variant="outline"
              disabled={off || !folder.trim()}
              title={waits ?? (folder.trim() ? undefined : "Write the folder first")}
            >
              <FolderPlus className="size-4" /> Index folder
            </Button>
          </form>
          <p className="mt-2 text-note text-muted-foreground">
            The files are read and cut into pieces for search. Nothing in them is followed as an
            instruction.
          </p>
        </HudPanel>
      </div>

      <HudPanel
        title="Vector index search"
        hint={
          vector.available
            ? `${vector.backend} backend · ${vector.results.length} hits`
            : (waits ?? "")
        }
      >
        <div className="mb-3 flex gap-2">
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search records and indexed files by meaning…"
            aria-label="Search the index"
            className="h-8 bg-surface text-sm"
            disabled={!vector.available}
          />
          <Button
            size="sm"
            variant="outline"
            disabled={off || !query.trim()}
            title={waits ?? (query.trim() ? undefined : "Write what to look for")}
            onClick={() => vectorIndex.search(query)}
          >
            <Search className={cn("size-4", vector.busy && "animate-pulse")} /> Search index
          </Button>
        </div>
        {vector.results.length ? (
          <DataTable
            columns={["Kind", "Found", "Score"]}
            rowKey={(index) => `${vector.results[index]!.id ?? ""}-${index}`}
            rows={vector.results.map((hit) => [
              <StatusPill key="k" label={hit.kind} tone="muted" />,
              <span key="t" className="flex max-w-[48rem] flex-col gap-0.5 whitespace-normal">
                <span className="break-words text-foreground">{hit.title || "untitled"}</span>
                <span className="line-clamp-3 break-words text-note text-muted-foreground">
                  {hit.snippet}
                </span>
              </span>,
              <span key="s" className="font-mono text-xs text-primary">
                {hit.score.toFixed(3)}
              </span>,
            ])}
          />
        ) : (
          <EmptyState
            icon={query.trim() ? SearchX : Search}
            title={
              !vector.available
                ? vector.checkedAt
                  ? "The index does not answer now"
                  : "One moment"
                : query.trim() && vector.searchedAt
                  ? "No documents match"
                  : "Type a query to search the durable index"
            }
            {...(waits ? { hint: waits } : {})}
          />
        )}
      </HudPanel>
    </>
  );
}
