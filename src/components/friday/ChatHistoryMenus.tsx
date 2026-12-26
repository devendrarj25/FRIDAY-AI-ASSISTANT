import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  Copy,
  Download,
  History,
  MessageSquarePlus,
  Pencil,
  RotateCcw,
  Save,
  Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { IconAction } from "@/components/friday/ChatToolbar";
import { brain } from "@/lib/friday/brain-engine";
import { downloadChat, transcriptText } from "@/lib/friday/chat-export";
import type { ChatHistory } from "@/lib/friday/chat-history-controller";
import type { Session } from "@/lib/friday/chat-history";
import { copyText } from "@/lib/friday/clipboard";

/**
 * The chat-history menu, the Actions menu and the rename field of the chat dock. They sit in their own memoised
 * components and read the transcript only when an item is used, so a streaming reply does not rebuild them.
 */

/** The saved chats whose name or words hold every word that was typed. */
export function findChats(sessions: Session[], query: string): Session[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return sessions;
  return sessions.filter((s) => {
    const text = `${s.title}\n${s.messages.map((m) => m.text).join("\n")}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/** What the open menu shows. It exists only while the menu is open, so a closed one costs nothing. */
function HistoryRows({
  sessions,
  history,
  onSwitch,
}: {
  sessions: Session[];
  history: ChatHistory;
  onSwitch: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const found = useMemo(() => findChats(sessions, query), [sessions, query]);
  return (
    <>
      <DropdownMenuLabel>Saved chats</DropdownMenuLabel>
      {sessions.length ? (
        <div className="px-2 pb-1">
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            // The menu would take the letters for its own keyboard search; Escape and the arrows stay the menu's.
            onKeyDown={(e) => {
              if (e.key.length === 1 || e.key === "Backspace") e.stopPropagation();
            }}
            placeholder="Search saved chats"
            aria-label="Search saved chats"
            className="h-7 text-note"
          />
        </div>
      ) : null}
      {found.length === 0 ? (
        <DropdownMenuItem disabled>
          {sessions.length ? "No saved chat has these words" : "No saved chats yet"}
        </DropdownMenuItem>
      ) : (
        found.map((s) => (
          <DropdownMenuSub key={s.id}>
            <DropdownMenuSubTrigger>
              <span className="truncate">{s.title}</span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuItem onSelect={() => onSwitch(s.id)}>
                <MessageSquarePlus className="size-4" /> Switch to this chat
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => history.beginRename(s.id)}>
                <Pencil className="size-4" /> Rename
              </DropdownMenuItem>
              <DropdownMenuItem
                className="text-destructive"
                onSelect={() => history.deleteSaved(s.id)}
              >
                <Trash2 className="size-4" /> Delete
              </DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        ))
      )}
    </>
  );
}

export const HistoryMenu = memo(function HistoryMenu({
  variant = "ghost",
  ...props
}: {
  sessions: Session[];
  history: ChatHistory;
  onSwitch: (id: string) => void;
  /** With its edge on the voice bar, like its neighbours there. */
  variant?: "ghost" | "outline";
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconAction icon={History} label="Chat history" below variant={variant}>
          <ChevronDown className="size-3" />
        </IconAction>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-72 w-64 overflow-y-auto">
        <HistoryRows {...props} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
});

export const ActionsMenu = memo(function ActionsMenu({
  history,
  hasMessages,
  busy,
}: {
  history: ChatHistory;
  hasMessages: boolean;
  busy: boolean;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="h-7 gap-1 px-2 text-note"
          title="Chat actions"
        >
          Actions <ChevronDown className="size-3" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuItem onSelect={() => history.newChat()}>
          <MessageSquarePlus className="size-4" /> New chat
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => history.saveNow()} disabled={!hasMessages}>
          <Save className="size-4" /> Save chat
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => downloadChat("md")}>
          <Download className="size-4" /> Export as Markdown
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => downloadChat("json")}>
          <Download className="size-4" /> Export as JSON
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void copyText(transcriptText())}>
          <Copy className="size-4" /> Copy transcript
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => brain.regenerate()} disabled={busy}>
          <RotateCcw className="size-4" /> Regenerate
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          className="text-destructive"
          disabled={!hasMessages}
          onSelect={() => history.deleteOpenChat()}
        >
          <Trash2 className="size-4" /> Delete chat
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
});

/** The saved-chats rows of the Full chat rail. */
export const SavedChatRows = memo(function SavedChatRows({
  sessions,
  currentId,
  history,
  onSwitch,
}: {
  sessions: Session[];
  currentId: string | null;
  history: ChatHistory;
  onSwitch: (id: string) => void;
}) {
  if (sessions.length === 0) {
    return (
      <li className="px-1.5 py-2 text-meta-sm text-muted-foreground">
        No saved chats yet. The open chat is saved on its own once it has a message.
      </li>
    );
  }
  return (
    <>
      {sessions.map((s) => (
        <li key={s.id} className="group flex items-center gap-0.5 rounded-ctl">
          <button
            type="button"
            onClick={() => onSwitch(s.id)}
            title={`Switch to ${s.title}`}
            aria-current={s.id === currentId ? "true" : undefined}
            className="min-w-0 flex-1 truncate rounded-ctl px-1.5 py-1 text-left text-note text-foreground/85 transition-colors hover:bg-primary/10 hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary"
          >
            {s.title}
          </button>
          <button
            type="button"
            aria-label={`Rename ${s.title}`}
            title="Rename"
            onClick={() => history.beginRename(s.id)}
            className="chat-row-action inline-flex size-5 items-center justify-center rounded-ctl text-muted-foreground hover:bg-primary/10 hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary"
          >
            <Pencil className="size-3" />
          </button>
          <button
            type="button"
            aria-label={`Delete ${s.title}`}
            title="Delete"
            onClick={() => history.deleteSaved(s.id)}
            className="chat-row-action inline-flex size-5 items-center justify-center rounded-ctl text-muted-foreground hover:bg-destructive/10 hover:text-destructive focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary"
          >
            <Trash2 className="size-3" />
          </button>
        </li>
      ))}
    </>
  );
});

/**
 * Rename in place, in the dock itself (a prompt box does not exist in the desktop window). Enter saves, Escape
 * cancels, an empty name keeps the old one.
 */
export function RenameChatField({ session, history }: { session: Session; history: ChatHistory }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, [session.id]);
  return (
    <div className="flex items-center gap-1 border-b border-primary/10 px-3 py-1.5">
      <Input
        ref={ref}
        defaultValue={session.title}
        aria-label="Rename chat"
        maxLength={80}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            history.commitRename(session.id, e.currentTarget.value);
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            history.cancelRename();
          }
        }}
        className="h-7 border-primary/25 bg-surface font-mono text-xs"
      />
      <Button
        size="sm"
        variant="outline"
        className="h-7 px-2 text-note"
        onClick={() => history.commitRename(session.id, ref.current?.value ?? "")}
      >
        Save name
      </Button>
      <Button
        size="sm"
        variant="ghost"
        className="h-7 px-2 text-note"
        onClick={() => history.cancelRename()}
      >
        Cancel
      </Button>
    </div>
  );
}
