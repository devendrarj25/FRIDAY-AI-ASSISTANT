// @vitest-environment jsdom
/**
 * The Tools page with a fake desktop bridge: toolkits with actions, the bulk switches, the confirmation that guards
 * write and exec actions, Test and Create that never act on nothing, Remove only on installed rows, and the failed
 * sandbox check that keeps its reason. The pure planning rules (tool-model.ts) and the custom-tool builder are
 * pinned on their own below. Nothing here touches a real window or disk.
 */
import { createElement } from "react";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ShellPresenceContext } from "../../src/components/friday/shell-presence";
import { click, mountInRouter, settle } from "./helpers/dom-mount";
import {
  actionChange,
  buildCustomPack,
  builtinPlan,
  emptyDraft,
  planBulk,
  planRestore,
  policyChoices,
  toolkitView,
  type ToolkitView,
} from "../../src/components/friday/tools/tool-model";
import {
  actionChips,
  askPrompt,
  buildSettingsExport,
  healthPill,
  installManagerLink,
  installPkgOf,
  matchesRunFilter,
  needsSetup,
  normalizeHealth,
  normalizeJobs,
  normalizeUsage,
  parseSettingsFile,
  planSettingsImport,
  relativeTime,
  sortToolkits,
  usageFromRuns,
  type ToolRun,
} from "../../src/components/friday/tools/tool-model";
import type { CapabilityItem } from "../../src/lib/friday/capability-trees";
import { preferences, pinnedToolsOf, togglePinnedTool } from "../../src/lib/friday/preferences";
import { installer } from "../../src/lib/friday/installer-engine";
import { toast } from "sonner";

const base = {
  tree: "tools" as const,
  version: "2.0.0",
  description: "",
  path: "C:\\FRIDAY\\tools",
  manifestFile: "tool.json",
  entry: "index.cjs",
  permissions: [],
  inputs: [],
  uiPage: "",
  uiIcon: "",
  role: "",
  skills: [],
  workflows: [],
  hooks: [],
  steps: [],
  schedule: "",
  configured: true,
  updatedAt: 0,
};

const action = (
  name: string,
  risk: "safe" | "write" | "exec",
  def: "on" | "ask" | "off",
  enabled: boolean,
  extra: Record<string, unknown> = {},
) => ({
  name,
  summary: `${name} things`,
  risk,
  effectiveRisk: risk,
  default: def,
  sensitive: false,
  enabled,
  keywords: [],
  kernelTool: null,
  mirrors: [],
  params: {
    type: "object",
    properties: { text: { type: "string" } },
    required: ["text"],
    additionalProperties: false,
  },
  example: { text: `try ${name}` },
  approvalPrompt: risk === "safe" ? "" : `FRIDAY wants to ${name}. Allow this?`,
  ...extra,
});

const ITEMS = [
  {
    ...base,
    id: "tools/text/text-toolkit",
    segment: "text",
    category: "text",
    origin: "app",
    name: "Text Toolkit",
    summary: "Encode, decode, count and reshape text.",
    risk: "safe",
    enabled: true,
    approvalPrompt: "FRIDAY wants to use the Text Toolkit. Allow this?",
    actions: [action("encode", "safe", "on", true), action("decode", "safe", "on", true)],
    aliases: { "tools/text/base64-encode": { action: "encode", preset: { codec: "base64" } } },
  },
  {
    ...base,
    id: "tools/filesystem/files",
    segment: "filesystem",
    category: "filesystem",
    origin: "app",
    name: "Files",
    summary: "List, read, search and change files.",
    risk: "exec",
    enabled: false,
    approvalPrompt: "FRIDAY wants to change your files. Allow this?",
    actions: [
      action("list", "safe", "on", false),
      action("write", "write", "ask", false),
      action("shell", "exec", "off", false),
    ],
    aliases: {},
  },
  {
    ...base,
    id: "tools/custom/shout",
    segment: "custom",
    category: "custom",
    origin: "workspace",
    name: "Shout",
    summary: "Upper-cases text.",
    risk: "safe",
    enabled: false,
    approvalPrompt: "",
    actions: [action("shout", "safe", "off", false)],
    aliases: {},
    verification: { ok: false, error: "entry file index.cjs is missing", at: 1 },
  },
] as unknown as CapabilityItem[];

type Change = { id: string; enabled: boolean; explicit?: boolean };
let setMany: ReturnType<typeof vi.fn>;
let invoke: ReturnType<typeof vi.fn>;

