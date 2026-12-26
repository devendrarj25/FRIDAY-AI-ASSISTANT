// @vitest-environment jsdom
/**
 * Setup & Doctor, driven by its own buttons: what needs the owner first, the list and its filters, a check in full,
 * repairs with their question and their result, the pack check, the repair log and rollback, and the page's states.
 */
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DoctorPage } from "../../src/components/friday/doctor/DoctorPage";
import { nextStep, todoOf } from "../../src/components/friday/doctor/doctor-model";
import { brain } from "../../src/lib/friday/brain-engine";
import { doctor, type DoctorCheck } from "../../src/lib/friday/doctor-engine";
import { DOCTOR_ADDRESS } from "../../src/lib/friday/doctor-sections";
import { autonomy } from "../../src/lib/friday/self/autonomy";
import { byLabel, clearBridge, click, settle } from "./helpers/dom-mount";
import {
  button,
  dialog,
  fill,
  hearToasts,
  openPage,
  preparePage,
  textOf,
  until,
} from "./helpers/press-page";

const diagnostics = createRequire(import.meta.url)("../../electron/diagnostics.cjs") as {
  isErrorLogLine: (line: string) => boolean;
  kernelLogLevel: (line: string, stream?: string) => string;
};

const row = (over: Partial<DoctorCheck>): DoctorCheck => ({
  id: "x",
  label: "Thing",
  group: "System",
  status: "Ready",
  detail: "fine",
  fixable: false,
  ...over,
});
const ROWS: DoctorCheck[] = [
  row({ id: "cpu", label: "Processor", detail: "4 cores" }),
  row({
    id: "agents-folder",
    label: "Agents folder",
    group: "Components",
    status: "Missing",
    detail: "agents/ not found",
    cause: "The folder is missing.",
    fixable: true,
  }),
  row({
    id: "ocr",
    label: "Tesseract OCR",
    group: "Reading",
    status: "Missing",
    detail: "not installed",
    cause: "Tesseract OCR is not on PATH.",
    fix: "Install Tesseract OCR from Install Manager (winget).",
    docs: "https://example.org/ocr",
    meta: { lastSeen: "never", folders: ["one", "two"] },
  }),
  row({ id: "graphics", label: "Window graphics", status: "Warning", detail: "drawn in software" }),
];

let rows: DoctorCheck[];
let calls: Record<string, ReturnType<typeof vi.fn>>;
let said: string[];
let view: { unmount: () => Promise<void> };

function bridge(extra: Record<string, unknown> = {}) {
  calls = {
    runDiagnostics: vi.fn(async (o: { deep?: boolean }) => ({
      at: 1,
      durationMs: 12,
      deep: Boolean(o.deep),
      checks: rows.map((one) => ({ ...one })),
    })),
    applyDiagnosticFix: vi.fn(async (id: string) => {
      rows = rows.map((one) => (one.id === id ? { ...one, status: "Ready" } : one));
      return { ok: true, log: ["made again"], rollback: [{ file: "C:/f/a.json", backup: "b" }] };
    }),
    rollbackDiagnosticFix: vi.fn(async () => ({ ok: true, log: ["put back"] })),
    exportDiagnostics: vi.fn(async () => "C:/f/report.md"),
    detectTools: vi.fn(async () => ({
      tools: [
        { id: "Git", installed: true, version: "2" },
        { id: "D2", installed: false },
      ],
    })),
    providerKeys: vi.fn(async () => ({})),
    latestToolVersions: vi.fn(async () => ({ Git: "2" })),
    openExternalUrl: vi.fn(async () => ({ ok: true })),
  };
  const known: Record<string, unknown> = {
    isDesktop: true,
    memoryVault: undefined,
    ...calls,
    ...extra,
  };
  (window as unknown as { friday?: unknown }).friday = new Proxy(known, {
    get: (target, key) => {
      if (typeof key !== "string") return undefined;
      if (key in target) return target[key];
      return /^on[A-Z]/.test(key) ? () => () => undefined : async () => null;
    },
    has: () => true,
  });
}

const text = () => textOf(document.body);
const press = async (name: string | RegExp, root?: ParentNode) => {
  const found = button(name, root);
  if (!found) throw new Error(`no button ${String(name)}`);
  await click(found);
  await settle(5);
};
const tab = async (key: string) => {
  await click(document.getElementById(`doctor-tab-${key}`));
  await settle(5);
};
/** The page on a store that has not scanned yet. */
const open = async (search = "") => {
  const store = doctor as unknown as { triedIds: Set<string> };
  store.triedIds.clear();
  Object.assign(doctor.state, {
    checks: [],
    log: [],
    rollbacks: [],
    repairing: [],
    lastScanAt: null,
    scanError: null,
    desktop: Boolean((window as unknown as { friday?: unknown }).friday),
  });
  view = await openPage(createElement(DoctorPage), `/doctor${search}`);
  void doctor.scan();
};
const scanned = () => until(() => button(/^Needs you: \d/), "the scan");

