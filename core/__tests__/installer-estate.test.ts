import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import type { InventoryIndex, InventoryRow } from "../../src/lib/friday/desktop";
import {
  formatEstateExtra,
  formatInstallerExtra,
  onEstateChanged,
  preferredSpeechSize,
  readInventoryRows,
  refreshInventoryRows,
  setCatalogSubscribeForTest,
  setInventoryReaderForTest,
  setupNotesByPkg,
  speechSizesOnDisk,
} from "../../src/lib/friday/installer-awareness";

/* The brain's one read of the root index (IPC inventory:read): where each thing is installed, its version, setup's note. */

const row = (over: Partial<InventoryRow>): InventoryRow => ({
  id: "x",
  category: "Tool",
  installed: true,
  status: "Ready",
  version: null,
  latest: null,
  updateAvailable: false,
  manager: "vendor",
  home: "friday-runtime",
  path: null,
  removedByDeleteAllData: true,
  ...over,
});

const index = (items: InventoryRow[]): InventoryIndex => ({
  schemaVersion: 2,
  root: "<root>",
  version: "1.0.0",
  scannedAt: null,
  homes: {
    "friday-runtime": { label: "runtime", inRoot: true },
    machine: { label: "PC", inRoot: false },
  },
  setup: { found: true, stale: false, records: 2 },
  totals: {
    items: items.length,
    installed: items.filter((item) => item.installed).length,
    missing: 0,
    unverified: 0,
    updatesAvailable: 0,
    setupNotes: 1,
    byHome: {},
  },
  items,
});

afterEach(() => {
  setInventoryReaderForTest(null);
  setCatalogSubscribeForTest(null);
});

describe("installer awareness reads the root index", () => {
  const items = [
    row({
      id: "llama.cpp",
      category: "Engine",
      version: "b9000",
      path: "runtime/engines/llama.cpp/b9000-cuda/llama-server.exe",
      engine: { backend: "cuda", tag: "b9000", trusted: true, folders: ["b9000-cuda"] },
    }),
    row({
      id: "Pandoc",
      home: "machine",
      version: "3.8",
      path: "<user>/AppData/Local/Pandoc/pandoc.exe",
      foundBy: "setup",
    }),
    row({
      id: "qpdf",
      installed: false,
      status: "Missing",
      home: "machine",
      setup: { state: "failed", status: "unknown", note: "Setup could not install it: cut off" },
    }),
  ];

  it("answers where a thing is installed, with its version and home, from one cached read", async () => {
    let calls = 0;
    setInventoryReaderForTest(async () => {
      calls += 1;
      return { ok: true, inventory: index(items), notice: "" };
    });
    expect(formatEstateExtra("llama")).toBe("");
    await refreshInventoryRows();
    expect(readInventoryRows()).toHaveLength(3);
    const text = formatEstateExtra("llama.cpp kahan install hai");
    expect(text).toContain("ROOT INDEX");
    expect(text).toContain("llama.cpp [Engine] Ready b9000 in the FRIDAY folder");
    expect(text).toContain("cuda build b9000");
    expect(text).not.toContain("qpdf");
    const pandoc = formatEstateExtra("where is pandoc");
    expect(pandoc).toContain("on this PC (machine)");
    expect(pandoc).toContain("found where setup put it");
    expect(formatInstallerExtra()).toContain("ROOT INDEX");
    expect(calls).toBe(1);
  });

  it("gives the Install Manager row setup's note only for items setup did not leave ready", () => {
    const notes = setupNotesByPkg(items);
    expect(notes.get("qpdf")).toMatchObject({ label: "Setup failed", tone: "destructive" });
    expect(notes.has("pandoc")).toBe(false);
    const prefixed = setupNotesByPkg([
      row({
        id: "tool:Git",
        setup: { state: "skipped", status: "unknown", note: "Setup skipped it: x" },
      }),
    ]);
    expect(prefixed.get("git")).toMatchObject({ label: "Setup skipped", tone: "warning" });
  });

  it("the Install Manager row shows the note with the shared pill and reads the index after each scan", () => {
    const table = fs.readFileSync(
      path.join(
        __dirname,
        "..",
        "..",
        "src",
        "components",
        "friday",
        "install",
        "PackageTable.tsx",
      ),
      "utf8",
    );
    expect(table).toContain("refreshInventoryRows(");
    expect(table).toContain("setupNotesByPkg(");
    expect(table).toMatch(/<StatusPill label=\{setupNote\.label\} tone=\{setupNote\.tone\} \/>/);
  });
});

const speech = (size: string, over: Partial<InventoryRow> = {}): InventoryRow =>
  row({
    id: `stt-${size}`,
    category: "Speech",
    manager: "files",
    home: "friday-speech",
    path: `cache/stt/${size}`,
    ...over,
  });

