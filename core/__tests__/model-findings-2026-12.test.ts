/**
 * The model findings of 2026-12-06 as data: the chat table rows (Qwen3.8 27b, the Inkling alternative, the gpt-oss
 * licence), the catalog rows (Qwen3.8, the OCR role, the embedding and reranking candidates) and the voice checks
 * (the streaming ear's upstream, the Silero road, the torch-free stack). Offline: reads the committed tables only.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { modelById, modelByTag, registryTag } from "@/lib/friday/model-catalog";

const root = path.resolve(import.meta.dirname, "../..");
const req = createRequire(import.meta.url);
const table = JSON.parse(readFileSync(path.join(root, "config/chat-tiers.json"), "utf8"));
const tier = (id: string) => table.tiers.find((t: { id: string }) => t.id === id);
const alt = (id: string, tag: string) =>
  tier(id).alternatives.find((a: { tag: string }) => a.tag === tag);

describe("chat table: Qwen3.8 27b", () => {
  it("is the best pick of the 24 GB card, Apache-2.0, 18 GB, resolved at run time (no commit, digest or exact size stored)", () => {
    const t = tier("gpu-24");
    expect(t.tag).toBe("qwen3.8:27b-q4_K_M");
    expect(t.pair.best).toBe("qwen3.8:27b-q4_K_M");
    expect(t.licence).toBe("Apache-2.0");
    expect(t.downloadGb).toBe(18);
    expect(t.contextK).toBe(256);
    expect(t.bestPin.gguf.repo).toBe("unsloth/Qwen3.8-27B-GGUF");
    expect(t.bestPin.gguf.sizeHint / 1e9).toBeCloseTo(16.6, 0);
    expect(t.bestPin.sources.map((s: { kind: string }) => s.kind)).toEqual([
      "ollama-registry",
      "ollama-hf",
      "gguf",
    ]);
    expect(JSON.stringify(t)).not.toMatch(/sha256|"commit"|qwen3\.6:27b/i);
    expect(t.fastPin.ollamaTag).toBe("gemma4:e4b-it-qat");
  });

  it("offers the 8-bit build as the upgrade (30 GB) and as an alternative on the 64 GB RAM tier", () => {
    expect(tier("gpu-24").upgrade).toMatchObject({
      ollamaTag: "qwen3.8:27b-q8_0",
      downloadGb: 30,
      quant: "Q8_0",
    });
    expect(alt("cpu-ram-64", "qwen3.8:27b-q8_0")).toMatchObject({ downloadGb: 30 });
    expect(tier("gpu-48").tag).toBe("qwen3.8:27b-q8_0");
    expect(tier("gpu-48").bestPin.gguf.sizeHint / 1e9).toBeCloseTo(29, 0);
  });

  it("keeps the 35b mixture of experts reachable on the large cards (alternative and upgrade row)", () => {
    expect(alt("gpu-32", "qwen3.6:35b-a3b-q4_K_M")).toMatchObject({ moe: true });
    expect(tier("gpu-32").upgrade.ollamaTag).toBe("qwen3.6:35b-a3b-q4_K_M");
    expect(tier("gpu-48").upgrade.ollamaTag).toBe("qwen3.6:35b-a3b-q8_0");
  });

  it("ranks the new families: qwen3.8 at least 1.1, qwen4 above it, inkling listed", () => {
    const f = table.qualityFamilies;
    expect(f["qwen3.8"]).toBeGreaterThanOrEqual(1.1);
    expect(f["qwen4"]).toBeGreaterThan(f["qwen3.8"]);
    expect(f["inkling-2-mini"]).toBeGreaterThan(0);
  });
});

describe("chat table: Inkling-2-Mini and gpt-oss", () => {
  it.each(["cpu-ram-32", "gpu-32"])(
    "%s lists the Inkling alternative: Apache-2.0, 19 GB, eval-gated, never the pick",
    (id) => {
      const a = alt(id, "inkling-2-mini:26b-a5b-iq4_NL");
      expect(a).toMatchObject({ downloadGb: 19, moe: true, contextK: 1000 });
      expect(a.note).toMatch(/Apache-2\.0/);
      expect(a.note).toMatch(/eval-gated/);
      expect(tier(id).tag).not.toMatch(/inkling/);
    },
  );

  it("gpt-oss:20b has its verified licence and no unverified flag", () => {
    const a = alt("gpu-16", "gpt-oss:20b");
    expect(a.note).toMatch(/Apache-2\.0/);
    expect(a).not.toHaveProperty("licenceUnverified");
  });
});

describe("catalog rows", () => {
  it("Qwen3.8 27b is a local Ollama chat row, Apache-2.0, 18 GB, 256K", () => {
    const m = modelById.get("qwen3.8-27b")!;
    expect(m).toMatchObject({
      provider: "ollama",
      category: "Chat",
      license: "Apache-2.0",
      sizeGb: 18,
      ctxK: 256,
    });
    expect(registryTag(m)).toBe("qwen3.8:27b");
    expect(modelByTag("qwen3.8:27b")?.id).toBe("qwen3.8-27b");
    expect(m.installed).toBeNull();
  });

  it("GLM-OCR is an OCR vision row whose licence is marked to confirm", () => {
    const m = modelById.get("glm-ocr")!;
    expect(m).toMatchObject({ provider: "ollama", category: "Vision", sizeGb: 2.7, ctxK: 128 });
    expect(m.license).toMatch(/to confirm/);
    expect(registryTag(m)).toBe("glm-ocr:latest");
    expect(m.installed).toBeNull();
  });

  it.each([
    ["harrier-oss-v1-0.6b", "Embedding", "MIT", 1.2],
    ["qwen3-reranker-0.6b", "Reranking", "Apache-2.0", 1.2],
    ["qwen3-reranker-4b", "Reranking", "Apache-2.0", 8],
  ])("%s: %s, %s, %s GB, a local Hugging Face row that is not installed", (id, cat, lic, gb) => {
    const m = modelById.get(id)!;
    expect(m).toMatchObject({ category: cat, license: lic, sizeGb: gb, format: "Safetensors" });
    expect(m.url).toMatch(/^https:\/\/huggingface\.co\//);
    expect(m.installed).toBeNull();
  });

  it("embeddinggemma-2 is offered as its text build and bge-m3 stays the installed embedding", () => {
    // The plain tag of the library is the 1.3 GB build with eyes and ears; the offer names the 0.31 GB text one.
    expect(modelById.get("embeddinggemma-2")).toMatchObject({
      category: "Embedding",
      license: "Apache-2.0",
      sizeGb: 0.31,
      installed: null,
    });
    expect(registryTag(modelById.get("embeddinggemma-2")!)).toMatch(/-text$/);
    expect(modelById.get("bge-m3")).toMatchObject({ installed: "1.0", license: "MIT" });
  });

  it("the rejected models are not in the catalog", () => {
    const text = JSON.stringify([...modelById.keys()]);
    expect(text).not.toMatch(/voxtral|lfm3|molmo3|flash-next/i);
  });
});

describe("voice checks", () => {
  const pins = req("../../electron/voice-pins.cjs");
  const STREAM_EAR = "soniqo/Nemotron-3.5-ASR-Streaming-Multilingual-0.6B-ONNX-INT8";

  it("the streaming ear is the ONNX export of nvidia/nemotron-3.5-asr-streaming-0.6b, run by onnxruntime (no torch)", () => {
    const src = readFileSync(path.join(root, "electron/voice-pins.cjs"), "utf8");
    expect(src).toContain("https://huggingface.co/nvidia/nemotron-3.5-asr-streaming-0.6b");
    expect(pins.PINS[STREAM_EAR].files["encoder.onnx"]).toBeTruthy();
    expect(pins.CANDIDATES["stream-ear-nemotron"].repo).toBe(STREAM_EAR);
  });

  it("Silero VAD keeps the newest-release road beside the mirror, so the mirror's version never pins it", () => {
    const weights = readFileSync(path.join(root, "electron/voice-weights.cjs"), "utf8");
    expect(weights).toMatch(/tagFrom: "snakers4\/silero-vad"/);
    expect(weights).toMatch(/sha256From: "silero-vad"/);
  });

  it("the voice stack stays torch-free: no Chatterbox Hindi row (its weights are PyTorch only), the ONNX row stays a candidate", () => {
    const table = readFileSync(
      path.join(root, "src/lib/friday/voice-engine/voice-engine-table.ts"),
      "utf8",
    );
    expect(table).not.toContain("Chatterbox-Multilingual-hi");
    expect(table).toContain('id: "chatterbox-multilingual-onnx"');
    expect(table).toMatch(/id: "supertonic-3"/);
  });
});
