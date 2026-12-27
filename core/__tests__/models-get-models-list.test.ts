// @vitest-environment jsdom
/**
 * Local > Get models: the master catalogue draws three rows and "Show 40 more" adds the next page, a hosted row's
 * "needs a key" sentence is printed once above the list, and Bigger rigs stays out until the PC has been checked.
 */
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { click, mount, settle, type Mounted } from "./helpers/dom-mount";

const page = vi.hoisted(() => ({ probed: false }));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), message: vi.fn(), info: vi.fn() },
}));
vi.mock("../../src/components/friday/models/use-models-jump", () => ({
  useModelsJump: () => vi.fn(),
}));
vi.mock("../../src/components/friday/models/use-models-page", async () => {
  const { useModelRegistry } = await import("../../src/lib/friday/use-model-registry");
  const { models } = await import("../../src/lib/friday/models-engine");
  const { modelCatalog } = await import("../../src/lib/friday/model-catalog");
  return {
    useModelsPage: () => ({
      state: {
        ...models.getSnapshot(),
        system: { ...models.getSnapshot().system, probedAt: page.probed ? 1 : null },
        bridge: "simulated",
      },
      registry: useModelRegistry(),
      statuses: new Map<string, string>(),
      recommended: [],
      stretch: modelCatalog.filter((m) => m.kind === "local").slice(0, 5),
    }),
  };
});

import { models as engine } from "../../src/lib/friday/models-engine";
import { pcModelPlan } from "../../src/lib/friday/pc-model-plan";
import { CatalogPanel } from "../../src/components/friday/models/blocks/CatalogPanel";
import { CATALOG_FIRST, CATALOG_PAGE } from "../../src/components/friday/models/catalog-scope";

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
  page.probed = false;
});

const rowsIn = (root: ParentNode, label: string) =>
  root.querySelectorAll(`ul[aria-label="${label}"] > li[data-model-row]`).length;

describe("FRIDAY's plan for this PC", () => {
  it("shows who writes and who speaks, and gets the better one only when he presses it", async () => {
    const store = vi.spyOn(pcModelPlan, "getSnapshot").mockReturnValue({
      ok: true,
      chat: { planned: "qwen3:8b", inUse: "qwen3:4b", offer: { tag: "qwen3:8b", sizeGb: 5.2 } },
      voice: {
        planned: "someone/new:2b",
        inUse: null,
        device: null,
        tokPerS: null,
        firstWordMs: null,
        estimated: true,
        offer: { tag: "someone/new:2b", sizeGb: null },
      },
      hard: { planned: "someone/big:9b", inUse: "someone/big:9b", offer: null },
    });
    const install = vi.spyOn(engine, "install").mockImplementation(() => undefined);
    const found = vi.spyOn(engine, "installDiscovered").mockResolvedValue(undefined);
    try {
      view = await mount(createElement(CatalogPanel, { scope: "local" }));
      await settle(6);
      const role = (name: string) => view!.container.querySelector(`[data-plan-role="${name}"]`)!;
      expect(role("Chat").textContent).toContain("In use");
      expect(role("Voice").textContent).toContain("Not on this PC yet");
      // The model that takes code, reasoning and pictures has a row only where it is another one.
      expect(role("Hard tasks").textContent).toMatch(/someone\/big:9b.*In use/);
      expect(install).not.toHaveBeenCalled();
      await click(role("Chat").querySelector("button"));
      expect(install).toHaveBeenCalledWith("qwen3-8b");
      // A tag the catalogue does not list is pulled by its tag.
      await click(role("Voice").querySelector("button"));
      expect(found).toHaveBeenCalledWith(expect.objectContaining({ pullRef: "someone/new:2b" }));
    } finally {
      store.mockRestore();
      install.mockRestore();
      found.mockRestore();
    }
  });
});

describe("Get models list", () => {
  it("draws the first page of catalogue rows and a Show more that says how many it adds", async () => {
    view = await mount(createElement(CatalogPanel, { scope: "local" }));
    await settle(8);
    const root = view.container;
    expect(CATALOG_FIRST).toBe(12);
    expect(rowsIn(root, "Master catalog")).toBe(CATALOG_FIRST);
    const more = [...root.querySelectorAll("button")].find((b) =>
      /^Show \d+ more$/.test(b.textContent?.trim() ?? ""),
    )!;
    expect(more.textContent?.trim()).toBe(`Show ${CATALOG_PAGE} more`);
    await click(more);
    await settle(4);
    expect(rowsIn(root, "Master catalog")).toBe(CATALOG_FIRST + CATALOG_PAGE);
  });

  it("leaves Bigger rigs out until the PC has been checked, then shows three of them", async () => {
    view = await mount(createElement(CatalogPanel, { scope: "local" }));
    await settle(8);
    expect(view.container.querySelector('[aria-label="Bigger rigs"]')).toBeNull();
    await view.unmount();
    page.probed = true;
    view = await mount(createElement(CatalogPanel, { scope: "local" }));
    await settle(8);
    expect(rowsIn(view.container, "Bigger rigs")).toBe(3);
    expect(view.container.textContent).toContain("Bigger rigs (3 of 5)");
  });
});
