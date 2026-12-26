/** One Library file: the words FRIDAY could read, a question about it, and what it is. */
import { useState } from "react";
import {
  BookOpen,
  FolderOpen,
  Info,
  MessageSquare,
  Pencil,
  Pin,
  ScanText,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { AskFridayPanel } from "@/components/friday/AskFridayPanel";
import { StatusPill } from "@/components/friday/ui";
import { formatBytes } from "@/lib/friday/attachments";
import { copyText } from "@/lib/friday/clipboard";
import { collections, type Collection } from "@/lib/friday/collections";
import { libraryTypeHonesty, type LibraryRecord } from "@/lib/friday/library-engine";
import { DetailsSheet, Trouble } from "../capability/DetailsSheet";
import { FileState } from "./FilesPanel";
import { originLabel, typeLabel } from "./library-view";
import type { LibraryFiles } from "./use-library";

const SHOWN = 8000;
const TABS = [
  { key: "preview", label: "Preview", icon: ScanText },
  { key: "ask", label: "Ask", icon: MessageSquare },
  { key: "about", label: "About", icon: Info },
];

export function FileDetails({
  item,
  files,
  sets,
  tab,
  onTab,
  onClose,
}: {
  item: LibraryRecord;
  files: LibraryFiles;
  /** The owner's collections, to put it in one. */
  sets: readonly Collection[];
  tab: string;
  onTab: (key: string) => void;
  onClose: () => void;
}) {
  const [whole, setWhole] = useState(false);
  const words = item.text || "";
  const honest = libraryTypeHonesty(item);
  const inside = sets.filter((row) =>
    row.sources.some((source) => source.kind === "library" && source.ref === item.id),
  );
  const free = sets.filter((row) => !row.builtIn && !inside.includes(row));

  const putIn = async (id: string) => {
    const row = free.find((set) => set.id === id);
    if (!row) return;
    const done = await collections.change("add", {
      id,
      sources: [{ kind: "library", ref: item.id, title: item.name }],
    });
    if (done.ok) toast.success(`${item.name} is in ${row.name}.`);
    else toast.error(done.error ?? "It was not added.");
  };

  return (
    <DetailsSheet
      title={item.name}
      badges={
        <>
          <StatusPill label={typeLabel(item.type)} tone="muted" />
          <FileState item={item} />
        </>
      }
      summary={`${formatBytes(item.size)}, ${originLabel(item)}`}
      idPrefix="library-file"
      tabs={TABS}
      value={tab}
      onTab={onTab}
      onClose={onClose}
      header={
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => files.analyse(item)}>
            <ScanText className="size-4" /> Analyse
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={files.busy === `teach:${item.id}`}
            title="Put its words into memory"
            onClick={() => void files.teach(item)}
          >
            <BookOpen className="size-4" /> Teach
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => files.pin([item], !item.pinnedForAuto)}
          >
            <Pin className="size-4" /> {item.pinnedForAuto ? "Unpin Auto" : "Use in Auto Mode"}
          </Button>
          <Button size="sm" variant="outline" onClick={() => files.generate(item)}>
            <Pencil className="size-4" /> Generate / Edit in Chat
          </Button>
          <Button size="sm" variant="outline" onClick={() => void files.reveal(item)}>
            <FolderOpen className="size-4" /> Reveal
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void files.remove([item]).then((done) => done && onClose())}
          >
            <Trash2 className="size-4" /> Delete
          </Button>
        </div>
      }
    >
      {tab === "ask" ? (
        <AskFridayPanel
          page={`library:${item.id}`}
          open
          title="Ask about this file"
          about="She answers from the words she could read of this file, and says so when they do not answer it."
          placeholder="What is the last date in it?"
          extra={() => files.factsOf(item)}
          shape={(text) => `About the Library file library:${item.id}: ${text}`}
        />
      ) : tab === "about" ? (
        <div className="space-y-4">
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-meta">
            {[
              ["Added", new Date(item.createdAt).toLocaleString()],
              ["Changed", new Date(item.updatedAt).toLocaleString()],
              ["Version", String(item.version)],
              ["Came from", item.source],
              [
                "Words read",
                words ? words.split(/\s+/).filter(Boolean).length.toLocaleString() : "none",
              ],
              [
                "Taught",
                item.memoryIds.length ? `${item.memoryIds.length} part(s) in memory` : "no",
              ],
              ["Id", item.id],
              ["Hash", item.hash.slice(0, 16)],
              ...(item.members?.length ? [["Holds", `${item.members.length} files`]] : []),
              ...(item.skipped?.length ? [["Left out", item.skipped.slice(0, 8).join("; ")]] : []),
            ].map(([key, value]) => (
              <div key={key} className="contents">
                <dt className="text-muted-foreground">{key}</dt>
                <dd className="min-w-0 break-words">{value}</dd>
              </div>
            ))}
          </dl>
          <div className="flex flex-wrap items-center gap-2 text-meta">
            <span className="text-muted-foreground">In collections</span>
            {inside.length
              ? inside.map((row) => <StatusPill key={row.id} label={row.name} />)
              : "none"}
            {free.length ? (
              <select
                aria-label="Add to a collection"
                className="h-8 rounded-ctl border border-border bg-surface px-2 text-meta"
                value=""
                onChange={(event) => void putIn(event.target.value)}
              >
                <option value="">Add to a collection…</option>
                {free.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.name}
                  </option>
                ))}
              </select>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {item.extractNote ? <Trouble>{item.extractNote}</Trouble> : null}
          {words ? (
            <>
              <pre className="whitespace-pre-wrap break-words rounded-ctl border border-border bg-background p-3 text-note-sm text-foreground">
                {whole ? words : words.slice(0, SHOWN)}
              </pre>
              <div className="flex flex-wrap gap-2">
                {words.length > SHOWN ? (
                  <Button size="sm" variant="outline" onClick={() => setWhole((was) => !was)}>
                    {whole ? "Show less" : "Show all of it"}
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    void copyText(words).then((ok) =>
                      ok ? toast.success("Its words are copied.") : toast.error("Not copied."),
                    )
                  }
                >
                  Copy text
                </Button>
              </div>
            </>
          ) : (
            <p className="text-meta text-muted-foreground">
              {honest || "No words could be read from it. FRIDAY does not make them up."}
            </p>
          )}
        </div>
      )}
    </DetailsSheet>
  );
}