beforeAll(preparePage);
beforeEach(() => {
  rows = ROWS;
  bridge();
  said = hearToasts();
});
afterEach(async () => {
  await view?.unmount();
  vi.restoreAllMocks();
  clearBridge();
  localStorage.clear();
});

describe("what a check asks of the owner", () => {
  it("sorts repairs, the owner's own, notes and add-ons apart; a repair that failed becomes his", () => {
    const addon = row({ id: "d2", status: "Missing", optional: true });
    const todo = todoOf([...ROWS, addon, row({ id: "port", status: "Warning", fix: "Start it" })]);
    expect(todo.repairs.map((one) => one.id)).toEqual(["agents-folder"]);
    expect(todo.yours.map((one) => one.id)).toEqual(["ocr", "port"]);
    expect(todo.notes.map((one) => one.id)).toEqual(["graphics"]);
    expect(todo.addons.map((one) => one.id)).toEqual(["d2"]);
    expect(todoOf([{ ...ROWS[1]!, tried: true }]).yours).toHaveLength(1);
  });

  it("names the one step: the repair, the package in Install Manager, the page, or a new look", () => {
    expect(nextStep(ROWS[1]!)).toMatchObject({ kind: "repair" });
    expect(nextStep(ROWS[2]!)).toMatchObject({
      to: "/install-manager",
      search: { section: "catalog", item: "Tesseract OCR" },
    });
    expect(nextStep(row({ id: "models", status: "Missing" }))).toMatchObject({ to: "/models" });
    expect(nextStep(row({ id: "win-proxy", status: "Warning" }))).toMatchObject({
      kind: "permissions",
    });
    expect(nextStep(row({ id: "zz", status: "Error" }))).toMatchObject({ kind: "recheck" });
  });

  it("a line that only mentions a failure is no error, and a progress bar on stderr is none either", () => {
    const line = (level: string, message: string) =>
      `[2030-01-02T03:04:05.000Z] [${level}] ${message}`;
    expect(diagnostics.isErrorLogLine(line("info", "main 16 used the cache or failed"))).toBe(
      false,
    );
    expect(diagnostics.isErrorLogLine(line("info", "main TypeError: x is undefined"))).toBe(true);
    expect(diagnostics.isErrorLogLine(line("error", "main the import failed"))).toBe(true);
    expect(diagnostics.kernelLogLevel("model.gz:  31%|###   | 24M/79M [00:00<00:01]")).toBe("info");
    expect(
      diagnostics.isErrorLogLine(
        line("error", "kernel \rmodel failed.gz: 0%|  |\rmodel.gz: 9%|# |"),
      ),
    ).toBe(true);
    expect(diagnostics.isErrorLogLine(line("error", "kernel \rerrors.gz: 0%|  |\rx: 9%|# |"))).toBe(
      false,
    );
    expect(diagnostics.kernelLogLevel("Traceback (most recent call last):")).toBe("error");
  });
});

