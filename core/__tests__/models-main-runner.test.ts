// @vitest-environment jsdom
/**
 * llama.cpp as the main runner on the Models page: its tile in every state (reading, offline, not installed, stopped,
 * starting, too old, running with models, failed read with Retry), the live state after `runners:changed`, and what an
 * installed model says about the runner that serves it. The desktop bridge is a stub; no engine runs.
 */
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { byLabel, click, mount, mountInRouter, settle, type Mounted } from "./helpers/dom-mount";

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), message: vi.fn(), info: vi.fn() },
}));

import { LocalRunners } from "../../src/components/friday/models/LocalRunners";
import { resetEngineListForTest } from "../../src/components/friday/models/local/engine-list-status";
import { InstalledModels } from "../../src/components/friday/models/local/InstalledModels";
import { toRowMenu } from "../../src/components/friday/models/local/local-menu";
import { MainRunner } from "../../src/components/friday/models/local/MainRunner";
import { resetRunnerStatusForTest } from "../../src/components/friday/models/local/runner-flow-status";
import { ModelsPageProvider } from "../../src/components/friday/models/use-models-page";
import type { RunnersState } from "../../src/lib/friday/desktop";
import { installer } from "../../src/lib/friday/installer-engine";
import { modelCatalog, ownModelId, registryTag } from "../../src/lib/friday/model-catalog";
import { planRunnerItems } from "../../src/lib/friday/models-local";
import { models as engine } from "../../src/lib/friday/models-engine";
import { preferences } from "../../src/lib/friday/preferences";
import {
  pickRunner,
  refreshRunners,
  resetRunnersForTest,
  retryMainRunner,
  runnersSnapshot,
  subscribeRunners,
} from "../../src/lib/friday/use-runners";

const state = (
  patch: Partial<RunnersState["llamacpp"]> = {},
  rest: Partial<RunnersState> = {},
): RunnersState => ({
  main: "llamacpp",
  enabled: true,
  llamacpp: {
    installed: true,
    tag: "b13636",
    backend: "vulkan",
    running: true,
    models: [],
    ...patch,
  },
  chain: [
    { id: "llamacpp", installed: true, running: true },
    { id: "ollama", installed: true, running: false },
  ],
  last: null,
  ...rest,
});
const brain = {
  tag: "gemma4:e4b-it-qat",
  state: "loaded",
  runner: "llamacpp",
  placement: "gpu",
  sizeGb: 4.24,
};
const launcher = (id: string, name: string) => ({
  id,
  name,
  running: false,
  canStart: true,
  servable: 0,
  models: 0,
  state: "runner-stopped",
  line: `${name} is stopped.`,
  startModels: [
    { path: "/a.gguf", name: "a.gguf" },
    { path: "/b.gguf", name: "b.gguf" },
  ],
  needsModel: true,
});

const holder = window as unknown as { friday?: unknown };
let view: Mounted | null = null;
let push: (next: RunnersState) => void = () => undefined;
const bridge = (now: () => Promise<unknown>, more: Record<string, unknown> = {}) => {
  holder.friday = {
    runnersState: vi.fn(now),
    onRunnersChanged: (cb: (next: RunnersState) => void) => {
      push = cb;
      return () => undefined;
    },
    localModelStatus: vi.fn(async () => ({
      at: 1,
      runners: [launcher("llamacpp", "llama.cpp"), launcher("ollama", "Ollama")],
      models: [],
    })),
    ...more,
  };
  resetRunnersForTest();
  resetRunnerStatusForTest();
};
const tile = () => {
  const root = view!.container;
  return byLabel(root, "Open llama.cpp")!.closest<HTMLElement>(".hud-tile")!;
};
const page = async () => {
  view = await mount(createElement(LocalRunners));
  await settle(8);
};

beforeEach(() => {
  resetEngineListForTest();
  resetRunnerStatusForTest();
  resetRunnersForTest();
});
afterEach(async () => {
  await view?.unmount();
  view = null;
  delete holder.friday;
  vi.restoreAllMocks();
  preferences.setToggle("llamaRunnerEnabled", true);
  resetRunnersForTest();
  resetRunnerStatusForTest();
  resetEngineListForTest();
});

