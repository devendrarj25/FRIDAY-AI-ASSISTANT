// @vitest-environment jsdom
/**
 * Ctrl+K: finds pages, sections, settings, actions and installed items in three scripts, opens or runs them, and its
 * lists stay in step with the pages they point at.
 */
import { createElement } from "react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  paletteRows,
  paletteScore,
  withRecent,
  type PaletteEntry,
} from "../../src/lib/friday/palette-search";
import { SETTINGS_INDEX } from "../../src/lib/friday/settings-index";
import { SETTINGS_SECTIONS } from "../../src/lib/friday/settings-sections";
import { capabilityLink } from "../../src/lib/friday/page-addresses";
import { palette, registerPaletteActions } from "../../src/lib/friday/palette";
import { mountInRouter, settle } from "./helpers/dom-mount";

const root = process.cwd();
const read = (rel: string) => readFileSync(join(root, rel), "utf8");
const entry = (id: string, over: Partial<PaletteEntry> = {}): PaletteEntry => ({
  id,
  group: "Items",
  label: id,
  kind: "Tool",
  words: [],
  ...over,
});

beforeAll(() => {
  // cmdk measures its list and scrolls the chosen row into view; jsdom does neither.
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView ??= () => undefined;
});

afterEach(() => {
  act(() => palette.setOpen(false));
  localStorage.clear();
});

describe("palette search", () => {
  it("ranks the name first, then what it is, then its other names", () => {
    const list = [
      entry("a", { label: "Files", words: ["weather notes"] }),
      entry("b", { label: "Desk", hint: "Shows the weather" }),
      entry("c", { label: "My weather" }),
      entry("d", { label: "Weather" }),
    ];
    const [group] = paletteRows(list, "weather", []);
    expect(group?.rows.map((row) => row.id)).toEqual(["d", "c", "b", "a"]);
    expect(paletteScore(list[0]!, "nothing like it")).toBe(0);
  });

  it("finds by meaning in Hinglish and Hindi, and by an older name", () => {
    const volume = entry("v", { label: "Windows Settings", words: ["set the volume to 40"] });
    expect(paletteScore(volume, "awaz")).toBeGreaterThan(0);
    expect(paletteScore(volume, "आवाज़")).toBeGreaterThan(0);
    expect(paletteScore(entry("x", { words: ["tools/old/name"] }), "old/name")).toBeGreaterThan(0);
  });

  it("shows the last used first and names items only once something is typed", () => {
    const list = [
      entry("page:/a", { group: "Pages" }),
      entry("page:/b", { group: "Pages" }),
      entry("tools/x/y"),
    ];
    const groups = paletteRows(list, " ", ["tools/x/y", "gone", "page:/b"]);
    expect(groups.map((g) => [g.group, g.rows.map((r) => r.id)])).toEqual([
      ["Recent", ["tools/x/y", "page:/b"]],
      ["Pages", ["page:/a"]],
    ]);
    expect(withRecent(["a", "b", "c", "d", "e", "f"], "c")).toEqual(["c", "a", "b", "d", "e", "f"]);
  });
});

describe("what the palette points at", () => {
  it("names every section of Settings, and only settings that are there", () => {
    expect(SETTINGS_INDEX.map((entry) => entry.section)).toEqual(
      SETTINGS_SECTIONS.map((section) => section.key),
    );
    // Each name is on the page: core/__tests__/settings-page.test.ts opens every tab and compares.
    for (const { holds, section } of SETTINGS_INDEX)
      expect(holds.length, section).toBeGreaterThan(5);
  });

  it("opens an item on the page of its kind", () => {
    expect(capabilityLink("tools/system/files")).toEqual({
      to: "/tools",
      search: { tool: "tools/system/files" },
    });
    expect(capabilityLink("plugins/installed/x")).toEqual({
      to: "/plugins",
      search: { item: "plugins/installed/x" },
    });
  });

  it("is loaded on the first Ctrl+K, never with the shell", () => {
    const lazy = read("src/components/friday/CommandPaletteLazy.tsx");
    expect(lazy).toContain('import("@/components/friday/CommandPalette")');
    const shell = read("src/components/friday/AppShell.tsx");
    expect(shell).toContain("<CommandPaletteLazy onLife={askLife} />");
    expect(shell).not.toMatch(/from "@\/components\/(?:friday\/CommandPalette|ui\/command)"/);
  });
});

describe("the palette on screen", () => {
  it("finds a service by its name and opens it on its page", async () => {
    const desk = window as { friday?: unknown };
    const before = desk.friday;
    const service = (id: string, name: string) => ({ id, name, category: "Chat", description: "" });
    desk.friday = {
      isDesktop: true,
      listConnectors: async () => ({
        connectors: [service("telegram", "Telegram")],
        servers: [{ ...service("mcp:files", "My files"), connected: true }],
      }),
    };
    const { default: CommandPalette } = await import("../../src/components/friday/CommandPalette");
    const view = await mountInRouter(
      createElement(CommandPalette, { open: true, onLife: () => undefined }),
    );
    await settle(8);
    const box = document.querySelector<HTMLInputElement>('[aria-label="Find anything"]')!;
    const find = async (text: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box, text);
        box.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await settle(4);
      return document.querySelector('[cmdk-item][data-selected="true"]')!;
    };
    expect((await find("my files")).textContent).toContain("MCP server");
    const row = await find("telegram");
    expect(row.textContent).toContain("Service, not connected");
    await act(async () => {
      row.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await settle(4);
    expect(view.path()).toBe("/connectors");
    await view.unmount();
    desk.friday = before;
  });

  it("opens with Ctrl+K, chooses the best row, runs an action and remembers it", async () => {
    const run = vi.fn();
    const off = registerPaletteActions(() => [
      { id: "tea", label: "Make tea", words: ["chai"], run },
    ]);
    const broken = registerPaletteActions(() => {
      throw new Error("a page that is gone");
    });
    const { CommandPaletteLazy } = await import("../../src/components/friday/CommandPaletteLazy");
    await import("../../src/components/friday/CommandPalette");
    const onLife = vi.fn();
    const view = await mountInRouter(createElement(CommandPaletteLazy, { onLife }));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    const press = (init: KeyboardEventInit) =>
      act(async () => {
        const key = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
        (document.activeElement ?? document.body).dispatchEvent(key);
      });
    await press({ key: "k", ctrlKey: true });
    await settle(6);
    const box = document.querySelector<HTMLInputElement>('[aria-label="Find anything"]')!;
    expect(box).toBeTruthy();
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Models: Voice");
    const type = async (text: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box, text);
        box.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await settle(4);
    };
    await type("chai");
    const chosen = document.querySelector('[cmdk-item][data-selected="true"]');
    expect(chosen?.textContent).toContain("Make tea");
    await act(async () => {
      chosen!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await settle(4);
    expect(run).toHaveBeenCalledTimes(1);
    expect(palette.isOpen()).toBe(false);
    expect(localStorage.getItem("friday.palette.recent")).toBe('["action:tea"]');
    off();
    broken();
    await view.unmount();
  });
});