describe("the index follows main's installer:catalog-changed", () => {
  it("every reason, environment included, forces one read, and a change reaches the listeners", async () => {
    let fire:
      | ((change: { reason: "scan" | "latest" | "update" | "environment"; at: number }) => void)
      | null = null;
    setCatalogSubscribeForTest((cb) => {
      fire = cb;
      return () => {
        fire = null;
      };
    });
    const forced: boolean[] = [];
    let items: InventoryRow[] = [speech("small", { installed: false, status: "Downloading" })];
    setInventoryReaderForTest(async (force) => {
      forced.push(Boolean(force));
      return {
        ok: true,
        inventory: { ...index(items), scannedAt: String(forced.length) },
        notice: "",
      };
    });
    let heard = 0;
    const off = onEstateChanged(() => {
      heard += 1;
    });
    await refreshInventoryRows();
    expect(fire).not.toBeNull();
    expect(heard).toBe(1);
    // setup's boot adopt wrote large-v3-turbo: main says "scan", the read is forced past main's 30 s memo
    items = [
      speech("small", { installed: false, status: "Downloading" }),
      speech("large-v3-turbo"),
    ];
    fire!({ reason: "scan", at: 1 });
    await new Promise((r) => setTimeout(r, 0));
    await refreshInventoryRows();
    expect(forced.at(-2)).toBe(true);
    expect(speechSizesOnDisk()).toEqual(["large-v3-turbo"]);
    expect(heard).toBeGreaterThanOrEqual(2);
    // a CUDA or PATH change made outside the app is the "environment" reason: also a forced read
    const before = forced.length;
    fire!({ reason: "environment", at: 2 });
    await new Promise((r) => setTimeout(r, 0));
    expect(forced.slice(before)).toContain(true);
    off();
    // one watch for the whole app: a second listener does not subscribe again
    const again = onEstateChanged(() => undefined);
    expect(fire).not.toBeNull();
    again();
  });

  it("a forced read asked while a plain read runs follows it instead of taking the plain answer", async () => {
    const forced: boolean[] = [];
    let release: (() => void) | null = null;
    setInventoryReaderForTest(
      (force) =>
        new Promise((resolve) => {
          forced.push(Boolean(force));
          const answer = () => resolve({ ok: true, inventory: index([]), notice: "" });
          if (!force) release = answer;
          else answer();
        }),
    );
    const plain = refreshInventoryRows();
    const strong = refreshInventoryRows(true);
    release!();
    await plain;
    await strong;
    expect(forced).toEqual([false, true]);
  });
});

describe("voice prefers a speech size already on disk", () => {
  const rows = [
    speech("small"),
    speech("large-v3-turbo"),
    speech("medium", { installed: false, status: "Incomplete" }),
    speech("base", { installed: null, status: "Unverified" }),
    row({ id: "stt-not-speech", home: "friday-runtime" }),
  ];

  it("lists only whole sizes in cache/stt, largest first", () => {
    expect(speechSizesOnDisk(rows)).toEqual(["large-v3-turbo", "small"]);
    expect(speechSizesOnDisk([])).toEqual([]);
  });

  it("keeps the wanted size when it is there, else the largest on disk not above it, never a fetch", () => {
    expect(preferredSpeechSize("small", rows)).toBe("small");
    expect(preferredSpeechSize("auto", rows)).toBe("large-v3-turbo");
    expect(preferredSpeechSize("large-v3", rows)).toBe("large-v3-turbo");
    expect(preferredSpeechSize("medium", rows)).toBe("small");
    // nothing on disk at or under it: the wanted size stays (the owner's pick; main fetches it with its notice)
    expect(preferredSpeechSize("tiny", rows)).toBe("tiny");
    expect(preferredSpeechSize(null, [])).toBeNull();
  });
});

describe("the stores read again on the catalogue's word", () => {
  const read = (file: string) =>
    fs.readFileSync(path.join(__dirname, "..", "..", "src", "lib", "friday", file), "utf8");

  it("the Install Manager store subscribes to onInstallerCatalogChanged and re-reads main's result", () => {
    const engine = read("installer-engine.ts");
    expect(engine).toMatch(
      /onInstallerCatalogChanged\?\.\(\(\) => \{[\s\S]*?this\.refreshFromSystem\(false\)/,
    );
    // the unsubscribe goes with the other polls when the last view closes
    expect(engine).toMatch(/if \(offCatalog\) this\.offPolls\.push\(offCatalog\);/);
    // the answers read the root index through the provider awareness registers
    expect(engine).toContain("estate: installerEstate(),");
    expect(read("installer-awareness.ts")).toMatch(/provideInstallerEstate\(\(\) => \(\{/);
  });

  it("voice retries when a speech size lands on disk", () => {
    const mode = read("assistant-mode.ts");
    expect(mode).toMatch(
      /import\("\.\/installer-awareness"\)\.then\(\(\{ onEstateChanged, speechSizesOnDisk \}\)[\s\S]*?this\.noteVoiceTrigger\("model-ready"\)/,
    );
  });
});
