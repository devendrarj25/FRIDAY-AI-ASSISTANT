// @vitest-environment jsdom
/**
 * FRIDAY Status, pressed: each number opens what it counts, problems stand first, a part opens with what is known about
 * it, the checks of this PC can be narrowed, and a failed read says so with a Retry.
 */
import { createElement } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { StatusPage } from "../../src/components/friday/status/StatusPage";
import {
  ownerRouteOf,
  partGroupTabs,
  partStatusTabs,
  shownParts,
} from "../../src/components/friday/status/parts-model";
import { isCoreService, serviceView } from "../../src/components/friday/status/service-view";
import { statusRows } from "../../src/components/friday/status/status-rows";
import { connectivity } from "../../src/lib/friday/connectivity";
import { doctor, type DoctorCheck } from "../../src/lib/friday/doctor-engine";
import { STATUS_ADDRESS } from "../../src/lib/friday/status-sections";
import { systemMap, type MapEntry, type SystemMapSnapshot } from "../../src/lib/friday/system-map";
import { wiringPanel } from "../../src/lib/friday/wiring-panel";
import { click } from "./helpers/dom-mount";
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

const part = (over: Partial<MapEntry>): MapEntry => ({
  id: "services/x",
  group: "services",
  label: "X",
  status: "ready",
  detail: "",
  dependsOn: [],
  verifiedAt: 1_700_000_000_000,
  ...over,
});
const PARTS = [
  part({ id: "services/git", label: "Git", detail: "2.50 found", dependsOn: ["runtime/app"] }),
  part({ id: "runtime/app", group: "runtime", label: "FRIDAY application", status: "running" }),
  part({ id: "services/tts", label: "Voice engine", status: "missing", detail: "not installed" }),
  part({ id: "memory/semantic", group: "memory", label: "semantic memory", status: "degraded" }),
  part({
    id: "models/provider/groq",
    group: "models",
    label: "groq provider",
    status: "idle",
    detail: "no key",
  }),
];
const check = (over: Partial<DoctorCheck>): DoctorCheck =>
  ({
    id: "c",
    label: "C",
    group: "Tools",
    status: "Ready",
    detail: "",
    ...over,
  }) as DoctorCheck;

