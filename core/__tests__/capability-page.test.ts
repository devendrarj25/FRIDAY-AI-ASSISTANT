// @vitest-environment jsdom
/**
 * The shared capability page on another kind than tools: a page is only its config, and everything the Tools page does
 * works for a plugin, a skill or a workflow under its own name, through the same calls of main.
 */
import { act, createElement } from "react";
import { Zap } from "lucide-react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { CapabilityPage } from "../../src/components/friday/capability/CapabilityPage";
import {
  wordsOf,
  type CapabilityConfig,
} from "../../src/components/friday/capability/capability-config";
import {
  capabilityView,
  listedHealth,
  pinnedOf,
  togglePinned,
} from "../../src/components/friday/capability/capability-model";
import {
  MANIFEST,
  editableFiles,
  editedPack,
  heavyFiles,
} from "../../src/components/friday/capability/pack-edit";
import { waitingFor } from "../../src/components/friday/capability/use-approvals";
import { matchesQuery, planBulk } from "../../src/components/friday/tools/tool-model";
import { ShellPresenceContext } from "../../src/components/friday/shell-presence";
import type { ToolPackContent } from "../../src/lib/friday/brain/tool-forge";
import type { CapabilityItem } from "../../src/lib/friday/capability-trees";
import { preferences } from "../../src/lib/friday/preferences";
import { sectionLink } from "../../src/lib/friday/section-link";
import type { GovItem } from "../../src/lib/friday/self/governance";
import { click, mountInRouter, settle } from "./helpers/dom-mount";

const item = (over: Record<string, unknown>) =>
  ({
    id: "plugins/core/focus-timer",
    tree: "plugins",
    segment: "core",
    origin: "app",
    name: "Focus Timer",
    version: "1.2.0",
    summary: "Tells you when to rest.",
    description: "Tells you when to rest after a long stretch of work.",
    category: "health",
    path: "",
    manifestFile: null,
    entry: null,
    permissions: [],
    inputs: ["minutes"],
    approvalPrompt: "",
    risk: "safe",
    enabled: true,
    configured: true,
    updatedAt: 0,
    phrases: ["break yaad dilao", "मुझे आराम याद दिलाओ"],
    aliases: ["plugins/core/break-reminder"],
    needs: [],
    ...over,
  }) as unknown as CapabilityItem;

const ITEMS = [
  item({}),
  item({
    id: "plugins/core/mail-watch",
    name: "Mail Watch",
    summary: "Says when a mail needs you.",
    category: "mail",
    risk: "write",
    enabled: false,
    phrases: [],
    aliases: [],
    needs: ["Gmail"],
  }),
  item({
    id: "plugins/installed/mine",
    origin: "workspace",
    name: "Mine",
    summary: "My own.",
    category: "custom",
    enabled: false,
    phrases: [],
    aliases: [],
    changedOnDisk: true,
  }),
];

const config: CapabilityConfig<{ heard: number }> = {
  kind: "plugins",
  words: wordsOf("plugin"),
  icon: Zap,
  title: "Plugins",
  subtitle: "What FRIDAY reacts to",
  listTitle: "All plugins",
  address: sectionLink({
    path: "/plugins",
    tree: "plugins",
    sections: [
      { key: "list", label: "Plugins" },
      { key: "create", label: "Add & create" },
      { key: "activity", label: "Activity" },
      { key: "events", label: "Events" },
    ],
  }),
  pinnedField: "pluginsPinned",
  searchPlaceholder: "Search plugins…",
  desktopHint: "Open FRIDAY on your PC.",
  examples: ["Tell me when a download is done"],
  add: {
    drop: "Drop a plugin here",
    shape: "A plugin is a folder with plugin.json.",
    rule: "A plugin that only reads turns on after its test.",
    gitExample: "https://github.com/owner/plugins-repo",
    samples: ["js"],
  },
  useExtra: () => ({ heard: 7 }),
  tiles: (tiles, page) => [
    ...tiles,
    { key: "heard", label: "Heard", value: page.extra.heard, state: "events today" },
  ],
  selects: [
    {
      key: "need",
      label: "Needs",
      options: () => [
        { key: "all", label: "Anything" },
        { key: "yes", label: "Something missing" },
      ],
      match: (row, value, page) =>
        value !== "yes" || Boolean((page.itemOf(row.id) as { needs?: string[] }).needs?.length),
    },
  ],
  columns: [{ title: "Reacts to", cell: (row) => `on ${row.category}` }],
  rowActions: (row) => (row.origin === "app" ? createElement("em", null, "shipped") : null),
  details: { settings: (row) => (row.name === "Focus Timer" ? "Minutes: 25" : null) },
  sections: {
    events: {
      icon: Zap,
      badge: (page) => ({ count: page.extra.heard }),
      render: () => "all events",
    },
  },
};

