/**
 * Saved chats: the open chat is kept by id as it grows, the stored copy is the whole transcript, the cap is said
 * out loud, and nothing is lost without a question. No window, no storage: the controller takes its dependencies.
 */
import { describe, expect, it } from "vitest";
import {
  MAX_SESSIONS,
  isSaved,
  mergeTranscript,
  sessionTitle,
  trimSessions,
  upsertSession,
  withStored,
  wouldDrop,
  type Session,
} from "../../src/lib/friday/chat-history";
import { createChatHistory, FULL_QUESTION } from "../../src/lib/friday/chat-history-controller";
import { CHAT_TITLE_MAX, renamedTitle } from "../../src/lib/friday/chat-turn";
import type { Message } from "../../src/lib/friday/brain-engine";

const msg = (id: string, role: "user" | "friday", text = id): Message => ({
  id,
  role,
  text,
  at: 1,
});

function harness(initial: Session[] = [], answers: boolean[] = []) {
  const store = new Map<string, unknown>([["friday.chat.sessions.v1", initial]]);
  let messages: Message[] = [];
  const asked: string[] = [];
  const calls: string[] = [];
  let clock = 1000;
  const history = createChatHistory({
    read: <T>(key: string) => (store.has(key) ? (store.get(key) as T) : null),
    write: (key, value) => void store.set(key, value),
    confirm: (q) => {
      asked.push(q);
      return answers.length ? answers.shift()! : true;
    },
    now: () => (clock += 1),
    brain: {
      getMessages: () => messages,
      clear: () => {
        calls.push("clear");
        messages = [];
      },
      load: (list) => {
        calls.push("load");
        messages = list;
        return true;
      },
      forget: (list) => void calls.push(`forget ${list.map((m) => m.text).join(" ")}`),
    },
  });
  return {
    history,
    asked,
    calls,
    setMessages: (m: Message[]) => (messages = m),
    stored: () => store.get("friday.chat.sessions.v1") as Session[],
  };
}

it("a saved chat that is deleted leaves the copies of the database too", () => {
  const { history, calls, setMessages } = harness();
  setMessages([msg("1", "user", "secret")]);
  history.autosave();
  history.newChat();
  setMessages([msg("2", "user", "open")]);
  history.autosave();
  const old = history.getView().sessions.find((s) => s.messages[0]!.text === "secret")!;
  history.deleteSaved(old.id);
  expect(calls.at(-1)).toBe("forget secret");
});

describe("saved chats are updated, not duplicated", () => {
  it("upserts by id and keeps the owner's title", () => {
    const first = upsertSession([], "a", [msg("1", "user", "hello there")], 1);
    expect(first[0]!.title).toBe("hello there");
    const renamed = [{ ...first[0]!, title: "Mine" }];
    const next = upsertSession(renamed, "a", [msg("1", "user"), msg("2", "friday")], 2);
    expect(next).toHaveLength(1);
    expect(next[0]!.title).toBe("Mine");
    expect(next[0]!.messages).toHaveLength(2);
  });

  it("keeps the whole transcript when only the newest window is live", () => {
    const all = Array.from({ length: 300 }, (_, i) => msg(`m${i}`, i % 2 ? "friday" : "user"));
    const stored = upsertSession([], "a", all, 1);
    const live = all.slice(-200).concat(msg("m300", "user"));
    const next = upsertSession(stored, "a", live, 2);
    expect(next[0]!.messages).toHaveLength(301);
    expect(next[0]!.messages[0]!.id).toBe("m0");
    expect(mergeTranscript([], live)).toBe(live);
  });

  it("titles a chat from its first line, capped", () => {
    expect(sessionTitle([msg("1", "user", "x".repeat(200))])).toHaveLength(CHAT_TITLE_MAX);
    expect(sessionTitle([msg("1", "friday")])).toBe("Conversation");
  });
});

describe("the cap is honest", () => {
  const many = (n: number): Session[] =>
    Array.from({ length: n }, (_, i) => ({ id: `s${i}`, title: `t${i}`, at: i, messages: [] }));

  it("counts what a save would push out, and says how many were dropped", () => {
    expect(wouldDrop(many(MAX_SESSIONS), "new")).toBe(1);
    expect(wouldDrop(many(MAX_SESSIONS), "s3")).toBe(0);
    expect(trimSessions(many(MAX_SESSIONS + 2)).dropped).toBe(2);
    expect(trimSessions(many(3)).dropped).toBe(0);
  });

  it("asks before the oldest chat goes, and does not save when the owner says no", () => {
    const h = harness(many(MAX_SESSIONS), [false]);
    h.setMessages([msg("1", "user")]);
    expect(h.history.autosave()).toBe(false);
    expect(h.asked).toEqual([FULL_QUESTION]);
    expect(h.stored()).toHaveLength(MAX_SESSIONS);
    expect(h.history.getView().notice).toMatch(/not saved/);
    // The answer stands for this chat: no second question for the next autosave.
    expect(h.history.autosave()).toBe(false);
    expect(h.asked).toHaveLength(1);
  });

  it("saves and says so when the owner agrees", () => {
    const h = harness(many(MAX_SESSIONS), [true]);
    h.setMessages([msg("1", "user")]);
    expect(h.history.autosave()).toBe(true);
    expect(h.stored()).toHaveLength(MAX_SESSIONS);
    expect(h.history.getView().notice).toMatch(/oldest chat was removed/);
  });
});

