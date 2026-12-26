// @vitest-environment jsdom
/**
 * The Install Manager as the owner uses it: tiles that open what they count, one line per thing that waits for him, the
 * lists with search, status, sort and ticks, a package in the details sheet with its history, the queue, and the
 * address that keeps the place. Every press ends in a change, a question, a notice or a disabled reason.
 */
import { act, createElement } from "react";
import { toast } from "sonner";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { InstallManagerPage } from "../../src/components/friday/install/InstallManagerPage";
import { ShellPresenceContext } from "../../src/components/friday/shell-presence";
import { installer, type Job } from "../../src/lib/friday/installer-engine";
import { click, mountInRouter, settle } from "./helpers/dom-mount";

const saved = { ...installer.state };
let view: Awaited<ReturnType<typeof mountInRouter>> | null = null;
let said: string[] = [];

beforeAll(() => {
  const holder = globalThis as { ResizeObserver?: unknown };
  holder.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView ??= () => undefined;
});

/** Git old, ripgrep current, FFmpeg absent, on a PC the scan has read. */
function pc(over: Record<string, unknown> = {}) {
  const entries = installer.listedEntries().map((entry) => entry.pkg);
  shown = {
    bridge: "desktop",
    online: true,
    scanning: false,
    scanError: null,
    latestFailed: false,
    lastScanAt: 1_700_000_000_000,
    probed: entries,
    installed: { Git: "2.40.0", ripgrep: "14.1.0" },
    latest: { Git: "2.50.0", ripgrep: "14.1.0" },
    verdicts: {},
    previous: {},
    probe: { Git: { path: "C:\\Program Files\\Git\\cmd\\git.exe" } },
    jobs: [],
    log: [],
    history: [],
    services: [],
    servicesAt: 1,
    ...over,
  };
}
const job = (over: Partial<Job>): Job =>
  ({
    id: "j1",
    pkg: "FFmpeg",
    action: "install",
    phase: "Failed",
    progress: 0,
    etaSeconds: 0,
    detail: "",
    startedAt: 1,
    ...over,
  }) as Job;

const text = (node: Element | null | undefined) =>
  (node?.textContent ?? "").replace(/\s+/g, " ").trim();
const button = (name: string | RegExp, root: ParentNode = document) =>
  [...root.querySelectorAll("button")].find((b) =>
    [text(b), b.getAttribute("aria-label") ?? ""].some((n) =>
      typeof name === "string" ? n === name : name.test(n),
    ),
  ) ?? null;
const rows = () =>
  [...document.querySelectorAll("#install-manager-panel tbody tr")].map((row) => text(row));
const tile = (name: string) => button(new RegExp(`^${name}: `));
const dialog = () => document.querySelector('[role="alertdialog"]');

let shown: Record<string, unknown> = {};
async function open(search: Record<string, string> = {}) {
  view = await mountInRouter(
    createElement(
      ShellPresenceContext.Provider,
      { value: true },
      createElement(InstallManagerPage),
    ),
  );
  // The store reads what it kept when the page opens; this PC's picture goes in after that.
  await act(async () => {
    Object.assign(installer.state, shown);
    (installer as unknown as { emit: () => void }).emit();
  });
  await view.go("/install-manager", search);
  await settle(4);
}
async function type(field: Element | null, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field!.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle(3);
}

beforeEach(() => {
  pc();
  said = [];
  for (const kind of ["success", "error", "message", "warning"] as const)
    vi.spyOn(toast, kind).mockImplementation(((message: string) => {
      said.push(message);
      return "";
    }) as never);
});
afterEach(async () => {
  await view?.unmount();
  view = null;
  vi.restoreAllMocks();
  document.body.innerHTML = "";
  Object.assign(installer.state, saved);
});

describe("tiles and tabs", () => {
  it("a tile's number is what its press shows", async () => {
    await open();
    const count = (name: string) =>
      Number(/: (\d+)/.exec(tile(name)!.getAttribute("aria-label")!)?.[1]);
    expect(count("Installed")).toBe(2);
    expect(count("Updates")).toBe(1);
    const missing = count("Required missing");
    expect(missing).toBeGreaterThan(0);
    await click(tile("Installed"));
    await settle(3);
    expect(rows()).toHaveLength(2);
    await click(tile("Updates"));
    await settle(3);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toContain("2.40.0 → 2.50.0");
    await click(tile("Required missing"));
    await settle(3);
    const rest = button(/^Show all \d+$/, document.querySelector("#install-manager-panel")!);
    if (rest) await click(rest);
    expect(rows()).toHaveLength(missing);
    expect(tile("Required missing")!.getAttribute("aria-pressed")).toBe("true");
  });

  it("claims nothing before the PC was read", async () => {
    pc({ probed: [], installed: {} });
    await open({ section: "installed" });
    expect(tile("Installed")!.getAttribute("aria-label")).toContain("—, not read yet");
    expect(document.body.textContent).toContain("Reading what is installed on this PC…");
    expect(document.querySelector('[aria-label="Needs attention"]')).toBeNull();
  });

  it("old links land: your own tools in the Catalog, Ask FRIDAY at the end of the page", async () => {
    await open({ section: "own" });
    expect(document.body.textContent).toContain("Your own tools");
    expect(button("Your own tools")?.getAttribute("aria-pressed")).toBe("true");
    await view!.go("/install-manager", { section: "ask" });
    await settle(3);
    expect([...document.querySelectorAll("section.hud-panel")].at(-1)?.textContent).toContain(
      "Ask FRIDAY",
    );
  });
});