let calls: Record<string, ReturnType<typeof vi.fn>>;

function bridge() {
  calls = {
    setCapabilitiesEnabled: vi.fn(async (changes: { id: string }[]) => ({
      ok: true,
      applied: changes.map((c) => c.id),
      refused: [],
    })),
    invokeToolPack: vi.fn(async () => ({ ok: true, value: "rest now", ms: 4 })),
    toolRuns: vi.fn(async () => [
      {
        at: Date.now(),
        id: "plugins/core/focus-timer",
        action: "",
        decision: "allow",
        ok: true,
        ms: 4,
      },
      { at: Date.now(), id: "tools/text/x", action: "run", decision: "allow", ok: true, ms: 1 },
    ]),
    installPluginZip: vi.fn(async () => ({ ok: false, error: "cancelled" })),
    saveToolTemplate: vi.fn(async () => ({ ok: true, path: "D:\\x" })),
  };
  const known: Record<string, unknown> = {
    isDesktop: true,
    listCapabilities: async () => ({ items: ITEMS, counts: {}, scannedAt: 1 }),
    ...calls,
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

beforeAll(() => {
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
  preferences.setField("pluginsPinned", "");
});

const body = () => (document.body.textContent ?? "").replace(/\s+/g, " ");
const button = (text: string, root: ParentNode = document.body) =>
  [...root.querySelectorAll("button")].find(
    (b) => (b.textContent ?? "").replace(/\s+/g, " ").trim() === text,
  ) ?? null;
const named = (label: string) => document.querySelector<HTMLElement>(`[aria-label="${label}"]`);
const rowsShown = () => document.querySelectorAll("#plugins-panel tbody tr").length;

async function open(search: Record<string, string> = {}, withBridge = true) {
  if (withBridge) bridge();
  const view = await mountInRouter(
    createElement(
      ShellPresenceContext.Provider,
      { value: true },
      createElement(CapabilityPage<{ heard: number }>, { config }),
    ),
    "/plugins",
  );
  if (Object.keys(search).length) await view.go("/plugins", search);
  for (let i = 0; i < 6 && withBridge && !body().includes("Mail Watch"); i += 1) {
    await new Promise((next) => setTimeout(next, 20));
    await settle();
  }
  await settle(4);
  return view;
}

describe("a capability page of another kind", () => {
  it("draws the shared order with its own words, tiles, columns, selects and sections", async () => {
    const view = await open();
    expect(named("Plugins at a glance")?.textContent).toMatch(/On1.*Asks0.*Off2.*Heard7/);
    // A tile that opens nothing is no button.
    expect(named("Plugins at a glance")?.querySelectorAll("button")).toHaveLength(6);
    expect(named("Needs attention")?.textContent).toContain("Mine: its files changed");
    expect(
      [...document.querySelectorAll('[role="tab"][id^="plugins-tab-"]')].map((t) => t.id.slice(12)),
    ).toEqual(["list", "create", "activity", "events"]);
    const heads = [...document.querySelectorAll("#plugins-panel th")].map((th) => th.textContent);
    expect(heads).toEqual(["", "Plugin", "Reacts to", "State", "Used", "Do"]);
    expect(rowsShown()).toBe(3);
    expect(body()).toContain("on health");
    expect(body()).toContain("Needs Gmail");
    // No word of another kind on the page.
    expect(document.getElementById("plugins-panel")?.textContent).not.toMatch(
      /\btool(?:s|kit)?\b/i,
    );
    const need = [...document.querySelectorAll("#plugins-panel select")][0] as HTMLSelectElement;
    await act(async () => {
      need.value = "yes";
      need.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await settle(4);
    expect(rowsShown()).toBe(1);
    await click(button("Clear filters"));
    await settle(4);
    expect(rowsShown()).toBe(3);
    await click(document.getElementById("plugins-tab-events"));
    await settle(4);
    expect(document.getElementById("plugins-panel")?.textContent).toBe("all events");
    await view.unmount();
  });

  it("writes the open tab in the address, so Back returns to the tab before", async () => {
    const view = await open();
    const openTab = () =>
      document.querySelector('[role="tab"][id^="plugins-tab-"][aria-selected="true"]')?.id;
    expect(openTab()).toBe("plugins-tab-list");
    await click(document.getElementById("plugins-tab-events"));
    await settle(4);
    expect(view.search()["section"]).toBe("events");
    await click(document.getElementById("plugins-tab-activity"));
    await settle(4);
    await view.back();
    await settle(4);
    expect(openTab()).toBe("plugins-tab-events");
    await view.back();
    await settle(4);
    expect(openTab()).toBe("plugins-tab-list");
    // An item leaves the address once it is open: the same link works a second time. The tab stays.
    await view.go("/plugins", { section: "list", item: "plugins/core/focus-timer" });
    await settle(4);
    expect(named("Details of Focus Timer")).not.toBeNull();
    expect(view.search()["item"]).toBeUndefined();
    expect(view.search()["section"]).toBe("list");
    await view.unmount();
  });

  it("opens an item from the address, by an older id too, with its phrases, settings and run box", async () => {
    const view = await open({ item: "plugins/core/break-reminder" });
    const sheet = named("Details of Focus Timer");
    expect(sheet?.textContent).toContain("break yaad dilao");
    expect(sheet?.textContent).toContain("Turn off plugin");
    // A shipped plugin has no versions of its own.
    expect(document.getElementById("plugin-details-tab-versions")).toBeNull();
    await click(document.getElementById("plugin-details-tab-settings"));
    await settle(4);
    expect(document.getElementById("plugin-details-panel")?.textContent).toBe("Minutes: 25");
    await click(document.getElementById("plugin-details-tab-test"));
    await settle(4);
    await click(button("Test selected"));
    await settle(6);
    expect(calls["invokeToolPack"]).toHaveBeenCalledWith(
      "plugins/core/focus-timer",
      { minutes: "" },
      { allowDisabled: true, trigger: "page" },
    );
    expect(body()).toContain("rest now");
    await view.unmount();
  });

  it("turns on what was ticked, and asks first for one that changes things", async () => {
    const view = await open();
    await click(named("Select Mail Watch"));
    await click(button("Turn on selected"));
    await settle(4);
    expect(calls["setCapabilitiesEnabled"]).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain(
      "Turn on 1 plugin that changes things?",
    );
    await click(button("Turn on", document.querySelector('[role="alertdialog"]')!));
    await settle(6);
    expect(calls["setCapabilitiesEnabled"]).toHaveBeenCalledWith([
      { id: "plugins/core/mail-watch", enabled: true },
    ]);
    await view.unmount();
  });

  it("shows only its own runs, counts today, and adds through its own readers", async () => {
    const view = await open();
    expect(calls["toolRuns"]).toHaveBeenCalledWith("plugins", 100);
    await click(document.getElementById("plugins-tab-activity"));
    await settle(4);
    expect(rowsShown()).toBe(1);
    expect(document.getElementById("plugins-tab-activity")?.textContent).toBe("Activity1");
    await click(document.getElementById("plugins-tab-create"));
    await settle(4);
    expect(body()).toContain("Add a plugin");
    await click(button("Zip"));
    await settle(4);
    expect(calls["installPluginZip"]).toHaveBeenCalledTimes(1);
    await click(button("Save a sample"));
    await settle(4);
    expect(calls["saveToolTemplate"]).toHaveBeenCalledWith("plugins", "js");
    await click(button("Tell me when a download is done"));
    expect((named("What the new plugin should do") as HTMLInputElement | null)?.value).toBe(
      "Tell me when a download is done",
    );
    await view.unmount();
  });

  it("pins in its own field, and says where it works when there is no desktop app", async () => {
    const view = await open();
    await click(named("Pin Mail Watch"));
    await settle(4);
    expect(preferences.getSnapshot().fields["pluginsPinned"]).toBe("plugins/core/mail-watch");
    expect(document.querySelector("#plugins-panel tbody tr")?.textContent).toContain("Mail Watch");
    await view.unmount();
    delete (window as unknown as { friday?: unknown }).friday;
    const preview = await open({}, false);
    expect(body()).toContain("Plugins run in the desktop app");
    expect(body()).toContain("Open FRIDAY on your PC.");
    await preview.unmount();
  });
});

describe("one row for every kind", () => {
  it("reads an item without actions as itself: searched by phrase and older name, health only when it is known", () => {
    const row = capabilityView(ITEMS[0]!);
    expect(row.single).toBe(true);
    expect(row.aliases).toEqual(["plugins/core/break-reminder"]);
    for (const words of ["break", "आराम", "break-reminder", "yaad dilao"])
      expect(matchesQuery(row, words), words).toBe(true);
    expect(listedHealth(ITEMS[0]!)?.ok).toBe(true);
    expect(listedHealth(ITEMS[1]!)?.missing.map((m) => m.name)).toEqual(["Gmail"]);
    expect(listedHealth(item({ needs: undefined }))).toBeUndefined();
    // Ticked and turned on is the owner's own choice of that item; a tool action that ships off still is not.
    expect(planBulk("on-selected", [capabilityView(ITEMS[1]!)]).changes).toHaveLength(1);
  });

  it("keeps pins per kind and approvals apart", () => {
    const field = togglePinned("tools/a/b,plugins/x/y", "plugins", "plugins/x/z");
    expect(pinnedOf(field, "plugins")).toEqual(["plugins/x/y", "plugins/x/z"]);
    expect(togglePinned(field, "plugins", "plugins/x/y")).toBe("plugins/x/z");
    const waits = (...evidence: string[]) =>
      ({
        id: evidence[0],
        stage: "waiting-approval",
        kind: "install",
        evidence,
      }) as unknown as GovItem;
    const pending = [
      waits("capability:plugins/installed/x"),
      waits("forge:plugin-forge-1", "plugin:x"),
      waits("forge:tool-forge-1", "tool:x"),
      waits("capability:skills/custom/x"),
    ];
    expect(waitingFor("plugins", pending)).toHaveLength(2);
    expect(waitingFor("tools", pending)).toHaveLength(1);
    expect(waitingFor("skills", pending)).toHaveLength(1);
  });
});

describe("editing what an item is made of", () => {
  const content = (over: Partial<ToolPackContent>): ToolPackContent =>
    ({
      ok: true,
      id: "workflows/saved/morning",
      name: "Morning",
      version: "1.0.0",
      origin: "workspace",
      editable: true,
      manifest: {
        name: "Morning",
        steps: [{ id: "a" }],
        enabled: true,
        verification: { ok: true },
      },
      code: "",
      language: "js",
      files: [],
      source: null,
      verification: null,
      ...over,
    }) as unknown as ToolPackContent;

  it("shows a workflow as its manifest without FRIDAY's own marks, and writes it back switched off", () => {
    const flow = content({});
    const [first] = editableFiles(flow, "workflows");
    expect(first?.key).toBe(MANIFEST);
    expect(first?.text).toContain('"steps"');
    expect(first?.text).not.toMatch(/enabled|verification/);
    const made = editedPack("workflows/saved/morning", "workflows", flow, {
      [MANIFEST]: '{"name":"Morning","steps":[],"enabled":true,"verified":true}',
    });
    expect(made).toEqual({
      ok: true,
      pack: {
        name: "Morning",
        steps: [],
        tree: "workflows",
        id: "workflows/saved/morning",
        enabled: false,
      },
    });
    const bad = editedPack("workflows/saved/morning", "workflows", flow, { [MANIFEST]: "{" });
    expect(bad.ok).toBe(false);
  });

  it("puts the instructions of a skill first, carries every text file, and names what it cannot carry", () => {
    const skill = content({
      id: "skills/custom/gst",
      manifest: { name: "gst" },
      files: [
        { path: "SKILL.md", size: 5, text: "# GST" },
        { path: "logo.png", size: 9 },
        { path: "ref/rates.md", size: 4, text: "18%" },
      ],
    });
    expect(editableFiles(skill, "skills").map((f) => f.key)).toEqual([
      "SKILL.md",
      MANIFEST,
      "ref/rates.md",
    ]);
    expect(heavyFiles({ ...skill, manifest: { entry: "index.cjs" } })).toEqual(["logo.png"]);
    const made = editedPack("skills/custom/gst", "skills", skill, { "SKILL.md": "# GST 2" });
    expect(made.ok && made.pack["files"]).toEqual([
      { path: "SKILL.md", content: "# GST 2" },
      { path: "ref/rates.md", content: "18%" },
    ]);
  });
});
