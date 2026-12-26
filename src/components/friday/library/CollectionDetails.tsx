/** One collection: what is in it, a question to it, who may use it, and its name and marks. */
import { useState } from "react";
import {
  FilePlus2,
  FolderPlus,
  Globe,
  Library as LibraryIcon,
  Loader2,
  MessageSquare,
  RefreshCw,
  Search,
  Settings2,
  Users,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DataTable, EmptyState, StatusPill, ToggleRow } from "@/components/friday/ui";
import type { Collection, CollectionSource } from "@/lib/friday/collections";
import type { LibraryRecord } from "@/lib/friday/library-engine";
import { DetailsSheet } from "../capability/DetailsSheet";
import { SMALL_BUTTON } from "../tools/tool-button";
import { relativeTime } from "../tools/tool-model";
import { AskCollection } from "./AskCollection";
import { CollectionStatePills } from "./CollectionsPanel";
import { FindFiles } from "./FindFiles";
import { GiveTo } from "./GiveTo";
import { kindWord } from "./collection-words";
import type { CollectionsState } from "./use-collections";

const FILES = [
  { key: "sources", label: "Sources", icon: LibraryIcon },
  { key: "ask", label: "Ask", icon: MessageSquare },
  { key: "given", label: "Given to", icon: Users },
];
const OWN = [
  ...FILES,
  { key: "find", label: "Find my files", icon: Search },
  { key: "settings", label: "Settings", icon: Settings2 },
];

export function CollectionDetails({
  row,
  sets,
  files,
  now,
  tab,
  onTab,
  onClose,
}: {
  row: Collection;
  sets: CollectionsState;
  files: readonly LibraryRecord[];
  now: number;
  tab: string;
  onTab: (key: string) => void;
  onClose: () => void;
}) {
  const tabs = row.builtIn ? FILES : OWN;
  const open = tabs.some((item) => item.key === tab) ? tab : "sources";
  return (
    <DetailsSheet
      title={row.name}
      badges={
        <>
          {row.builtIn ? <StatusPill label="comes with the app" tone="muted" /> : null}
          <CollectionStatePills row={row} />
        </>
      }
      summary={row.about || "A named set of your files, folders and web pages."}
      idPrefix="collection"
      tabs={tabs.map((item) => ({
        ...item,
        ...(item.key === "sources" ? { count: row.sources.length } : {}),
        ...(item.key === "given" ? { count: row.given.length } : {}),
      }))}
      value={open}
      onTab={onTab}
      onClose={onClose}
    >
      {open === "ask" ? (
        <AskCollection key={row.id} row={row} sets={sets} />
      ) : open === "given" ? (
        <GiveTo row={row} sets={sets} />
      ) : open === "find" ? (
        <FindFiles key={row.id} row={row} sets={sets} />
      ) : open === "settings" ? (
        <Settings key={row.id} row={row} sets={sets} onClose={onClose} />
      ) : (
        <Sources row={row} sets={sets} files={files} now={now} onFind={() => onTab("find")} />
      )}
    </DetailsSheet>
  );
}

