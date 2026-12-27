// @vitest-environment jsdom
/**
 * The whole Models page, mounted: five tabs with their sub-tabs, every block drawn in exactly one of them, the place in
 * the address so Back returns to the one before, links that open a block's sub-tab, and Ask FRIDAY last.
 */
import { act, createElement } from "react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ShellPresenceContext } from "../../src/components/friday/shell-presence";
import { ModelsPage } from "../../src/components/friday/models/ModelsPage";
import {
  blocksFor,
  MODEL_SECTIONS,
  MODEL_VIEWS,
  MODELS_SECTION_KEY,
} from "../../src/lib/friday/model-sections";
import { ownerQuestions } from "../../src/lib/friday/ask-owner";
import { models } from "../../src/lib/friday/models-engine";
import { activityPopover } from "../../src/lib/friday/models-strip";
import { click, mount, settle, type Mounted } from "./helpers/dom-mount";

let view: Mounted | null = null;

async function open(at: string) {
  const root = createRootRoute({
    component: () =>
      createElement(ShellPresenceContext.Provider, { value: true }, createElement(ModelsPage)),
  });
  const models = createRoute({ getParentRoute: () => root, path: "/models" });
  const router = createRouter({
    routeTree: root.addChildren([models]),
    history: createMemoryHistory({ initialEntries: [at] }),
  });
  view = await mount(createElement(RouterProvider, { router } as never));
  await act(async () => router.load());
  await settle(4);
  return router;
}
const page = () => view!.container;
const tab = (key: string) => page().querySelector<HTMLElement>(`#models-tab-${key}`)!;
const views = () => [
  ...page().querySelectorAll<HTMLElement>('[role="group"][aria-label$="what to show"] button'),
];
const openView = () => views().find((b) => b.getAttribute("aria-pressed") === "true")?.textContent;
const blocks = () =>
  [...page().querySelectorAll('[id^="models-block-"]')].map((el) => el.id.slice(13));
const search = (router: Awaited<ReturnType<typeof open>>) =>
  router.state.location.search as Record<string, unknown>;

beforeAll(() => {
  const holder = globalThis as { ResizeObserver?: unknown };
  holder.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});
beforeEach(() => {
  window.localStorage.clear();
});
afterEach(async () => {
  await view?.unmount();
  view = null;
  activityPopover.set(false);
});

