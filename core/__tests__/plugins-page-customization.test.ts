// @vitest-environment jsdom
/**
 * The Plugins page as the owner uses it: the notes with working buttons, who hears what and the switch an event waits
 * for, what a plugin asks for, a test of an event and of a tool, updates, and removing one with a choice about its data.
 */
import { act, createElement, type ComponentType } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ShellPresenceContext } from "../../src/components/friday/shell-presence";
import {
  eventRows,
  missingSenses,
  permissionRows,
  shownNotes,
  timeWords,
} from "../../src/components/friday/plugins/plugin-model";
import type { DesktopPlugin, PluginFacts, PluginInsight } from "../../src/lib/friday/desktop";
import { governance } from "../../src/lib/friday/self/governance";
import { PLUGINS_ADDRESS } from "../../src/lib/friday/plugins-sections";
import { preferences } from "../../src/lib/friday/preferences";
import { Route } from "../../src/routes/plugins";
import { click, mountInRouter, settle } from "./helpers/dom-mount";

const item = (id: string, over: Record<string, unknown> = {}) => ({
  id: `plugins/installed/${id}`,
  tree: "plugins",
  segment: "installed",
  origin: "app",
  name: id,
  version: "2.0.0",
  summary: `What ${id} does.`,
  description: `What ${id} does.`,
  category: "daily",
  path: "",
  permissions: [],
  inputs: [],
  hooks: [],
  approvalPrompt: "",
  risk: "safe",
  enabled: true,
  configured: true,
  updatedAt: 0,
  phrases: [],
  aliases: [],
  needs: [],
  ...over,
});
const ITEMS = [
  item("clips", { name: "Clips", hooks: ["on-clipboard"], permissions: ["senses.clipboard"] }),
  item("tidy", { name: "Tidy", hooks: ["on-app-start"], enabled: false }),
  item("mine", { name: "Mine", origin: "workspace", verification: { ok: true } }),
];

const plugin = (id: string, over: Partial<DesktopPlugin> = {}): DesktopPlugin => ({
  id: `plugins/installed/${id}`,
  name: id,
  version: "2.0.0",
  description: "",
  permissions: [],
  permissionInfo: [],
  hooks: [],
  enabled: true,
  loaded: false,
  tools: [],
  commands: [],
  error: null,
  path: "",
  ...over,
});
const CLIP_PERMISSION = {
  name: "senses.clipboard",
  label: "Clipboard",
  meaning: "sees copied text, with secrets taken out",
  risk: "safe" as const,
  private: true,
};
const PLUGINS: DesktopPlugin[] = [
  plugin("clips", {
    name: "Clips",
    hooks: ["on-clipboard", "on-schedule"],
    schedule: [{ id: "tidy", at: "03:40" }],
    permissions: ["senses.clipboard"],
    permissionInfo: [CLIP_PERMISSION],
    needsGrant: true,
    granted: false,
    toolInfo: [
      {
        name: "find_clip",
        label: "Find a copied text",
        summary: "Finds it.",
        risk: "safe",
        params: { type: "object", properties: { query: { type: "string" } } },
        example: { query: "invoice" },
        phrases: ["wo link do jo maine copy kiya"],
        keywords: [],
        private: true,
      },
    ],
  }),
  plugin("tidy", { name: "Tidy", hooks: ["on-app-start"], enabled: false }),
  plugin("mine", { name: "Mine", github: "owner/mine" }),
];
const FACTS: PluginFacts = {
  ok: true,
  permissions: [CLIP_PERMISSION],
  events: [
    {
      hook: "on-app-start",
      summary: "FRIDAY started",
      fields: { at: "when it happened" },
      permission: null,
      sense: null,
      senseOn: null,
      sample: { at: 1 },
    },
    {
      hook: "on-clipboard",
      summary: "You copied text",
      fields: { text: "the text", chars: "its length" },
      permission: "senses.clipboard",
      sense: "senseClipboard",
      senseOn: false,
      sample: { text: "hello", chars: 5 },
    },
    {
      hook: "on-lock",
      summary: "The PC was locked",
      fields: {},
      permission: null,
      sense: "senseLock",
      senseOn: false,
      sample: {},
    },
  ],
};
const NOTES: PluginInsight[] = [
  {
    id: "plugins/installed/clips",
    name: "Clips",
    enabled: true,
    level: "warn",
    title: "A key was copied",
    text: "It was not kept.",
    metrics: { keptToday: 4 },
    actions: [{ label: "Forget all", command: "forget_clips", args: { all: true } }],
    private: true,
    at: 5,
  },
  {
    id: "plugins/installed/mine",
    name: "Mine",
    enabled: true,
    level: "info",
    title: "All quiet",
    text: "Nothing new.",
    metrics: {},
    at: 4,
  },
];

const Page = Route.options.component as ComponentType & { preload?: () => Promise<void> };