function fakeBridge(extra: Record<string, unknown> = {}, items: CapabilityItem[] = ITEMS) {
  setMany = vi.fn(async (changes: Change[]) => ({
    ok: true,
    applied: changes.map((c) => c.id),
    refused: [],
  }));
  invoke = vi.fn(async () => ({ ok: true, value: "TRY ENCODE", ms: 3 }));
  const known: Record<string, unknown> = {
    isDesktop: true,
    listCapabilities: async () => ({
      items,
      counts: {},
      scannedAt: 1,
      appRoot: "C:\\FRIDAY",
      workspaceRoot: "C:\\FRIDAY",
    }),
    setCapabilitiesEnabled: setMany,
    invokeToolPack: invoke,
    toolRuns: async () => [],
    toolPolicy: async () => ({ policy: {} }),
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

beforeAll(() => {
  // Radix measures elements; jsdom has no ResizeObserver or scrollTo.
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  window.scrollTo = () => undefined;
  window.requestAnimationFrame ??= (cb: FrameRequestCallback) =>
    setTimeout(() => cb(0), 0) as unknown as number;
});

afterEach(() => {
  document.body.innerHTML = "";
  delete (window as unknown as { friday?: unknown }).friday;
});

async function mountTools(extra: Record<string, unknown> = {}, items: CapabilityItem[] = ITEMS) {
  fakeBridge(extra, items);
  const mod = (await import("../../src/routes/tools.tsx")) as {
    Route: { options: { component: React.ComponentType & { preload?: () => Promise<void> } } };
  };
  const Page = mod.Route.options.component;
  await Page.preload?.();
  const view = await mountInRouter(
    createElement(ShellPresenceContext.Provider, { value: true }, createElement(Page)),
    "/tools",
  );
  for (let i = 0; i < 6 && !document.body.textContent?.includes("Text Toolkit"); i += 1) {
    await new Promise((next) => setTimeout(next, 20));
    await settle();
  }
  return view;
}

const buttons = (text: string, root: ParentNode = document.body) =>
  Array.from(root.querySelectorAll("button")).filter(
    (b) => (b.textContent ?? "").replace(/\s+/g, " ").trim() === text,
  );
const button = (text: string, root?: ParentNode) => buttons(text, root)[0] ?? null;
const rowOf = (name: string) =>
  Array.from(document.querySelectorAll("tr")).find((tr) => tr.textContent?.includes(name)) ?? null;

describe("Tools page with a desktop bridge", () => {
  it("lists toolkits with their actions, states and the failed check", async () => {
    const view = await mountTools();
    const text = document.body.textContent ?? "";
    expect(text).toContain("Text Toolkit");
    expect(text).toContain("Files");
    expect(text).toContain("Shout");
    expect(rowOf("Text Toolkit")?.textContent).toContain("On");
    expect(rowOf("Files")?.textContent).toContain("Off");
    expect(rowOf("Shout")?.textContent).toContain("Failed check");
    expect(text).toContain("Needs attention (1)");
    await view.unmount();
  });

  it("keeps Test selected off until a tool is open, then tests that tool's action", async () => {
    const view = await mountTools();
    expect(button("Test selected")?.disabled).toBe(true);
    await click(button("Test", rowOf("Text Toolkit") ?? undefined));
    await settle();
    const box = document.getElementById("tool-test-input") as HTMLTextAreaElement;
    expect(JSON.parse(box.value)).toEqual({ text: "try encode" });
    expect(button("Test selected")?.disabled).toBe(false);
    await click(button("Test selected"));
    await settle();
    expect(invoke).toHaveBeenCalledWith(
      "tools/text/text-toolkit",
      { text: "try encode", action: "encode" },
      { allowDisabled: true },
    );
    await view.unmount();
  });

  it("keeps Create tool off while the goal is empty", async () => {
    const view = await mountTools();
    expect(button("Create tool")?.disabled).toBe(true);
    await view.unmount();
  });

  it("asks before a bulk switch turns on a write action, and never turns on an off-by-default one", async () => {
    const view = await mountTools();
    await click(rowOf("Files")?.querySelector('[role="checkbox"]'));
    await click(button("Turn on selected"));
    await settle();
    expect(setMany).not.toHaveBeenCalled();
    const dialog = document.querySelector('[role="alertdialog"]');
    expect(dialog?.textContent).toContain("Files · write (write)");
    expect(dialog?.textContent).toContain("off by default");
    await click(button("Turn on", dialog ?? undefined));
    await settle();
    expect(setMany).toHaveBeenCalledTimes(1);
    expect(setMany.mock.calls[0]![0]).toEqual([
      { id: "tools/filesystem/files#list", enabled: true },
      { id: "tools/filesystem/files#write", enabled: true },
    ]);
    await view.unmount();
  });

  it("turns on all safe actions without a dialog and without touching write or exec", async () => {
    const view = await mountTools();
    await click(button("Turn on all safe"));
    await settle();
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(setMany.mock.calls[0]![0]).toEqual([
      { id: "tools/filesystem/files#list", enabled: true },
    ]);
    await view.unmount();
  });

  it("offers Remove only on an installed tool", async () => {
    const view = await mountTools();
    expect(button("Remove", rowOf("Shout") ?? undefined)).not.toBeNull();
    expect(button("Remove", rowOf("Text Toolkit") ?? undefined)).toBeNull();
    expect(button("Remove", rowOf("Files") ?? undefined)).toBeNull();
    await view.unmount();
  });

  it("keeps the sandbox reason in Details and asks before an off-by-default action turns on", async () => {
    const view = await mountTools();
    await click(button("Details", rowOf("Shout") ?? undefined));
    await settle();
    expect(document.body.textContent).toContain("entry file index.cjs is missing");
    const details = document.querySelector('[aria-label="Details of Shout"]');
    await click(button("Turn on", details ?? undefined));
    await settle();
    expect(setMany).not.toHaveBeenCalled();
    const dialog = document.querySelector('[role="alertdialog"]');
    expect(dialog?.textContent).toContain("ships off");
    await click(button("Turn on", dialog ?? undefined));
    await settle();
    expect(setMany.mock.calls[0]![0]).toEqual([
      { id: "tools/custom/shout#shout", enabled: true, explicit: true },
    ]);
    await view.unmount();
  });
});

describe("tool-model planning rules", () => {
  const views = (ITEMS as CapabilityItem[]).map(toolkitView);
  const byId = (id: string) => views.find((t) => t.id === id) as ToolkitView;

  it("reads actions, aliases and the failed check", () => {
    expect(byId("tools/text/text-toolkit").aliases).toEqual(["tools/text/base64-encode"]);
    expect(byId("tools/text/text-toolkit").state).toBe("on");
    expect(byId("tools/custom/shout").state).toBe("failed");
    expect(byId("tools/filesystem/files").actions.map((a) => a.key)).toEqual([
      "tools/filesystem/files#list",
      "tools/filesystem/files#write",
      "tools/filesystem/files#shell",
    ]);
  });

  it("bulk on confirms write, skips off-by-default, and on-safe leaves write alone", () => {
    const plan = planBulk("on-selected", [byId("tools/filesystem/files")]);
    expect(plan.changes.map((c) => c.id)).toEqual([
      "tools/filesystem/files#list",
      "tools/filesystem/files#write",
    ]);
    expect(plan.confirm.map((g) => g.action)).toEqual(["write"]);
    expect(plan.skipped.map((g) => g.action)).toEqual(["shell"]);
    expect(plan.changes.some((c) => c.explicit)).toBe(false);
    const safe = planBulk("on-safe", views);
    expect(safe.changes).toEqual([{ id: "tools/filesystem/files#list", enabled: true }]);
    expect(safe.confirm).toEqual([]);
  });

  it("bulk off turns off only what is on", () => {
    expect(planBulk("off-all", views).changes).toEqual([
      { id: "tools/text/text-toolkit#encode", enabled: false },
      { id: "tools/text/text-toolkit#decode", enabled: false },
    ]);
  });

  it("restore puts every shipped action at its default, never turns an off-by-default one on, and leaves installed packs alone", () => {
    const restore = planRestore(views);
    // One reset per shipped toolkit (its own switch and every action switch removed), never a turn-on.
    const shippedIds = views.filter((t) => t.origin === "app").map((t) => t.id);
    expect(restore).toEqual(shippedIds.map((id) => ({ id, enabled: null, reset: true })));
    expect(restore.some((c) => c.enabled === true || "explicit" in c)).toBe(false);
    // An installed pack's switches come from its sandbox check; restore never touches them.
    expect(restore.some((c) => c.id.startsWith("tools/custom/"))).toBe(false);
  });

  it("restore, applied by the real enable store over the real catalogue, puts every shipped action back at its default", () => {
    const req = createRequire(import.meta.url);
    const capabilities = req("../../electron/capabilities.cjs") as {
      setEnabledMany: (
        roots: unknown,
        changes: Array<Record<string, unknown>>,
      ) => { ok: boolean; applied: unknown[]; refused: unknown[] };
      list: (roots: unknown) => {
        items: Array<{
          id: string;
          tree: string;
          origin?: string;
          actions?: Array<{ name: string; enabled: boolean; default: string; sensitive: boolean }>;
        }>;
      };
    };
    const workspaceRoot = mkdtempSync(join(tmpdir(), "friday-restore-"));
    try {
      const roots = { appRoot: process.cwd(), workspaceRoot };
      const shipped = () =>
        capabilities
          .list(roots)
          .items.filter((i) => i.tree === "tools" && i.id.startsWith("tools/"));
      const offDefault = shipped()
        .flatMap((i) => (i.actions || []).map((a) => ({ key: `${i.id}#${a.name}`, a })))
        .find((x) => x.a.default === "off" && !x.a.sensitive)!;
      const onDefault = shipped()
        .flatMap((i) => (i.actions || []).map((a) => ({ key: `${i.id}#${a.name}`, a })))
        .find((x) => x.a.default === "on")!;
      // The owner changed things: an off-by-default action on, an on action off, a whole toolkit off.
      const changed = capabilities.setEnabledMany(roots, [
        { id: offDefault.key, enabled: true, explicit: true },
        { id: onDefault.key, enabled: false },
        { id: "tools/text/text-toolkit", enabled: false },
      ]);
      expect(changed.refused).toEqual([]);
      const views = shipped().map((i) => ({ id: i.id, origin: "app" }) as unknown as ToolkitView);
      const done = capabilities.setEnabledMany(roots, planRestore(views) as never);
      expect(done.refused).toEqual([]);
      for (const item of shipped())
        for (const a of item.actions || [])
          expect(a.enabled, `${item.id}#${a.name}`).toBe(a.default !== "off");
      // Nothing is left pinned in the record for a shipped toolkit.
      const record = JSON.parse(
        readFileSync(join(workspaceRoot, "config", "capabilities.json"), "utf8"),
      );
      expect(Object.keys(record).filter((k) => k.startsWith("tools/"))).toEqual([]);
    } finally {
      rmSync(workspaceRoot, { recursive: true, force: true });
    }
  });

  it("a marketplace built-in turns on per action by the bulk rule and confirms by the gated tier", () => {
    const kit = builtinPlan("tools/filesystem/files", views)!;
    // Never the toolkit-wide key: that would bring back write actions the owner turned off, unconfirmed.
    expect(kit.changes).toEqual([
      { id: "tools/filesystem/files#list", enabled: true },
      { id: "tools/filesystem/files#write", enabled: true },
    ]);
    expect(kit.confirm.map((g) => [g.action, g.risk])).toEqual([["write", "write"]]);
    expect(kit.skipped.map((g) => g.action)).toEqual(["shell"]);
    const off = builtinPlan("tools/filesystem/files#shell", views)!;
    expect(off.changes).toEqual([]);
    expect(off.skipped.map((g) => g.action)).toEqual(["shell"]);
    expect(builtinPlan("tools/text/text-toolkit#encode", views)!.changes).toEqual([]);
    expect(builtinPlan("tools/nope/missing", views)).toBeNull();
    expect(builtinPlan("tools/filesystem/files#nope", views)).toBeNull();
    expect(builtinPlan("tools/filesystem/files", undefined)).toBeNull();
  });

  it("only the per-action switch is explicit, and a stored allow is never offered for write or exec", () => {
    const files = byId("tools/filesystem/files");
    expect(actionChange(files.actions[2]!, true)).toEqual({
      id: "tools/filesystem/files#shell",
      enabled: true,
      explicit: true,
    });
    expect(actionChange(files.actions[1]!, true)).toEqual({
      id: "tools/filesystem/files#write",
      enabled: true,
    });
    expect(policyChoices("safe")).toContain("allow");
    expect(policyChoices("write")).not.toContain("allow");
    expect(policyChoices("exec")).not.toContain("allow");
  });

  it("an unknown tier reads as exec and is never default-on", () => {
    const odd = toolkitView({
      ...(ITEMS[0] as CapabilityItem),
      id: "tools/x/odd",
      actions: [{ name: "zap", risk: "mystery", default: "on" }],
    } as unknown as CapabilityItem);
    expect(odd.actions[0]!.risk).toBe("exec");
  });
});

describe("custom tool builder", () => {
  it("builds a strict v2 pack with every action off", () => {
    const draft = { ...emptyDraft(), name: "Shout Text" };
    const built = buildCustomPack(draft);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.id).toBe("tools/custom/shout-text");
    const pack = built.pack as {
      enabled: boolean;
      schema: number;
      actions: Record<string, { default: string; params: { additionalProperties: boolean } }>;
      kernelTool?: unknown;
    };
    expect(pack.schema).toBe(2);
    expect(pack.enabled).toBe(false);
    expect(pack.actions["shout"]?.default).toBe("off");
    expect(pack.actions["shout"]?.params.additionalProperties).toBe(false);
    expect(pack.kernelTool).toBeUndefined();
  });

  it("refuses a loose schema, an unknown keyword, a bad example and code with no run()", () => {
    const named = { ...emptyDraft(), name: "T" };
    const withParams = (params: string) => ({
      ...named,
      actions: [{ ...named.actions[0]!, params }],
    });
    expect(buildCustomPack(withParams('{"type":"string"}')).ok).toBe(false);
    expect(
      buildCustomPack(
        withParams('{"type":"object","properties":{"a":{"type":"string","pattern":".*"}}}'),
      ).ok,
    ).toBe(false);
    expect(
      buildCustomPack(withParams('{"type":"object","properties":{},"required":["missing"]}')).ok,
    ).toBe(false);
    expect(
      buildCustomPack({ ...named, actions: [{ ...named.actions[0]!, example: '{"nope":1}' }] }).ok,
    ).toBe(false);
    expect(buildCustomPack({ ...named, code: "console.log(1)" }).ok).toBe(false);
    expect(buildCustomPack({ ...named, name: "  " }).ok).toBe(false);
  });
});

/* ------------------------------------------------- round 2: health, usage, runs, jobs, pins, settings, tiers */

const HEALTH = {
  ok: true,
  health: {
    "tools/text/text-toolkit": { ok: true, missing: [], python: [], platformOk: true },
    "tools/filesystem/files": {
      ok: false,
      missing: [{ bin: "rg", catalogId: "ripgrep", name: "ripgrep" }],
      python: [],
      platformOk: true,
    },
  },
};

const RUNS: ToolRun[] = [
  {
    at: Date.now() - 60_000,
    id: "tools/text/text-toolkit",
    action: "encode",
    decision: "allow",
    ok: true,
    ms: 4,
  },
  {
    at: Date.now() - 120_000,
    id: "tools/filesystem/files",
    action: "write",
    decision: "asked",
    ok: false,
    ms: 9,
    error: "you said no",
  },
  {
    at: Date.now() - 180_000,
    id: "tools/filesystem/files",
    action: "shell",
    decision: "deny",
    ok: false,
    ms: 1,
    error: "turned off",
  },
];

const textOf = (selector: string) => document.querySelector(selector)?.textContent ?? "";
const panelOf = (title: string) =>
  Array.from(document.querySelectorAll("section")).find(
    (s) => s.querySelector("h2")?.textContent === title,
  ) ?? null;

describe("Tools page, round 2 controls", () => {
  afterEach(() => {
    preferences.setField("toolsPinned", "");
    vi.restoreAllMocks();
  });

  it("shows health per row, a Needs setup tile and tab, and an Install that asks before it queues with consent", async () => {
    const enqueue = vi.spyOn(installer, "enqueue").mockReturnValue({ phase: "Queued" } as never);
    const view = await mountTools({ toolHealth: async () => HEALTH });
    await settle(6);
    expect(rowOf("Text Toolkit")?.textContent).toContain("Ready");
    expect(rowOf("Files")?.textContent).toContain("Needs ripgrep");
    expect(document.body.textContent).toContain("Needs setup (1)");
    await click(button("Install", rowOf("Files") ?? undefined));
    await settle();
    expect(enqueue).not.toHaveBeenCalled();
    const dialog = document.querySelector('[role="alertdialog"]');
    expect(dialog?.textContent).toContain("Install ripgrep?");
    await click(button("Install", dialog ?? undefined));
    await settle();
    expect(enqueue).toHaveBeenCalledWith("ripgrep", "install", { consent: true });
    // Details carries the same Install and the Install Manager deep link.
    await click(button("Details", rowOf("Files") ?? undefined));
    await settle();
    const details = document.querySelector('[aria-label="Details of Files"]');
    expect(button("Install ripgrep", details ?? undefined)).not.toBeNull();
    expect(button("Open Install Manager", details ?? undefined)).not.toBeNull();
    await view.unmount();
  });

  it("says Unknown package when the Install Manager has no such row", async () => {
    vi.spyOn(installer, "enqueue").mockReturnValue(null);
    const error = vi.spyOn(toast, "error");
    const view = await mountTools({ toolHealth: async () => HEALTH });
    await settle(6);
    await click(button("Install", rowOf("Files") ?? undefined));
    await settle();
    await click(button("Install", document.querySelector('[role="alertdialog"]') ?? undefined));
    await settle();
    expect(String(error.mock.calls[0]?.[0])).toContain("Unknown package: ripgrep");
    await view.unmount();
  });

  it("shows Reading kernel tiers… instead of EXEC and keeps Turn on all safe waiting until the kernel reports", async () => {
    const pendingItems = ITEMS.map((item) =>
      item.id === "tools/filesystem/files"
        ? ({
            ...item,
            kernelTiersKnown: false,
            actions: [
              action("list", "safe", "on", false),
              action("grep", "exec", "on", false, { kernelTool: "grep_files", risk: "safe" }),
            ],
          } as unknown as CapabilityItem)
        : item,
    );
    const view = await mountTools({}, pendingItems);
    await settle(4);
    const row = rowOf("Files");
    expect(row?.textContent).toContain("Reading kernel tiers…");
    expect(row?.textContent).not.toMatch(/\d exec/i);
    const safe = button("Turn on all safe");
    expect(safe?.disabled).toBe(true);
    expect(safe?.parentElement?.getAttribute("title")).toContain("Reading kernel tiers");
    await view.unmount();
    // Once the kernel answers, the tier shows and the button works again.
    const known = pendingItems.map(
      (item) => ({ ...item, kernelTiersKnown: true }) as unknown as CapabilityItem,
    );
    const again = await mountTools({}, known);
    await settle(4);
    expect(rowOf("Files")?.textContent).not.toContain("Reading kernel tiers…");
    expect(button("Turn on all safe")?.disabled).toBe(false);
    await again.unmount();
  });

  it("pins a toolkit to the top, keeps the pin in preferences, and counts it under Pinned", async () => {
    const view = await mountTools();
    const pin = document.querySelector('[aria-label="Pin Shout"]');
    expect(pin).not.toBeNull();
    await click(pin);
    await settle(4);
    expect(pinnedToolsOf(preferences.getSnapshot().fields["toolsPinned"])).toEqual([
      "tools/custom/shout",
    ]);
    expect(document.body.textContent).toContain("Pinned (1)");
    const first = document.querySelectorAll("tbody tr")[0];
    expect(first?.textContent).toContain("Shout");
    expect(document.querySelector('[aria-label="Unpin Shout"]')).not.toBeNull();
    await view.unmount();
  });

  it("lists recent runs with filters, runs one again into the Test box, and clears history only after a yes", async () => {
    const clear = vi.fn(async () => ({ ok: true }));
    const view = await mountTools({
      toolRuns: async () => ({ ok: true, runs: RUNS }),
      clearToolRuns: clear,
    });
    await settle(6);
    const panel = panelOf("Recent runs");
    expect(panel?.textContent).toContain("inputs are not kept");
    expect(panel?.textContent).toContain("Failed (2)");
    expect(panel?.textContent).toContain("Asked (1)");
    expect(panel?.textContent).toContain("Denied (1)");
    // Usage: the Used column and Runs today come from the same log.
    expect(rowOf("Files")?.textContent).toContain("2");
    expect(textOf("body")).toContain("Runs today");
    await click(button("Run again", panel?.querySelector("tbody tr") ?? undefined));
    await settle(4);
    const box = document.getElementById("tool-test-input") as HTMLTextAreaElement;
    expect(JSON.parse(box.value)).toEqual({ text: "try encode" });
    await click(button("Clear history", panel ?? undefined));
    await settle();
    expect(clear).not.toHaveBeenCalled();
    await click(
      button("Clear history", document.querySelector('[role="alertdialog"]') ?? undefined),
    );
    await settle(4);
    expect(clear).toHaveBeenCalledTimes(1);
    await view.unmount();
  });

  it("reads the run log again when main journals a run from chat or voice, once per burst", async () => {
    let journaled: (() => void) | null = null;
    let runs: unknown[] = [];
    const toolRuns = vi.fn(async () => ({ ok: true, runs }));
    const view = await mountTools({
      toolRuns,
      onToolRunsChanged: (cb: () => void) => {
        journaled = cb;
        return () => {
          journaled = null;
        };
      },
    });
    await settle(6);
    expect(panelOf("Recent runs")?.textContent).toContain("No runs yet");
    expect(journaled).not.toBeNull();
    toolRuns.mockClear();
    runs = RUNS;
    // A plan's three steps land together: one read follows them, not three.
    journaled!();
    journaled!();
    journaled!();
    await new Promise((next) => setTimeout(next, 500));
    await settle(6);
    expect(toolRuns).toHaveBeenCalledTimes(1);
    expect(panelOf("Recent runs")?.textContent).toContain("Failed (2)");
    await view.unmount();
    expect(journaled).toBeNull();
  });

  it("shows Running now only while a toolkit job runs, and stops it", async () => {
    const stop = vi.fn(async () => ({ ok: true }));
    const view = await mountTools({
      toolJobs: async () => ({
        jobs: [
          {
            id: "j1",
            toolkitId: "tools/text/text-toolkit",
            kind: "timer",
            label: "Tea timer",
            startedAt: Date.now(),
          },
        ],
      }),
      stopToolJob: stop,
    });
    await settle(6);
    const panel = panelOf("Running now");
    expect(panel?.textContent).toContain("Tea timer");
    expect(panel?.textContent).toContain("Text Toolkit");
    await click(button("Stop", panel ?? undefined));
    await settle(4);
    expect(stop).toHaveBeenCalledWith("j1");
    expect(panelOf("Running now")).toBeNull();
    await view.unmount();
    const idle = await mountTools({ toolJobs: async () => [] });
    await settle(4);
    expect(panelOf("Running now")).toBeNull();
    await idle.unmount();
  });

  it("tries a safe action's example right away, and never offers Try for a write action", async () => {
    const view = await mountTools();
    await click(button("Details", rowOf("Files") ?? undefined));
    await settle();
    const details = document.querySelector('[aria-label="Details of Files"]');
    const rows = Array.from(details?.querySelectorAll("tbody tr") ?? []);
    const writeRow = rows.find((r) => r.textContent?.includes("write things"));
    expect(button("Try", writeRow ?? undefined)?.disabled).toBe(true);
    const listRow = rows.find((r) => r.textContent?.includes("list things"));
    await click(button("Try", listRow ?? undefined));
    await settle(4);
    expect(invoke).toHaveBeenCalledWith(
      "tools/filesystem/files",
      { text: "try list", action: "list" },
      { allowDisabled: true },
    );
    await view.unmount();
  });

  it("Ask FRIDAY opens the chat; / focuses the search, Esc clears it, t jumps to the Test box", async () => {
    const view = await mountTools();
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "/", bubbles: true }));
    const search = document.querySelector('[aria-label="Search tools"]') as HTMLInputElement;
    expect(document.activeElement).toBe(search);
    expect(search.getAttribute("aria-keyshortcuts")).toBe("/ Escape");
    search.blur();
    await click(button("Details", rowOf("Text Toolkit") ?? undefined));
    await settle();
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "t", bubbles: true }));
    expect(document.activeElement?.id).toBe("tool-test-input");
    const details = document.querySelector('[aria-label="Details of Text Toolkit"]');
    await click(button("Ask FRIDAY", details ?? undefined));
    await settle(6);
    expect(view.path()).toBe("/");
    await view.unmount();
  });

  it("exports settings without defaults or secrets, and imports only after a yes, skipping what needs its own switch", async () => {
    const exportFn = vi.fn(async () => ({ ok: true, path: "C:\\x.json" }));
    const file = {
      kind: "friday-tool-settings",
      version: 1,
      exportedAt: "2026-12-20T00:00:00.000Z",
      enabled: {
        "tools/filesystem/files#list": true,
        "tools/filesystem/files#write": true,
        "tools/filesystem/files#shell": true,
        "tools/nope/gone#x": true,
      },
      policy: { "tools/filesystem/files#write": "allow", "tools/text/text-toolkit#encode": "deny" },
      pinned: ["tools/text/text-toolkit"],
    };
    const setPolicy = vi.fn(async () => ({ policy: { "tools/text/text-toolkit#encode": "deny" } }));
    const view = await mountTools({
      exportToolSettings: exportFn,
      importToolSettings: async () => ({ ok: true, text: JSON.stringify(file) }),
      setToolPolicy: setPolicy,
    });
    await click(button("Export settings"));
    await settle(4);
    expect(exportFn).toHaveBeenCalledTimes(1);
    const sent = (
      exportFn.mock.calls[0] as unknown as [{ kind: string; enabled: Record<string, boolean> }]
    )[0];
    expect(sent.kind).toBe("friday-tool-settings");
    // Files#list ships on and is off here: only that differs from the defaults.
    expect(sent.enabled).toEqual({
      "tools/filesystem/files#list": false,
      "tools/filesystem/files#write": false,
    });
    await click(button("Import settings"));
    await settle(4);
    expect(setMany).not.toHaveBeenCalled();
    const dialog = document.querySelector('[role="alertdialog"]');
    expect(dialog?.textContent).toContain("Files · write (write)");
    expect(dialog?.textContent).toContain("off by default");
    expect(dialog?.textContent).toContain("a stored Allow never covers a write action");
    await click(button("Import", dialog ?? undefined));
    await settle(6);
    expect(setMany.mock.calls[0]![0]).toEqual([
      { id: "tools/filesystem/files#list", enabled: true },
      { id: "tools/filesystem/files#write", enabled: true },
    ]);
    expect(setPolicy).toHaveBeenCalledWith("tools/text/text-toolkit#encode", "deny");
    expect(setPolicy).not.toHaveBeenCalledWith("tools/filesystem/files#write", "allow");
    expect(pinnedToolsOf(preferences.getSnapshot().fields["toolsPinned"])).toEqual([
      "tools/text/text-toolkit",
    ]);
    await view.unmount();
  });
});