let said: string[] = [];
beforeAll(preparePage);
beforeEach(() => {
  said = hearToasts();
  const map: SystemMapSnapshot = {
    at: 1,
    version: "1",
    build: "b",
    platform: "win32",
    desktop: true,
    entries: PARTS,
    groups: [],
    health: { ok: false, errors: [], warnings: [] },
  };
  vi.spyOn(systemMap, "getSnapshot").mockReturnValue(map);
  vi.spyOn(systemMap, "refresh").mockReturnValue(map);
  const checks = [
    check({ id: "py", label: "Python", group: "Runtimes" }),
    check({ id: "ocr", label: "Tesseract", group: "Tools", status: "Missing", detail: "gone" }),
    check({ id: "d2", label: "D2 compiler", status: "Missing", optional: true }),
  ];
  const state = { ...doctor.getSnapshot(), checks, desktop: true, scanning: false, lastScanAt: 5 };
  vi.spyOn(doctor, "getSnapshot").mockReturnValue(state);
  vi.spyOn(doctor, "scan").mockResolvedValue(undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  wiringPanel.close();
  document.body.innerHTML = "";
});

const panel = () => document.getElementById("status-panel")!;
const rows = () => [...panel().querySelectorAll("tbody tr")].map(textOf);
const open = (at = "/status") => openPage(createElement(StatusPage), at);

describe("the parts of FRIDAY", () => {
  it("puts problems first and what was never set up behind its own chip", () => {
    const used = { status: "used", group: "all", query: "" } as const;
    expect(shownParts(PARTS, used).map((row) => row.id)).toEqual([
      "services/tts",
      "memory/semantic",
      "runtime/app",
      "services/git",
    ]);
    expect(shownParts(PARTS, { ...used, status: "idle" }).map((row) => row.id)).toEqual([
      "models/provider/groq",
    ]);
    expect(shownParts(PARTS, { ...used, status: "all", query: "voice miss" })).toHaveLength(1);
  });

  it("every chip carries the number its press shows", () => {
    const filter = { status: "used", group: "all", query: "" } as const;
    for (const { key, label } of partStatusTabs(PARTS, filter))
      expect(label).toContain(
        `(${shownParts(PARTS, { ...filter, status: key as "used" }).length})`,
      );
    for (const { key, label } of partGroupTabs(PARTS, filter).slice(1))
      expect(label).toContain(`(${shownParts(PARTS, { ...filter, group: key }).length})`);
  });

  it("every part has a page of its own to go to", () => {
    expect(ownerRouteOf(PARTS[4]!)).toBe("/models?section=cloud");
    expect(ownerRouteOf({ id: "development/tasks", group: "development" })).toContain("part=tasks");
    for (const entry of PARTS) expect(ownerRouteOf(entry)).toMatch(/^\//);
  });
});

describe("what the board says", () => {
  it("a local engine that is not started is no fault, the kernel is", () => {
    const service = { id: "vllm", name: "vLLM", state: "offline", detail: "fetch failed" } as never;
    expect(serviceView(service)).toMatchObject({ label: "Not running", tone: "muted" });
    expect(serviceView({ ...(service as object), id: "kernel" } as never)).toMatchObject({
      label: "Offline",
      tone: "destructive",
      detail: "fetch failed",
    });
    expect(["kernel", "workspace", "database"].every((id) => isCoreService({ id }))).toBe(true);
  });

  it("Detailed Status is worked out from the owners' own numbers", () => {
    const facts = {
      connected: true,
      running: 0,
      failed: 2,
      faults: 0,
      memories: 3,
      installedModels: 1,
      modelsAt: null,
      kernelAt: 1_700_000_000_000,
      caps: {
        counts: { agents: { total: 9, enabled: 4 } },
        supported: true,
        items: [],
        scannedAt: 0,
      } as never,
      startup: null,
    };
    const by = Object.fromEntries(statusRows(facts).map((row) => [row.name, row]));
    expect(by["Agents"]).toMatchObject({ status: "Ready", details: "4 of 9 enabled" });
    expect(by["Models"]!.details).toBe("1 model installed");
    expect(by["System Health"]).toMatchObject({ status: "Degraded", details: "2 failed tasks" });
    // A failed check of the PC is an issue too: the row agrees with the strip above it.
    const sick = statusRows({ ...facts, failed: 0, faults: 9 });
    expect(sick.find((row) => row.name === "System Health")).toMatchObject({
      status: "Degraded",
      details: "9 failed checks",
      route: "/doctor",
    });
    expect(by["Capability Discovery"]!.checked).toBe("—");
    expect(statusRows({ ...facts, connected: false })[0]).toMatchObject({ status: "Offline" });
  });
});

describe("the page", () => {
  it("opens the overview with every kind, component and the way to it", async () => {
    const view = await open();
    for (const words of ["System Overview", "Detailed Status", "Live Services", "Live Feed"])
      expect(textOf(panel())).toContain(words);
    expect(rows().some((row) => row.startsWith("Brain Core"))).toBe(true);
    await click(button("Open the page of Memory System"));
    expect(view.path()).toBe("/memory");
    await view.unmount();
  });

  it("Needs attention opens exactly the parts it counts, and one opens with what is known", async () => {
    const view = await open();
    const tile = button(/^Needs attention\s*2/)!;
    await click(tile);
    expect(rows()).toHaveLength(2);
    expect(rows()[0]).toContain("Voice engine");
    await click(button(/^In use/));
    await click(button("Git"));
    expect(textOf(dialog())).toContain("services/git");
    // What it needs opens in place.
    await click(button(/^FRIDAY application · Running$/, dialog()!));
    expect(textOf(dialog())).toContain("runtime/app");
    await view.unmount();
  });

  it("reads a filter from the address, and a search with no hit offers the way back", async () => {
    const view = await open("/status?section=subsystems&status=idle");
    expect(rows()).toHaveLength(1);
    await fill(document.querySelector('[aria-label="Search the parts of FRIDAY"]'), "zzz");
    expect(textOf(panel())).toContain("No part matches");
    await click(button("Clear filters"));
    expect(rows()).toHaveLength(4);
    await view.unmount();
    expect(STATUS_ADDRESS.parse({ section: "nope", status: "bad" })).toMatchObject({
      section: undefined,
      status: undefined,
    });
  });

  it("Runtimes narrows by state and group; an add-on that is not there is no fault", async () => {
    const view = await open("/status?section=runtimes");
    expect(rows().map((row) => /^[A-Z][a-z]*\d?/.exec(row)?.[0])).toEqual([
      "Tesseract",
      "Python",
      "D2",
    ]);
    await click(button("Needs attention (1)"));
    expect(rows()).toHaveLength(1);
    await click(button("Look again"));
    expect(doctor.scan).toHaveBeenCalledWith({ deep: false });
    await click(button(/^Settle Tesseract/));
    expect(view.path()).toBe("/doctor");
    await view.unmount();
  });

  it("Refresh reads every owner again and says what it found", async () => {
    const view = await open();
    await click(button("Refresh"));
    await until(() => said.length, "a notice");
    // There is no desktop in this test, so the list of capabilities cannot be read: that is said, not hidden.
    expect(said[0]).toMatch(/^error: |parts read again/);
    expect(systemMap.refresh).toHaveBeenCalled();
    await view.unmount();
  });

  it("the wiring chart opens from both places, and a failed scan offers Retry", async () => {
    vi.spyOn(connectivity, "getSnapshot").mockReturnValue({
      graph: null,
      bridge: "desktop",
      loading: false,
      error: "the scan broke",
    });
    const again = vi.spyOn(connectivity, "refresh").mockResolvedValue({} as never);
    const view = await open("/status?section=wiring");
    expect(textOf(panel())).toContain("the scan broke");
    await click(button("Retry", panel()));
    expect(again).toHaveBeenCalled();
    await click(button("Open the wiring chart"));
    expect(wiringPanel.getSnapshot().open).toBe(true);
    await view.unmount();
  });
});
