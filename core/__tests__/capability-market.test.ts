// @vitest-environment jsdom
/**
 * The marketplace dialog says what is true: what ships with FRIDAY is turned on and not installed, one that waits is not
 * called enabled, one of a taken name that the owner kept is no failure, and a removal can be undone from its notice.
 */
import { act, createElement } from "react";
import { toast } from "sonner";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { CapabilityMarket } from "../../src/components/friday/CapabilityMarket";
import { reportRemoval } from "../../src/components/friday/capability-verification";
import {
  capabilityId,
  describeVerification,
  missingStarterPacks,
  packsForTree,
} from "../../src/lib/friday/marketplace";
import { click, mount, settle } from "./helpers/dom-mount";

const words = (node: Element | null | undefined) => (node?.textContent ?? "").replace(/\s+/g, " ");
const button = (text: string, root: ParentNode = document.body) =>
  [...root.querySelectorAll("button")].find((b) => words(b).trim() === text) ?? null;
const rowOf = (name: string) =>
  [...document.querySelectorAll("[role=dialog] li")].find((li) => words(li).startsWith(name))!;

let calls: Record<string, ReturnType<typeof vi.fn>>;
let listed: unknown[] = [];

function bridge(over: Record<string, unknown> = {}) {
  calls = {
    installCapability: vi.fn(async (pack: { tree: string; segment: string; slug: string }) => ({
      ok: true,
      id: `${pack.tree}/${pack.segment}/${pack.slug}`,
      verification: { ok: true, waiting: true, enabled: false, reason: "It waits for your yes." },
    })),
    uninstallCapability: vi.fn(async (id: string) => ({
      ok: true,
      dataKept: true,
      undo: { id, stamp: "s1" },
    })),
    undoUninstallCapability: vi.fn(async () => ({ ok: true })),
    setCapabilitiesEnabled: vi.fn(async (changes: { id: string }[]) => ({
      ok: true,
      applied: changes.map((change) => change.id),
      refused: [],
    })),
  };
  (window as unknown as { friday?: unknown }).friday = {
    isDesktop: true,
    listCapabilities: async () => ({ items: listed, counts: {}, scannedAt: 1 }),
    ...calls,
    ...over,
  };
}

beforeAll(() => {
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});
afterEach(() => {
  document.body.innerHTML = "";
  delete (window as unknown as { friday?: unknown }).friday;
  listed = [];
  vi.restoreAllMocks();
});

async function open(installedIds: string[] = []) {
  const onChanged = vi.fn();
  const view = await mount(
    createElement(CapabilityMarket, { tree: "plugins", installedIds, onChanged }),
  );
  await click(button("Marketplace"));
  await act(async () => {
    await new Promise((next) => setTimeout(next, 30));
  });
  await settle(6);
  return { ...view, onChanged };
}

const builtin = packsForTree("plugins").find((pack) => pack.builtin?.startsWith("tools/"));
const own = packsForTree("plugins").find((pack) => !pack.builtin)!;

