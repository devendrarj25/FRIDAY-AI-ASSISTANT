// @vitest-environment jsdom
/**
 * The chat dock's model menu tells the truth while discovery runs and when it fails: a loading line while the
 * registry loads, the error text plus a Retry that refreshes the registry once, nothing new when models are
 * present, and the "No models detected yet" line unchanged. The menu primitives render inline here so the content
 * is in the DOM without a pointer; the registry is the real store with its refresh spied.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement, type ReactNode } from "react";

vi.mock("@/components/ui/dropdown-menu", () => {
  const Pass = ({ children }: { children?: ReactNode }) => createElement("div", null, children);
  return {
    DropdownMenu: Pass,
    DropdownMenuTrigger: Pass,
    DropdownMenuContent: Pass,
    DropdownMenuSub: Pass,
    DropdownMenuSubTrigger: Pass,
    DropdownMenuSubContent: Pass,
    DropdownMenuLabel: Pass,
    DropdownMenuSeparator: () => createElement("hr"),
    DropdownMenuItem: Pass,
    DropdownMenuCheckboxItem: Pass,
  };
});

import { ChatDock } from "../../src/components/friday/ChatDock";
import { modelRegistry, type RegistryModel } from "../../src/lib/friday/model-registry";
import { click, mount, settle, type Mounted } from "./helpers/dom-mount";

const EMPTY_TEXT = "No models detected yet — get one in Models or add an API key.";
type Emitter = { emit(patch: Record<string, unknown>): void };
const patch = (p: Record<string, unknown>) => (modelRegistry as unknown as Emitter).emit(p);

let mounted: Mounted | null = null;
let refresh: ReturnType<typeof vi.spyOn>;
// The menus are a chunk of their own: read once, so no case waits for the disk.
beforeAll(async () => void (await import("../../src/components/friday/ChatMenus")));
beforeEach(() => {
  refresh = vi.spyOn(modelRegistry, "refresh").mockResolvedValue(undefined);
  patch({ loading: false, error: null, models: [], selected: [], hint: "" });
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  refresh.mockRestore();
  patch({ loading: false, error: null, models: [] });
});

const open = async () => {
  mounted = await mount(createElement(ChatDock));
  await settle();
  return mounted.container;
};
const retryButtons = (root: HTMLElement) =>
  [...root.querySelectorAll("button")].filter((b) => (b.textContent ?? "").trim() === "Retry");

describe("chat model menu states", () => {
  it("shows a loading line while the registry loads and not the empty text", async () => {
    patch({ loading: true });
    const root = await open();
    expect(root.querySelector('[role="status"][aria-busy="true"]')?.textContent).toContain(
      "Loading…",
    );
    expect(root.textContent).not.toContain(EMPTY_TEXT);
  });

  it("shows the error text and a Retry that refreshes the registry once", async () => {
    patch({ error: "model discovery failed" });
    const root = await open();
    expect(root.textContent).toContain("model discovery failed");
    const retry = retryButtons(root);
    // One in each place the menu opens from (the model chip and the toolbar), both drawn open here.
    expect(root.querySelectorAll("[data-model-chip]")).toHaveLength(1);
    expect(retry).toHaveLength(2);
    await click(retry[0]);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledWith(true);
  });

  it("shows nothing new when models are present, and keeps the empty text when there are none", async () => {
    const root = await open();
    expect(root.textContent).toContain(EMPTY_TEXT);
    expect(retryButtons(root)).toHaveLength(0);
    expect(root.querySelector('[role="status"][aria-busy="true"]')).toBeNull();
    await mounted?.unmount();
    mounted = null;
    patch({
      models: [
        {
          id: "local:test",
          label: "Test model",
          type: "local",
          visibility: "show",
          eligible: true,
          available: true,
        } as unknown as RegistryModel,
      ],
      error: "model discovery failed",
    });
    const withModels = await open();
    expect(retryButtons(withModels)).toHaveLength(0);
    expect(withModels.textContent).not.toContain(EMPTY_TEXT);
  });

  it("source: the hunk uses the shared loading state and Button and keeps the old text", () => {
    const src = readFileSync(
      path.resolve(import.meta.dirname, "../../src/components/friday/ChatMenus.tsx"),
      "utf8",
    ).replace(/\r\n/g, "\n");
    expect(src).toContain("No models detected yet — get one in Models or add an API key.");
    expect(src).toContain("modelRegistry.refresh(true)");
    expect(src).toContain("<LoadingState");
  });
});