describe("Setup & Doctor", () => {
  it("opens on what needs the owner, and a tile's number is what it shows", async () => {
    await open();
    await scanned();
    expect(text()).toContain("FRIDAY can repair these");
    expect(text()).toContain("Yours to settle");
    const tile = button(/^Problems: \d/)!;
    const count = Number(/^Problems: (\d+)/.exec(tile.getAttribute("aria-label")!)![1]);
    await click(tile);
    await settle(5);
    expect(document.getElementById("doctor-tab-checks")!.getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(document.querySelectorAll("li button[data-check]")).toHaveLength(count);
  });

  it("finds, filters and folds checks; a healthy area is closed until asked", async () => {
    await open("?section=checks");
    await scanned();
    expect(button("Details of Processor")).toBeNull();
    await fill(byLabel(document, "Search checks"), "tesseract");
    await until(() => text().includes("1 of "), "the filter");
    expect(button("Details of Tesseract OCR")).not.toBeNull();
    await press("Clear filters");
    await click(document.querySelector('section[aria-label="System"] > button'));
    await settle(3);
    expect(button("Details of Processor")).not.toBeNull();
  });

  it("shows one check in full, without repeating its cause, and opens its page and its link", async () => {
    await open("?item=ocr");
    await scanned();
    const sheet = dialog()!;
    expect(textOf(sheet)).toContain("Tesseract OCR is not on PATH.");
    expect(textOf(sheet)).not.toContain("What's going on");
    expect(textOf(sheet)).not.toContain("open Setup & Doctor and run a scan");
    await press("example.org", sheet);
    expect(calls["openExternalUrl"]).toHaveBeenCalledWith("https://example.org/ocr");
    await click(document.getElementById("doctor-check-tab-measured"));
    await settle(3);
    expect(textOf(sheet)).toContain("last seennever");
    const send = vi.spyOn(brain, "send").mockReturnValue({ accepted: true, runId: "r" } as never);
    await press(/^Ask FRIDAY about it/, sheet);
    expect(send).toHaveBeenCalledWith(
      expect.stringContaining("Tesseract OCR"),
      expect.objectContaining({ promptOrigin: "typed" }),
    );
    await until(() => !dialog(), "the sheet closing");
    expect(button("Close")!.getAttribute("aria-expanded")).toBe("true");
  });

  it("repairs one check and says so; the copy it kept can be rolled back after a question", async () => {
    await open();
    await scanned();
    await press("Repair: Agents folder");
    await until(
      () => said.some((line) => line.includes("Agents folder is repaired")),
      "the repair",
    );
    expect(calls["applyDiagnosticFix"]).toHaveBeenCalledWith("agents-folder");
    await tab("repairs");
    expect(text()).toContain("made again");
    await press(/^Roll back the repair of Agents folder/);
    expect(textOf(dialog())).toContain("C:/f/a.json");
    await press("Cancel", dialog()!);
    expect(calls["rollbackDiagnosticFix"]).not.toHaveBeenCalled();
    await press(/^Roll back the repair of Agents folder/);
    await press("Roll back", dialog()!);
    await until(() => said.some((line) => line.includes("back as they were")), "the rollback");
    await press("Clear log");
    expect(text()).not.toContain("made again");
  });

  it("asks before all repairs run, runs none on a no, and counts honestly when one fails", async () => {
    await open("?section=checks");
    await scanned();
    await press("Fix All Safe Issues");
    expect(textOf(dialog())).toContain("Agents folder");
    await press("Cancel", dialog()!);
    expect(calls["applyDiagnosticFix"]).not.toHaveBeenCalled();
    calls["applyDiagnosticFix"]!.mockResolvedValue({ ok: false, log: ["denied"] });
    await press("Select all fixable");
    await press(/^Fix Selected \(1\)/);
    await until(() => said.some((line) => line.startsWith("warning: 0 of 1")), "the count");
  });

  it("holds every repair while Stop everything is on, and says why", async () => {
    await open();
    await scanned();
    autonomy.stopEverything();
    await settle(4);
    expect(button("Repair: Agents folder")!.disabled).toBe(true);
    expect(button("Repair: Agents folder")!.title).toContain("Stop everything");
    await press("Resume FRIDAY");
    expect(button("Repair: Agents folder")!.disabled).toBe(false);
  });

  it("checks the packs against this PC, not a sentence about it", async () => {
    await open();
    await scanned();
    rows = [
      ...rows,
      row({ id: "toolchain:node", label: "Node pack", status: "Missing", fixable: true }),
    ];
    const answer = await doctor.verifyPacks();
    expect(calls["detectTools"]).toHaveBeenCalledWith(true);
    expect(answer.ok).toBe(false);
    expect(answer.message).toMatch(/^1 of 2 known programs are on this PC\. 1 bundled pack needs/);
    expect(answer.message).toContain("Node pack");
  });

  it("a scan that fails says so with a Retry, and a browser says the doctor is in the desktop app", async () => {
    calls["runDiagnostics"]!.mockRejectedValue(new Error("the engine is gone"));
    await open();
    await until(() => text().includes("The scan did not finish"), "the error");
    expect(text()).toContain("the engine is gone");
    calls["runDiagnostics"]!.mockResolvedValue({ at: 1, durationMs: 1, deep: false, checks: rows });
    await press("Retry");
    await scanned();
    await view.unmount();
    clearBridge();
    await open();
    await until(() => text().includes("The doctor works in the desktop app"), "the hint");
    expect(button("Quick Doctor")).not.toBeNull();
  });

  it("every section has an address, and a wrong one opens the first", () => {
    expect(DOCTOR_ADDRESS.route({ section: "checks", status: "problems" })).toBe(
      "/doctor?section=checks&status=problems",
    );
    expect(DOCTOR_ADDRESS.parse({ section: "nope", status: "x" })).toMatchObject({
      section: undefined,
      status: undefined,
    });
  });
});
