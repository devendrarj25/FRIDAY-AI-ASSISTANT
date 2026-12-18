/**
 * The Models page has five tabs (Chat, Voice, Local, Cloud, Limits), each with Daily blocks and Manage
 * accordions from one registry. Old links keep working, and the screen does not offer to run an installer.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { modelsSource } from "./helpers/models-sources";
import {
  EMPTY_SUMMARY_INPUT,
  LEGACY_MODEL_SECTIONS,
  LEGACY_MODEL_TABS,
  MODELS_SECTION_KEY,
  MODELS_UI_KEY,
  MODEL_BLOCKS,
  MODEL_PAGE_BLOCKS,
  MODEL_SECTIONS,
  blockById,
  blocksFor,
  firstPage,
  homeOfBlock,
  initialSection,
  isBlockOpen,
  isModelSection,
  launcherLines,
  legacyModelsLink,
  parseModelsSearch,
  pinAgeDays,
  pinAgeLabel,
  readSavedOpen,
  readSavedSection,
  selectCloud,
  writeSavedOpen,
  writeSavedSection,
} from "../../src/lib/friday/model-sections";

const require_ = createRequire(import.meta.url);
const library = require_("../../electron/local-library.cjs");

describe("model sections", () => {
  it("has five tabs, and the page still holds every control it had", () => {
    expect(MODEL_SECTIONS.map((section) => section.label)).toEqual([
      "Chat",
      "Voice",
      "Local",
      "Cloud",
      "Limits",
    ]);
    expect(MODEL_SECTIONS.map((section) => section.key)).toEqual([
      "chat",
      "voice",
      "local",
      "cloud",
      "limits",
    ]);
    const page = modelsSource();
    expect(page).toContain("MODEL_SECTIONS");
    expect(page).toContain("firstPage");
    expect(page).toContain("Select all free");
    expect(page).toContain("Local answer strategy");
    expect(page).toContain("pinAgeLabel");
    expect(page).toContain("Check for update");
    expect(page).toContain("checkLauncherRelease");
    expect(page).not.toMatch(/disabled=\{true\}/);
  });

  it("gives every block a tab, a zone, a title and a summary", () => {
    const ids = MODEL_BLOCKS.map((block) => block.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const block of MODEL_BLOCKS) {
      expect(isModelSection(block.section)).toBe(true);
      expect(["daily", "manage"]).toContain(block.zone);
      expect(block.title.length).toBeGreaterThan(2);
      expect(block.summary(EMPTY_SUMMARY_INPUT).length).toBeGreaterThan(2);
    }
    for (const section of MODEL_SECTIONS) {
      expect(blocksFor(section.key, "daily").length).toBeGreaterThan(0);
    }
    // The page ids never collide with a tab's block ids.
    for (const entry of MODEL_PAGE_BLOCKS) expect(blockById(entry.id)).toBeUndefined();
  });

  it("opens Get models when nothing is installed and Connect when no key is saved", () => {
    const get = blockById("get")!;
    const connect = blockById("connect")!;
    const jobs = blockById("jobs")!;
    expect(isBlockOpen(get, {}, EMPTY_SUMMARY_INPUT)).toBe(true);
    expect(isBlockOpen(get, {}, { ...EMPTY_SUMMARY_INPUT, installedLocal: 3 })).toBe(false);
    expect(isBlockOpen(connect, {}, EMPTY_SUMMARY_INPUT)).toBe(true);
    expect(isBlockOpen(connect, {}, { ...EMPTY_SUMMARY_INPUT, cloudConnected: 1 })).toBe(false);
    expect(isBlockOpen(jobs, {}, EMPTY_SUMMARY_INPUT)).toBe(false);
    // A saved choice always wins over the first-open rule.
    expect(isBlockOpen(get, { get: false }, EMPTY_SUMMARY_INPUT)).toBe(false);
    expect(isBlockOpen(jobs, { jobs: true }, EMPTY_SUMMARY_INPUT)).toBe(true);
  });

  it("maps every old section and tab key to a block that exists", () => {
    for (const section of LEGACY_MODEL_SECTIONS) {
      for (const tab of LEGACY_MODEL_TABS) {
        const link = legacyModelsLink(section, tab);
        expect(link.section ?? link.open, `${section}/${tab}`).toBeTruthy();
        if (link.section) expect(isModelSection(link.section)).toBe(true);
        if (link.open) {
          const home = homeOfBlock(link.open);
          expect(home, `${section}/${tab} -> ${link.open}`).not.toBeNull();
          if (home !== "page" && link.section) expect(home).toBe(link.section);
        }
      }
    }
    expect(legacyModelsLink("local", "catalog")).toEqual({ section: "local", open: "get" });
    expect(legacyModelsLink("local", "installed")).toEqual({ section: "local", open: "installed" });
    expect(legacyModelsLink("cloud", "catalog")).toEqual({ section: "cloud", open: "browse" });
    expect(legacyModelsLink("local", "connect")).toEqual({ section: "local", open: "import" });
    expect(legacyModelsLink("cloud", "connect")).toEqual({ section: "cloud", open: "connect" });
    expect(legacyModelsLink("routing", "routing")).toEqual({ section: "chat", open: "jobs" });
    expect(legacyModelsLink("routing", "live")).toEqual({ section: "chat", open: "health" });
    expect(legacyModelsLink("local", "benchmarks")).toEqual({ section: "local", open: "bench" });
    expect(legacyModelsLink("cloud", "providers")).toEqual({ section: "cloud", open: "providers" });
    expect(legacyModelsLink("local", "activity")).toEqual({ open: "activity" });
    expect(legacyModelsLink("routing")).toEqual({ section: "chat" });
  });

  it("reads /models search params and ignores what it does not know", () => {
    expect(parseModelsSearch({})).toEqual({});
    expect(parseModelsSearch({ section: "voice", open: "packs" })).toEqual({
      section: "voice",
      open: "packs",
    });
    // A block name wins over a tab that does not hold it.
    expect(parseModelsSearch({ section: "chat", open: "get" })).toEqual({
      section: "local",
      open: "get",
    });
    // The old keys still land on the new home.
    expect(parseModelsSearch({ section: "local", tab: "benchmarks" })).toEqual({
      section: "local",
      open: "bench",
    });
    expect(parseModelsSearch({ section: "routing" })).toEqual({ section: "chat" });
    expect(parseModelsSearch({ tab: "activity" })).toEqual({ open: "activity" });
    expect(parseModelsSearch({ section: 7, open: {}, tab: null })).toEqual({});
    expect(parseModelsSearch({ section: "nope", open: "nope" })).toEqual({});
  });

  it("picks the first tab: link, then the last one used, then Local on a first run, else Chat", () => {
    expect(initialSection({ link: { section: "cloud" }, saved: "voice", firstRun: true })).toBe(
      "cloud",
    );
    expect(initialSection({ saved: "voice", firstRun: true })).toBe("voice");
    expect(initialSection({ firstRun: true })).toBe("local");
    expect(initialSection({})).toBe("chat");
  });

  it("keeps the last tab and the open accordions in versioned storage and survives damage", () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    };
    expect(readSavedSection(storage)).toBeNull();
    writeSavedSection(storage, "limits");
    expect(JSON.parse(store.get(MODELS_SECTION_KEY)!)).toEqual({ v: 1, section: "limits" });
    expect(readSavedSection(storage)).toBe("limits");
    writeSavedOpen(storage, { get: true, jobs: false });
    expect(JSON.parse(store.get(MODELS_UI_KEY)!)).toEqual({
      v: 1,
      open: { get: true, jobs: false },
    });
    expect(readSavedOpen(storage)).toEqual({ get: true, jobs: false });
    // Unknown ids and non-boolean values are dropped; broken JSON reads as nothing.
    store.set(
      MODELS_UI_KEY,
      JSON.stringify({ v: 1, open: { get: "yes", gone: true, bench: true } }),
    );
    expect(readSavedOpen(storage)).toEqual({ bench: true });
    store.set(MODELS_UI_KEY, "{not json");
    expect(readSavedOpen(storage)).toEqual({});
    store.set(MODELS_SECTION_KEY, JSON.stringify({ v: 1, section: "gone" }));
    expect(readSavedSection(storage)).toBeNull();
    expect(readSavedSection(null)).toBeNull();
    const failing = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(readSavedOpen(failing)).toEqual({});
    expect(() => writeSavedOpen(failing, { get: true })).not.toThrow();
  });

  it("shows how old a launcher pin is without using today's date", () => {
    const now = Date.parse("2026-10-16T00:00:00Z");
    expect(pinAgeDays("2026-10-14", now)).toBe(2);
    expect(pinAgeLabel("2026-10-14", now)).toBe("Pin age: 2 days");
    expect(pinAgeDays("", now)).toBeNull();
  });

  it("never offers to run a launcher from the screen helper", () => {
    const ollama = library.runnerById("ollama");
    const gpt = library.runnerById("gpt4all");
    expect(launcherLines(ollama, false).canRun).toBe(false);
    expect(launcherLines(ollama, false).check).toMatch(/owner click/i);
    expect(launcherLines(ollama, true).check).toMatch(/signature/i);
    expect(launcherLines(gpt, true).check).toMatch(/sha256/i);
    expect(
      launcherLines({ release: null, officialPage: "https://lmstudio.ai/download" }, true).check,
    ).toMatch(/official page/i);
  });

  it("selects free models and refuses paid until the owner confirms", () => {
    const models = [
      { id: "free-a", type: "cloud", access: "free" },
      { id: "paid-a", type: "cloud", access: "paid" },
      { id: "local-a", type: "local", access: "free" },
    ];
    expect(selectCloud(models, "free", false).ids).toEqual(["free-a"]);
    expect(selectCloud(models, "paid", false).refused).toMatch(/confirm/i);
    expect(selectCloud(models, "paid", false).ids).toEqual(["free-a"]);
    expect(selectCloud(models, "both", true).ids).toEqual(["free-a", "paid-a"]);
  });

  it("pages a long model list and leaves the rest behind Show more", () => {
    const rows = Array.from({ length: 100 }, (_, index) => index);
    expect(firstPage(rows, 40).rows).toHaveLength(40);
    expect(firstPage(rows, 40).more).toBe(true);
    expect(firstPage(rows, 100).more).toBe(false);
    expect(firstPage(rows, 0).rows).toEqual([]);
  });
});
