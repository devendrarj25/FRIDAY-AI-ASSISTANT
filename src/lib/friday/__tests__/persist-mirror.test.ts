import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Voice notes, voice preferences and the count of cloud voice use were in the browser copy alone. They now live in the
 * FRIDAY folder too, and no change of the folder, no start without its disk and no older version in between loses them.
 */
const NOTES = "friday.voice.notes.v1";
const PREFS = "friday.voice.preferences.v1";
const USAGE = "friday.voice.cloudUsage.v1";
const note = (id: string, line: string, startedAt = 1) => ({
  id,
  kind: "note",
  title: id,
  startedAt,
  endedAt: startedAt + 1,
  lines: [line],
  summary: "",
});

/** A localStorage whose keys are enumerable, as the real one's are. */
function browser(seed: Record<string, unknown> = {}, save?: (key: string, text: string) => void) {
  const store: Record<string, unknown> = {};
  const hidden = (value: unknown) => ({ value, enumerable: false });
  Object.defineProperties(store, {
    getItem: hidden((key: string) => (Object.hasOwn(store, key) ? store[key] : null)),
    setItem: hidden(save ?? ((key: string, text: string) => void (store[key] = String(text)))),
    removeItem: hidden((key: string) => void delete store[key]),
  });
  for (const [key, value] of Object.entries(seed))
    store[key] = typeof value === "string" ? value : JSON.stringify(value);
  return store as unknown as Storage & Record<string, string>;
}

const folderOf = (seed: Record<string, unknown> = {}) => new Map(Object.entries(seed));

function start(
  storage: Storage,
  folder: Map<string, unknown>,
  identity: { id: string; root: string | null } | null,
) {
  vi.resetModules();
  const copy = (value: unknown) => (value === undefined ? null : JSON.parse(JSON.stringify(value)));
  const scrubState = vi.fn(async () => ({ dropped: 1, files: 1 }));
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("window", {
    localStorage: storage,
    friday: {
      storageIdentity: identity,
      getState: async (key: string) => copy(folder.get(key)),
      setState: async (key: string, value: unknown) => (folder.set(key, copy(value)), true),
      scrubState,
    },
  });
  return { scrubState };
}

