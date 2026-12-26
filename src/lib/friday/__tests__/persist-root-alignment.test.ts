import { describe, expect, it, beforeEach, vi } from "vitest";

/** Minimal localStorage stand-in for the module-load alignment check. */
function fakeStorage(seed: Record<string, string> = {}) {
  const map = new Map(Object.entries(seed));
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    get size() {
      return map.size;
    },
    keys: () => [...map.keys()],
    // Object.keys(localStorage) is what persist.ts enumerates.
    ...Object.fromEntries(map),
  } as unknown as Storage & { keys: () => string[] };
}

function install(seed: Record<string, string>, identity: unknown) {
  const storage = fakeStorage(seed);
  vi.stubGlobal("window", { localStorage: storage, friday: { storageIdentity: identity } });
  return storage;
}

describe("browser cache follows the FRIDAY root", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllGlobals();
  });

  it("drops a cache stamped with a different root", async () => {
    const storage = install(
      {
        "friday.storage.identity": "old-root",
        "friday.brain.v1": '{"a":1}',
        "friday.memory.v1": '{"b":2}',
        "unrelated.app": "keep",
      },
      { id: "new-root", root: "C:/FRIDAY" },
    );
    await import("../persist");
    expect(storage.getItem("friday.brain.v1")).toBeNull();
    expect(storage.getItem("friday.memory.v1")).toBeNull();
    expect(storage.getItem("unrelated.app")).toBe("keep");
    expect(storage.getItem("friday.storage.identity")).toBe("new-root");
  });

  it("keeps the cache when the root is unchanged", async () => {
    const storage = install(
      { "friday.storage.identity": "same-root", "friday.brain.v1": '{"a":1}' },
      { id: "same-root", root: "C:/FRIDAY" },
    );
    await import("../persist");
    expect(storage.getItem("friday.brain.v1")).toBe('{"a":1}');
  });

  it("leaves the browser preview untouched (no desktop identity)", async () => {
    const storage = install({ "friday.brain.v1": '{"a":1}' }, null);
    await import("../persist");
    expect(storage.getItem("friday.brain.v1")).toBe('{"a":1}');
  });

  it("a moved or renamed folder brings its own chats back before anything reads them", async () => {
    const chats = [
      { id: "s-1", title: "Conversation", at: 5, messages: [{ id: "m", text: "21" }] },
    ];
    const storage = install(
      { "friday.storage.identity": "before-the-move", "friday.chat.sessions.v1": '[{"id":"old"}]' },
      { id: "after-the-move", root: "D:/मेरा FRIDAY (1)" },
    );
    const readAllState = vi.fn(() => ({
      "friday.chat.sessions.v1": chats,
      "friday.hub.v1": null,
      "character.json": { not: "hers to cache" },
    }));
    Object.assign((window as unknown as { friday: object }).friday, { readAllState });
    const { readLocalState } = await import("../persist");
    expect(readLocalState("friday.chat.sessions.v1")).toEqual(chats);
    expect(storage.getItem("friday.hub.v1")).toBeNull();
    expect(storage.getItem("character.json")).toBeNull();
    expect(storage.getItem("friday.storage.identity")).toBe("after-the-move");
    expect(readAllState).toHaveBeenCalledTimes(1);
  });

  it("asks nothing of the folder while the stamp is right", async () => {
    install({ "friday.storage.identity": "same" }, { id: "same", root: "C:/FRIDAY" });
    const readAllState = vi.fn(() => ({}));
    Object.assign((window as unknown as { friday: object }).friday, { readAllState });
    await import("../persist");
    expect(readAllState).not.toHaveBeenCalled();
  });

  it("a store too big for the browser copy is read from the folder at every start, never from an older copy", async () => {
    vi.useFakeTimers();
    const big = [{ id: "s-1", text: "long".repeat(50) }];
    const full = (storage: Storage) => {
      const put = storage.setItem;
      storage.setItem = (key, text) => {
        if (key !== "friday.storage.identity" && text.length > 100)
          throw new DOMException("full", "QuotaExceededError");
        put(key, text);
      };
    };
    const storage = install(
      { "friday.storage.identity": "same", "friday.chat.sessions.v1": '[{"id":"older"}]' },
      { id: "same", root: "C:/FRIDAY" },
    );
    full(storage);
    const bridge = (window as unknown as { friday: object }).friday;
    Object.assign(bridge, {
      getState: async () => null,
      setState: async () => true,
      readAllState: () => ({ "friday.chat.sessions.v1": big }),
    });
    const first = await import("../persist");
    first.writeState("friday.chat.sessions.v1", big);
    await vi.advanceTimersByTimeAsync(1000);
    expect(storage.getItem("friday.chat.sessions.v1")).toBeNull();
    expect(first.readLocalState("friday.chat.sessions.v1")).toEqual(big);
    vi.resetModules();
    const again = await import("../persist");
    expect(again.readLocalState("friday.chat.sessions.v1")).toEqual(big);
    vi.useRealTimers();
  });
});