describe("the tile of the main runner", () => {
  it("stands first, says Main and what each runner is for, and asks for no model before a start", async () => {
    const startModelEngine = vi.fn(async (id: string) => ({ ok: true, id }));
    const onnx = { id: "onnx", name: "ONNX runner", running: true, canStart: false, canStop: true };
    const modelEngines = vi.fn(async () => [{ ...onnx, hint: null }]);
    bridge(async () => state({ running: false }), { startModelEngine, modelEngines });
    await page();
    // The ONNX runner's tile follows its real state too.
    expect(byLabel(view!.container, "Stop ONNX runner")).not.toBeNull();
    const names = [...view!.container.querySelectorAll('button[aria-label^="Open "]')].map((b) =>
      b.getAttribute("aria-label"),
    );
    expect(names.slice(0, 2)).toEqual(["Open llama.cpp", "Open Ollama"]);
    // The runners stand together in their order, the ONNX one once and not again under More engines.
    const uses = [...view!.container.querySelectorAll("[data-runner-use]")].map(
      (p) => p.closest(".hud-tile")!.querySelector("p")!.textContent,
    );
    expect(uses).toEqual(["llama.cpp", "Ollama", "ONNX runner", "Hugging Face runner"]);
    expect(view!.container.querySelectorAll('[data-more-engine="ONNX runner"]')).toHaveLength(1);
    // Its head holds the name, Main and the state: one more badge would push the name out of a narrow tile.
    expect(tile().firstElementChild!.textContent).toBe("llama.cppMainstopped");
    expect(tile().querySelector("[data-runner-use]")?.textContent).toContain("The main runner.");
    expect(view!.container.textContent).toContain(
      "It takes over when llama.cpp cannot run a model.",
    );
    // The other runner still lets him choose; this one picks by itself.
    expect(byLabel(view!.container, "Model to run in Ollama")).not.toBeNull();
    expect(byLabel(view!.container, "Model to run in llama.cpp")).toBeNull();
    expect(tile().querySelector('[data-main-state="Ready"]')?.textContent).toContain(
      "b13636 · Vulkan build",
    );
    await click(byLabel(view!.container, "Start llama.cpp"));
    expect(startModelEngine).not.toHaveBeenCalled();
    await click(byLabel(view!.container, "Start llama.cpp"));
    await settle(4);
    expect(startModelEngine).toHaveBeenCalledWith("llamacpp");
  });

  it("lists the models in memory with their size and place, and follows the desktop live", async () => {
    bridge(async () => state({ models: [brain] }));
    await page();
    const list = () => byLabel(view!.container, "Models in the main runner")?.textContent ?? "";
    expect(list()).toContain("4.2 GB");
    expect(list()).toContain("GPU");
    expect(byLabel(view!.container, "Stop llama.cpp")).not.toBeNull();
    await act(async () => push(state({ models: [{ ...brain, placement: "hybrid" }] })));
    expect(list()).toContain("GPU + CPU");
    await act(async () => push(state({ running: false })));
    expect(byLabel(view!.container, "Models in the main runner")).toBeNull();
    expect(byLabel(view!.container, "Start llama.cpp")).not.toBeNull();
  });

  it("offers Install when it is missing and Update when the build is too old", async () => {
    vi.spyOn(installer, "actionsOf").mockReturnValue({ actions: ["repair"], note: null });
    bridge(async () => state({ installed: false, running: false }));
    await page();
    expect(byLabel(view!.container, "Install llama.cpp")).not.toBeNull();
    expect(byLabel(view!.container, "Update llama.cpp")).toBeNull();
    expect(tile().textContent).toContain("Until it is installed, Ollama serves your models.");
    await act(async () => push(state({ running: false, needsUpdate: true })));
    expect(byLabel(view!.container, "Install llama.cpp")).toBeNull();
    expect(byLabel(view!.container, "Update llama.cpp")).not.toBeNull();
    expect(tile().textContent).toContain("Needs an update");
  });

  it("says that it is read in the desktop app when there is none", async () => {
    view = await mount(createElement(MainRunner));
    await settle(3);
    expect(view.container.textContent).toContain("read in the desktop app");
  });

  it("shows a failed read with Retry, and the state once it answers", async () => {
    const read = vi
      .fn<() => Promise<unknown>>()
      .mockRejectedValueOnce(new Error("bridge down"))
      .mockResolvedValue(state());
    bridge(read);
    view = await mount(createElement(MainRunner));
    await settle(4);
    expect(view.container.querySelector('[role="alert"]')?.textContent).toContain("bridge down");
    await click(
      [...view.container.querySelectorAll("button")].find((b) => b.textContent === "Retry"),
    );
    await settle(4);
    expect(view.container.querySelector('[role="alert"]')).toBeNull();
    expect(view.container.querySelector('[data-main-state="Running"]')).not.toBeNull();
  });

  it("holds the one switch that puts it first, on by default", async () => {
    bridge(async () => state());
    view = await mount(createElement(MainRunner));
    await settle(3);
    const toggle = () => byLabel(view!.container, "Use llama.cpp first")!;
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    await click(toggle());
    expect(preferences.getSnapshot().toggles["llamaRunnerEnabled"]).toBe(false);
    expect(toggle().getAttribute("aria-checked")).toBe("false");
  });
});