describe("leaving a chat never loses it quietly", () => {
  it("New chat saves the open chat first and asks nothing", () => {
    const h = harness();
    h.setMessages([msg("1", "user", "plan my day")]);
    expect(h.history.newChat()).toBe(true);
    expect(h.asked).toEqual([]);
    expect(h.stored()[0]!.title).toBe("plan my day");
    expect(h.calls).toEqual(["clear"]);
    expect(h.history.getView().currentId).toBeNull();
  });

  it("New chat asks when the chat could not be saved, and keeps it on a no", () => {
    const full = Array.from({ length: MAX_SESSIONS }, (_, i) => ({
      id: `s${i}`,
      title: "t",
      at: i,
      messages: [],
    }));
    const h = harness(full, [false, false]);
    h.setMessages([msg("1", "user")]);
    expect(h.history.newChat()).toBe(false);
    expect(h.asked.at(-1)).toMatch(/lose it/);
    expect(h.calls).toEqual([]);
  });

  it("switching saves the open chat, then opens the other", () => {
    const other: Session = { id: "o", title: "other", at: 1, messages: [msg("9", "user")] };
    const h = harness([other]);
    h.setMessages([msg("1", "user", "first")]);
    expect(h.history.switchTo("o")).toBe(true);
    expect(
      h
        .stored()
        .map((s) => s.title)
        .sort(),
    ).toEqual(["first", "other"]);
    expect(h.history.getView().currentId).toBe("o");
    expect(h.calls).toEqual(["load"]);
  });

  it("Delete and Clear ask first and change nothing on a no", () => {
    const h = harness([], [false, false]);
    h.setMessages([msg("1", "user")]);
    h.history.autosave();
    expect(h.history.deleteOpenChat()).toBe(false);
    expect(h.stored()).toHaveLength(1);
    const id = h.stored()[0]!.id;
    expect(h.history.deleteSaved(id)).toBe(false);
    expect(h.stored()).toHaveLength(1);
    expect(h.calls).toEqual([]);
  });

  it("deleting the open chat removes its saved copy, and it is not saved back", () => {
    const h = harness();
    h.setMessages([msg("1", "user")]);
    h.history.autosave();
    const id = h.stored()[0]!.id;
    expect(h.history.deleteSaved(id)).toBe(true);
    expect(h.history.autosave()).toBe(true);
    expect(h.stored()).toHaveLength(0);
  });

  it("an empty chat has nothing to delete", () => {
    const h = harness();
    expect(h.history.deleteOpenChat()).toBe(false);
    expect(h.asked).toEqual([]);
  });
});

describe("rename is a plain function", () => {
  it("trims, caps and keeps the old name for an empty one", () => {
    expect(renamedTitle("Old", "  New   name ")).toBe("New name");
    expect(renamedTitle("Old", "   ")).toBe("Old");
    expect(renamedTitle("Old", "y".repeat(500))).toHaveLength(CHAT_TITLE_MAX);
  });

  it("commits through the controller and closes the field", () => {
    const s: Session = { id: "a", title: "Old", at: 1, messages: [msg("1", "user")] };
    const h = harness([s]);
    h.history.beginRename("a");
    expect(h.history.getView().renamingId).toBe("a");
    h.history.commitRename("a", "Fresh");
    expect(h.stored()[0]!.title).toBe("Fresh");
    expect(h.history.getView().renamingId).toBeNull();
    h.history.beginRename("a");
    h.history.cancelRename();
    expect(h.stored()[0]!.title).toBe("Fresh");
  });

  it("knows a chat that matches its saved copy", () => {
    const list = upsertSession([], "a", [msg("1", "user")], 1);
    expect(isSaved(list, "a", [msg("1", "user")])).toBe(true);
    expect(isSaved(list, "a", [msg("1", "user"), msg("2", "friday")])).toBe(false);
    expect(isSaved([], null, [])).toBe(true);
  });
});

describe("the FRIDAY folder's copy counts over a browser copy that fell behind", () => {
  const chat = (id: string, at: number, text = id): Session => ({
    id,
    title: id,
    at,
    messages: [msg(`m-${id}`, "user", text)],
  });

  it("takes newer and unknown chats, drops what the folder no longer has, keeps what was saved since", () => {
    const list = [chat("new", 90), chat("a", 10, "old text"), chat("deleted", 20)];
    const stored = [chat("a", 50, "new text"), chat("b", 40)];
    expect(withStored(list, stored).map((s) => [s.id, s.messages[0]!.text])).toEqual([
      ["new", "new"],
      ["a", "new text"],
      ["b", "b"],
    ]);
    expect(withStored(list, [])).toEqual(list);
  });

  it("a browser copy that lost everything never writes one new chat over all the saved ones", () => {
    const h = harness([]);
    h.history.takeStored([chat("a", 5), chat("b", 4)]);
    h.history.takeStored(null);
    h.setMessages([msg("m1", "friday", "Hey.")]);
    h.history.autosave();
    expect(
      h
        .stored()
        .map((s) => s.id)
        .slice(1),
    ).toEqual(["a", "b"]);
  });
});