describe("the marketplace dialog", () => {
  it.skipIf(!builtin)(
    "turns on what ships with FRIDAY, and says when it is on already",
    async () => {
      const kit = builtin!.builtin!.split("#")[0]!;
      const action = (enabled: boolean) => ({
        name: builtin!.builtin!.split("#")[1] ?? "run",
        summary: "",
        risk: "safe",
        effectiveRisk: "safe",
        default: "on",
        enabled,
      });
      const item = (enabled: boolean) => ({
        id: kit,
        tree: "tools",
        segment: "x",
        origin: "app",
        name: "Kit",
        version: "1",
        permissions: [],
        inputs: [],
        risk: "safe",
        enabled: true,
        actions: [action(enabled)],
      });
      listed = [item(false)];
      bridge();
      const view = await open();
      listed = [item(true)];
      await click(button("Built in · Turn on", rowOf(builtin!.name)));
      await act(async () => {
        await new Promise((next) => setTimeout(next, 30));
      });
      await settle(6);
      expect(calls["installCapability"]).not.toHaveBeenCalled();
      expect(calls["setCapabilitiesEnabled"]).toHaveBeenCalledTimes(1);
      const now = button("Built in · On", rowOf(builtin!.name)) as HTMLButtonElement;
      expect(now?.disabled).toBe(true);
      await view.unmount();
    },
  );

  it("asks before a pack that wants something, and never calls one that waits enabled", async () => {
    bridge();
    const message = vi.spyOn(toast, "message");
    const success = vi.spyOn(toast, "success");
    const view = await open();
    await click(button("Install", rowOf(own.name)));
    await settle(4);
    const ask = document.querySelector('[role="alertdialog"]');
    if (own.risk !== "safe" || own.permissions.length) {
      expect(calls["installCapability"]).not.toHaveBeenCalled();
      await click(button("Install", ask!));
    }
    await settle(8);
    expect(calls["installCapability"]).toHaveBeenCalledTimes(1);
    expect(String(message.mock.calls.at(-1)?.[0])).toContain("It waits for your yes.");
    expect(success).not.toHaveBeenCalled();
    await view.unmount();
  });

  it("takes 'kept as it was' for an answer, not for a failure", async () => {
    bridge({
      installCapability: async () => ({ ok: false, exists: true, error: "Kept as it is." }),
    });
    const message = vi.spyOn(toast, "message");
    const error = vi.spyOn(toast, "error");
    const view = await open();
    await click(button("Install", rowOf(own.name)));
    await settle(4);
    const ask = document.querySelector('[role="alertdialog"]');
    if (ask) await click(button("Install", ask));
    await settle(8);
    expect(message).toHaveBeenCalledWith("Kept as it is.");
    expect(error).not.toHaveBeenCalled();
    await view.unmount();
  });

  it("removes with a choice about the data, and Undo brings it back", async () => {
    bridge();
    const success = vi.spyOn(toast, "success");
    const id = capabilityId(own);
    const view = await open([id]);
    await click(button("Remove", rowOf(own.name)));
    await settle(4);
    expect(calls["uninstallCapability"]).not.toHaveBeenCalled();
    await click(button("Remove, keep its data", document.querySelector('[role="alertdialog"]')!));
    await settle(8);
    expect(calls["uninstallCapability"]).toHaveBeenCalledWith(id, { data: "keep" });
    const notice = success.mock.calls.at(-1)![1] as {
      description: string;
      action: { label: string; onClick: () => Promise<void> };
    };
    expect(notice.description).toBe("What it saved is kept on this PC.");
    expect(notice.action.label).toBe("Undo");
    await act(async () => notice.action.onClick());
    expect(calls["undoUninstallCapability"]).toHaveBeenCalledWith({ id, stamp: "s1" });
    expect(view.onChanged).toHaveBeenCalledTimes(2);
    await view.unmount();
  });
});

describe("the words around an install", () => {
  it("say on only when it is on", () => {
    expect(describeVerification({ ok: true, enabled: true })).toMatch(/enabled/);
    expect(describeVerification({ ok: true })).toMatch(/enabled/);
    expect(describeVerification({ ok: true, enabled: false })).toMatch(/It is off/);
    expect(describeVerification({ ok: true, waiting: true })).toMatch(/waits for you/);
    expect(describeVerification({ ok: true, waiting: true, reason: "Read it first." })).toBe(
      "Read it first.",
    );
  });

  it("offer no Undo when main kept nothing to bring back", () => {
    const success = vi.spyOn(toast, "success");
    reportRemoval({ ok: true }, "Mine", () => undefined);
    expect(success.mock.calls.at(-1)![1]).toMatchObject({ action: undefined });
  });

  it("never count a built-in entry as a default that is still to install", () => {
    for (const tree of ["tools", "plugins", "modules"] as const)
      expect(missingStarterPacks(tree, []).filter((pack) => pack.builtin)).toEqual([]);
  });
});
