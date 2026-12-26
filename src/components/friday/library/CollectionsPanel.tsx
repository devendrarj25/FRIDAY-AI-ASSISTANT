/** The Collections tab: the owner's named sets, the one that comes with the app, and the removed ones. */
import { useRef, useState } from "react";
import {
  BookMarked,
  Download,
  FolderInput,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  Undo2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { DataTable, EmptyState, HudPanel, LoadingState, StatusPill } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import type { Collection } from "@/lib/friday/collections";
import { CapabilityToolbar } from "../capability/CapabilityToolbar";
import { SMALL_BUTTON } from "../tools/tool-button";
import { relativeTime } from "../tools/tool-model";
import { givenTo } from "./collection-words";
import type { CollectionsState } from "./use-collections";

const STATUS: { key: string; label: string; has: (row: Collection) => boolean }[] = [
  { key: "all", label: "All", has: () => true },
  { key: "given", label: "Given", has: (row) => row.given.length > 0 },
  { key: "private", label: "Stay on this PC", has: (row) => row.keepsLocal },
  { key: "attention", label: "Needs attention", has: (row) => row.problems > 0 },
];

export function CollectionsPanel({
  sets,
  now,
  onOpen,
  onNew,
  onReady,
}: {
  sets: CollectionsState;
  now: number;
  onOpen: (id: string, tab?: string) => void;
  onNew: () => void;
  onReady: () => void;
}) {
  const [text, setText] = useState("");
  const [status, setStatus] = useState("all");
  const searchRef = useRef<HTMLInputElement>(null);

  if (!sets.supported && sets.loaded)
    return (
      <HudPanel title="Collections" icon={BookMarked}>
        <EmptyState
          icon={BookMarked}
          title="Collections are kept by the desktop app"
          hint="Open FRIDAY on your PC to put files, folders and web pages into named sets."
        />
      </HudPanel>
    );
  if (!sets.items.length && sets.error)
    return (
      <HudPanel title="Collections" icon={BookMarked}>
        <ErrorState
          title="Your collections could not be read"
          error={sets.error}
          onRetry={() => void sets.reload()}
        />
      </HudPanel>
    );
  if (!sets.loaded)
    return (
      <HudPanel title="Collections" icon={BookMarked}>
        <LoadingState label="Reading your collections…" />
      </HudPanel>
    );

  const words = text.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const has = STATUS.find((row) => row.key === status)!.has;
  const shown = sets.items.filter(
    (row) =>
      has(row) &&
      words.every((word) =>
        `${row.name} ${row.about} ${row.sources.map((source) => source.title).join(" ")} ${row.given.map((to) => to.name ?? to.kind).join(" ")}`
          .toLowerCase()
          .includes(word),
      ),
  );
  const own = sets.items.filter((row) => !row.builtIn).length;

  return (
    <>
      <HudPanel
        title="Collections"
        icon={BookMarked}
        hint={`${shown.length} shown of ${sets.items.length}`}
        actions={
          <>
            <Button
              size="sm"
              className={SMALL_BUTTON}
              disabled={sets.busy === "create"}
              onClick={onNew}
            >
              <Plus className="size-3.5" /> New collection
            </Button>
            <Button
              size="sm"
              variant="outline"
              className={SMALL_BUTTON}
              disabled={!own || sets.busy === "save-file"}
              title={
                own
                  ? "Names, sources, marks and whom they are given to; not the files"
                  : "You have none of your own yet"
              }
              onClick={() => void sets.saveFile()}
            >
              <Download className="size-3.5" /> Save list
            </Button>
            <Button
              size="sm"
              variant="outline"
              className={SMALL_BUTTON}
              disabled={sets.busy === "load-file"}
              onClick={() => void sets.loadFile()}
            >
              <FolderInput className="size-3.5" /> Load list
            </Button>
          </>
        }
      >
        {sets.error ? (
          <ErrorState
            className="mb-3"
            title="Your collections could not be read just now, so this is the last list"
            error={sets.error}
            onRetry={() => void sets.reload()}
          />
        ) : null}
        <CapabilityToolbar
          searchRef={searchRef}
          search={{
            value: text,
            onChange: setText,
            label: "Search collections",
            placeholder: "Search a collection, a file in it, or who uses it",
          }}
          status={{
            value: status,
            tabs: STATUS.map((row) => ({
              key: row.key,
              label: `${row.label} ${sets.items.filter(row.has).length}`,
            })),
            onChange: setStatus,
          }}
          filtered={Boolean(text) || status !== "all"}
          onClear={() => {
            setText("");
            setStatus("all");
          }}
        />
        {shown.length ? (
          <DataTable
            pinLast
            rowKey={(at) => shown[at]?.id ?? at}
            columns={["Collection", "Holds", "Given to", "State", "Asked", "Do"]}
            rows={shown.map((row) => [
              <span
                key="n"
                className="flex min-w-[13rem] max-w-[28rem] flex-col gap-0.5 whitespace-normal"
              >
                <span className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className="rounded-ctl text-left font-medium text-foreground transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                    onClick={() => onOpen(row.id)}
                  >
                    {row.name}
                  </button>
                  {row.builtIn ? <StatusPill label="comes with the app" tone="muted" /> : null}
                </span>
                {row.about ? (
                  <span className="line-clamp-2 text-note text-muted-foreground" title={row.about}>
                    {row.about}
                  </span>
                ) : null}
              </span>,
              <span key="h" className="flex flex-col text-note text-muted-foreground">
                <span>
                  {row.sources.length} {row.sources.length === 1 ? "source" : "sources"}
                </span>
                <span>
                  {row.files.toLocaleString()} {row.files === 1 ? "file" : "files"}
                </span>
              </span>,
              <span
                key="g"
                className="block max-w-[12rem] truncate text-note text-muted-foreground"
                title={row.given.map(givenTo).join(", ")}
              >
                {row.given.length ? row.given.map(givenTo).join(", ") : "nobody"}
              </span>,
              <CollectionStatePills key="s" row={row} />,
              <span key="a" className="flex flex-col">
                <span className="font-mono text-xs">{row.asked}</span>
                <span className="text-note text-muted-foreground">
                  {relativeTime(row.askedAt ?? null, now)}
                </span>
              </span>,
              <span key="do" className="flex items-center gap-1">
                <Button
                  size="sm"
                  variant="outline"
                  className={SMALL_BUTTON}
                  aria-haspopup="dialog"
                  aria-label={`Details: ${row.name}`}
                  onClick={() => onOpen(row.id)}
                >
                  Details
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className={SMALL_BUTTON}
                  disabled={!row.sources.length}
                  title={row.sources.length ? undefined : "Add files to it first"}
                  aria-label={`Ask ${row.name}`}
                  onClick={() => onOpen(row.id, "ask")}
                >
                  Ask
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className={SMALL_BUTTON}
                  disabled={!row.sources.length || sets.busy !== null}
                  aria-label={`Read ${row.name} again`}
                  title="Read every source of it again"
                  onClick={() => void sets.readAgain(row)}
                >
                  {sets.busy === `read:${row.id}` ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="size-3.5" />
                  )}
                </Button>
              </span>,
            ])}
          />
        ) : (
          <EmptyState
            icon={BookMarked}
            className="mt-3"
            title="No collection fits"
            hint="Clear filters to see all of them."
          />
        )}
        {!own ? (
          <EmptyState
            icon={Plus}
            className="mt-3"
            title="You have no collection of your own yet"
            hint="Start from a ready-made one, or make an empty one and add your files, folders and web pages."
            action={
              <Button size="sm" onClick={onReady}>
                See the ready-made ones
              </Button>
            }
          />
        ) : null}
      </HudPanel>
      {sets.removed.length || sets.guideHidden ? (
        <HudPanel title="Removed collections" icon={Undo2} hint="the last ten can be brought back">
          <ul className="space-y-1.5">
            {[
              ...(sets.guideHidden
                ? [{ id: "friday-guide", name: "FRIDAY guide", removedAt: 0 }]
                : []),
              ...sets.removed,
            ].map((row) => (
              <li key={row.id} className="flex flex-wrap items-center gap-2 text-meta">
                <span className="min-w-0 flex-1 truncate">
                  {row.name}{" "}
                  {row.removedAt ? (
                    <span className="text-muted-foreground">
                      removed {relativeTime(row.removedAt, now)}
                    </span>
                  ) : null}
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  className={SMALL_BUTTON}
                  aria-label={`Bring back ${row.name}`}
                  onClick={() => void sets.restore(row)}
                >
                  Bring back
                </Button>
                {row.removedAt ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    className={SMALL_BUTTON}
                    aria-label={`Delete ${row.name} for good`}
                    onClick={() => void sets.forget(row)}
                  >
                    Delete for good
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        </HudPanel>
      ) : null}
    </>
  );
}

export function CollectionStatePills({ row }: { row: Collection }) {
  return (
    <span className="flex max-w-[13rem] flex-wrap items-center gap-1">
      {row.problems ? (
        <StatusPill label={`${row.problems} not read`} tone="destructive" />
      ) : row.unread ? (
        <StatusPill label="not read yet" tone="muted" />
      ) : row.sources.length ? (
        <StatusPill label="ready" tone="accent" />
      ) : (
        <StatusPill label="empty" tone="muted" />
      )}
      {row.keepsLocal ? (
        <span title="Its words, or a part of them, are only read by a model on this PC">
          <StatusPill label="this PC only" tone="primary" icon={Lock} />
        </span>
      ) : null}
    </span>
  );
}
