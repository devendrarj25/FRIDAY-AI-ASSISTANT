/**
 * FRIDAY · saved chats
 *
 * The open conversation is kept in the saved-chats list as it grows (by id, never as a new copy), the stored copy is
 * the whole transcript, and the list says so when it has to let the oldest chat go. Pure functions here; the chat
 * dock owns the storage calls and the confirms.
 */

import type { Message } from "./brain-engine";
import { CHAT_TITLE_MAX } from "./chat-turn";

export type Session = { id: string; title: string; at: number; messages: Message[] };

/** Saved chats kept at most. Past this the oldest goes, and the owner is told before it happens. */
export const MAX_SESSIONS = 200;

export const SESSION_KEY = "friday.chat.sessions.v1";
export const CURRENT_CHAT_KEY = "friday.chat.current.v1";

export function sessionTitle(messages: Message[]): string {
  const first = messages.find((m) => m.role === "user")?.text.trim() ?? "";
  return (first || "Conversation").replace(/\s+/g, " ").slice(0, CHAT_TITLE_MAX);
}

/**
 * The live thread holds only the newest window of a long chat. Keep the older part that is already stored: the
 * saved copy is the whole transcript, and a loaded long chat never shrinks it.
 */
export function mergeTranscript(stored: Message[], live: Message[]): Message[] {
  const head = live[0];
  if (!head) return stored;
  const at = stored.findIndex((m) => m.id === head.id);
  return at > 0 ? [...stored.slice(0, at), ...live] : live;
}

/** Updates the chat with this id, or adds it as the newest. The title the owner chose is kept. */
export function upsertSession(
  list: Session[],
  id: string,
  messages: Message[],
  now: number,
): Session[] {
  if (!messages.length) return list;
  const existing = list.find((s) => s.id === id);
  const next: Session = {
    id,
    title: existing?.title ?? sessionTitle(messages),
    at: now,
    messages: existing ? mergeTranscript(existing.messages, messages) : messages,
  };
  return [next, ...list.filter((s) => s.id !== id)];
}

/**
 * The saved chats as the FRIDAY folder holds them, plus what this window saved after that. The browser copy reaches the
 * disk seconds later than the folder's, so after a power cut it is the older one of the two and must not count.
 */
export function withStored(list: Session[], stored: Session[]): Session[] {
  const newest = Math.max(0, ...stored.map((s) => s.at));
  const mine = new Map(list.map((s) => [s.id, s]));
  const known = new Set(stored.map((s) => s.id));
  return [
    ...list.filter((s) => !known.has(s.id) && s.at > newest),
    ...stored.map((s) => {
      const own = mine.get(s.id);
      return own && own.at > s.at ? own : s;
    }),
  ];
}

/** How many chats a save of `id` would push out of the list. */
export function wouldDrop(list: Session[], id: string): number {
  const has = list.some((s) => s.id === id);
  return has ? 0 : Math.max(0, list.length + 1 - MAX_SESSIONS);
}

export function trimSessions(list: Session[]): { kept: Session[]; dropped: number } {
  if (list.length <= MAX_SESSIONS) return { kept: list, dropped: 0 };
  return { kept: list.slice(0, MAX_SESSIONS), dropped: list.length - MAX_SESSIONS };
}

/** The same chat as the saved one, word for word. A chat that matches loses nothing when it is closed. */
export function isSaved(list: Session[], id: string | null, messages: Message[]): boolean {
  if (!messages.length) return true;
  const saved = id ? list.find((s) => s.id === id) : undefined;
  if (!saved) return false;
  const last = messages[messages.length - 1]!;
  const tail = saved.messages[saved.messages.length - 1];
  return Boolean(tail && tail.id === last.id && tail.text === last.text);
}

export function newSessionId(now: number): string {
  return `s-${now}-${Math.random().toString(36).slice(2, 6)}`;
}
