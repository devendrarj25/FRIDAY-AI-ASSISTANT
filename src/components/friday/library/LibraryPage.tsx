/** The Library: the owner's files, his collections of files, folders and web pages, and the ready-made ones. */
import { useEffect, useRef, useState } from "react";
import {
  BookMarked,
  FolderOpen,
  Library as LibraryIcon,
  Loader2,
  RefreshCw,
  Sparkles,
  Upload,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { AppShell } from "@/components/friday/AppShell";
import { AskFridayPanel } from "@/components/friday/AskFridayPanel";
import { SectionPageTabs, SectionPanel } from "@/components/friday/SectionPageTabs";
import { askText } from "@/lib/friday/ask-owner";
import { formatBytes } from "@/lib/friday/attachments";
import { onVisibleSecond } from "@/lib/friday/frame-clock";
import { formatLibraryExtra } from "@/lib/friday/library-awareness";
import { looksLikeLibraryTeach } from "@/lib/friday/library-engine";
import { LIBRARY_ADDRESS, type LibrarySection } from "@/lib/friday/library-sections";
import { usePageLink } from "@/lib/friday/use-page-section";
import { SettleStrip, type SettleItem } from "../capability/SettleStrip";
import { SummaryTiles } from "../capability/SummaryTiles";
import { CollectionDetails } from "./CollectionDetails";
import { CollectionsPanel } from "./CollectionsPanel";
import { FileDetails } from "./FileDetails";
import { FilesPanel } from "./FilesPanel";
import { ReadyPanel } from "./ReadyPanel";
import { NO_FILTERS, statusCount, type LibraryFilters } from "./library-view";
import { useCollections } from "./use-collections";
import { useLibrary } from "./use-library";

const ICONS = { files: LibraryIcon, collections: BookMarked, ready: Sparkles };

export function LibraryPage() {
  const [search, go] = usePageLink(LIBRARY_ADDRESS);
  const section: LibrarySection = search.section ?? "files";
  const openId = search.item ?? null;
  const files = useLibrary(section === "files" ? openId : null);
  const sets = useCollections();
  const [filters, setFilters] = useState<LibraryFilters>(NO_FILTERS);
  const [tab, setTab] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const [dragOver, setDragOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => onVisibleSecond((at) => setNow((was) => (at - was >= 30_000 ? at : was))), []);

  const open = (where: LibrarySection, id: string | null, at = "") => {
    setTab(at);
    go({
      section: where,
      ...(id ? { item: id } : {}),
      ...(where === "files" && search.status ? { status: search.status } : {}),
    });
  };
  const status = search.status ?? "all";
  const { items } = files;
  const item = section === "files" && openId ? items.find((row) => row.id === openId) : undefined;
  const set =
    section !== "files" && openId ? sets.items.find((row) => row.id === openId) : undefined;
  const own = sets.items.filter((row) => !row.builtIn);
  const attention = statusCount(items, "attention");
  const broken = own.filter((row) => row.problems);
  const read = files.loaded || items.length > 0;

  const newCollection = async () => {
    const name = await askText({
      title: "New collection",
      label: "Name",
      placeholder: "Home papers, GST 2026, Site north…",
      lines: ["Then add files, a folder, web pages, or files of the Library."],
      confirmLabel: "Create",
      check: (value) =>
        sets.items.some((row) => row.name.toLowerCase() === value.trim().toLowerCase())
          ? "There is already one with this name."
          : "",
    });
    if (name === null) return;
    const row = await sets.create({ name: name.trim() });
    if (row) open("collections", row.id, "sources");
  };
  const settle: SettleItem[] = broken.map((row) => ({
    id: row.id,
    text: `${row.name}: ${row.problems} ${row.problems === 1 ? "source" : "sources"} could not be read`,
    detail: row.sources
      .filter((source) => source.read?.error)
      .map((source) => `${source.title}: ${source.read?.error}`)
      .join("\n"),
    tone: "warning",
    action: {
      label: "Read again",
      busy: sets.busy === `read:${row.id}`,
      disabled: sets.busy !== null,
      run: () =>
        void sets.readAgain(
          row,
          row.sources.filter((source) => source.state === "problem").map((source) => source.id),
        ),
    },
    why: () => open("collections", row.id, "sources"),
  }));

  return (
    <AppShell
      title="Library"
      subtitle="Your files, and named collections of files, folders and web pages for chat, agents and projects"
      importStrip={false}
      actions={
        <>
          <Button size="sm" disabled={files.busy !== null} onClick={() => input.current?.click()}>
            {files.busy === "upload" ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <Upload className="size-4" />
            )}
            Upload
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!files.desktop}
            title={files.desktop ? undefined : "Runs in the desktop app"}
            onClick={() => files.revealFolder()}
          >
            <FolderOpen className="size-4" /> Reveal folder
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={files.busy !== null || sets.busy !== null}
            title="Refresh / Scan"
            onClick={() => Promise.all([files.reload(), sets.reload()])}
          >
            {files.busy === "reload" ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <RefreshCw className="size-4" />
            )}
            Refresh
          </Button>
        </>
      }
    >
      <div
        className="space-y-3"
        onDragOver={(event) => {
          event.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragOver(false);
        }}
        onDrop={(event) => {
          event.preventDefault();
          setDragOver(false);
          if (event.dataTransfer.files?.length) void files.upload(event.dataTransfer.files);
        }}
      >
        {dragOver ? (
          <p className="text-meta text-primary">
            Drop files here — they become Library items, not Import & Build packs.
          </p>
        ) : null}
        <SummaryTiles
          label="Library at a glance"
          tiles={[
            {
              key: "files",
              label: "Files",
              value: read ? items.length : null,
              state: formatBytes(items.reduce((sum, row) => sum + row.size, 0)),
              tone: "primary",
              on: section === "files" && status === "all",
              does: "Show all files",
              onPress: () => go({ section: "files" }),
            },
            {
              key: "auto",
              label: "In Auto",
              value: read ? statusCount(items, "auto") : null,
              state: "at hand by voice",
              tone: "accent",
              on: section === "files" && status === "auto",
              does: "Show files used in Auto mode",
              onPress: () => go({ section: "files", status: "auto" }),
            },
            {
              key: "taught",
              label: "Taught",
              value: read ? statusCount(items, "taught") : null,
              state: "in memory",
              tone: "accent",
              on: section === "files" && status === "taught",
              does: "Show taught files",
              onPress: () => go({ section: "files", status: "taught" }),
            },
            {
              key: "attention",
              label: "Needs attention",
              value: read ? attention : null,
              state: attention ? "words not read" : "nothing",
              tone: attention ? "warning" : "muted",
              on: section === "files" && status === "attention",
              does: "Show files FRIDAY could not read",
              onPress: () => go({ section: "files", status: "attention" }),
            },
            {
              key: "collections",
              label: "Collections",
              value:
                sets.loaded && sets.supported ? sets.items.length : sets.supported ? null : "—",
              state: sets.supported
                ? `${sets.items.reduce((sum, row) => sum + row.files, 0).toLocaleString()} files in them`
                : "desktop app only",
              tone: "primary",
              on: section === "collections",
              does: "Open Collections",
              onPress: () => go({ section: "collections" }),
            },
          ]}
        />
        <SettleStrip items={settle} />
        <SectionPageTabs
          address={LIBRARY_ADDRESS}
          label="Library sections"
          value={section}
          onChange={(next) => go({ section: next })}
          icons={ICONS}
          badges={{
            ...(read ? { files: { count: items.length } } : {}),
            ...(sets.loaded && sets.supported
              ? {
                  collections: {
                    count: sets.items.length,
                    ...(broken.length ? { warning: "A source could not be read" } : {}),
                  },
                }
              : {}),
          }}
        />
        <SectionPanel address={LIBRARY_ADDRESS} value={section}>
          {section === "collections" ? (
            <CollectionsPanel
              sets={sets}
              now={now}
              onOpen={(id, at) => open("collections", id, at)}
              onNew={() => void newCollection()}
              onReady={() => go({ section: "ready" })}
            />
          ) : section === "ready" ? (
            <ReadyPanel sets={sets} onOpen={(id, at) => open("collections", id, at)} />
          ) : (
            <FilesPanel
              files={files}
              filters={{ ...filters, status }}
              onFilters={({ status: next, ...patch }) => {
                if (Object.keys(patch).length) setFilters((was) => ({ ...was, ...patch }));
                if (next) go({ section: "files", status: next });
              }}
              now={now}
              openId={openId}
              onOpen={(id, at) => open("files", id, at)}
              onUpload={() => input.current?.click()}
            />
          )}
        </SectionPanel>
        <AskFridayPanel
          page="library"
          about="She sees the list of your Library files and the ones used in Auto mode. To ask one file or one collection, open it and use Ask there."
          placeholder="What is in my Library right now?"
          extra={formatLibraryExtra}
          shape={(text) => (looksLikeLibraryTeach(text) ? text : `Library: ${text}`)}
        />
        <input
          ref={input}
          type="file"
          multiple
          className="hidden"
          aria-hidden="true"
          tabIndex={-1}
          onChange={(event) => {
            const picked = event.target.files ? Array.from(event.target.files) : [];
            event.target.value = "";
            if (picked.length) void files.upload(picked);
          }}
        />
        {item ? (
          <FileDetails
            key={item.id}
            item={item}
            files={files}
            sets={sets.items}
            tab={tab || "preview"}
            onTab={setTab}
            onClose={() => open("files", null)}
          />
        ) : null}
        {set ? (
          <CollectionDetails
            row={set}
            sets={sets}
            files={items}
            now={now}
            tab={tab || "sources"}
            onTab={setTab}
            onClose={() => open("collections", null)}
          />
        ) : null}
      </div>
    </AppShell>
  );
}
