/** One record open over the list: read and change it, settle it with one that disagrees, and see where it came from. */
import { useState } from "react";
import { toast } from "sonner";
import {
  Archive,
  ArchiveRestore,
  Check,
  Copy,
  Database,
  Pin,
  PinOff,
  Sparkles,
  Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { StatusPill } from "@/components/friday/ui";
import { DetailsSheet, Trouble } from "@/components/friday/capability/DetailsSheet";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { askConfirm } from "@/lib/friday/ask-owner";
import { applyOwnerCorrection } from "@/lib/friday/brain/memory-fabric";
import { looksSensitive } from "@/lib/friday/brain/memory-policy";
import { vectorIndex } from "@/lib/friday/brain/vector-index";
import { copyText } from "@/lib/friday/clipboard";
import { memory, type MemoryItem } from "@/lib/friday/self/memory-engine";
import { reviseDurable } from "@/lib/friday/self/memory-teach";
import { useMemory } from "@/lib/friday/self/use-self";
import { relative } from "../brain/brain-words";
import { keepRow, pinRow, rivalsOf, type MemoryRow } from "./memory-rows";

const indexItem = (item: MemoryItem) =>
  void vectorIndex.add(`${item.title}\n\n${item.text}`, item.tier, item.title, item.id);

export function MemorySheet({
  row,
  onForget,
  onOpen,
  onClose,
}: {
  row: MemoryRow;
  /** Resolves to true when it was forgotten. */
  onForget: (row: MemoryRow) => Promise<boolean>;
  onOpen: (id: string) => void;
  onClose: () => void;
}) {
  const { items } = useMemory();
  const { item } = row;
  const [title, setTitle] = useState(row.title);
  const [text, setText] = useState(row.text);
  const [why, setWhy] = useState("");
  const changed = title !== row.title || text !== row.text;
  const rivals = item ? rivalsOf(item, items) : [];
  const editable = Boolean(item) && !row.sensitive;

  const close = async () => {
    if (
      changed &&
      !(await askConfirm({
        title: "Leave without saving?",
        lines: ["What you changed in this memory is not saved yet."],
        confirmLabel: "Leave",
        cancelLabel: "Go on",
      }))
    )
      return;
    onClose();
  };
  /** The stores refuse a secret; said here before anything is written. */
  const refused = () => {
    if (!looksSensitive(`${title} ${text}`)) return false;
    setWhy("This looks like a password, a key or a private number, so it is not kept in memory.");
    return true;
  };

  const save = () => {
    if (!item || refused()) return;
    const saved = reviseDurable(item.id, title.trim(), text.trim());
    if (!saved) {
      setWhy("That record is gone.");
      return;
    }
    indexItem(saved);
    toast.success(`Updated ${saved.tier} memory`, {
      action: {
        label: "Undo",
        onClick: () => {
          memory.update(item.id, { title: item.title, text: item.text });
          indexItem(item);
        },
      },
    });
    onClose();
  };
  const correct = () => {
    if (refused()) return;
    const out = applyOwnerCorrection({ title: title.trim(), text: text.trim() });
    indexItem(out.item);
    toast.success(out.supersededId ? "Corrected; the old version is kept as history" : out.reason);
    onClose();
  };

  return (
    <DetailsSheet
      title={row.title}
      badges={
        <>
          <StatusPill label={row.place} tone="primary" />
          {row.kind ? <StatusPill label={row.kind} tone="muted" /> : null}
          {row.pinned ? <StatusPill label="pinned" tone="accent" /> : null}
          {row.verified ? <StatusPill label="verified" tone="accent" /> : null}
          {row.contradiction ? <StatusPill label="contradiction" tone="warning" /> : null}
        </>
      }
      summary={
        item
          ? `From ${item.source} · used ${item.uses}× · ${Math.round(item.confidence * 100)}% sure · ${relative(item.updatedAt)}`
          : `In the quick list of this chat · ${relative(row.at)}`
      }
      header={
        <div className="flex flex-wrap items-center gap-1.5">
          <Button size="sm" variant="outline" className={SMALL_BUTTON} onClick={() => pinRow(row)}>
            {row.pinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
            {row.pinned ? "Unpin" : "Pin"}
          </Button>
          {item && !row.verified ? (
            <Button
              size="sm"
              variant="outline"
              className={SMALL_BUTTON}
              onClick={() => {
                memory.update(item.id, { verified: true });
                toast.success("Marked as right");
              }}
            >
              <Check className="size-3.5" /> Mark verified
            </Button>
          ) : null}
          {item && item.tier !== "archived" && item.tier !== "permanent" ? (
            <Button
              size="sm"
              variant="outline"
              className={SMALL_BUTTON}
              title="Move it to a tier that keeps it longer"
              onClick={() => {
                memory.promote(item.id);
                toast.success("Kept longer now");
              }}
            >
              <Sparkles className="size-3.5" /> Promote
            </Button>
          ) : null}
          {item ? (
            <Button
              size="sm"
              variant="outline"
              className={SMALL_BUTTON}
              title={
                item.tier === "archived"
                  ? "Bring it back into recall"
                  : "Keep it, but leave it out of answers"
              }
              onClick={() => {
                if (item.tier === "archived") memory.restore(item.id);
                else memory.archive(item.id);
                toast.success(item.tier === "archived" ? "Back in recall" : "Archived");
              }}
            >
              {item.tier === "archived" ? (
                <ArchiveRestore className="size-3.5" />
              ) : (
                <Archive className="size-3.5" />
              )}
              {item.tier === "archived" ? "Restore from archive" : "Archive"}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="outline"
              className={SMALL_BUTTON}
              title="Write it into the six-tier store, where it survives this list"
              onClick={() => {
                try {
                  const kept = keepRow(row);
                  indexItem(kept);
                  toast.success(`Kept in ${kept.tier} memory`);
                  onOpen(kept.id);
                } catch (error) {
                  setWhy(error instanceof Error ? error.message : String(error));
                }
              }}
            >
              <Database className="size-3.5" /> Keep for good
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            className={SMALL_BUTTON}
            disabled={row.sensitive}
            title={row.sensitive ? "Its words stay in the vault" : undefined}
            onClick={async () =>
              (await copyText(`${row.title}\n\n${row.text}`))
                ? toast.success("Copied")
                : toast.error("Copying was blocked")
            }
          >
            <Copy className="size-3.5" /> Copy
          </Button>
          <Button
            size="sm"
            variant="outline"
            className={`${SMALL_BUTTON} text-destructive`}
            onClick={async () => {
              if (await onForget(row)) onClose();
            }}
          >
            <Trash2 className="size-3.5" /> Forget
          </Button>
        </div>
      }
      tabs={[{ key: "text", label: "Memory" }]}
      value="text"
      onTab={() => undefined}
      onClose={() => void close()}
      idPrefix="memory-sheet"
    >
      <div className="space-y-3">
        {rivals.map((rival) => (
          <div
            key={rival.id}
            className="space-y-2 rounded-ctl border border-warning/40 bg-warning/5 p-2.5 text-xs"
          >
            <p className="text-warning">This one says something else. Which is right?</p>
            <p className="break-words text-foreground">
              {rival.title}: {rival.text}
            </p>
            <div className="flex flex-wrap gap-1.5">
              <Button
                size="sm"
                className={SMALL_BUTTON}
                onClick={() => {
                  memory.supersede(rival.id, item!.id, "the owner said the other one is right");
                  toast.success("Settled. The other one is history now.");
                }}
              >
                The open one is right
              </Button>
              <Button
                size="sm"
                variant="outline"
                className={SMALL_BUTTON}
                onClick={() => {
                  memory.supersede(item!.id, rival.id, "the owner said the other one is right");
                  toast.success("Settled. This one is history now.");
                  onOpen(rival.id);
                }}
              >
                The other one is right
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className={SMALL_BUTTON}
                onClick={() => {
                  for (const one of [rival, item!]) memory.update(one.id, { contradiction: false });
                  toast.success("Both stay");
                }}
              >
                Both are true
              </Button>
            </div>
          </div>
        ))}
        {row.sensitive ? (
          <p className="text-xs text-muted-foreground">
            This memory is private. Its words are kept in the vault of this PC and are not shown,
            exported or sent to a model.
          </p>
        ) : editable ? (
          <>
            <label className="block space-y-1">
              <span className="label-xs text-muted-foreground">Title</span>
              <Input
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                className="bg-surface text-sm"
              />
            </label>
            <label className="block space-y-1">
              <span className="label-xs text-muted-foreground">What she remembers</span>
              <Textarea
                value={text}
                onChange={(event) => setText(event.target.value)}
                className="min-h-32 bg-surface text-sm"
              />
            </label>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" disabled={!changed || !title.trim() || !text.trim()} onClick={save}>
                Update memory
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={!changed || !title.trim() || !text.trim()}
                title="Replace the fact with a correction and keep the old version for questions about the past"
                onClick={correct}
              >
                Correct (keep history)
              </Button>
              <Button size="sm" variant="ghost" onClick={() => void close()}>
                Cancel
              </Button>
            </div>
          </>
        ) : (
          <p className="whitespace-pre-wrap break-words text-sm text-foreground">{row.text}</p>
        )}
        {why ? <Trouble>{why}</Trouble> : null}
        {item ? (
          <dl className="space-y-1.5 border-t border-border/60 pt-3 text-xs text-muted-foreground">
            {[
              ["First kept", relative(item.createdAt)],
              ["Last used", item.uses ? relative(item.lastUsedAt) : "never"],
              ...(item.expiresAt
                ? [["Leaves by itself", new Date(item.expiresAt).toLocaleString()]]
                : []),
              ...(item.invalidReason ? [["History because", item.invalidReason]] : []),
              ...(item.tags.length ? [["Tags", item.tags.join(", ")]] : []),
              ["Id", item.id],
            ].map(([name, value]) => (
              <div key={name} className="flex gap-3">
                <dt className="w-28 shrink-0">{name}</dt>
                <dd className="min-w-0 break-words text-foreground">{value}</dd>
              </div>
            ))}
          </dl>
        ) : null}
      </div>
    </DetailsSheet>
  );
}