const settle = () => vi.advanceTimersByTimeAsync(1_000);
const text = (value: unknown) => JSON.stringify(value);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the voice stores live in the FRIDAY folder too", () => {
  const seed = () => ({
    [NOTES]: [note("a", "chai lao")],
    [PREFS]: ["keep answers short"],
    [USAGE]: {
      sarvam: { dayKey: "2026-12-26", monthKey: "2026-12", day: 2, month: 9, audioMinutes: 3 },
    },
  });
  const load = async () => {
    await import("../brain/settings-intents");
    await import("../voice-engine/voice-cloud-settings");
    return (await import("../voice-notes")).voiceNotes;
  };

  it("writes what only the browser had into the folder on the first start", async () => {
    const storage = browser({ "friday.storage.identity": "one", ...seed() });
    const folder = folderOf();
    start(storage, folder, { id: "one", root: "D:/मेरा FRIDAY" });
    await load();
    await settle();
    expect(Object.fromEntries(folder)).toMatchObject(seed());
  });

  it("carries them over when the folder changed before they were ever written there", async () => {
    const storage = browser({
      "friday.storage.identity": "old",
      "friday.brain.v1": "{}",
      ...seed(),
    });
    const folder = folderOf({ [NOTES]: [note("b", "from the new folder", 5)] });
    start(storage, folder, { id: "new", root: "E:/x" });
    const notes = await load();
    expect(storage.getItem("friday.brain.v1")).toBeNull();
    await settle();
    expect(notes.getSnapshot().notes.map((n) => n.id)).toEqual(["b", "a"]);
    expect((folder.get(NOTES) as Array<{ id: string }>).map((n) => n.id)).toEqual(["a", "b"]);
    expect(folder.get(PREFS)).toEqual(["keep answers short"]);
  });

  it("does not carry them from folder to folder once the first one has them", async () => {
    const storage = browser({ "friday.storage.identity": "one", ...seed() });
    start(storage, folderOf(), { id: "one", root: "D:/one" });
    await load();
    await settle();
    const other = folderOf();
    start(storage, other, { id: "two", root: "D:/two" });
    const notes = await load();
    await settle();
    expect(notes.getSnapshot().notes).toEqual([]);
    expect(other.has(NOTES)).toBe(false);
  });

  it("drops nothing while there is no folder (its disk is not connected)", async () => {
    const storage = browser({
      "friday.storage.identity": "one",
      "friday.brain.v1": "{}",
      ...seed(),
    });
    start(storage, folderOf(), { id: "made-up-each-start", root: null });
    await import("../persist");
    expect(storage.getItem("friday.brain.v1")).toBe("{}");
    expect(storage.getItem(NOTES)).toBe(text(seed()[NOTES]));
    expect(storage.getItem("friday.storage.identity")).toBe("one");
  });

  it("takes the folder's notes after a cleared browser profile or a reinstall", async () => {
    start(browser(), folderOf(seed()), { id: "one", root: "D:/one" });
    const notes = await load();
    await settle();
    expect(notes.getSnapshot().notes.map((n) => n.lines[0])).toEqual(["chai lao"]);
    const { loadLedger } = await import("../voice-engine/voice-cloud-settings");
    const usage = loadLedger(localStorage, () => Date.parse("2026-12-26T10:00:00Z"));
    expect(usage.usage("sarvam").month).toBe(9);
  });

  it("lets the folder win when another PC wrote it, and the browser when an older version did", async () => {
    const storage = browser({ "friday.storage.identity": "one", ...seed() });
    const folder = folderOf();
    const identity = { id: "one", root: "D:/one" };
    start(storage, folder, identity);
    await load();
    await settle();
    folder.set(NOTES, [note("a", "chai lao"), note("c", "from the other PC", 9)]);
    start(storage, folder, identity);
    let notes = await load();
    await settle();
    expect(notes.getSnapshot().notes.map((n) => n.id)).toEqual(["c", "a"]);
    // 1.3.5.7 after a rollback knows the browser copy only: he deleted "a" and "c" there and spoke "d".
    storage.setItem(NOTES, text([note("d", "said in the old version", 11)]));
    start(storage, folder, identity);
    notes = await load();
    await settle();
    expect(notes.getSnapshot().notes.map((n) => n.id)).toEqual(["d"]);
    expect((folder.get(NOTES) as Array<{ id: string }>).map((n) => n.id)).toEqual(["d"]);
  });

  it("keeps a note that is running when the folder's copy arrives", async () => {
    const folder = folderOf({ [NOTES]: [note("b", "earlier")] });
    start(browser(), folder, { id: "one", root: "D:/one" });
    const notes = await load();
    notes.start("meeting");
    notes.append("pehli baat");
    await settle();
    notes.append("doosri baat");
    await settle();
    expect(notes.active()?.lines).toEqual(["pehli baat", "doosri baat"]);
    const saved = folder.get(NOTES) as Array<{ id: string; lines: string[] }>;
    expect(saved.map((n) => n.lines.length).sort()).toEqual([1, 2]);
  });

  it("takes a deleted note out of the folder's safety copies as well", async () => {
    const storage = browser({ "friday.storage.identity": "one", ...seed() });
    const folder = folderOf();
    const { scrubState } = start(storage, folder, { id: "one", root: "D:/one" });
    const notes = await load();
    await settle();
    notes.remove("a");
    await settle();
    expect(scrubState).toHaveBeenCalledWith(NOTES, { ids: ["a"], texts: [] });
    expect(folder.get(NOTES)).toEqual([]);
  });

  it("writes a new preference and each counted use to the folder", async () => {
    const folder = folderOf();
    start(browser(), folder, { id: "one", root: "D:/one" });
    await load();
    const { mirroredStorage } = await import("../persist");
    const { createVoicePreferenceStore } = await import("../brain/voice-preferences");
    const { loadLedger, saveLedger } = await import("../voice-engine/voice-cloud-settings");
    createVoicePreferenceStore(mirroredStorage()!).add("call me boss");
    const ledger = loadLedger(localStorage);
    ledger.record("sarvam", 1);
    saveLedger(localStorage, ledger);
    await settle();
    expect(folder.get(PREFS)).toEqual(["call me boss"]);
    expect(folder.get(USAGE)).toMatchObject({ sarvam: { day: 1, month: 1, audioMinutes: 1 } });
  });

  it("adds to what the folder holds when the browser storage has no room", async () => {
    const storage = browser({}, () => {
      throw new DOMException("full", "QuotaExceededError");
    });
    const folder = folderOf(seed());
    start(storage, folder, { id: "one", root: "D:/one" });
    await load();
    await settle();
    const { mirroredStorage } = await import("../persist");
    const { createVoicePreferenceStore } = await import("../brain/voice-preferences");
    const { loadLedger } = await import("../voice-engine/voice-cloud-settings");
    createVoicePreferenceStore(mirroredStorage()!).add("call me boss");
    createVoicePreferenceStore(mirroredStorage()!).add("speak slowly");
    await settle();
    createVoicePreferenceStore(mirroredStorage()!).add("no jokes at night");
    await settle();
    expect(folder.get(PREFS)).toEqual([
      "keep answers short",
      "call me boss",
      "speak slowly",
      "no jokes at night",
    ]);
    // The count of a cloud voice does not start at zero again.
    expect(loadLedger(localStorage).snapshot()).toMatchObject({ sarvam: { month: 9 } });
  });

  it("joins two counts of one month without setting a quota back", async () => {
    const { joinUsage } = await import("../voice-engine/voice-cloud-settings");
    const row = (dayKey: string, day: number, month: number) => ({
      dayKey,
      monthKey: dayKey.slice(0, 7),
      day,
      month,
      audioMinutes: month,
    });
    expect(
      joinUsage(
        { a: row("2026-12-26", 1, 5), b: row("2026-11-30", 4, 4) },
        { a: row("2026-12-25", 7, 9), b: row("2026-12-01", 2, 2), c: row("2026-12-01", 1, 1) },
      ),
    ).toEqual({
      a: row("2026-12-26", 1, 9),
      b: row("2026-12-01", 2, 2),
      c: row("2026-12-01", 1, 1),
    });
  });
});
