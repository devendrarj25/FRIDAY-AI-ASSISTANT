// @vitest-environment jsdom
/**
 * The Modules page, pressed: modules as app tiles, the open app with its form, its report and its saved data, and the
 * shared page for everything else. The forms, the views and the records come from the real manifest code of main.
 */
import { act, createElement, type ComponentType } from "react";
import { createRequire } from "node:module";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  argsFor,
  collectionCsv,
  collectionView,
  fileName,
  formsOf,
  reportMarkdown,
  type ModuleApp,
} from "../../src/components/friday/modules/module-app-model";
import { ShellPresenceContext } from "../../src/components/friday/shell-presence";
import type { ModuleCollection, ModuleView } from "../../src/lib/friday/module-views";
import {
  MODULES_ADDRESS,
  moduleAppRoute,
  parseModulesSearch,
} from "../../src/lib/friday/modules-sections";
import { preferences } from "../../src/lib/friday/preferences";
import { Route } from "../../src/routes/modules";
import { click, mountInRouter, settle } from "./helpers/dom-mount";

const require = createRequire(import.meta.url);
const { normalizeManifest } = require("../../electron/module-manifest.cjs") as {
  normalizeManifest: (raw: unknown) => {
    title: string;
    summary: string;
    actions: Record<string, object>;
    data: Record<string, { title: string; key: string; fields: object; limit: number }>;
    problems: string[];
  };
};
const { resolveViews } = require("../../electron/module-views.cjs") as {
  resolveViews: (manifest: unknown, at: object) => ModuleView[];
};

const ID = "modules/documents/bill-book";
const FOLDER_PARAMS = {
  type: "object",
  additionalProperties: false,
  required: ["folder"],
  properties: {
    folder: { type: "string", format: "folder", title: "Folder" },
    limit: { type: "integer", minimum: 1, maximum: 50, default: 10 },
  },
};
const manifest = normalizeManifest({
  schema: 2,
  name: "bill-book",
  title: "Bill book",
  version: "1.0.0",
  summary: "Reads a folder of bills and keeps their totals.",
  category: "documents",
  icon: "receipt",
  entry: "index.cjs",
  permissions: ["fs.read", "fs.write"],
  actions: {
    look: {
      title: "Show bills",
      summary: "Read the bills.",
      risk: "safe",
      params: FOLDER_PARAMS,
      example: { folder: "." },
    },
    write: {
      title: "Write the list",
      summary: "Write bills.csv into the folder.",
      risk: "write",
      preview: "look",
      params: {
        ...FOLDER_PARAMS,
        properties: { ...FOLDER_PARAMS.properties, name: { type: "string", title: "File name" } },
      },
      example: { folder: "." },
    },
    month: {
      title: "Month total",
      summary: "Add one month up.",
      risk: "safe",
      params: {
        type: "object",
        additionalProperties: false,
        required: ["month"],
        properties: { month: { type: "string", title: "Month" } },
      },
      example: { month: "2026-01" },
    },
  },
  data: {
    bills: {
      title: "Kept bills",
      key: "id",
      limit: 20,
      fields: {
        id: { type: "string", label: "Bill" },
        amount: { type: "number", label: "Amount" },
      },
    },
  },
  views: [
    { id: "f", type: "form", title: "Bills", action: "write" },
    {
      id: "t",
      type: "tiles",
      title: "Total",
      action: "look",
      tiles: [{ label: "Bills", value: "count" }],
    },
    { id: "h", type: "table", title: "Kept bills", source: "data:bills" },
  ],
});

const item = (over: Record<string, unknown>) => ({
  id: ID,
  tree: "modules",
  segment: "documents",
  origin: "app",
  name: "bill-book",
  version: "1.0.0",
  summary: "Reads a folder of bills and keeps their totals.",
  description: "Reads a folder of bills and keeps their totals.",
  category: "documents",
  path: "",
  manifestFile: null,
  entry: "index.cjs",
  permissions: ["fs.read", "fs.write"],
  inputs: ["folder"],
  approvalPrompt: "",
  risk: "safe",
  enabled: true,
  configured: true,
  updatedAt: 0,
  phrases: ["bill ka hisaab"],
  aliases: ["modules/old/bills"],
  needs: [],
  ...over,
});

type Fake = ReturnType<typeof vi.fn>;
let calls: Record<string, Fake>;
let rows: Record<string, unknown>[];
let enabled = true;