let calls: Record<string, ReturnType<typeof vi.fn>>;
let notes = NOTES;
let tell: ((message: { event: string }) => void) | null = null;

function bridge(over: Record<string, unknown> = {}) {
  notes = NOTES;
  calls = {
    grantPlugin: vi.fn(async () => ({ ok: true, granted: true })),
    invokePlugin: vi.fn(async () => ({ ok: true, result: { answer: "Forgot 4 texts." } })),
    invokeToolPack: vi.fn(async () => ({ ok: true, value: { found: 2 }, ms: 9 })),
    dispatchPluginHooks: vi.fn(async () => ({
      ok: true,
      fired: [{ ok: true, insight: { title: "Seen", text: "One text.", level: "info" } }],
    })),
    checkPluginUpdates: vi.fn(async () => ({
      ok: true,
      plugins: [{ ...PLUGINS[2]!, latest: "3.0.0", updateAvailable: true }],
    })),
    setCapabilitiesEnabled: vi.fn(async (changes: { id: string }[]) => ({
      ok: true,
      applied: changes.map((change) => change.id),
      refused: [],
    })),
    installPluginZip: vi.fn(async () => ({ ok: false, error: "cancelled" })),
    installPluginFolder: vi.fn(async () => ({ ok: false, error: "cancelled" })),
    installCapabilityFromFile: vi.fn(async () => ({ ok: false, error: "cancelled" })),
    saveToolTemplate: vi.fn(async () => ({ ok: true, path: "D:\\x" })),
    uninstallCapability: vi.fn(async () => ({
      ok: true,
      dataKept: true,
      undo: { id: "plugins/installed/mine", stamp: "s1" },
    })),
  };
  const known: Record<string, unknown> = {
    isDesktop: true,
    listCapabilities: async () => ({ items: ITEMS, counts: {}, scannedAt: 1 }),
    listPlugins: async () => PLUGINS,
    pluginFacts: async () => FACTS,
    pluginInsights: async () => notes,
    toolRuns: async () => [],
    onPluginEvent: (cb: typeof tell) => {
      tell = cb;
      return () => {
        tell = null;
      };
    },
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

beforeAll(async () => {
  await Page.preload?.();
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  window.scrollTo = () => undefined;
});
afterEach(() => {
  document.body.innerHTML = "";
  delete (window as unknown as { friday?: unknown }).friday;
  preferences.setToggle("senseClipboard", false);
  vi.restoreAllMocks();
});

const words = (node: Element | null = document.body) =>
  (node?.textContent ?? "").replace(/\s+/g, " ");
const button = (text: string, root: ParentNode = document.body) =>
  [...root.querySelectorAll("button")].find((b) => words(b).trim() === text) ?? null;
const named = (label: string, root: ParentNode = document) =>
  root.querySelector<HTMLElement>(`[aria-label="${label}"]`);
const panel = () => document.getElementById("plugins-panel")!;
const until = async (ready: () => boolean) => {
  for (let i = 0; i < 40 && !ready(); i += 1) {
    await act(async () => {
      await new Promise((next) => setTimeout(next, 10));
    });
  }
  expect(ready()).toBe(true);
};

async function open(search: Record<string, string> = {}, desktop = true) {
  if (desktop) bridge();
  const view = await mountInRouter(
    createElement(ShellPresenceContext.Provider, { value: true }, createElement(Page)),
    "/plugins",
  );
  if (Object.keys(search).length) await view.go("/plugins", search);
  if (desktop) await until(() => words().includes("To settle"));
  await settle(4);
  return view;
}

describe("the Plugins page", () => {
  it("has its five sections, a tile for the notes, and what waits for the owner first", async () => {
    const view = await open();
    expect(
      [...document.querySelectorAll('[id^="plugins-tab-"]')].map((tab) => tab.id.slice(12)),
    ).toEqual(PLUGINS_ADDRESS.sections.map((section) => section.key));
    expect(words(named("Plugins at a glance"))).toMatch(/Notes2 ?1 to look at/);
    expect(words(named("Needs attention"))).toContain(
      "Clips is on but silent: you have not allowed what it asks for",
    );
    // Something waits, so the number of failed checks must not read as "all fine".
    expect(words()).toContain("no failed check");
    expect(words()).not.toContain("all fine");
    await click(button("Allow…", named("Needs attention")!));
    await settle(6);
    expect(calls["grantPlugin"]).toHaveBeenCalledWith("plugins/installed/clips", true);
    // The column says what it hears in words, not the name of a hook.
    expect(words(panel())).toContain("You copied text");
    await view.unmount();
  });

  it("shows every note, runs a button of one, and says on the card what came of it", async () => {
    const view = await open({ section: "notes" });
    await until(() => Boolean(named("Note of Clips")));
    expect(document.querySelectorAll('#plugins-panel [aria-label^="Note of "]')).toHaveLength(2);
    expect(words(named("Note of Clips"))).toMatch(/kept today ?4/);
    await click(button("Forget all", named("Note of Clips")!));
    await settle(6);
    expect(calls["invokePlugin"]).toHaveBeenCalledWith("plugins/installed/clips", "forget_clips", {
      all: true,
    });
    expect(words(named("Note of Clips"))).toContain("Forgot 4 texts.");
    await click(button("Info (1)", panel()));
    await until(() => !named("Note of Clips"));
    // A plugin that writes a new note is read again at once.
    notes = [{ ...NOTES[1]!, text: "Two new." }];
    await act(async () => tell?.({ event: "plugins:notes-changed" }));
    await until(() => words(named("Note of Mine")).includes("Two new."));
    await view.unmount();
  });

  it("says who hears an event and turns its switch on, and takes a yes for what a plugin wants", async () => {
    // A link opens one part of it; the three parts are tabs, so no part stands under a long other one.
    const view = await open({ section: "events", part: "events" });
    await until(() => words(panel()).includes("You copied text"));
    const part = (name: string) =>
      [...panel().querySelectorAll("button")].find((b) => words(b).startsWith(`${name} (`)) ?? null;
    // Only what is heard at first; All shows the rest.
    expect(words(panel())).not.toContain("The PC was locked");
    await click(button("All (3)", panel()));
    await until(() => words(panel()).includes("The PC was locked"));
    expect(named("Clipboard switch")?.getAttribute("aria-checked")).toBe("false");
    await click(named("Clipboard switch"));
    await settle(4);
    expect(preferences.getSnapshot().toggles["senseClipboard"]).toBe(true);
    expect(named("Clipboard switch")?.getAttribute("aria-checked")).toBe("true");
    expect(words(panel())).not.toContain("A plugin with it sees copied text");
    await click(part("Permissions"));
    await settle(4);
    expect(words(panel())).toContain("A plugin with it sees copied text");
    await click(part("Your yes"));
    await settle(4);
    await click(named("Allow Clips"));
    await settle(4);
    expect(calls["grantPlugin"]).toHaveBeenCalledWith("plugins/installed/clips", true);
    await click(part("Events"));
    await settle(4);
    await click(button("Tidy (off)", panel()));
    await settle(4);
    expect(named("Details of Tidy")).not.toBeNull();
    await view.unmount();
  });

  it("tests a tool with its example through the gate, and an event apart from everything real", async () => {
    const view = await open({ item: "plugins/installed/clips" });
    const sheet = () => named("Details of Clips")!;
    await until(() => words(sheet()).includes("What you can ask it"));
    expect(words(sheet())).toContain("By the clock, at 03:40 every day");
    await click(named("Test Find a copied text"));
    await settle(4);
    await click(button("Test selected", sheet()));
    await settle(8);
    expect(calls["invokeToolPack"]).toHaveBeenCalledWith(
      "plugins/installed/clips#find_clip",
      { query: "invoice" },
      { allowDisabled: true },
    );
    expect(words(named("Test output"))).toMatch(/ok.*private.*"found": 2/);
    const what = named("What to test") as HTMLSelectElement;
    await act(async () => {
      what.value = "on-clipboard";
      what.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(named("Test output")).toBeNull();
    await click(button("Test selected", sheet()));
    await settle(8);
    expect(calls["dispatchPluginHooks"]).toHaveBeenCalledWith(
      "on-clipboard",
      { text: "hello", chars: 5 },
      { allowDisabled: true, pluginId: "plugins/installed/clips", test: true },
    );
    expect(words(named("Test output"))).toContain("Its note: Seen One text.");
    await view.unmount();
  });

  it("asks the sources for updates and puts the one that is there where it is settled", async () => {
    const view = await open();
    await click(button("Check updates"));
    await until(() => words(named("Needs attention")).includes("Mine v3.0.0 is at its source"));
    await click(button("See the update", named("Needs attention")!));
    await settle(4);
    expect(
      document.getElementById("plugin-details-tab-versions")?.getAttribute("aria-selected"),
    ).toBe("true");
    await view.unmount();
  });

  it("finds, filters, switches, adds and creates a plugin, each through its real call", async () => {
    const view = await open();
    const rows = () =>
      [...document.querySelectorAll("#plugins-panel tbody tr")].map((row) => words(row));
    await until(() => rows().length === 3);
    const hears = [...panel().querySelectorAll("select")].find((select) =>
      words(select).includes("Any event"),
    )!;
    await act(async () => {
      hears.value = "on-app-start";
      hears.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await until(() => rows().length === 1);
    expect(rows()[0]).toContain("Tidy");
    await click(named("Turn on Tidy"));
    await settle(6);
    expect(calls["setCapabilitiesEnabled"]).toHaveBeenCalledWith([
      { id: "plugins/installed/tidy", enabled: true },
    ]);
    await click(button("Clear filters", panel()));
    await until(() => rows().length === 3);

    await click(document.getElementById("plugins-tab-create"));
    await settle(4);
    for (const [label, call] of [
      ["Zip", "installPluginZip"],
      ["Folder", "installPluginFolder"],
      ["Add from file", "installCapabilityFromFile"],
      ["Save a sample", "saveToolTemplate"],
    ] as const) {
      await click(button(label, panel()));
      await settle(6);
      expect(calls[call], label).toHaveBeenCalledTimes(1);
    }
    expect(calls["saveToolTemplate"]).toHaveBeenCalledWith("plugins", "js");
    // The Test box of this section picks its own plugin.
    const pick = named("Plugin to test") as HTMLSelectElement;
    await act(async () => {
      pick.value = "plugins/installed/clips";
      pick.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(named("What to test")).not.toBeNull();
    await view.unmount();
  });

  it("removes an added plugin only after the owner chose what becomes of its data", async () => {
    vi.spyOn(governance, "submit").mockImplementation((async (request: {
      apply: () => Promise<{ ok: boolean }>;
    }) => {
      await request.apply();
      return { stage: "completed" };
    }) as never);
    const view = await open();
    // A shipped plugin has no Remove.
    expect(named("Remove Clips")).toBeNull();
    await click(named("Remove Mine"));
    await settle(4);
    const ask = document.querySelector('[role="alertdialog"]')!;
    expect(calls["uninstallCapability"]).not.toHaveBeenCalled();
    expect([...ask.querySelectorAll("button")].map((b) => words(b))).toEqual([
      "Cancel",
      "Remove with its data",
      "Remove, keep its data",
    ]);
    await click(button("Remove with its data", ask));
    await until(() => calls["uninstallCapability"]!.mock.calls.length > 0);
    expect(calls["uninstallCapability"]).toHaveBeenCalledWith("plugins/installed/mine", {
      data: "remove",
    });
    await view.unmount();
  });

  it("offers Retry when the events cannot be read, and says so in the preview without a desktop", async () => {
    bridge({
      pluginFacts: async () => {
        throw new Error("the table is gone");
      },
    });
    const view = await mountInRouter(
      createElement(ShellPresenceContext.Provider, { value: true }, createElement(Page)),
      "/plugins",
    );
    await view.go("/plugins", { section: "events" });
    await until(() => words().includes("the table is gone"));
    expect(button("Retry") ?? button("Try again")).not.toBeNull();
    await view.unmount();
    delete (window as unknown as { friday?: unknown }).friday;
    const preview = await open({ section: "notes" }, false);
    expect(words(panel())).toContain("Notes come from the plugins on your PC");
    await preview.unmount();
  });
});

describe("what the page reads out of the facts", () => {
  it("lists the heard events first, with the owner's own switch, and every asked permission", () => {
    const rows = eventRows(FACTS, PLUGINS, { senseClipboard: true });
    expect(rows.map((row) => [row.hook, row.hearers.length, row.switchedOn])).toEqual([
      ["on-app-start", 1, null],
      ["on-clipboard", 1, true],
      ["on-lock", 0, false],
    ]);
    expect(missingSenses(PLUGINS[0]!, FACTS, {})).toEqual(["senseClipboard"]);
    expect(missingSenses(PLUGINS[0]!, FACTS, { senseClipboard: true })).toEqual([]);
    const odd = plugin("odd", {
      permissions: ["teleport"],
      permissionInfo: [
        {
          name: "teleport",
          label: "teleport",
          meaning: "is unknown",
          risk: "exec",
          private: false,
        },
      ],
    });
    expect(permissionRows(FACTS, [odd]).map((row) => [row.name, row.askers.length])).toEqual([
      ["teleport", 1],
      ["senses.clipboard", 0],
    ]);
  });

  it("filters notes and words the times of a plugin", () => {
    expect(shownNotes(NOTES, "all", "copied kept").map((note) => note.name)).toEqual(["Clips"]);
    expect(shownNotes(NOTES, "good", "")).toEqual([]);
    // A card a button made newer stays where it was; only one that needs a look moves up.
    const quiet = { ...NOTES[1]!, name: "Zed", id: "z", at: 99 };
    expect(shownNotes([quiet, NOTES[1]!, NOTES[0]!], "all", "").map((note) => note.name)).toEqual([
      "Clips",
      "Mine",
      "Zed",
    ]);
    expect(timeWords({ everyMinutes: 60 })).toBe("every hour");
    expect(timeWords({ everyMinutes: 45 })).toBe("every 45 minutes");
    expect(timeWords({ at: "08:00", days: ["mon", "tue", "fri"] })).toBe(
      "at 08:00 on Monday, Tuesday and Friday",
    );
  });
});
