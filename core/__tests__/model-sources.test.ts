import { describe, expect, it } from "vitest";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { createRequire } from "node:module";
import { modelCatalog, modelById } from "@/lib/friday/model-catalog";
import { runnerFor } from "@/lib/friday/model-runners";
import { downloadSources, sourceCount } from "@/lib/friday/model-sources";

const require = createRequire(import.meta.url);
const download = require(path.resolve(__dirname, "..", "..", "electron", "model-download.cjs"));

describe("multi-source downloads", () => {
  it("gives every local catalog model something here runs at least one real source", () => {
    const orphans = modelCatalog
      .filter((m) => m.kind === "local" && runnerFor(m).runner)
      .filter((m) => sourceCount(m.id) === 0)
      .map((m) => m.id);
    expect(orphans).toEqual([]);
  });

  it("puts the Ollama registry before a third party's file and keeps a Hugging Face fallback", () => {
    const sources = downloadSources(modelById.get("llama3.1-8b")!);
    expect(sources[0]).toMatchObject({ kind: "ollama", ref: "llama3.1:8b" });
    expect(sources.some((s) => s.kind === "hf-gguf")).toBe(true);
    expect(sources.length).toBeGreaterThan(2);
  });

  it("offers no download source for hosted cloud models", () => {
    const cloud = modelCatalog.find((m) => m.kind === "cloud")!;
    expect(downloadSources(cloud)).toEqual([]);
  });

  it("never lists the same source twice", () => {
    for (const model of modelCatalog) {
      const keys = downloadSources(model).map((s) => JSON.stringify(s));
      expect(new Set(keys).size).toBe(keys.length);
    }
  });
});

describe("downloader behaviour", () => {
  it("prefers the requested quant and skips sharded builds", () => {
    const files = [
      "README.md",
      "model-00001-of-00002.gguf",
      "model-Q8_0.gguf",
      "model-Q4_K_M.gguf",
    ];
    expect(download.pickGguf(files, ["Q4_K_M", "Q8_0"])).toBe("model-Q4_K_M.gguf");
    expect(download.pickGguf(files, ["Q5_K_M"])).toBe("model-Q8_0.gguf");
    expect(download.pickGguf(["notes.txt"], ["Q4_K_M"])).toBeNull();
    // The part that sees and a draft head lie beside the model; neither is ever taken for it.
    const beside = ["eagle3-gpt-oss-20b-Q8_0.gguf", "gpt-oss-20b-MXFP4.gguf", "mmproj-m-Q8_0.gguf"];
    expect(download.pickGguf(beside, ["Q8_0"])).toBe("gpt-oss-20b-MXFP4.gguf");
    expect(download.pickGguf(["mmproj-m-Q8_0.gguf"], ["Q8_0"])).toBeNull();
  });

  it("asks the chat table's own GGUF first, with the part that sees, and once only", () => {
    const registry = { kind: "ollama", ref: "a:1b" };
    const pin = {
      gguf: { repo: "o/a-GGUF", file: "a-Q8_0.gguf" },
      mmproj: { repo: "o/a-GGUF", file: "mmproj-F16.gguf" },
    };
    const again = { kind: "hf-gguf", repo: "o/a-GGUF", match: ["Q4_K_M"] };
    const got = download.withOfficialGguf([registry, again], pin);
    expect(got).toEqual([
      expect.objectContaining({
        kind: "hf-gguf",
        match: ["a-Q8_0.gguf"],
        projector: "mmproj-F16.gguf",
      }),
      registry,
    ]);
    // Without its eyes, or with eyes from another repository, the registry keeps its place.
    for (const mmproj of [null, { repo: "x/y", file: "mmproj.gguf" }])
      expect(download.withOfficialGguf([registry], { ...pin, mmproj })[0]).toEqual(registry);
    expect(download.withOfficialGguf([registry], null)).toEqual([registry]);
  });

  it("reports an honest failure when no source can deliver", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fr-dl-"));
    const result = await download.downloadModel(
      {
        modelId: "test-model",
        dir,
        sources: [
          { kind: "hf-gguf", repo: "friday/does-not-exist-xyz", match: ["Q4_K_M"], label: "hf" },
        ],
      },
      () => {},
      undefined,
      {},
    );
    expect(result.ok).toBe(false);
    expect(result.attempts.length).toBe(1);
    expect(result.attempts[0].error).toBeTruthy();
    expect(result.attempts[0].error).not.toMatch(/Ollama isn't running/i);
  }, 30_000);

  it("refuses to run without any source instead of pretending to install", async () => {
    const result = await download.downloadModel({ modelId: "x", sources: [] }, () => {});
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/no download source/);
  });
});
