/**
 * The Models page has five tabs (Chat, Voice, Local, Cloud, Limits), each with Daily blocks and Manage
 * accordions from one registry. Old links keep working, and the screen does not offer to run an installer.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { modelsSource } from "./helpers/models-sources";
import {
  BLOCK_ALIAS,
  EMPTY_SUMMARY_INPUT,
  LEGACY_MODEL_SECTIONS,
  LEGACY_MODEL_TABS,
  MODELS_SECTION_KEY,
  MODEL_BLOCKS,
  MODEL_VIEWS,
  MODEL_PAGE_BLOCKS,
  MODEL_SECTIONS,
  blockById,
  blocksFor,
  firstPage,
  homeOfBlock,
  initialSection,
  isModelSection,
  isModelView,
  modelsFacts,
  viewOfLink,
  launcherLines,
  legacyModelsLink,
  parseModelsSearch,
  pinAgeDays,
  pinAgeLabel,
  readSavedSection,
  selectCloud,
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
      expect(isModelView(block.section, block.view), block.id).toBe(true);
      expect(block.title.length).toBeGreaterThan(2);
      expect(block.summary(EMPTY_SUMMARY_INPUT).length).toBeGreaterThan(2);
    }
    for (const section of MODEL_SECTIONS) {
      // Every sub-tab holds something, and none is so full that it is a page of its own.
      for (const view of MODEL_VIEWS[section.key]) {
        const count = blocksFor(section.key, view.key).length;
        expect(count, `${section.key}/${view.key}`).toBeGreaterThan(0);
        const cap = ["local/pc", "voice/cloud"].includes(`${section.key}/${view.key}`) ? 3 : 2;
        expect(count, `${section.key}/${view.key}`).toBeLessThanOrEqual(cap);
      }
    }
    // The page ids never collide with a tab's block ids.
    for (const entry of MODEL_PAGE_BLOCKS) expect(blockById(entry.id)).toBeUndefined();
  });

  it("opens the sub-tab a link names: a block's own, then the view, then the first", () => {
    expect(viewOfLink("local", { section: "local", open: "bench" })).toBe("pc");
    expect(viewOfLink("local", { section: "local", view: "engines" })).toBe("engines");
    expect(viewOfLink("local", { section: "local", view: "nope" })).toBe("installed");
    expect(viewOfLink("chat", { section: "local", open: "bench" })).toBe("now");
    expect(viewOfLink("voice", undefined)).toBe("pipeline");
    for (const block of MODEL_BLOCKS)
      expect(viewOfLink(block.section, parseModelsSearch({ open: block.id })), block.id).toBe(
        block.view,
      );
  });

  it("tells Ask FRIDAY where the owner looks and one line about every block", () => {
    const facts = modelsFacts(EMPTY_SUMMARY_INPUT, { section: "local", view: "get" });
    expect(facts).toContain("Models > Local > Get models");
    for (const block of MODEL_BLOCKS) expect(facts, block.id).toContain(`${block.title}: `);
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

  it("opens the place that took over a merged sub-tab or block", () => {
    for (const [section, old, now] of [
      ["local", "fit", "pc"],
      ["local", "servers", "engines"],
      ["cloud", "providers", "keys"],
      ["voice", "wake", "cloud"],
    ] as const) {
      expect(parseModelsSearch({ section, view: old })).toEqual({ section, view: now });
      expect(viewOfLink(section, { section, view: old })).toBe(now);
      expect(MODEL_VIEWS[section].some((view) => view.key === old)).toBe(false);
    }
    for (const [old, now] of Object.entries(BLOCK_ALIAS)) {
      expect(blockById(old)?.id).toBe(now);
      expect(homeOfBlock(old)).toBe(blockById(now)!.section);
      expect(parseModelsSearch({ open: old }).open).toBe(now);
    }
  });

  it("carries the kind a link asks Get models for, and drops one it does not know", () => {
    expect(parseModelsSearch({ open: "get", kind: "ears" })).toEqual({
      section: "local",
      open: "get",
      kind: "ears",
    });
    expect(parseModelsSearch({ open: "get", kind: "cars" })).toEqual({
      section: "local",
      open: "get",
    });
    expect(parseModelsSearch({ section: "chat", kind: "ears" })).toEqual({ section: "chat" });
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
    // A sub-tab stays only where it exists, and a block says its own.
    expect(parseModelsSearch({ section: "cloud", view: "free" })).toEqual({
      section: "cloud",
      view: "free",
    });
    expect(parseModelsSearch({ section: "chat", view: "free" })).toEqual({ section: "chat" });
    expect(parseModelsSearch({ section: "cloud", view: "free", open: "keys" })).toEqual({
      section: "cloud",
      open: "providers",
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

  it("keeps the last tab in versioned storage and survives damage", () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    };
    expect(readSavedSection(storage)).toBeNull();
    writeSavedSection(storage, "limits");
    expect(JSON.parse(store.get(MODELS_SECTION_KEY)!)).toEqual({ v: 1, section: "limits" });
    expect(readSavedSection(storage)).toBe("limits");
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
    expect(readSavedSection(failing)).toBeNull();
    expect(() => writeSavedSection(failing, "chat")).not.toThrow();
  });

  it("shows how old a launcher pin is without using today's date", () => {
    const now = Date.parse("2026-10-16T00:00:00Z");
    expect(pinAgeDays("2026-10-14", now)).toBe(2);
    expect(pinAgeLabel("2026-10-14", now)).toBe("Checked 2 days ago");
    expect(pinAgeLabel("2026-10-15", now)).toBe("Checked 1 day ago");
    expect(pinAgeLabel("2026-10-16", now)).toBe("Checked today");
    expect(pinAgeLabel("", now)).toBe("Not checked yet");
    expect(pinAgeDays("", now)).toBeNull();
  });

  it("never offers to run a launcher from the screen helper", () => {
    const ollama = library.runnerById("ollama");
    const gpt = library.runnerById("gpt4all");
    expect(launcherLines(ollama, false).canRun).toBe(false);
    expect(launcherLines(ollama, false).check).toMatch(/You will be asked first/);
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