function bridge(over: Record<string, unknown> = {}) {
  rows = [
    { id: "B-1", amount: 1200 },
    { id: "=cmd()", amount: 850 },
  ];
  const report = () => ({
    ok: true,
    id: ID,
    title: manifest.title,
    summary: manifest.summary,
    enabled,
    actions: Object.values(manifest.actions),
    views: resolveViews(manifest, { data: { bills: rows } }),
    data: { bills: { ...manifest.data["bills"], rows } },
  });
  calls = {
    moduleReport: vi.fn(async () => report()),
    invokeModulePack: vi.fn(async (_id: string, input: { action: string }) =>
      input.action === "look"
        ? {
            ok: true,
            action: "look",
            ms: 12,
            folder: "D:\\Bills",
            value: { count: 2 },
            views: resolveViews(manifest, { action: "look", value: { count: 2 } }),
          }
        : { ok: true, action: input.action, ms: 5, value: { file: "bills.csv" }, views: [] },
    ),
    changeModuleData: vi.fn(async (_id: string, change: { op: string; key?: string }) => {
      rows = change.op === "clear" ? [] : rows.filter((row) => row["id"] !== change.key);
      return { ok: true, changed: 1 };
    }),
    pickModulePlace: vi.fn(async () => ({ ok: true, path: "D:\\Bills" })),
    setCapabilitiesEnabled: vi.fn(async (changes: { id: string }[]) => ({
      ok: true,
      applied: changes.map((change) => change.id),
      refused: [],
    })),
    readToolPack: vi.fn(async () => ({
      ok: true,
      id: ID,
      origin: "app",
      manifest: { name: "bill-book", entry: "index.cjs", icon: "receipt" },
      code: "module.exports = {};",
      language: "js",
      files: [],
    })),
    verifyToolPack: vi.fn(async () => ({
      ok: false,
      ms: 3,
      error: "Self-test: it broke",
      checks: [
        { name: "Manifest", ok: true, detail: "3 action(s)" },
        { name: "Self-test", ok: false, detail: "it broke" },
      ],
    })),
  };
  const listing = {
    id: ID,
    title: manifest.title,
    icon: "receipt",
    runnable: true,
    actions: Object.values(manifest.actions),
    data: manifest.data,
  };
  const known: Record<string, unknown> = {
    isDesktop: true,
    listCapabilities: async () => ({
      items: [
        item({ enabled }),
        item({
          id: "modules/home/meter-log",
          name: "Meter log",
          summary: "Keeps meter readings.",
          category: "home",
          enabled: false,
          phrases: [],
          aliases: [],
        }),
      ],
      counts: {},
      scannedAt: 1,
    }),
    listModulePacks: async () => ({ ok: true, modules: [listing] }),
    toolRuns: async () => [],
    toolUsage: async () => ({ toolkits: {}, today: 0 }),
    ...calls,
    ...over,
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

const Page = Route.options.component as unknown as ComponentType & {
  preload?: () => Promise<void>;
};
const saved: { name: string; text: Promise<string> }[] = [];
beforeAll(async () => {
  // The chunk of the route is lazy: loaded once, so the tests measure the page and not the loader.
  await Page.preload?.();
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  window.scrollTo = () => undefined;
  // jsdom has no downloads: what would be saved is kept here.
  let last: Blob;
  URL.createObjectURL = (blob) => {
    last = blob as Blob;
    return "blob:x";
  };
  URL.revokeObjectURL = () => undefined;
  HTMLAnchorElement.prototype.click = function save(this: HTMLAnchorElement) {
    if (this.download) saved.push({ name: this.download, text: last.text() });
  };
});
afterEach(() => {
  enabled = true;
  saved.length = 0;
  document.body.innerHTML = "";
  delete (window as unknown as { friday?: unknown }).friday;
  preferences.setField("modulesPinned", "");
});

const body = () => (document.body.textContent ?? "").replace(/\s+/g, " ");
const panel = () => document.getElementById("modules-panel")!;
const button = (text: string | RegExp, root: ParentNode = document.body) =>
  [...root.querySelectorAll("button")].find((node) => {
    const own = (node.textContent ?? "").replace(/\s+/g, " ").trim();
    return typeof text === "string" ? own === text : text.test(own);
  }) ?? null;
const named = (label: string) => document.querySelector<HTMLElement>(`[aria-label="${label}"]`);
const dialog = () => document.querySelector<HTMLElement>('[role="alertdialog"]')!;
const until = async (test: () => boolean) => {
  for (let i = 0; i < 200 && !test(); i += 1)
    await act(async () => {
      await new Promise((next) => setTimeout(next, 10));
    });
  expect(test()).toBe(true);
};
const fill = async (node: Element | null, value: string) => {
  await act(async () => {
    const proto = node instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
    Object.getOwnPropertyDescriptor(proto.prototype, "value")!.set!.call(node, value);
    node!.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

async function open(search: Record<string, string> = {}, over?: Record<string, unknown> | null) {
  if (over !== null) bridge(over);
  const view = await mountInRouter(
    createElement(ShellPresenceContext.Provider, { value: true }, createElement(Page)),
    "/modules",
  );
  if (Object.keys(search).length) await view.go("/modules", search);
  if (over !== null) await until(() => /On[01]/.test(body()));
  await settle(4);
  return view;
}
const openApp = async () => {
  const view = await open({ section: "apps", item: ID });
  await until(() => Boolean(document.querySelector("#modules-panel form")));
  return view;
};

describe("Modules: the apps", () => {
  it("opens on a tile for every module, by its title, and finds one by what the owner says", async () => {
    const view = await open();
    await until(() => named("Open Bill book") !== null);
    expect(document.getElementById("modules-tab-apps")?.getAttribute("aria-selected")).toBe("true");
    expect(panel().querySelectorAll('button[id^="module-tile-"]')).toHaveLength(2);
    expect(panel().textContent).toContain("does 3 things");
    await fill(named("Search modules"), "hisaab");
    await until(() => panel().querySelectorAll('button[id^="module-tile-"]').length === 1);
    await click(button("Clear filters"));
    await click(named("Pin Meter log"));
    await settle(4);
    expect(preferences.getSnapshot().fields["modulesPinned"]).toBe("modules/home/meter-log");
    expect(named("Pinned")?.textContent).toContain("Meter log");
    // The numbers at the top open Manage, where the switches are.
    await click(button(/^Off/));
    await settle(4);
    expect(panel().querySelectorAll("tbody tr")).toHaveLength(1);
    expect(panel().textContent).toContain("Meter log");
    await view.unmount();
  });

  it("opens one over the full width and goes back to its tile", async () => {
    const view = await open();
    await until(() => named("Open Bill book") !== null);
    await click(named("Open Bill book"));
    await until(() => Boolean(panel().querySelector("form")));
    expect(panel().querySelector("h2")?.textContent).toContain("Bill book");
    expect(panel().textContent).toContain("The report shows here");
    await click(button("All modules"));
    await act(async () => {
      await new Promise((next) => setTimeout(next, 5));
    });
    expect(document.activeElement?.id).toBe(`module-tile-${ID}`);
    await view.unmount();
  });

  it("starts with its own report when it has one, once and without a message, and not while it is off", async () => {
    const act = { ...manifest.actions["look"], params: { type: "object", properties: {} } };
    const withHome = {
      moduleReport: vi.fn(async () => ({
        ok: true,
        id: ID,
        title: manifest.title,
        enabled,
        home: { action: "look", view: "t" },
        actions: [act],
        views: [],
        data: {},
      })),
    };
    const view = await open({ section: "apps", item: ID }, withHome);
    await until(() => calls["invokeModulePack"]!.mock.calls.length === 1);
    expect(calls["invokeModulePack"]).toHaveBeenCalledWith(
      ID,
      { action: "look", args: {} },
      { trigger: "page" },
    );
    await until(() => !(panel().textContent ?? "").includes("The report shows here"));
    await settle(10);
    expect(calls["invokeModulePack"]).toHaveBeenCalledTimes(1);
    expect(body()).not.toContain("Show bills: ready.");
    await view.unmount();

    enabled = false;
    const off = await open({ section: "apps", item: ID }, withHome);
    await until(() => Boolean(button("Turn on", panel())));
    await settle(10);
    expect(calls["invokeModulePack"]).not.toHaveBeenCalled();
    await off.unmount();
  });

  it("looks first, then does it with exactly the values that were looked at", async () => {
    const view = await openApp();
    const submit = () => panel().querySelector<HTMLButtonElement>('form button[type="submit"]')!;
    expect(submit().textContent).toContain("Show bills");
    await click(submit());
    expect(calls["invokeModulePack"]).not.toHaveBeenCalled();
    expect(panel().textContent).toContain("Still needed: Folder");
    await click(named("Choose a folder"));
    await settle(4);
    expect(calls["pickModulePlace"]).toHaveBeenCalledWith("folder");
    await click(submit());
    await until(() => body().includes("Nothing has changed yet."));
    expect(calls["invokeModulePack"]!.mock.calls).toEqual([
      [ID, { action: "look", args: { folder: "D:\\Bills", limit: 10 } }, { trigger: "page" }],
    ]);
    expect(named("Total")?.textContent).toContain("2");
    // Typing on after the look does not change what is about to be done.
    await fill(panel().querySelector("form input"), "D:\\Other");
    await click(button("Write the list", panel().querySelectorAll("section")[1]!));
    await until(() => calls["invokeModulePack"]!.mock.calls.length === 2);
    expect(calls["invokeModulePack"]!.mock.calls[1]![1]).toEqual({
      action: "write",
      args: { folder: "D:\\Bills", limit: 10 },
    });
    await view.unmount();
  });

  it("has a form for each thing it does, and keeps a report as a file", async () => {
    const view = await openApp();
    await click(button("Month total"));
    await fill(panel().querySelector("form input"), "2026-01");
    await click(panel().querySelector('form button[type="submit"]'));
    await until(() => body().includes("It has nothing to show."));
    expect(calls["invokeModulePack"]!.mock.calls[0]![1]).toEqual({
      action: "month",
      args: { month: "2026-01" },
    });
    await click(button("Write the list"));
    await fill(panel().querySelector("form input"), "D:\\Bills");
    await click(panel().querySelector('form button[type="submit"]'));
    await until(() => button("Export report") !== null);
    await click(button("Export report"));
    expect(saved[0]!.name).toBe("bill-book-show-bills.md");
    expect(await saved[0]!.text).toContain("- Bills: 2");
    await click(button("Clear report"));
    expect(panel().textContent).toContain("The report shows here");
    await view.unmount();
  });

  it("says why a run failed and offers the program it misses", async () => {
    const view = await open(
      { section: "apps", item: ID },
      {
        invokeModulePack: async () => ({
          ok: false,
          error: "pdftotext is not installed.",
          needsInstall: { bin: "pdftotext", catalogId: "poppler", name: "Poppler" },
        }),
      },
    );
    await until(() => Boolean(panel().querySelector("form")));
    await fill(panel().querySelector("form input"), "D:\\Bills");
    await click(panel().querySelector('form button[type="submit"]'));
    await until(() => body().includes("pdftotext is not installed."));
    await click(button("Install Poppler"));
    expect(dialog().textContent).toContain("Install Poppler?");
    await view.unmount();
  });

  it("shows, exports, removes and clears what it saved, each after a question", async () => {
    const view = await openApp();
    expect(named("Kept bills")?.textContent).toContain("2 of 20");
    await click(named("Export Kept bills as CSV"));
    expect(saved[0]!.name).toBe("bill-book-kept-bills.csv");
    // A record that reads as a formula stays text in a spreadsheet.
    expect(await saved[0]!.text).toContain("'=cmd(),850");
    await click(named("Remove B-1"));
    expect(calls["changeModuleData"]).not.toHaveBeenCalled();
    await click(button("Remove", dialog()));
    await until(() => named("Kept bills")!.textContent!.includes("1 of 20"));
    expect(calls["changeModuleData"]!.mock.calls[0]).toEqual([
      ID,
      { op: "remove", collection: "bills", key: "B-1" },
    ]);
    await click(named("Clear Kept bills"));
    await click(button("Clear", dialog()));
    await until(() => named("Kept bills")!.textContent!.includes("0 of 20"));
    await view.unmount();
  });

  it("is locked while it is off, and its own switch turns it on", async () => {
    enabled = false;
    const view = await openApp();
    expect(panel().querySelector<HTMLButtonElement>('form button[type="submit"]')!.disabled).toBe(
      true,
    );
    await click(button("Turn on", panel()));
    await until(() => calls["setCapabilitiesEnabled"]!.mock.calls.length === 1);
    expect(calls["setCapabilitiesEnabled"]).toHaveBeenCalledWith([{ id: ID, enabled: true }]);
    await view.unmount();
  });

  it("opens by an older id, names one that is gone, and says so when it cannot be read", async () => {
    const old = await open({ section: "apps", item: "modules/old/bills" });
    await until(() => Boolean(panel().querySelector("form")));
    await old.unmount();
    const gone = await open({ section: "apps", item: "modules/no/such" });
    await until(() => body().includes("modules/no/such is not on this PC."));
    await gone.unmount();
    const broken = await open(
      { section: "apps", item: ID },
      { moduleReport: async () => ({ ok: false, error: "its records are damaged" }) },
    );
    await until(() => body().includes("its records are damaged"));
    expect(button(/Retry/)).not.toBeNull();
    await broken.unmount();
  });

  it("shows no sample modules without the desktop app", async () => {
    const view = await open({}, null);
    expect(body()).toContain("Modules run in the desktop app");
    expect(panel().querySelectorAll("li")).toHaveLength(0);
    await view.unmount();
  });
});

describe("Modules: Details and Test", () => {
  it("names what it can do with its risk, plays its check, and opens the app", async () => {
    const view = await open({ item: ID });
    await until(() => body().includes("What it can do"));
    const sheet = named("Details of bill-book")!;
    expect(sheet.textContent).toContain("Write the listwrite: asks first");
    expect(sheet.textContent).toContain("Changes files or settings, and asks first.");
    expect(sheet.textContent).toContain("Kept bills");
    // What ships with FRIDAY is switched off, never removed.
    expect(button(/Remove module/)).toBeNull();
    await click(document.getElementById("module-details-tab-test"));
    await click(button("Run its check"));
    await until(() => body().includes("1 of 2 ok"));
    expect(body()).toContain("Self-test: it broke");
    await click(button("Open Bill book"));
    await until(() => Boolean(panel().querySelector("form")));
    expect(named("Details of bill-book")).toBeNull();
    await view.unmount();
  });

  it("tests a module on its own examples when nothing was filled in, and on the owner's words when it was", async () => {
    const view = await open({ section: "create" });
    const pick = named("Module to test") as HTMLSelectElement;
    await act(async () => {
      pick.value = ID;
      pick.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await click(button("Test selected"));
    await until(() => named("Output text") !== null);
    expect(calls["verifyToolPack"]).toHaveBeenCalledTimes(1);
    expect(calls["invokeModulePack"]).not.toHaveBeenCalled();
    const field = named("Parameters of run")!.querySelector("input, textarea");
    await fill(field, "D:\\Bills");
    await click(button("Test selected"));
    await until(() => calls["invokeModulePack"]!.mock.calls.length === 1);
    expect(calls["invokeModulePack"]!.mock.calls[0]![1]).toEqual({
      action: "look",
      args: { folder: "D:\\Bills" },
    });
    await view.unmount();
  });
});

describe("Modules: what the parts read", () => {
  it("reads an address: an app opens itself, an item its Details, a status Manage", () => {
    expect(parseModulesSearch({ section: "apps", item: ID })).toMatchObject({
      section: "apps",
      app: ID,
      item: undefined,
    });
    expect(parseModulesSearch({ item: ID })).toMatchObject({ item: ID, app: undefined });
    expect(parseModulesSearch({ status: "off" })).toMatchObject({ section: "manage" });
    expect(parseModulesSearch({ app: "../x" })).toMatchObject({ app: undefined });
    const { search } = MODULES_ADDRESS.link({ section: "apps", item: ID });
    // What the router keeps is read the same way again.
    expect(parseModulesSearch(search as Record<string, unknown>)).toEqual(search);
    expect(moduleAppRoute(ID)).toBe(`/modules?section=apps&item=${encodeURIComponent(ID)}`);
    expect(MODULES_ADDRESS.sections[0]!.key).toBe("apps");
  });

  it("pairs a change with its look, and gives each action only its own values", () => {
    expect(manifest.problems).toEqual([]);
    const forms = formsOf({
      ok: true,
      actions: Object.values(manifest.actions),
      views: resolveViews(manifest, { data: {} }),
    } as ModuleApp);
    expect(forms.map((one) => [one.act.name, one.preview?.name])).toEqual([
      ["write", "look"],
      ["month", undefined],
    ]);
    expect(argsFor(forms[0]!.preview!, { folder: "a", name: "b" })).toEqual({ folder: "a" });
  });

  it("writes records and reports as files that open anywhere", () => {
    const one: ModuleCollection = {
      title: "Bills",
      key: "id",
      limit: 5,
      fields: { id: { type: "string", label: "Bill, no" }, n: { type: "number", label: "Amount" } },
      rows: [{ id: 'a "b"', n: -5 }, { id: "@x" }],
    };
    expect(collectionCsv(one)).toBe('"Bill, no",Amount\r\n"a ""b""",-5\r\n\'@x,');
    expect(collectionView("bills", one)).toMatchObject({ keys: ['a "b"', "@x"], total: 2 });
    const text = reportMarkdown("T", [
      {
        id: "t",
        type: "table",
        title: "Rows",
        columns: [{ key: "a", label: "A", align: "left" }],
        cells: [["x|y\nz"]],
        total: 1,
        empty: "",
      },
    ]);
    expect(text).toContain("| x\\|y z |");
    expect(fileName("बिल: Jan/Feb", "csv")).toBe("बिल-jan-feb.csv");
  });
});
