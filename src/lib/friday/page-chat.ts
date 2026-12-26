/**
 * What was asked from a page's own "Ask FRIDAY" panel, kept for the session: the ids of the turns that went to the one
 * chat, or the lines of a page that answers by itself (Import, Hub). The panel shows these and nothing else, so the
 * Terminal never shows what was asked on Doctor. The turns themselves live in the chat; nothing is stored twice.
 */
export type PageLine = { role: "user" | "friday"; text: string };

type PageChat = { turns: readonly string[]; lines: readonly PageLine[] };

const NOTHING: PageChat = { turns: [], lines: [] };
/** Turns and lines a page remembers. */
const KEPT = 20;

let chats: Readonly<Record<string, PageChat>> = {};
const listeners = new Set<() => void>();

const change = (page: string, next: PageChat) => {
  chats = { ...chats, [page]: next };
  for (const listener of [...listeners]) listener();
};

export const pageChat = {
  get: (page: string): PageChat => chats[page] ?? NOTHING,
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  },
  addTurn(page: string, runId: string): void {
    const now = pageChat.get(page);
    change(page, { ...now, turns: [...now.turns, runId].slice(-KEPT) });
  },
  addLine(page: string, line: PageLine): void {
    const now = pageChat.get(page);
    change(page, { ...now, lines: [...now.lines, line].slice(-KEPT) });
  },
  clear(page: string): void {
    change(page, NOTHING);
  },
};

/** The messages of the turns asked from one page, in the chat's own order. Pure. */
export function turnsOf<M extends { runId?: string; role: "user" | "friday"; text: string }>(
  messages: readonly M[],
  turns: readonly string[],
): M[] {
  const own = new Set(turns);
  return messages.filter((message) => message.runId !== undefined && own.has(message.runId));
}