describe("what waits for the owner", () => {
  it("puts his OK first; Review shows the dial's words and Decline ends the job", async () => {
    pc({
      jobs: [
        job({ id: "f", pkg: "Git", action: "update", error: "exit 1" }),
        job({ id: "w", phase: "Needs OK", reason: "Balanced asks first" }),
      ],
    });
    const decline = vi.spyOn(installer, "decline").mockReturnValue(true);
    const retry = vi.spyOn(installer, "retry").mockReturnValue(undefined);
    await open();
    const strip = document.querySelector('[aria-label="Needs attention"]')!;
    const lines = [...strip.querySelectorAll("li")].map(text);
    expect(lines[0]).toContain("FFmpeg: install waits for your OK");
    await click(button("Review", strip));
    await settle(3);
    expect(dialog()).not.toBeNull();
    await click(button("Decline", dialog()!));
    expect(decline).toHaveBeenCalledWith("w");
    const all = button(/^Show all/, strip);
    if (all) await click(all);
    await click(button("Retry", strip));
    expect(retry).toHaveBeenCalledWith("f");
  });

  it("Clear takes the finished jobs away and keeps the one that waits for the OK", async () => {
    pc({
      jobs: [job({ id: "d", phase: "Done" }), job({ id: "w", pkg: "Git", phase: "Needs OK" })],
    });
    await open({ section: "queue" });
    await click(button("Clear"));
    await settle(2);
    expect(installer.state.jobs.map((row) => row.id)).toEqual(["w"]);
    expect(button("Clear")!.disabled).toBe(true);
    expect(button("Clear")!.title).toBe("Nothing has finished yet");
  });
});

describe("the lists", () => {
  it("search, status and Clear filters narrow and restore the Catalog", async () => {
    await open({ section: "catalog" });
    const all = rows().length;
    await type(document.querySelector('input[placeholder^="Search packages"]'), "ripgrep");
    expect(rows().length).toBeLessThan(all);
    expect(rows()[0]).toContain("ripgrep");
    await click(button("Clear filters"));
    await settle(3);
    expect(rows()).toHaveLength(all);
    await click(button(/^Installed \(2\)/));
    await settle(3);
    expect(rows()).toHaveLength(2);
  });

  it("the ticked rows are asked about once, and only what can be done is queued", async () => {
    const enqueue = vi.spyOn(installer, "enqueue").mockReturnValue(job({ phase: "Queued" }));
    await open({ section: "installed" });
    expect(
      button(
        "Update",
        document.querySelector('[role="toolbar"][aria-label="Do with ticked packages"]')!,
      )!.disabled,
    ).toBe(true);
    await click(document.querySelector('[aria-label="Select all shown"]'));
    await settle(2);
    const bar = document.querySelector('[role="toolbar"][aria-label="Do with ticked packages"]')!;
    expect(text(bar)).toContain("2 selected");
    // ripgrep is current: the button counts Git alone.
    await click(button("Update (1)", bar));
    await settle(2);
    expect(enqueue).not.toHaveBeenCalled();
    expect(text(dialog())).toContain("Git");
    await click(button("Update", dialog()!));
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue).toHaveBeenCalledWith("Git", "update", { consent: true });
    expect(said).toContain("1 job queued");
  });

  it("a package opens in the sheet with its facts and its history, and the address names it", async () => {
    pc({
      history: [
        {
          id: "h",
          pkg: "Git",
          action: "update",
          from: "2.39.0",
          to: "2.40.0",
          at: 1,
          result: "success",
        },
      ],
    });
    await open({ section: "installed" });
    await click(button("Git"));
    await settle(4);
    const sheet = document.querySelector('[role="dialog"]')!;
    expect(sheet.textContent).toContain("C:\\Program Files\\Git\\cmd\\git.exe");
    expect(button(/^Update to 2\.50\.0/, sheet)).not.toBeNull();
    await click(sheet.querySelector('[data-tab-key="history"]'));
    await settle(3);
    expect(sheet.textContent).toContain("2.39.0 → 2.40.0");
    await click(button("Close", sheet));
    await settle(3);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("a link names a row in any letter case, and says so when it is not listed here", async () => {
    await open({ item: "GIT" });
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Git");
    await view!.go("/install-manager", { item: "Ollama" });
    await settle(3);
    expect(document.body.textContent).toContain("Ollama is not in this list");
    expect(document.body.textContent).toContain("on the Models page");
    await click(button("Show the list"));
    await settle(3);
    expect(document.body.textContent).not.toContain("is not in this list");
  });
});

describe("maintenance", () => {
  it("Verify All, Clean Cache and Rollback Last each answer", async () => {
    const verify = vi.spyOn(installer, "verifyAll").mockReturnValue(undefined as never);
    await open({ section: "maintenance" });
    await click(button("Verify All", document.querySelector("#install-manager-panel")!));
    expect(verify).toHaveBeenCalledTimes(1);
    await click(button("Clean Cache"));
    await click(button("Rollback Last"));
    expect(said).toContain("Nothing to roll back yet");
    expect(said.length).toBeGreaterThanOrEqual(2);
    await click(button("Reset State"));
    await settle(2);
    expect(text(dialog())).toContain("Reset the installer state?");
  });
});
