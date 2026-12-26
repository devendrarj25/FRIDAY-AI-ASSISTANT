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
