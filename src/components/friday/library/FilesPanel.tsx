/** The Files tab: find a file, tick several, and what to do with each. The rest of a file is in its Details. */
import { useDeferredValue, useRef, useState } from "react";
import { Archive, Library as LibraryIcon, Pin, Trash2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DataTable, EmptyState, HudPanel, LoadingState, StatusPill } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { formatBytes } from "@/lib/friday/attachments";
import type { LibraryRecord, LibraryType } from "@/lib/friday/library-engine";
import type { LibraryStatus } from "@/lib/friday/library-sections";
import { BulkBar } from "../capability/BulkBar";
import { CapabilityToolbar } from "../capability/CapabilityToolbar";
import { SMALL_BUTTON } from "../tools/tool-button";
import { relativeTime } from "../tools/tool-model";
import {
  LIBRARY_SORTS,
  LIBRARY_TYPES,
  isTaught,
  needsAttention,
  originLabel,
  shownFiles,
  statusCount,
  typeLabel,
  type LibraryFilters,
} from "./library-view";
import type { LibraryFiles } from "./use-library";

const STATUS: { key: LibraryStatus; label: string }[] = [
  { key: "all", label: "All" },
  { key: "auto", label: "In Auto" },
  { key: "taught", label: "Taught" },
  { key: "attention", label: "Needs attention" },
];

