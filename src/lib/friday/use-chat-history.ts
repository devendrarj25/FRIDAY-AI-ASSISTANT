import { useEffect, useMemo, useSyncExternalStore } from "react";
import { brain } from "./brain-engine";
import {
  createChatHistory,
  type ChatHistory,
  type ChatHistoryView,
} from "./chat-history-controller";
import { SESSION_KEY, type Session } from "./chat-history";
import { readDiskState, readLocalState, writeState } from "./persist";

/** How long the open chat rests before it is saved (a reply that is still streaming is never saved half-way). */
const AUTOSAVE_MS = 600;

/**
 * The saved-chats list for the chat dock. The open chat is saved on its own as it grows and when the window
 * hides or closes; the dock gets the list, the actions and one notice line.
 */
export function useChatHistory(
  messages: unknown,
  busy: boolean,
): { history: ChatHistory; view: ChatHistoryView } {
  const history = useMemo(
    () =>
      createChatHistory({
        read: readLocalState,
        write: writeState,
        confirm: (question) => (typeof window === "undefined" ? true : window.confirm(question)),
        now: Date.now,
        brain: {
          getMessages: () => brain.getSnapshot().messages,
          clear: () => brain.clearChat(),
          load: (list) => brain.loadConversation(list),
          forget: (list) => brain.forgetConversation(list),
        },
      }),
    [],
  );
  const view = useSyncExternalStore(history.subscribe, history.getView, history.getView);

  useEffect(() => {
    void readDiskState<Session[]>(SESSION_KEY).then((stored) => history.takeStored(stored));
  }, [history]);

  useEffect(() => {
    if (busy) return;
    const timer = setTimeout(() => history.autosave(), AUTOSAVE_MS);
    return () => clearTimeout(timer);
  }, [history, messages, busy]);

  useEffect(() => {
    const flush = () => {
      if (!brain.getSnapshot().activeRunId) history.autosave();
    };
    const onHide = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("beforeunload", flush);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.removeEventListener("beforeunload", flush);
      document.removeEventListener("visibilitychange", onHide);
      flush();
    };
  }, [history]);

  return { history, view };
}
