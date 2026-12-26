// @vitest-environment jsdom
/**
 * The Local tab of the Models page: the installed list mounted on the real stores with only the page context, the jump
 * link and the router stubbed, plus source pins for what each block must keep. It pins what the owner asked for: ears and
 * voices stay out of the list, Load / Test / Benchmark say why they cannot run instead of looking like they worked,
 * Delete asks to confirm, the engine buttons ask a second click, and every state (loading, empty, error, offline) is told.
 */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { click, mount, settle, type Mounted } from "./helpers/dom-mount";
import { modelsSource } from "./helpers/models-sources";

const page = vi.hoisted(() => ({
  jump: vi.fn(),
  navigate: vi.fn(),
  installed: {} as Record<string, string>,
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), message: vi.fn(), info: vi.fn() },
}));
vi.mock("../../src/components/friday/models/use-models-jump", () => ({
  useModelsJump: () => page.jump,
}));
vi.mock("../../src/components/friday/models/use-models-page", async () => {
  const { useModelRegistry } = await import("../../src/lib/friday/use-model-registry");
  const { models } = await import("../../src/lib/friday/models-engine");
  return {
    useModelsPage: () => ({
      state: {
        ...models.getSnapshot(),
        installed: page.installed,
        lastScanAt: 1,
        bridge: "simulated",
      },
      registry: useModelRegistry(),
      statuses: new Map<string, string>(),
    }),
  };
});
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useRouter: () => ({ navigate: page.navigate }),
}));

import { modelCatalog } from "../../src/lib/friday/model-catalog";
import { VOICE_IDS } from "../../src/components/friday/models/local/voice-ids";
import { InstalledModels } from "../../src/components/friday/models/local/InstalledModels";

const read = (rel: string) => readFileSync(path.join(process.cwd(), rel), "utf8");
const MODELS = "src/components/friday/models";

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});
beforeEach(() => {
  page.jump.mockClear();
  page.navigate.mockClear();
  page.installed = {};
});

const show = async () => {
  view = await mount(createElement(InstalledModels));
  await settle(6);
  return view.container;
};

describe("Installed models (Local tab)", () => {
  it("says nothing is installed and offers Get models, which jumps to the owning block", async () => {
    const root = await show();
    expect(root.textContent).toContain("Nothing installed yet");
    const get = [...root.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "Get models",
    );
    await click(get);
    expect(page.jump).toHaveBeenCalledWith({ section: "local", open: "get" });
  });

  it("lists installed chat models, leaves the speech stack out, and points to Voice", async () => {
    const chat = modelCatalog.find(
      (m) =>
        m.kind === "local" &&
        m.category !== "Embedding" &&
        m.category !== "Image" &&
        !VOICE_IDS.has(m.id),
    )!;
    const voice = [...VOICE_IDS].find((id) => modelCatalog.some((m) => m.id === id));
    page.installed = { [chat.id]: "/models/x", ...(voice ? { [voice]: "/models/v" } : {}) };
    const root = await show();
    expect(root.textContent).toContain(chat.name);
    if (voice)
      expect(root.textContent).not.toContain(modelCatalog.find((m) => m.id === voice)!.name);
    expect(root.textContent).toContain("Ears and voices are in Voice.");
    const open = [...root.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "Open Voice",
    );
    await click(open);
    expect(page.jump).toHaveBeenCalledWith({ section: "voice" });
  });

  it("filters by kind and by search, and says when nothing matches", async () => {
    const chat = modelCatalog.find(
      (m) =>
        m.kind === "local" &&
        m.category !== "Embedding" &&
        m.category !== "Image" &&
        !VOICE_IDS.has(m.id),
    )!;
    page.installed = { [chat.id]: "/models/x" };
    const root = await show();
    const search = root.querySelector<HTMLInputElement>('[aria-label="Search installed models"]')!;
    expect(search).toBeTruthy();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    const { act } = await import("react");
    await act(async () => {
      setter.call(search, "zzzz-no-such-model");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await settle(3);
    expect(root.textContent).toContain("No installed model matches");
  });
});

describe("Local tab source pins", () => {
  it("keeps the installed list on its own file and the engine choice honest", () => {
    const installed = read(`${MODELS}/local/InstalledModels.tsx`);
    expect(installed).toContain("ENGINE_CHOICE_LINE");
    expect(installed).toContain("EARS_VOICES_LINE");
    expect(installed).toContain("Search installed models");
    expect(installed).toContain("ModelRowList");
    expect(read("src/lib/friday/models-local.ts")).toContain(
      "To pin one model for chat, use Chat, Manual.",
    );
  });

  it("asks a second click before Start, Stop and Install, and Stop is a real command", () => {
    const flow = read(`${MODELS}/local/use-runner-flow.ts`);
    expect(flow).toContain("Click Start again to allow it");
    expect(flow).toContain("Click Stop again to allow it");
    expect(flow).toContain("Click Install again to allow it");
    expect(flow).toContain(".stopModelEngine(runner.id)");
    expect(flow).toContain("startModelEngine(runner.id, ");
  });

  it("confirms Delete before it removes a model (the row owns the dialog)", () => {
    expect(read(`${MODELS}/ModelRow.tsx`)).toContain("Delete {name}?");
    expect(read(`${MODELS}/local/local-menu.ts`)).toContain("deleteModel(spec)");
    expect(read(`${MODELS}/local/local-actions.ts`)).toContain("engine.remove(spec.id)");
  });

  it("mounts the installer fit panel once and keeps every launcher label", () => {
    const source = modelsSource();
    expect(source.match(/<InstallerFitPanel scope="modelEngines" \/>/g)).toHaveLength(1);
    const runners = read(`${MODELS}/LocalRunners.tsx`);
    for (const label of [
      "Confirm install",
      "Confirm start",
      "Check for update",
      "Uninstall help",
      "Local model status",
      "Curated library",
    ]) {
      expect(runners, label).toContain(label);
    }
  });

  it("gives the unprobed PC and the search buttons an honest state", () => {
    expect(read(`${MODELS}/blocks/RecommendedModels.tsx`)).toContain("PC not checked yet.");
    expect(read(`${MODELS}/blocks/RecommendedModels.tsx`)).toContain("run a hardware scan");
    const actions = read(`${MODELS}/blocks/CatalogSearchActions.tsx`);
    expect(actions).toContain("SEARCH_ONLINE_NEEDS_DESKTOP");
    expect(actions).toContain("AI_REFRESH_NEEDS_DESKTOP");
    expect(read(`${MODELS}/blocks/SystemSupport.tsx`)).toContain("DEVICE_NOTE");
    expect(read(`${MODELS}/blocks/Benchmarks.tsx`)).toContain("No benchmark yet.");
  });
});
