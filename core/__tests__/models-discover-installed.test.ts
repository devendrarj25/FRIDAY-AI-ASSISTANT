/**
 * A model added through Discover shows its installed state from the real scan (engine tags on this PC) and is removed
 * through the same `models:remove` path as a catalogue row. Its id becomes a folder and an engine tag, so it is a plain
 * slug: a Hugging Face "org/name" or "ollama:name" would be refused by the download as an invalid model id.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { discoveredFolderId, discoveredInstalledTag } from "../../src/lib/friday/models-engine";
import { modelsSource } from "./helpers/models-sources";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const dl = require_(path.join(root, "electron/model-download.cjs"));
const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");

describe("discovered model ids", () => {
  it("turns every discovered id into a plain id the download accepts", () => {
    for (const id of [
      "bartowski/Qwen3-8B-GGUF",
      "ollama:llama3.2:3b",
      "a//b..c",
      "-weird_",
      "ÄÖ",
    ]) {
      const slug = discoveredFolderId({ id });
      expect(dl.isSafeModelId(slug), `${id} -> ${slug}`).toBe(true);
    }
    expect(discoveredFolderId({ id: "bartowski/Qwen3-8B-GGUF" })).toBe("bartowski-qwen3-8b-gguf");
  });

  it("is installed only when the scan lists its Ollama tag or its registered slug", () => {
    const hf = { id: "org/Model-GGUF", pullRef: null };
    const oll = { id: "ollama:llama3.2:3b", pullRef: "llama3.2:3b" };
    expect(discoveredInstalledTag(hf, [])).toBeNull();
    expect(discoveredInstalledTag(hf, ["other:latest"])).toBeNull();
    expect(discoveredInstalledTag(hf, ["org-model-gguf:latest"])).toBe("org-model-gguf:latest");
    expect(discoveredInstalledTag(oll, ["Llama3.2:3b"])).toBe("Llama3.2:3b");
    expect(discoveredInstalledTag({ id: "x", pullRef: "qwen3" }, ["qwen3:latest"])).toBe(
      "qwen3:latest",
    );
  });

  it("removes a Discover-downloaded GGUF through removeDownloaded and nothing else", async () => {
    const base = mkdtempSync(path.join(tmpdir(), "friday-disc-"));
    const models = path.join(base, "models");
    const slug = discoveredFolderId({ id: "org/Model-GGUF" });
    mkdirSync(path.join(models, slug), { recursive: true });
    writeFileSync(path.join(models, slug, "m.gguf"), "x");
    mkdirSync(path.join(models, "keep"), { recursive: true });
    const res = await dl.removeDownloaded(slug, {
      modelsRoot: models,
      ollamaDelete: async () => ({ ok: true }),
    });
    expect(res).toEqual({ ok: true, removed: ["engine registration", "model files"] });
    expect(existsSync(path.join(models, slug))).toBe(false);
    expect(existsSync(path.join(models, "keep"))).toBe(true);
    rmSync(base, { recursive: true, force: true });
  });
});

describe("Discover rows are wired to the real state and the existing remove path", () => {
  const engine = read("src/lib/friday/models-engine.ts");
  const page = modelsSource();

  it("installs under the slug and deletes through models:remove (removeModel)", () => {
    expect(engine).toContain("modelId: discoveredFolderId(item)");
    expect(engine).toMatch(/async removeDiscovered\(item: OnlineModel\)[\s\S]*api\.removeModel\(/);
    expect(engine).toContain("downloadedId: folderId");
    expect(engine).toContain("this.state.localTags = localModels.map((model) => model.tag)");
  });

  it("shows Installed and a Delete control from the scan, keeping Install/Refresh", () => {
    expect(page).toContain("engine.isDiscoveredInstalled(d)");
    expect(page).toContain("engine.removeDiscovered(d)");
    expect(page).toContain("aria-label={`Delete ${d.name}`}");
    expect(page).toContain('"Refresh" : "Install"');
    expect(page).not.toContain("d.installedLocally");
  });
});
