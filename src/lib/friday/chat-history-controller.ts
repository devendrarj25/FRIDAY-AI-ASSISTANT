/**
 * FRIDAY · the saved-chats list, kept for the owner
 *
 * One owner of what the chat dock used to do inline: the open chat is saved as it grows, New chat and a switch save
 * it first, Delete and Clear ask before a chat is lost, and a rename is a plain function. Storage, the confirm and
 * the clock are passed in, so the rules run in tests without a window.
 */

import type { Message } from "./brain-engine";
import {
  CURRENT_CHAT_KEY,
  MAX_SESSIONS,
  SESSION_KEY,
  isSaved,
  newSessionId,
  trimSessions,
  upsertSession,
  withStored,
  wouldDrop,
  type Session,
} from "./chat-history";
import { renamedTitle } from "./chat-turn";

export type ChatHistoryDeps = {
  read: <T>(key: string) => T | null;
  write: (key: string, value: unknown) => void;
  confirm: (question: string) => boolean;
  now: () => number;
  /** What the brain does with the chats: the transcript on screen and the three ways to leave it. */
  brain: {
    getMessages: () => Message[];
    clear: () => void;
    load: (messages: Message[]) => boolean;
    /** A saved chat was deleted: it leaves the other places that hold a copy of it. */
    forget?: (messages: Message[]) => void;
  };
};

export type ChatHistoryView = {
  sessions: Session[];
  currentId: string | null;
  notice: string | null;
  renamingId: string | null;
};

export const FULL_QUESTION = `Saved chats are full (${MAX_SESSIONS}). Saving this chat removes the oldest saved chat. Continue?`;

export function createChatHistory(deps: ChatHistoryDeps) {
  let view: ChatHistoryView = {
    sessions: deps.read<Session[]>(SESSION_KEY) ?? [],
    currentId: deps.read<string>(CURRENT_CHAT_KEY),
    notice: null,
    renamingId: null,
  };
  const listeners = new Set<() => void>();
  /** The chat whose "history is full" question was declined: it is not asked again until the chat changes. */
  let declinedFor: string | null = null;
  /** After a delete of the open chat's saved copy, autosave waits for the next new message. */
  let quietAfter: string | null = null;
  /** The id the open chat will be saved under until it is saved once (so a declined question is remembered). */
  let draftId: string | null = null;

  const set = (patch: Partial<ChatHistoryView>) => {
    view = { ...view, ...patch };
    listeners.forEach((l) => l());
  };
  const storeSessions = (list: Session[]) => {
    deps.write(SESSION_KEY, list);
    set({ sessions: list });
  };
  const storeCurrent = (id: string | null) => {
    deps.write(CURRENT_CHAT_KEY, id);
    set({ currentId: id });
  };

  /** Writes the open chat into the list (update by id). False when it could not be kept (declined at the cap). */
  function save(): boolean {
    const messages = deps.brain.getMessages();
    if (!messages.length) return true;
    const last = messages[messages.length - 1]!.id;
    if (quietAfter === last) return true;
    const id = view.currentId ?? (draftId ??= newSessionId(deps.now()));
    if (wouldDrop(view.sessions, id) > 0) {
      if (declinedFor === id) return false;
      if (!deps.confirm(FULL_QUESTION)) {
        declinedFor = id;
        set({ notice: "This chat is not saved: saved chats are full." });
        return false;
      }
    }
    const merged = upsertSession(view.sessions, id, messages, deps.now());
    const { kept, dropped } = trimSessions(merged);
    storeSessions(kept);
    if (view.currentId !== id) storeCurrent(id);
    draftId = null;
    set({
      notice: dropped
        ? `Saved chats are full: the ${dropped === 1 ? "oldest chat was" : `${dropped} oldest chats were`} removed.`
        : view.notice && /not saved/.test(view.notice)
          ? null
          : view.notice,
    });
    return true;
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    getView: () => view,
    /** Autosave, called when the open thread changes and no reply is running. */
    autosave: save,
    /** What the FRIDAY folder holds, once it has been read (nothing is written for it). */
    takeStored(stored: Session[] | null) {
      if (!Array.isArray(stored)) return;
      const sessions = withStored(view.sessions, stored);
      if (JSON.stringify(sessions) !== JSON.stringify(view.sessions)) set({ sessions });
    },
    saveNow() {
      if (save()) set({ notice: deps.brain.getMessages().length ? "Chat saved." : null });
    },
    dismissNotice: () => set({ notice: null }),

    /** New chat: the open chat is saved first, so nothing is lost; it asks only when it could not be saved. */
    newChat() {
      const messages = deps.brain.getMessages();
      if (!save() && !isSaved(view.sessions, view.currentId, messages)) {
        if (!deps.confirm("This chat is not saved. Start a new chat and lose it?")) return false;
      }
      storeCurrent(null);
      declinedFor = null;
      quietAfter = null;
      draftId = null;
      deps.brain.clear();
      return true;
    },

    /** Delete chat (the open one): asks, then removes the saved copy and clears the screen. */
    deleteOpenChat() {
      const messages = deps.brain.getMessages();
      if (!messages.length) return false;
      if (!deps.confirm("Delete this chat? It is removed from saved chats too.")) return false;
      if (view.currentId) storeSessions(view.sessions.filter((s) => s.id !== view.currentId));
      storeCurrent(null);
      declinedFor = null;
      quietAfter = null;
      draftId = null;
      deps.brain.clear();
      return true;
    },

    /** Opens a saved chat. The open chat is saved first; false when a reply is still running. */
    switchTo(id: string) {
      const target = view.sessions.find((s) => s.id === id);
      if (!target) return false;
      const keep = deps.brain.getMessages();
      if (!save() && !isSaved(view.sessions, view.currentId, keep)) {
        if (!deps.confirm("This chat is not saved. Open another chat and lose it?")) return false;
      }
      const opened = deps.brain.load(target.messages);
      if (!opened) return false;
      storeCurrent(target.id);
      declinedFor = null;
      quietAfter = null;
      draftId = null;
      return true;
    },

    deleteSaved(id: string) {
      const target = view.sessions.find((s) => s.id === id);
      if (!target) return false;
      if (!deps.confirm(`Delete the saved chat "${target.title}"?`)) return false;
      storeSessions(view.sessions.filter((s) => s.id !== id));
      deps.brain.forget?.(target.messages);
      if (view.currentId === id) {
        const open = deps.brain.getMessages();
        quietAfter = open.length ? open[open.length - 1]!.id : null;
        storeCurrent(null);
      }
      return true;
    },

    beginRename: (id: string) => set({ renamingId: id }),
    cancelRename: () => set({ renamingId: null }),
    commitRename(id: string, input: string) {
      const target = view.sessions.find((s) => s.id === id);
      if (!target) return set({ renamingId: null });
      const title = renamedTitle(target.title, input);
      storeSessions(view.sessions.map((s) => (s.id === id ? { ...s, title } : s)));
      set({ renamingId: null });
    },
  };
}

export type ChatHistory = ReturnType<typeof createChatHistory>;