describe("the Models page", () => {
  it("shows five tabs, and every sub-tab draws exactly the blocks registered for it", async () => {
    await open("/models?section=chat");
    expect(page().querySelectorAll('[id^="models-tab-"]')).toHaveLength(5);
    for (const section of MODEL_SECTIONS) {
      await click(tab(section.key));
      await settle(3);
      expect(views().map((b) => b.textContent)).toEqual(
        MODEL_VIEWS[section.key].map((entry) => entry.label),
      );
      for (const entry of MODEL_VIEWS[section.key]) {
        await click(views().find((b) => b.textContent === entry.label));
        await settle(3);
        const wanted = blocksFor(section.key, entry.key).map((block) => block.id);
        expect(blocks(), `${section.key}/${entry.key}`).toEqual(wanted);
        for (const id of wanted)
          expect(page().querySelector(`#models-block-${id}`)?.textContent, id).not.toBe("");
      }
    }
  }, 60_000);

  it("keeps the tab and sub-tab in the address, and Back returns to the one before", async () => {
    const router = await open("/models?section=cloud");
    expect(openView()).toBe("Keys");
    await click(views().find((b) => b.textContent === "Free now"));
    await settle(3);
    expect(search(router)).toMatchObject({ section: "cloud", view: "free" });
    await click(tab("limits"));
    await settle(3);
    expect(search(router)["section"]).toBe("limits");
    expect(search(router)["view"]).toBeUndefined();
    expect(openView()).toBe("Privacy");
    await act(async () => router.history.back());
    await settle(4);
    expect(tab("cloud").getAttribute("aria-selected")).toBe("true");
    expect(openView()).toBe("Free now");
  });

  it("a link to a block opens its sub-tab, and an old nine-tab link still lands", async () => {
    await open("/models?section=local&open=bench");
    expect(openView()).toBe("This PC & speed");
    await view!.unmount();
    await open("/models?section=local&tab=catalog");
    expect(openView()).toBe("Get models");
    expect(blocks()).toEqual(["get"]);
  });

  it("a tile opens the place that owns the thing, and ?open=activity opens the popover", async () => {
    const router = await open("/models?section=chat");
    await click(page().querySelector('[data-strip-tile="memory"]'));
    await settle(3);
    expect(search(router)).toMatchObject({ section: "local", open: "runtime" });
    expect(openView()).toBe("Installed");
    await view!.unmount();
    await open("/models?open=activity");
    await settle(4);
    expect(activityPopover.getSnapshot()).toBe(true);
  });

  it("without a section it opens the last tab used, and Local on a first run", async () => {
    await open("/models");
    expect(tab("local").getAttribute("aria-selected")).toBe("true");
    await click(tab("voice"));
    await view!.unmount();
    expect(window.localStorage.getItem(MODELS_SECTION_KEY)).toContain("voice");
    await open("/models");
    expect(tab("voice").getAttribute("aria-selected")).toBe("true");
  });

  it("ends with a closed Ask FRIDAY, and draws the import strip only where models are added", async () => {
    await open("/models?section=chat");
    const panels = [...page().querySelectorAll("section.hud-panel")];
    expect(panels.at(-1)?.textContent).toContain("Ask FRIDAY");
    expect(page().textContent).not.toContain("Import into Models");
    await view!.unmount();
    await open("/models?section=local&view=import");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(page().textContent).toContain("Import into Models");
  });

  it("the provider list finds by name, filters by state and shows more in steps", async () => {
    await open("/models?section=cloud&view=providers");
    const cards = () => page().querySelectorAll("#models-block-providers ul > li").length;
    expect(cards()).toBe(8);
    const more = [...page().querySelectorAll("button")].find((b) =>
      /^Show \d+ more/.test(b.textContent ?? ""),
    );
    await click(more);
    await settle(2);
    expect(cards()).toBe(16);
    await click(
      [...page().querySelectorAll('[aria-label="Which providers"] button')].find((b) =>
        b.textContent?.startsWith("Connected"),
      ),
    );
    await settle(2);
    expect(page().textContent).toContain("Nothing is connected yet.");
    await click(
      [...page().querySelectorAll("button")].find((b) => b.textContent === "Show all providers"),
    );
    await settle(2);
    expect(cards()).toBe(8);
  });
});

describe("adding your own model", () => {
  it("asks before it takes an imported model off the list, and keeps it on No", async () => {
    const before = models.state.imported;
    const remove = vi.spyOn(models, "removeImport").mockResolvedValue(true);
    const leave = ownerQuestions.attach();
    try {
      await open("/models?section=local&open=import");
      await act(async () => {
        models.state.imported = [
          {
            id: "m1",
            name: "My tune",
            format: "GGUF",
            sizeGb: 1,
            path: "C:\\m.gguf",
            state: "ready",
          },
        ] as never;
        (models as unknown as { emit: () => void }).emit();
      });
      const press = () => click(page().querySelector('[aria-label="Remove imported model"]'));
      await press();
      await settle(2);
      const question = ownerQuestions.get()!;
      expect(question.ask.title).toContain("My tune");
      expect(question.ask.lines?.join(" ")).toContain("The file stays");
      await act(async () => (question as { answer: (yes: boolean) => void }).answer(false));
      expect(remove).not.toHaveBeenCalled();
      await press();
      await settle(2);
      await act(async () =>
        (ownerQuestions.get() as { answer: (yes: boolean) => void }).answer(true),
      );
      await settle(2);
      expect(remove).toHaveBeenCalledWith("m1", { deleteCopy: false });
    } finally {
      models.state.imported = before;
      leave();
      remove.mockRestore();
    }
  });
});
