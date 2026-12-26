// @vitest-environment jsdom
/**
 * Models > Local > Add your own: what the owner picks is looked at first, shown with the program that runs it, added
 * only with his choices, and taken off its engine when he removes it. The desktop bridge is a stub.
 */
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { click, mount, settle, type Mounted } from "./helpers/dom-mount";

const page = vi.hoisted(() => ({ jump: vi.fn(), navigate: vi.fn() }));
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), message: vi.fn() }),
}));
vi.mock("../../src/components/friday/models/use-models-jump", () => ({
  useModelsJump: () => page.jump,
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useRouter: () => ({ navigate: page.navigate }),
}));

import { ImportPanel } from "../../src/components/friday/models/ImportPanel";
import { ownerQuestions } from "../../src/lib/friday/ask-owner";
import type { ModelImportItem } from "../../src/lib/friday/desktop";
import { models as engine } from "../../src/lib/friday/models-engine";
import { useModels } from "../../src/lib/friday/use-models";

const GGUF: ModelImportItem = {
  ok: true,
  path: "D:\\m\\tune.gguf",
  name: "tune.gguf",
  format: "GGUF",
  kind: "chat",
  kindLabel: "Chat model",
  bytes: 4 * 1024 ** 3,
  quant: "Q4_K_M",
  choices: [],
  runners: [
    { id: "ollama", name: "Ollama", installed: true, package: "Ollama" },
    { id: "llamacpp", name: "llama.cpp", installed: false, package: "llama.cpp" },
  ],
  stores: true,
  reason: "",
  runsCode: false,
};

let view: Mounted | null = null;
let api: Record<string, ReturnType<typeof vi.fn>>;
let items: ModelImportItem[] = [];
let leave: () => void;
const holder = window as unknown as { friday?: unknown };
const publish = () => (engine as unknown as { emit: (keep: boolean) => void }).emit(false);
const Page = () => createElement(ImportPanel, { state: useModels() });
const button = (label: string) =>
  [...document.querySelectorAll<HTMLElement>("button")].find(
    (b) => b.textContent?.trim() === label || b.getAttribute("aria-label") === label,
  );
const answer = async (yes: boolean) => {
  await act(async () => (ownerQuestions.get() as { answer: (yes: boolean) => void }).answer(yes));
  await settle(3);
};
const look = async (...found: ModelImportItem[]) => {
  items = found;
  await click(button("Choose model files"));
  await vi.waitFor(async () => {
    await settle(1);
    expect(document.querySelector("[data-import-look]")).not.toBeNull();
  });
};

beforeEach(async () => {
  api = {
    pickModelFiles: vi.fn(async () => ({ ok: true, paths: items.map((item) => item.path) })),
    inspectModelImport: vi.fn(async () => ({ ok: true, items })),
    importModel: vi.fn(async () => ({
      ok: true,
      state: "ready",
      format: "GGUF",
      kind: "chat",
      bytes: 1024 ** 3,
      path: "D:\\FRIDAY\\models\\imported\\tune\\tune.gguf",
      registered: true,
      registeredAs: "imported-tune",
      engine: "ollama",
    })),
    removeModelImport: vi.fn(async () => ({ ok: true, removed: ["imported-tune"] })),
    transferModel: vi.fn(async () => ({ ok: true })),
  };
  holder.friday = api;
  leave = ownerQuestions.attach();
  view = await mount(createElement(Page));
  // The store reads its saved state on the first subscription, a moment after the mount.
  await new Promise((resolve) => setTimeout(resolve, 20));
  await act(async () => {
    engine.state.bridge = "desktop";
    engine.state.imported = [];
    publish();
  });
  await settle(2);
});
afterEach(async () => {
  leave();
  await view?.unmount();
  view = null;
  engine.state.bridge = "simulated";
  engine.state.imported = [];
  delete holder.friday;
});

