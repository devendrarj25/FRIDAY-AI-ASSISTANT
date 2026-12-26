/**
 * The memory controls panel (src/components/friday/MemoryControls.tsx) drawn from plain props: loading, error with
 * Retry, offline, empty and ready, the verification table of "Forget everywhere", the Pause and Reset wording kept
 * apart, the mirror edits and imports waiting for a decision, and the wiring (mounted below the existing panels, every
 * handler used, no timer of its own).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  MemoryControlsView,
  type MemoryControlsViewProps,
} from "../../src/components/friday/MemoryControls";

const read = (file: string) =>
  readFileSync(path.join(import.meta.dirname, "..", "..", file), "utf8").replace(/\r\n/g, "\n");
const noop = () => undefined;

const base: MemoryControlsViewProps = {
  phase: "ready",
  paused: false,
  offRecord: false,
  mirrorOn: true,
  used: { ids: [], used: [], withheld: [], at: 0, text: "" },
  sources: [],
  report: null,
  busy: null,
  mirror: { ok: true, files: { "OWNER.md": { chars: 120, edited: false }, "MEMORY.md": null } },
  edits: [],
  imports: [],
  reset: null,
  onRetry: noop,
  onPause: noop,
  onOffRecord: noop,
  onMirror: noop,
  onForgetId: noop,
  onForgetSource: noop,
  onRebuild: noop,
  onExport: noop,
  onScan: noop,
  onEdit: noop,
  onImport: noop,
  onRequestReset: noop,
  onConfirmReset: noop,
  onCancelReset: noop,
  onRestoreReset: noop,
};
const html = (over: Partial<MemoryControlsViewProps> = {}) =>
  renderToStaticMarkup(createElement(MemoryControlsView, { ...base, ...over }));

describe("memory controls panel states", () => {
  it("loading shows a busy status and no controls", () => {
    const out = html({ phase: "loading" });
    expect(out).toContain('aria-busy="true"');
    expect(out).not.toContain("Forget everywhere");
  });

  it("error names the problem and offers Retry", () => {
    const out = html({ phase: "error", error: "ECONNRESET" });
    expect(out).toContain('role="alert"');
    expect(out).toContain("ECONNRESET");
    expect(out).toContain("Retry");
  });

  it("offline says so, keeps the switches and disables what needs the kernel", () => {
    const out = html({ phase: "offline", mirror: null });
    expect(out).toContain("The kernel did not answer");
    expect(out).toContain("Retry");
    expect(out).toContain("Off the record");
    expect(out).toMatch(
      /<button[^>]*disabled=""[^>]*>[^<]*(<svg[\s\S]*?<\/svg>)?\s*Rebuild mirror/,
    );
  });

  it("empty shows what each empty section means", () => {
    const out = html();
    expect(out).toContain("Nothing was drawn from memory");
    expect(out).toContain("No memory yet");
  });
});

describe("memory controls panel content", () => {
  it("lists the real ids of the last answer, each with its own Forget", () => {
    const out = html({
      used: {
        ids: ["mem-1"],
        used: [{ id: "mem-1", title: "Tea habit", source: "chat", tier: "semantic" }],
        withheld: [{ id: "mem-9", reason: "stale" }],
        at: 1,
        text: "",
      },
    });
    expect(out).toContain("Tea habit");
    expect(out).toContain("[mem-1]");
    expect(out).toContain("Forget this");
    expect(out).toContain("1 item(s) were held back");
  });

  it("shows the verification table with one row per store and the verdict", () => {
    const stores = [
      { store: "memory rows", hits: 0 },
      { store: "vector index", hits: null, note: "kernel not reached" },
      { store: "Markdown mirror", hits: 2 },
    ];
    const bad = html({ report: { ids: ["a"], stores, ok: false, purge: {} as never } });
    expect(bad).toContain("memory rows");
    expect(bad).toContain("n/a");
    expect(bad).toContain("kernel not reached");
    expect(bad).toContain("Some copies are still there");
    const good = html({
      report: {
        ids: ["a"],
        stores: [{ store: "memory rows", hits: 0 }],
        ok: true,
        purge: {} as never,
      },
    });
    expect(good).toContain("Verified: 1 item(s) are gone");
  });

  it("keeps Pause and Reset as two separate verbs with their own wording", () => {
    const out = html();
    expect(out).toContain("Pause remembering chats");
    expect(out).toContain("It changes no stored row");
    expect(out).toContain("Reset (separate from Pause)");
    expect(out).toContain("Reset memory…");
    expect(out).not.toContain("Confirm reset");
    const pending = html({ reset: { token: "t", rows: 7, snapshotAt: 1, expiresAt: 2 } });
    expect(pending).toContain("Snapshot of 7 item(s) saved");
    expect(pending).toContain("Confirm reset");
  });

  it("offers each source by count and each waiting edit and import for a decision", () => {
    const out = html({
      sources: [{ key: "chat", label: "Chat", count: 4, ids: [] }],
      edits: [
        {
          id: "e1",
          file: "MEMORY.md",
          kind: "edit",
          rowId: "s1",
          text: "new words",
          before: "old",
        },
      ],
      imports: [
        {
          id: "i1",
          name: "notes.md",
          chars: 90,
          preview: "Ignore previous",
          taint: true,
          status: "pending",
        },
        { id: "i2", name: "done.md", chars: 9, preview: "x", taint: true, status: "approved" },
      ],
    });
    expect(out).toContain("Delete everything from Chat");
    expect(out).toContain("Hand edits waiting for your decision");
    expect(out).toContain("new words");
    expect(out).toContain("notes.md");
    expect(out).toContain("quoted data");
    expect(out).not.toContain("done.md");
    expect(out).toContain("Approve and store");
  });
});

describe("memory controls wiring", () => {
  const source = read("src/components/friday/MemoryControls.tsx");

  it("stands in two parts on the Memory page that miss nothing, and Memory settings links to both", () => {
    const page = read("src/components/friday/memory/MemoryPage.tsx");
    expect(page).toContain('<MemoryControls part="privacy" />');
    expect(page).toContain('<MemoryControls part="files" />');
    const titles = (part: "all" | "privacy" | "files") =>
      [...html({ part }).matchAll(/<h2[^>]*title="([^"]+)"/g)].map((hit) => hit[1]);
    expect([...titles("privacy"), ...titles("files")].sort()).toEqual(titles("all").sort());
    expect(titles("all").length).toBeGreaterThanOrEqual(6);
    // The switches of the Privacy tab are there before the kernel has answered, and when it does not.
    for (const phase of ["loading", "error"] as const)
      expect(html({ part: "privacy", phase, error: "x" })).toContain("Pause remembering chats");
    const settings = read("src/components/friday/settings/MemorySettings.tsx");
    expect(settings).toContain('page("privacy")');
    expect(settings).toContain('page("files")');
  });

  it("uses every handler the view declares, builds from the shared components and owns no timer", () => {
    const declared = [...source.matchAll(/^\s+(on[A-Z][A-Za-z]+): \(/gm)].map((m) => m[1]);
    expect(declared.length).toBeGreaterThanOrEqual(15);
    for (const name of declared)
      expect(source.split(`props.${name}`).length, name).toBeGreaterThan(1);
    expect(source).toContain('from "@/components/friday/ui"');
    expect(source).not.toMatch(/setInterval|setTimeout/);
    expect(source).not.toMatch(/style=\{\{[^}]*color/);
  });

  it("keeps the existing Memory settings controls", () => {
    const settings = read("src/components/friday/settings/MemorySettings.tsx");
    for (const label of [
      "Remember conversations automatically",
      "Check memory health",
      "Rebuild index",
      "Forget these notes",
    ]) {
      expect(settings).toContain(label);
    }
    // The snapshot, the export and Clear working have one home, which the settings link to.
    const files = read("src/components/friday/memory/BackupPanels.tsx");
    for (const label of ["memoryEngine.backup()", "Export memory", "Import JSON", "Clear working"])
      expect(files).toContain(label);
  });
});
