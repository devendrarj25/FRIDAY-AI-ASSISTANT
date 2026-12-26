// @vitest-environment jsdom
/**
 * What an engine on this PC reports and the catalogue does not list is a model like any other: it counts as installed,
 * loads, unloads and is deleted by its engine tag. The desktop bridge is a stub.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { models } from "../../src/lib/friday/models-engine";
import { ownModelId } from "../../src/lib/friday/model-catalog";

type Row = { id: string; sizeGb?: number };
const holder = window as unknown as { friday?: unknown };
const refresh = () =>
  (models as unknown as { refreshFromDesktop: () => Promise<boolean> }).refreshFromDesktop();
let ollama: Row[] = [];
let files: Row[] = [];
let running: { id: string; sizeGb: number; vramGb: number }[] = [];
let api: Record<string, ReturnType<typeof vi.fn>>;

beforeEach(() => {
  api = {
    modelsInventory: vi.fn(async () => ({
      at: 5,
      providers: [
        { id: "ollama", kind: "local", online: true, latencyMs: 1, error: null, models: ollama },
        { id: "local", kind: "local", online: true, latencyMs: null, error: null, models: files },
      ],
      running,
      roots: [],
      totals: { providersOnline: 1, models: 0, localModels: 0 },
    })),
    probeModel: vi.fn(async () => ({ ok: true, tokensPerSec: 30 })),
    unloadModel: vi.fn(async () => ({ ok: true })),
    removeModel: vi.fn(async () => ({ ok: true })),
  };
  holder.friday = api;
  models.state.bridge = "desktop";
  models.state.imported = [
    {
      id: "i",
      name: "My tune",
      path: "D:\\x.gguf",
      format: "GGUF",
      sizeGb: 4,
      provider: "ollama",
      at: 1,
      kind: "chat",
      registeredAs: "imported-my-tune",
    },
  ];
  ollama = [
    { id: "imported-my-tune:latest", sizeGb: 4 },
    { id: "someone/found:7b", sizeGb: 5 },
    { id: "qwen3:4b", sizeGb: 2.6 },
  ];
  files = [];
  running = [];
});
afterEach(() => {
  delete holder.friday;
  models.state.bridge = "simulated";
  models.state.imported = [];
  models.state.ownSpecs = [];
  models.state.runtimes = {};
});

const mine = ownModelId("ollama", "imported-my-tune:latest");

describe("models on this PC that the catalogue does not list", () => {
  it("are installed, with the name he gave and how they came here", async () => {
    await refresh();
    expect(models.state.ownSpecs.map((s) => [s.name, s.origin])).toEqual([
      ["My tune", "imported"],
      ["someone/found:7b", "found"],
    ]);
    expect(models.statusOf(mine)).toBe("Installed");
    // One the catalogue knows keeps its own row.
    expect(models.statusOf("qwen3-4b")).toBe("Installed");
  });

  it("load, unload and are deleted by their engine tag", async () => {
    await refresh();
    models.load(mine);
    expect(api["probeModel"]).toHaveBeenCalledWith("imported-my-tune:latest");
    running = [{ id: "imported-my-tune:latest", sizeGb: 4, vramGb: 4 }];
    await refresh();
    expect(models.state.runtimes[mine]?.state).toBe("Running");
    models.unload(mine);
    expect(api["unloadModel"]).toHaveBeenCalledWith("imported-my-tune:latest");
    models.remove(mine);
    expect(api["removeModel"]).toHaveBeenCalledWith("imported-my-tune:latest", undefined);
  });

  it("leave the list when the engine does not report them any more", async () => {
    await refresh();
    ollama = [{ id: "qwen3:4b" }];
    await refresh();
    expect(models.state.ownSpecs).toEqual([]);
    expect(models.state.installed[mine]).toBeUndefined();
  });

  it("know an image model by the folder its download made", async () => {
    files = [{ id: "file:D:\\FRIDAY\\models\\sdxl\\sd_xl_base_1.0.safetensors", sizeGb: 6.9 }];
    await refresh();
    expect(models.statusOf("sdxl")).toBe("Installed");
    expect(models.statusOf("sd15")).toBe("Not installed");
    // A loose file is no model an engine answers with.
    expect(models.state.ownSpecs.some((s) => s.engineTag?.startsWith("file:"))).toBe(false);
  });
});