function Sources({
  row,
  sets,
  files,
  now,
  onFind,
}: {
  row: Collection;
  sets: CollectionsState;
  files: readonly LibraryRecord[];
  now: number;
  onFind: () => void;
}) {
  const have = new Set(row.sources.map((source) => source.ref));
  const free = files.filter((file) => !have.has(file.id));
  const working = sets.busy !== null;
  return (
    <div className="space-y-3">
      {row.builtIn ? null : (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" disabled={working} onClick={() => void sets.addPicked(row, "files")}>
            {sets.busy === `add:${row.id}` ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <FilePlus2 className="size-4" />
            )}
            Add files
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={working}
            onClick={() => void sets.addPicked(row, "folder")}
          >
            <FolderPlus className="size-4" /> Add a folder
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={working}
            onClick={() => void sets.addPage(row)}
          >
            <Globe className="size-4" /> Add a web page
          </Button>
          <select
            aria-label="Add a file of the Library"
            className="h-8 max-w-[14rem] rounded-ctl border border-border bg-surface px-2 text-meta disabled:opacity-50"
            value=""
            disabled={working || !free.length}
            title={free.length ? undefined : "Every Library file is in it, or the Library is empty"}
            onChange={(event) => {
              const file = free.find((item) => item.id === event.target.value);
              if (file) void sets.add(row, [{ kind: "library", ref: file.id }]);
            }}
          >
            <option value="">From the Library…</option>
            {free.slice(0, 300).map((file) => (
              <option key={file.id} value={file.id}>
                {file.name}
              </option>
            ))}
          </select>
          {row.sources.length ? (
            <Button
              size="sm"
              variant="outline"
              className="ml-auto"
              disabled={working}
              onClick={() => void sets.readAgain(row)}
            >
              {sets.busy === `read:${row.id}` ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <RefreshCw className="size-4" />
              )}
              Read all again
            </Button>
          ) : null}
        </div>
      )}
      {row.sources.length ? (
        <DataTable
          pinLast
          step={20}
          rowKey={(at) => row.sources[at]?.id ?? at}
          columns={["Source", "Holds", "Private", "Do"]}
          rows={row.sources.map((source) => [
            <span key="n" className="flex w-[21rem] max-w-full flex-col gap-0.5 whitespace-normal">
              <span className="break-words text-foreground">{source.title}</span>
              <span className="block truncate text-note text-muted-foreground" title={source.ref}>
                {kindWord(source)}
                {source.kind === "library" ? "" : `, ${source.ref}`}
              </span>
              <SourceState source={source} now={now} />
            </span>,
            <span key="f" className="text-note text-muted-foreground">
              {source.read
                ? `${source.read.files.toLocaleString()} ${source.read.files === 1 ? "file" : "files"}`
                : "—"}
            </span>,
            row.builtIn ? (
              <span key="p" className="text-note text-muted-foreground">
                no
              </span>
            ) : (
              <button
                key="p"
                type="button"
                role="switch"
                aria-checked={source.private || row.private}
                aria-label={`Keep ${source.title} on this PC`}
                disabled={row.private || working}
                title={
                  row.private
                    ? "The whole collection is private"
                    : "Only a model on this PC reads it"
                }
                onClick={() => void sets.mark(row, source, !source.private)}
                className={`friday-btn friday-switch relative h-5 w-9 shrink-0 rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50 ${source.private || row.private ? "border-accent/60 bg-accent/30" : "border-border bg-muted"}`}
              >
                <span
                  className={`friday-switch-thumb absolute top-0.5 size-3.5 rounded-full transition-all ${source.private || row.private ? "left-[1.15rem] bg-accent" : "left-0.5 bg-muted-foreground"}`}
                />
              </button>
            ),
            <span key="do" className="flex items-center gap-1">
              <Button
                size="sm"
                variant="outline"
                className={SMALL_BUTTON}
                aria-label={`Open ${source.title}`}
                onClick={() => void sets.open(source.ref)}
              >
                Open
              </Button>
              <Button
                size="sm"
                variant="outline"
                className={SMALL_BUTTON}
                disabled={working}
                aria-label={`Read ${source.title} again`}
                title="Read it again"
                onClick={() => void sets.readAgain(row, [source.id])}
              >
                {sets.busy === `read:${source.id}` ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="size-3.5" />
                )}
              </Button>
              {row.builtIn ? null : (
                <Button
                  size="sm"
                  variant="outline"
                  className={SMALL_BUTTON}
                  disabled={working}
                  aria-label={`Take ${source.title} out`}
                  onClick={() => void sets.drop(row, source)}
                >
                  Take out
                </Button>
              )}
            </span>,
          ])}
        />
      ) : (
        <EmptyState
          icon={LibraryIcon}
          title="Nothing is in it yet"
          hint="Your files stay where they are: FRIDAY reads them from there, and again when they change."
          action={
            <Button size="sm" variant="outline" onClick={onFind}>
              <Search className="size-4" /> Find my files
            </Button>
          }
        />
      )}
    </div>
  );
}

function SourceState({ source, now }: { source: CollectionSource; now: number }) {
  const { read } = source;
  if (!read) return <span className="text-note text-muted-foreground">not read yet</span>;
  if (read.error) return <span className="text-note text-destructive">{read.error}</span>;
  return (
    <span className="flex flex-wrap items-center gap-1.5 text-note text-muted-foreground">
      read {relativeTime(read.at, now)}
      {read.note ? <span className="text-warning">{read.note}</span> : null}
      {read.private ? (
        <span title="FRIDAY found card, tax or key details in it, so those parts stay on this PC">
          <StatusPill label="private details inside" tone="primary" />
        </span>
      ) : null}
    </span>
  );
}

function Settings({
  row,
  sets,
  onClose,
}: {
  row: Collection;
  sets: CollectionsState;
  onClose: () => void;
}) {
  const [name, setName] = useState(row.name);
  const [about, setAbout] = useState(row.about);
  const changed = name.trim() !== row.name || about.trim() !== row.about;
  return (
    <div className="space-y-4">
      <form
        className="space-y-2"
        onSubmit={(event) => {
          event.preventDefault();
          void sets.update(row, { name: name.trim(), about: about.trim() });
        }}
      >
        <label className="block text-meta">
          Name
          <Input
            value={name}
            maxLength={80}
            onChange={(event) => setName(event.target.value)}
            className="mt-1 h-8"
          />
        </label>
        <label className="block text-meta">
          What it is for
          <Input
            value={about}
            maxLength={400}
            onChange={(event) => setAbout(event.target.value)}
            className="mt-1 h-8"
          />
        </label>
        <Button size="sm" type="submit" disabled={!changed || !name.trim() || sets.busy !== null}>
          Save
        </Button>
      </form>
      <ToggleRow
        label="Keep the whole collection on this PC"
        hint="Only a model that runs on this PC reads it. A cloud model never gets its words."
        on={row.private}
        onToggle={() =>
          void sets.update(
            row,
            { private: !row.private },
            row.private ? `${row.name} is not private any more.` : `${row.name} stays on this PC.`,
          )
        }
      />
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={sets.busy !== null}
          onClick={() => void sets.saveFile([row.id])}
        >
          Save to a file
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={sets.busy !== null}
          onClick={() => void sets.remove(row).then((done) => done && onClose())}
        >
          Remove
        </Button>
      </div>
    </div>
  );
}