describe("Add your own", () => {
  it("shows what a file is and which program runs it, and copies nothing until he adds it", async () => {
    await look(GGUF);
    const card = document.querySelector('[data-import-look="chat"]')!;
    expect(card.textContent).toContain("Chat model · GGUF · Q4_K_M");
    expect(api["importModel"]).not.toHaveBeenCalled();
    const runs = card.querySelector<HTMLSelectElement>('[aria-label^="Runs with"]')!;
    await act(async () => {
      runs.value = "llamacpp";
      runs.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(card.textContent).toContain("llama.cpp is not on this PC. FRIDAY installs it first");
    await click(button("Add this model"));
    await settle(4);
    expect(api["importModel"]).toHaveBeenCalledWith(
      expect.objectContaining({ path: GGUF.path, runner: "llamacpp" }),
    );
    expect(document.querySelector("[data-import-look]")).toBeNull();
    // The row keeps where he took it from beside FRIDAY's own copy, so Try again reads his file.
    expect(engine.state.imported[0]).toMatchObject({
      sourcePath: GGUF.path,
      state: "ready",
      registeredAs: "imported-tune",
    });
  });

  it("asks before it takes files that can run code", async () => {
    await look({ ...GGUF, format: "PyTorch", runsCode: true });
    await click(button("Add this model"));
    await settle(2);
    await answer(false);
    expect(api["importModel"]).not.toHaveBeenCalled();
    await click(button("Add this model"));
    await settle(2);
    await answer(true);
    expect(api["importModel"]).toHaveBeenCalledWith(expect.objectContaining({ acceptCode: true }));
  });

  it("offers no Add for what cannot run, the whole folder for a lone weight file, and Voice for a sound", async () => {
    await look(
      {
        ...GGUF,
        path: "D:\\m\\a.safetensors",
        runners: [],
        useFolder: "D:\\m",
        reason: "Not enough",
      },
      {
        ...GGUF,
        path: "D:\\m\\l.gguf",
        kind: "lora",
        runners: [],
        stores: false,
        reason: "An add-on",
      },
      { ok: false, path: "D:\\m\\me.wav", sound: true, error: "me.wav is a sound, not a model" },
    );
    expect(document.querySelector('[data-import-look="lora"]')!.textContent).toContain("An add-on");
    expect(
      [...document.querySelectorAll('[data-import-look="lora"] button')].map((b) => b.textContent),
    ).toEqual(["Not now"]);
    await click(button("Open Settings > Voice"));
    expect(page.navigate).toHaveBeenCalledWith({ to: "/settings", search: { section: "voice" } });
    await click(button("Use its whole folder"));
    await settle(2);
    expect(api["inspectModelImport"]).toHaveBeenLastCalledWith(["D:\\m"]);
  });

  it("pauses, goes on with and cancels a running copy", async () => {
    await act(async () => {
      engine.state.imported = [
        {
          id: "i1",
          name: "Big",
          path: "D:\\big.gguf",
          format: "GGUF",
          sizeGb: 9,
          state: "importing",
        },
      ] as never;
      publish();
    });
    await click(button("Pause Big"));
    await settle(2);
    expect(api["transferModel"]).toHaveBeenLastCalledWith("i1", "pause");
    await click(button("Go on with Big"));
    await settle(2);
    expect(api["transferModel"]).toHaveBeenLastCalledWith("i1", "resume");
    await click(button("Cancel adding Big"));
    await settle(2);
    expect(api["transferModel"]).toHaveBeenLastCalledWith("i1", "cancel");
  });

  it("takes it off its engine, deletes the copy only with a second yes, and keeps the row when that fails", async () => {
    const row = {
      id: "i2",
      name: "Mine",
      path: "D:\\FRIDAY\\models\\imported\\mine\\m.gguf",
      sourcePath: "D:\\m.gguf",
      registeredAs: "imported-mine",
      engine: "ollama",
      format: "GGUF",
      sizeGb: 1,
      state: "ready",
    };
    await act(async () => {
      engine.state.imported = [row] as never;
      publish();
    });
    api["removeModelImport"]!.mockResolvedValueOnce({ ok: false, removed: [], error: "busy" });
    await click(button("Remove imported model"));
    await answer(true);
    await answer(false);
    expect(api["removeModelImport"]).toHaveBeenLastCalledWith(
      expect.objectContaining({ registeredAs: "imported-mine", deleteCopy: false }),
    );
    expect(engine.state.imported[0]?.note).toContain("busy");
    await click(button("Remove imported model"));
    await answer(true);
    await answer(true);
    expect(api["removeModelImport"]).toHaveBeenLastCalledWith(
      expect.objectContaining({ deleteCopy: true }),
    );
    expect(engine.state.imported).toEqual([]);
  });
});