describe("the shared state", () => {
  it("is read once however many ask, and not again while the desktop reports it", async () => {
    const read = vi.fn(async () => state());
    bridge(read);
    const stops = [subscribeRunners(() => undefined), subscribeRunners(() => undefined)];
    await vi.waitFor(() => expect(runnersSnapshot().phase).toBe("ready"));
    stops.push(subscribeRunners(() => undefined));
    expect(read).toHaveBeenCalledTimes(1);
    stops.forEach((stop) => stop());
  });

  it("keeps the last good state when a later read fails, and refuses an answer that is no state", async () => {
    const read = vi.fn<() => Promise<unknown>>().mockResolvedValueOnce(state({ models: [brain] }));
    bridge(read);
    await refreshRunners();
    read.mockResolvedValue({ ok: false });
    await refreshRunners();
    expect(runnersSnapshot()).toMatchObject({ phase: "error" });
    expect(runnersSnapshot().state?.llamacpp.models).toHaveLength(1);
  });

  it("says why a choice or a retry did not work, and that a build without it needs the app", async () => {
    bridge(async () => state());
    expect(await pickRunner("a", "ollama")).toContain("desktop app");
    bridge(async () => state(), {
      chooseRunner: vi.fn(async () => ({ ok: false, error: "Ollama does not hold it" })),
      retryRunner: vi.fn(async () => {
        throw new Error("no answer");
      }),
    });
    expect(await pickRunner("a", "ollama")).toBe("Ollama does not hold it");
    expect(await retryMainRunner("a")).toBe("no answer");
  });
});

describe("the row of a model", () => {
  const spec = modelCatalog.find((one) => registryTag(one) === "llama3.1:8b")!;
  const served = {
    ...brain,
    tag: "llama3.1:8b",
    state: "failed",
    runner: "ollama",
    placement: null,
    reason: "its tokenizer is unknown",
    choices: ["llamacpp", "ollama"],
  };

  it("says which runner serves it and why, beside every other row that has none", async () => {
    bridge(async () => state({ models: [served] }));
    const before = engine.state.installed;
    try {
      view = await mountInRouter(
        createElement(ModelsPageProvider, null, createElement(InstalledModels)),
      );
      // The store reads its saved state on the first subscription, a moment after the mount.
      await new Promise((resolve) => setTimeout(resolve, 20));
      await act(async () => {
        engine.state.installed = { ...before, [spec.id]: spec.version };
        (engine as unknown as { emit: (keep: boolean) => void }).emit(false);
      });
      await settle(6);
      const row = view.container.querySelector("[data-model-row]")!;
      expect(row.textContent).toContain("Runs on Ollama: its tokenizer is unknown");
      await act(async () =>
        push(state({ models: [{ ...served, state: "ready", runner: "llamacpp", reason: null }] })),
      );
      expect(row.textContent).toContain("Runs on llama.cpp");
      expect(row.textContent).not.toContain("tokenizer");
    } finally {
      engine.state.installed = before;
    }
  });

  it("moves it and tries the main runner again from its menu, and says what came of it", async () => {
    const chooseRunner = vi.fn(async () => ({ ok: true }));
    const retryRunner = vi.fn(async () => ({ ok: false, error: "its tokenizer is unknown." }));
    bridge(async () => state({ models: [served] }), { chooseRunner, retryRunner });
    const menu = toRowMenu(planRunnerItems(served), spec, { prefsId: "x", hidden: false, served });
    expect(menu.map((item) => item.label)).toEqual(["Run on llama.cpp", "Try llama.cpp again"]);
    expect(await menu[0]!.onSelect!()).toBe("It runs on the main runner again from the next turn.");
    expect(chooseRunner).toHaveBeenCalledWith("llama3.1:8b", "");
    expect(await menu[1]!.onSelect!()).toBe(
      "llama.cpp still cannot run it: its tokenizer is unknown.",
    );
    expect(retryRunner).toHaveBeenCalledWith("llama3.1:8b");
  });
});

describe("a model whose program is closed", () => {
  it("is still on this PC when the main runner can serve its file", async () => {
    const tag = "gemma4:e4b-it-qat-mine";
    bridge(async () => state({ models: [{ ...brain, tag, state: "ready" }] }), {
      modelsInventory: vi.fn(async () => ({
        at: 5,
        providers: [
          {
            id: "ollama",
            kind: "local",
            endpoint: null,
            online: false,
            latencyMs: null,
            error: "not running",
            models: [],
          },
        ],
        running: [],
        totals: { providersOnline: 0, localModels: 0 },
      })),
    });
    const before = engine.state.bridge;
    engine.state.bridge = "desktop";
    try {
      await (
        engine as unknown as { refreshFromDesktop: () => Promise<boolean> }
      ).refreshFromDesktop();
      const id = ownModelId("ollama", tag);
      expect(engine.state.localTags).toEqual([tag]);
      expect(engine.state.installed[id]).toBeTruthy();
      expect(engine.specOf(id)?.engineTag).toBe(tag);
    } finally {
      engine.state.bridge = before;
    }
  });
});