export function FilesPanel({
  files,
  filters,
  onFilters,
  now,
  openId,
  onOpen,
  onUpload,
}: {
  files: LibraryFiles;
  filters: LibraryFilters;
  onFilters: (patch: Partial<LibraryFilters>) => void;
  now: number;
  openId: string | null;
  onOpen: (id: string | null, tab?: "preview" | "ask") => void;
  onUpload: () => void;
}) {
  const { items } = files;
  const searchRef = useRef<HTMLInputElement>(null);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  // Filtering a long list follows typing at low priority, so the field never lags.
  const shown = shownFiles(items, { ...filters, text: useDeferredValue(filters.text) });
  const selected = items.filter((item) => ticked.has(item.id));
  const shownIds = new Set(shown.map((item) => item.id));
  const filtered = Boolean(filters.text) || filters.type !== "all" || filters.status !== "all";
  const tick = (ids: string[], on: boolean) =>
    setTicked((was) => {
      const next = new Set(was);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  const allInAuto = selected.length > 0 && selected.every((item) => item.pinnedForAuto);

  if (!files.loaded && !items.length)
    return (
      <HudPanel title="All files" icon={LibraryIcon}>
        {files.error ? (
          <ErrorState
            title="The Library could not be read"
            error={files.error}
            onRetry={() => void files.reload()}
          />
        ) : (
          <LoadingState label="Reading the Library folder…" />
        )}
      </HudPanel>
    );

  return (
    <HudPanel
      title="All files"
      icon={LibraryIcon}
      hint={
        items.length
          ? `${shown.length} shown of ${items.length}`
          : files.desktop
            ? "your FRIDAY folder"
            : "this browser only"
      }
    >
      {files.error && items.length ? (
        <ErrorState
          className="mb-3"
          title="The Library could not be read just now, so this is the last list"
          error={files.error}
          onRetry={() => void files.reload()}
        />
      ) : null}
      {items.length ? (
        <>
          <CapabilityToolbar
            searchRef={searchRef}
            search={{
              value: filters.text,
              onChange: (text) => onFilters({ text }),
              label: "Search the Library",
              placeholder: "Search name, source, id",
            }}
            selects={[
              {
                label: "Type",
                value: filters.type,
                options: LIBRARY_TYPES,
                onChange: (type) => onFilters({ type: type as LibraryType | "all" }),
              },
              {
                label: "Sort",
                value: filters.sort,
                options: LIBRARY_SORTS,
                onChange: (sort) => onFilters({ sort: sort as LibraryFilters["sort"] }),
              },
            ]}
            status={{
              value: filters.status,
              tabs: STATUS.map((row) => ({
                key: row.key,
                label: `${row.label} (${statusCount(items, row.key)})`,
              })),
              onChange: (status) => onFilters({ status: status as LibraryStatus }),
            }}
            filtered={filtered}
            onClear={() => onFilters({ text: "", type: "all", status: "all" })}
          />
          <BulkBar
            label="Ticked files"
            shown={shown.length}
            selected={selected.length}
            hidden={selected.filter((item) => !shownIds.has(item.id)).length}
            allShownSelected={shown.every((item) => ticked.has(item.id))}
            onSelectShown={(on) => tick([...shownIds], on)}
            onClearSelection={() => setTicked(new Set())}
            busy={files.busy}
            disabled={false}
            actions={[
              {
                key: "auto",
                label: allInAuto ? "Unpin Auto" : "Use in Auto Mode",
                icon: Pin,
                ticked: true,
                title: "Files used in Auto mode are at hand on every spoken request",
                run: () => files.pin(selected, !allInAuto),
              },
              {
                key: "zip",
                label: "Zip selected",
                icon: Archive,
                ticked: true,
                run: () => void files.zip(selected.map((item) => item.id)),
              },
              {
                key: "delete",
                label: "Delete",
                icon: Trash2,
                ticked: true,
                run: () =>
                  void files.remove(selected).then((done) => {
                    if (done) setTicked(new Set());
                  }),
              },
            ]}
          />
          {shown.length ? (
            <DataTable
              pinLast
              rowKey={(at) => shown[at]?.id ?? at}
              columns={["", "File", "Type", "Added", "Size", "State", "Do"]}
              rows={shown.map((item) => [
                <Checkbox
                  key="tick"
                  checked={ticked.has(item.id)}
                  onCheckedChange={(on) => tick([item.id], on === true)}
                  aria-label={`Select ${item.name}`}
                />,
                <button
                  key="name"
                  type="button"
                  className="block max-w-[26rem] truncate rounded-ctl text-left text-foreground transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring 2xl:max-w-[42rem]"
                  title={item.name}
                  onClick={() => onOpen(item.id)}
                >
                  {item.name}
                </button>,
                <span key="type" className="text-note text-muted-foreground">
                  {typeLabel(item.type)}
                </span>,
                <span key="at" className="flex flex-col text-note text-muted-foreground">
                  <span>{relativeTime(item.updatedAt, now)}</span>
                  <span>{originLabel(item)}</span>
                </span>,
                <span key="size" className="font-mono text-xs">
                  {formatBytes(item.size)}
                </span>,
                <FileState key="state" item={item} />,
                <span key="do" className="flex items-center gap-1">
                  <Button
                    size="sm"
                    variant="outline"
                    className={SMALL_BUTTON}
                    aria-haspopup="dialog"
                    aria-label={`Details: ${item.name}`}
                    onClick={() => onOpen(openId === item.id ? null : item.id)}
                  >
                    Details
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className={SMALL_BUTTON}
                    aria-label={`Ask FRIDAY about ${item.name}`}
                    onClick={() => onOpen(item.id, "ask")}
                  >
                    Ask FRIDAY
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className={SMALL_BUTTON}
                    aria-pressed={item.pinnedForAuto}
                    aria-label={`${item.pinnedForAuto ? "Unpin Auto" : "Use in Auto Mode"}: ${item.name}`}
                    title={item.pinnedForAuto ? "Unpin Auto" : "Use in Auto Mode"}
                    onClick={() => files.pin([item], !item.pinnedForAuto)}
                  >
                    <Pin
                      className={`size-3.5 ${item.pinnedForAuto ? "fill-current text-primary" : ""}`}
                    />
                  </Button>
                </span>,
              ])}
            />
          ) : (
            <EmptyState
              icon={LibraryIcon}
              className="mt-3"
              title="No file fits these filters"
              hint="Clear filters to see all of them."
            />
          )}
        </>
      ) : (
        <EmptyState
          icon={LibraryIcon}
          title="Library is empty"
          hint="Upload or drop files here, or attach them in Chat: both write the same list. A file that must stay where it is goes into a collection instead."
          action={
            <Button size="sm" onClick={onUpload}>
              <Upload className="size-4" /> Upload
            </Button>
          }
        />
      )}
    </HudPanel>
  );
}

export function FileState({ item }: { item: LibraryRecord }) {
  const chips = [
    needsAttention(item) ? (
      <span key="bad" title={item.error}>
        <StatusPill label="not read" tone="warning" />
      </span>
    ) : null,
    item.truncated ? (
      <span key="part" title={item.extractNote ?? "Only a part of its words was read"}>
        <StatusPill label="partial" tone="muted" />
      </span>
    ) : null,
    item.pinnedForAuto ? <StatusPill key="auto" label="in Auto" tone="primary" /> : null,
    isTaught(item) ? <StatusPill key="taught" label="taught" tone="accent" /> : null,
    item.hisabLinked ? <StatusPill key="hisab" label="hisab" tone="accent" /> : null,
  ].filter(Boolean);
  return chips.length ? (
    <span className="flex max-w-[14rem] flex-wrap gap-1">{chips}</span>
  ) : (
    <span className="text-note text-muted-foreground">
      {item.type === "image" || item.type === "audio" || item.type === "video"
        ? "kept as a file"
        : "ready"}
    </span>
  );
}