describe("tool-model round 2 rules", () => {
  const toolkits = ITEMS.map(toolkitView);
  const files = toolkits.find((t) => t.id === "tools/filesystem/files")!;

  it("reads health and names the pill honestly", () => {
    const health = normalizeHealth(HEALTH);
    expect(health["tools/filesystem/files"]!.missing[0]).toEqual({
      bin: "rg",
      catalogId: "ripgrep",
      name: "ripgrep",
    });
    expect(healthPill(health["tools/filesystem/files"], true)?.label).toBe("Needs ripgrep");
    expect(healthPill(health["tools/text/text-toolkit"], true)?.label).toBe("Ready");
    expect(
      healthPill({ ok: false, missing: [], python: [], platformOk: false, network: false }, true)
        ?.label,
    ).toBe("Windows only");
    expect(
      healthPill({ ok: true, missing: [], python: [], platformOk: true, network: true }, false)
        ?.label,
    ).toBe("Offline");
    expect(healthPill(undefined, true)).toBeNull();
    expect(needsSetup(health["tools/filesystem/files"])).toBe(true);
    expect(needsSetup(undefined)).toBe(false);
    expect(installManagerLink("ripgrep")).toEqual({
      to: "/install-manager",
      search: { section: "catalog", item: "ripgrep" },
    });
  });

  it("counts usage from the log, sorts pinned first, and filters runs by decision", () => {
    const now = Date.now();
    const usage = usageFromRuns(RUNS, now);
    expect(usage.toolkits["tools/filesystem/files"]).toMatchObject({ runs: 2, ok: 0 });
    expect(usage.today).toBeGreaterThanOrEqual(0);
    expect(
      normalizeUsage({ toolkits: { a: { runs: 4, okPct: 50, lastAt: 1, avgMs: 2 } }, today: 3 }),
    ).toEqual({
      toolkits: { a: { runs: 4, ok: 2, lastAt: 1, avgMs: 2, actions: {} } },
      today: 3,
    });
    const sorted = sortToolkits(toolkits, "used", usage, new Set(["tools/custom/shout"]));
    expect(sorted.map((t) => t.name)).toEqual(["Shout", "Files", "Text Toolkit"]);
    expect(sortToolkits(toolkits, "name", null, new Set()).map((t) => t.name)).toEqual([
      "Files",
      "Shout",
      "Text Toolkit",
    ]);
    expect(RUNS.filter((r) => matchesRunFilter(r, "failed"))).toHaveLength(2);
    expect(RUNS.filter((r) => matchesRunFilter(r, "asked"))).toHaveLength(1);
    expect(RUNS.filter((r) => matchesRunFilter(r, "denied"))).toHaveLength(1);
    expect(relativeTime(null, now)).toBe("never");
    expect(relativeTime(now - 5 * 60_000, now)).toBe("5 min ago");
  });

  it("reads the v2 flags as chips and the first phrase for Ask FRIDAY", () => {
    const item = {
      ...ITEMS[0]!,
      id: "tools/media/x",
      name: "X",
      requires: { bins: [{ bin: "ffmpeg", catalogId: "FFmpeg" }], platform: ["win32"] },
      actions: [
        action("cut", "safe", "on", true, {
          network: true,
          private: true,
          phrases: ["cut this video"],
        }),
      ],
    } as unknown as CapabilityItem;
    const view = toolkitView(item);
    const a = view.actions[0]!;
    expect(view.requires).toEqual(["ffmpeg (FFmpeg)", "Windows"]);
    expect(actionChips(a, undefined)).toEqual([
      "network",
      "private",
      "Windows only",
      "needs ffmpeg",
    ]);
    expect(
      actionChips(a, { ok: true, missing: [], python: [], platformOk: true, network: true }),
    ).toEqual(["network", "private", "Windows only"]);
    expect(askPrompt(view, a)).toBe("cut this video");
    expect(askPrompt(files)).toBe("What can Files do, and how do I use list?");
  });

  it("names either-one programs (requires.anyBins) only while none of them is here", () => {
    const either = {
      anyBins: [
        { bin: "pandoc", catalogId: "Pandoc" },
        { bin: "soffice", catalogId: "LibreOffice" },
      ],
    };
    const item = {
      ...ITEMS[0]!,
      id: "tools/documents/y",
      name: "Y",
      requires: either,
      actions: [action("document", "write", "ask", true)],
    } as unknown as CapabilityItem;
    const view = toolkitView(item);
    expect(view.requires).toEqual(["pandoc (Pandoc) or soffice (LibreOffice)"]);
    const a = view.actions[0]!;
    const missing = (bins: string[]) => ({
      ok: false,
      missing: bins.map((bin) => ({ bin, catalogId: bin, name: bin })),
      python: [],
      platformOk: true,
      network: false,
    });
    expect(actionChips(a, missing(["pandoc", "soffice"]))).toContain("needs pandoc or soffice");
    expect(actionChips(a, missing([]))).not.toContain("needs pandoc or soffice");
  });

  it("export keeps only switches that differ from the defaults, and import refuses what needs its own switch", () => {
    const out = buildSettingsExport(
      toolkits,
      { "tools/x#y": "allow", "skills/a": "deny" },
      ["tools/custom/shout"],
      0,
    );
    expect(out.policy).toEqual({ "tools/x#y": "allow" });
    expect(out.enabled).toEqual({
      "tools/filesystem/files#list": false,
      "tools/filesystem/files#write": false,
    });
    expect(parseSettingsFile("{").ok).toBe(false);
    expect(parseSettingsFile(JSON.stringify({ kind: "other" })).ok).toBe(false);
    const parsed = parseSettingsFile(
      JSON.stringify({
        kind: "friday-tool-settings",
        enabled: {
          "tools/filesystem/files#shell": true,
          "tools/filesystem/files#write": true,
          "skills/x": true,
        },
        policy: { "tools/filesystem/files#shell": "allow" },
        pinned: ["tools/text/text-toolkit", "skills/no"],
      }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.file.pinned).toEqual(["tools/text/text-toolkit"]);
    const plan = planSettingsImport(parsed.file, toolkits, {});
    expect(plan.changes).toEqual([{ id: "tools/filesystem/files#write", enabled: true }]);
    expect(plan.gated.map((g) => g.action)).toEqual(["write"]);
    expect(plan.skipped.map((s) => s.key)).toEqual([
      "tools/filesystem/files#shell",
      "tools/filesystem/files#shell",
    ]);
    expect(plan.policy).toEqual([]);
  });

  it("reads job rows and pins as plain data", () => {
    expect(
      normalizeJobs({ jobs: [{ id: "a", kind: "alarm", label: "Wake" }, { nope: 1 }] }),
    ).toEqual([{ id: "a", toolkitId: "", kind: "alarm", label: "Wake", startedAt: null }]);
    expect(pinnedToolsOf("tools/a, tools/a,skills/b,,tools/c")).toEqual(["tools/a", "tools/c"]);
    expect(togglePinnedTool("tools/a", "tools/a")).toBe("");
    expect(togglePinnedTool("tools/a", "tools/b")).toBe("tools/a,tools/b");
  });
});

describe("chat ?draft= (Ask FRIDAY)", () => {
  it("takes plain text, trimmed and capped, puts it in the box once and never sends it", async () => {
    const { chatDraftOf } = (await import("../../src/routes/index.tsx")) as {
      chatDraftOf: (value: unknown) => string | undefined;
    };
    expect(chatDraftOf("  What can Files do?  ")).toBe("What can Files do?");
    expect(chatDraftOf("")).toBeUndefined();
    expect(chatDraftOf(5)).toBeUndefined();
    expect(chatDraftOf("x".repeat(900))).toHaveLength(500);
    const route = readFileSync(join(process.cwd(), "src/routes/index.tsx"), "utf8");
    expect(route).toContain('draft: chatDraftOf(search["draft"])');
    expect(route.match(/<ChatDock \/>/g)).toHaveLength(1);
    const dock = readFileSync(join(process.cwd(), "src/components/friday/ChatDock.tsx"), "utf8");
    const effect = dock.slice(
      dock.indexOf("const router = useRouter({ warn: false })"),
      dock.indexOf("}, [router, navigate]);"),
    );
    // The route's validated search, once per mount; never sent, and dropped from the address after use.
    expect(effect).toContain('m.routeId === "/"');
    expect(effect).toContain('void navigate({ to: "/", search: {}, replace: true });');
    expect(effect).not.toMatch(/brain\.send|onSend\(|submit\(/);
  });
});

describe("chat ?draft= in a real router", () => {
  it("fills an empty chat box from the link, without sending it", async () => {
    const { ChatDock } = await import("../../src/components/friday/ChatDock");
    const view = await mountInRouter(createElement(ChatDock), "/?draft=What%20can%20Files%20do%3F");
    await settle(6);
    const box = document.querySelector("textarea") as HTMLTextAreaElement;
    expect(box.value).toBe("What can Files do?");
    expect(document.body.textContent).not.toContain("What can Files do?FRIDAY");
    await view.unmount();
  });
});

describe("Install names its Install Manager row, and health stays live", () => {
  afterEach(() => vi.restoreAllMocks());

  it("maps a catalogue id to the Install Manager package name for the queue and the deep link", () => {
    const toolkit = JSON.parse(
      readFileSync(join(process.cwd(), "config/agent-toolkit.json"), "utf8"),
    ) as {
      prefetch: { id: string; catalog?: string }[];
      onDemand: { id: string; catalog?: string }[];
    };
    for (const row of [...toolkit.prefetch, ...toolkit.onDemand])
      expect(installPkgOf(row.id)).toBe(row.catalog || row.id);
    expect(installPkgOf("delta")).toBe("git-delta (diff viewer)");
    expect(installManagerLink("delta").search.item).toBe("git-delta (diff viewer)");
    // An id the catalogue does not list is passed through, so the Install Manager answers "Unknown package".
    expect(installPkgOf("no-such-row")).toBe("no-such-row");
  });

  it("queues the renamed row, re-reads health when main says it changed, and Refresh checks again", async () => {
    const enqueue = vi.spyOn(installer, "enqueue").mockReturnValue({ phase: "Queued" } as never);
    const delta = {
      ok: true,
      health: {
        ...HEALTH.health,
        "tools/filesystem/files": {
          ok: false,
          missing: [{ bin: "delta", catalogId: "delta", name: "delta" }],
          python: [],
          platformOk: true,
        },
      },
    };
    let healthChanged: (() => void) | null = null;
    let answer: unknown = delta;
    const toolHealth = vi.fn(async () => answer);
    const view = await mountTools({
      toolHealth,
      onToolHealthChanged: (cb: () => void) => {
        healthChanged = cb;
        return () => {
          healthChanged = null;
        };
      },
    });
    await settle(6);
    await click(button("Install", rowOf("Files") ?? undefined));
    await settle();
    await click(button("Install", document.querySelector('[role="alertdialog"]') ?? undefined));
    await settle();
    expect(enqueue).toHaveBeenCalledWith("git-delta (diff viewer)", "install", { consent: true });
    // The install finished: main clears its cache and says so; the row reads Ready without a reload.
    answer = HEALTH;
    expect(healthChanged).not.toBeNull();
    healthChanged!();
    await settle(6);
    expect(rowOf("Files")?.textContent).toContain("Needs ripgrep");
    expect(rowOf("Text Toolkit")?.textContent).toContain("Ready");
    toolHealth.mockClear();
    await click(button("Refresh"));
    await settle(6);
    expect(toolHealth).toHaveBeenCalledWith(true);
    await view.unmount();
  });
});
