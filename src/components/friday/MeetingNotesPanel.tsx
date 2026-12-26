import { useMemo, useState } from "react";
import {
  BookMarked,
  BookmarkPlus,
  ClipboardCopy,
  Eraser,
  ListPlus,
  NotebookPen,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { HudPanel as Panel } from "@/components/friday/ui";
import { Button } from "@/components/ui/button";
import { personalDesk } from "@/lib/friday/personal-desk";
import { Input } from "@/components/ui/input";
import { askConfirm } from "@/lib/friday/ask-owner";
import { copyText } from "@/lib/friday/clipboard";
import { makeNotes, notesToMarkdown } from "@/lib/friday/self/meeting-notes";
import { memory, type MemoryItem } from "@/lib/friday/self/memory-engine";
import { useMemory } from "@/lib/friday/self/use-self";

/** Marks a note in memory as one of a meeting. */
export const MEETING_TAG = "meeting";

function SavedMeetings({ saved }: { saved: MemoryItem[] }) {
  const [openId, setOpenId] = useState("");
  const [shown, setShown] = useState(8);
  const forget = async (note: MemoryItem) => {
    const yes = await askConfirm({
      title: `Delete the notes “${note.title}”?`,
      lines: ["The to-dos made from them stay."],
      confirmLabel: "Delete",
      destructive: true,
    });
    if (yes) memory.forget(note.id);
  };
  return (
    <Panel title="Saved meetings" icon={BookMarked} hint={`${saved.length} kept in memory`}>
      {saved.length ? (
        <ul>
          {saved.slice(0, shown).map((note) => (
            <li key={note.id} className="border-b border-border/60 py-2 last:border-0">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  aria-expanded={openId === note.id}
                  className="min-w-0 flex-1 truncate rounded-ctl text-left text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  onClick={() => setOpenId((id) => (id === note.id ? "" : note.id))}
                >
                  {note.title}
                  <span className="ml-2 text-meta-sm text-muted-foreground">
                    {new Date(note.createdAt).toLocaleDateString("en-GB", {
                      day: "numeric",
                      month: "short",
                      year: "numeric",
                    })}
                  </span>
                </button>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Copy ${note.title}`}
                  onClick={async () =>
                    (await copyText(note.text))
                      ? toast.success("Notes copied")
                      : toast.error("Could not copy.")
                  }
                >
                  <ClipboardCopy className="size-3.5" />
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Delete ${note.title}`}
                  onClick={() => forget(note)}
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </div>
              {openId === note.id ? (
                <pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-ctl bg-background p-3 text-data">
                  {note.text}
                </pre>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-meta-sm text-muted-foreground">
          No meeting saved yet. FRIDAY can also find a saved one when you ask about it in chat.
        </p>
      )}
      {saved.length > shown ? (
        <Button size="sm" variant="outline" onClick={() => setShown((n) => n + 8)}>
          Show more ({saved.length - shown})
        </Button>
      ) : null}
    </Panel>
  );
}

/**
 * Notes from a meeting or lecture transcript: decisions, action items with who and by when, open questions.
 * Rules only, on this PC; the transcript is treated as data. Action items can be added to the to-do list.
 */
export function MeetingNotesPanel() {
  const [text, setText] = useState("");
  const [title, setTitle] = useState("");
  /** The transcript whose actions are on the list already: a second press must not add them twice. */
  const [added, setAdded] = useState("");
  const notes = useMemo(() => (text.trim() ? makeNotes(text) : null), [text]);
  const { items } = useMemory();
  const saved = useMemo(
    () =>
      items
        .filter((item) => item.tags.includes(MEETING_TAG) && item.tier !== "archived")
        .sort((a, b) => b.createdAt - a.createdAt),
    [items],
  );
  const name = title.trim() || `Meeting of ${new Date().toLocaleDateString("en-GB")}`;

  const addActions = () => {
    if (!notes?.actions.length) return;
    for (const item of notes.actions) {
      const label = `${item.who ? `${item.who}: ` : ""}${item.what}`.slice(0, 180);
      personalDesk.add(label, item.dueAt ?? null, {
        list: "Meetings",
        note: `From: ${name}`,
        ...(item.who && !/^(?:i|me|main|you)$/i.test(item.who) ? { waitingOn: item.who } : {}),
      });
    }
    setAdded(text);
    toast.success(`${notes.actions.length} action item(s) added to your to-do list`);
  };

  const copy = async () => {
    if (!notes) return;
    if (await copyText(notesToMarkdown(notes, name))) toast.success("Notes copied");
    else toast.error("Copy was blocked; select the text and copy it by hand");
  };

  const save = () => {
    if (!notes) return;
    memory.remember({
      tier: "semantic",
      title: name.slice(0, 80),
      text: notesToMarkdown(notes, name).slice(0, 4000),
      tags: ["note", MEETING_TAG],
      source: "user",
      confidence: 1,
      pinned: false,
    });
    setText("");
    setTitle("");
    toast.success(`Saved: ${name}`);
  };

  return (
    <div className="space-y-4">
      <Panel
        title="Meeting notes"
        icon={NotebookPen}
        hint={
          notes
            ? `${notes.decisions.length} decisions · ${notes.actions.length} actions`
            : "from a transcript"
        }
      >
        <Input
          value={title}
          aria-label="Name of the meeting"
          placeholder="Name of the meeting (optional)"
          maxLength={80}
          onChange={(event) => setTitle(event.target.value)}
          className="mb-2 h-8 text-sm"
        />
        <textarea
          value={text}
          onChange={(event) => setText(event.target.value)}
          rows={6}
          placeholder={
            'Paste a transcript. A line like "Ravi: I\'ll send the quote by friday." becomes an action item.'
          }
          aria-label="Transcript"
          className="w-full rounded-md border border-border bg-background p-2 text-data text-foreground"
        />
        {notes ? (
          <div className="mt-3 grid gap-2">
            <pre className="whitespace-pre-wrap break-words text-data text-foreground">
              {notesToMarkdown(notes)}
            </pre>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="secondary"
                onClick={addActions}
                disabled={!notes.actions.length || added === text}
              >
                <ListPlus className="mr-1 size-4" /> Add actions to to-do
              </Button>
              <Button size="sm" variant="secondary" onClick={() => copy()}>
                <ClipboardCopy className="mr-1 size-4" /> Copy
              </Button>
              <Button size="sm" onClick={save}>
                <BookmarkPlus className="mr-1 size-4" /> Save notes
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setText("")}>
                <Eraser className="mr-1 size-4" /> Clear
              </Button>
            </div>
          </div>
        ) : (
          <p className="mt-2 text-meta-sm text-muted-foreground">
            Nothing is sent anywhere. English and Hinglish are read; a name or a date appears only
            if the words say one.
          </p>
        )}
      </Panel>
      <SavedMeetings saved={saved} />
    </div>
  );
}
