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
import type { CapabilityItem } from "../../src/lib/friday/capability-trees";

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

function fakeBridge() {
  setMany = vi.fn(async (changes: Change[]) => ({
    ok: true,
    applied: changes.map((c) => c.id),
    refused: [],
  }));
  invoke = vi.fn(async () => ({ ok: true, value: "TRY ENCODE", ms: 3 }));
  const known: Record<string, unknown> = {
    isDesktop: true,
    listCapabilities: async () => ({
      items: ITEMS,
      counts: {},
      scannedAt: 1,
      appRoot: "C:\\FRIDAY",
      workspaceRoot: "C:\\FRIDAY",
    }),
    setCapabilitiesEnabled: setMany,
    invokeToolPack: invoke,
    toolRuns: async () => [],
    toolPolicy: async () => ({ policy: {} }),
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

async function mountTools() {
  fakeBridge();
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
