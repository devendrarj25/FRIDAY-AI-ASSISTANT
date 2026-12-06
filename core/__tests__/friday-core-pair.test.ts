/**
 * FRIDAY Core pair: the fast and the best brain of one PC, chosen by TOTAL RAM only (never by free RAM), from
 * `config/friday-core.json`. The shipped manifest is read as it is; nothing is downloaded.
 */
import { describe, expect, it, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { seedResolved } from "./helpers/resolved-fixture";

const resolvedFixture = seedResolved();
afterAll(() => resolvedFixture.restore());

const req = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const core = req(path.join(root, "electron/friday-core.cjs"));
const manifest = JSON.parse(readFileSync(path.join(root, "config/friday-core.json"), "utf8"));
type Variant = { id: string; role: string; fridayId: string; fridayName: string };
const variants = manifest.variants as Variant[];

describe("the FRIDAY Core Pro variant", () => {
  it("is the Qwen3.5-9B Q4_K_M pin: role best, a plain disk name, thinking off for chat", () => {
    const pro = manifest.variants.find((v: Variant) => v.id === "q9b");
    expect(pro).toMatchObject({
      fridayId: "friday-core-pro",
      fridayName: "FRIDAY Core Pro",
      role: "best",
      caps: ["text", "tools"],
      chatTemplateKwargs: { enable_thinking: false },
    });
    expect(pro.files).toHaveLength(1);
    expect(pro.files[0]).toMatchObject({
      kind: "model",
      disk: "friday-core-q9b.gguf",
      sizeHint: 5680522464,
      upstream: { repo: "unsloth/Qwen3.5-9B-GGUF", file: "Qwen3.5-9B-Q4_K_M.gguf" },
    });
    expect(pro.files[0]).not.toHaveProperty("sha256");
    // resolved (the stored answer of the source), the same file is a complete pin
    const resolvedPro = core.read().variants.find((v: { id: string }) => v.id === pro.id).files[0];
    expect(resolvedPro.bytes).toBe(5680522464);
    expect(core.pinProblem(resolvedPro)).toBe("");
    expect(Object.keys(manifest.licences)).toContain(pro.licence.id);
  });

  it("never becomes a default brain by itself: only the pair or an explicit prefer picks it", () => {
    for (const ram of [8, 12, 16, 32, 64])
      expect(core.pickVariant(ram, null).variant).not.toBe("q9b");
    expect(core.pickVariant(16, null, { prefer: "q9b" }).variant).toBe("q9b");
    expect(core.pickVariant(12, null, { prefer: "q9b" }).variant).not.toBe("q9b");
  });
});

describe("pickPair: fast and best by total RAM", () => {
  it("a 16 GB PC (Windows reports 15.8) gets FRIDAY Core fast and FRIDAY Core Pro best", () => {
    for (const ram of [16, 15.8]) {
      const pair = core.pickPair(ram);
      expect(pair).toMatchObject({ ok: true, fast: "e4b", best: "q9b" });
      expect(pair.reason).toMatch(/FRIDAY Core/);
      expect(pair.reason).toMatch(/FRIDAY Core Pro/);
    }
  });

  it("an 8 GB PC keeps the small chat tier (the 4-bit 2b) as fast and has no best; from 11 GB the 2b", () => {
    for (const ram of [7.7, 8]) {
      const pair = core.pickPair(ram);
      expect(pair).toMatchObject({ ok: true, fast: null, best: null });
      expect(pair.fallback).toMatchObject({ tier: "cpu-ram-8", tag: "qwen3.5:2b-q4_K_M" });
    }
    expect(core.pickPair(11).fallback).toMatchObject({ tier: "cpu-ram-12", tag: "qwen3.5:2b" });
  });

  it("a 12 GB PC gets the lite model fast and still no best", () => {
    expect(core.pickPair(12)).toMatchObject({ ok: true, fast: "e2b", best: null });
    expect(variants.map((v: Variant) => v.id)).toContain("e2b");
  });

  it("a 32 GB PC keeps FRIDAY Core fast and FRIDAY Core Pro best", () => {
    expect(core.pickPair(32)).toMatchObject({ ok: true, fast: "e4b", best: "q9b" });
  });

  it("never returns the same variant twice, and the best is always a larger need than the fast", () => {
    for (const ram of [4, 6, 8, 10, 12, 14, 15, 15.8, 16, 24, 32, 64, 128]) {
      const pair = core.pickPair(ram);
      expect(pair.ok).toBe(true);
      if (pair.fast && pair.best) {
        expect(pair.best).not.toBe(pair.fast);
        const need = (id: string) => core.needGb(variants.find((v) => v.id === id));
        expect(need(pair.best)).toBeGreaterThan(need(pair.fast));
      }
      if (!pair.fast) expect(pair.best).toBeNull();
    }
  });

  it("decides by total RAM only: free RAM is not an input and a call with it changes nothing", () => {
    expect(core.pickPair(16, { freeGb: 2 })).toEqual(core.pickPair(16));
    expect(core.pickPair.length).toBeLessThanOrEqual(2);
  });

  it("prefer puts one variant on the fast side; the other side never repeats it", () => {
    const pair = core.pickPair(16, { prefer: "q9b" });
    expect(pair.fast).toBe("q9b");
    expect(pair.best).not.toBe("q9b");
    expect(core.pickPair(16, { prefer: "q4b" })).toMatchObject({ fast: "q4b", best: "q9b" });
  });

  it("refuses an unknown memory and an unreadable manifest without throwing", () => {
    expect(core.pickPair(NaN).ok).toBe(false);
    expect(core.pickPair(0).ok).toBe(false);
    expect(core.pickPair(16, { manifest: null })).toMatchObject({ ok: false });
  });

  it("is the one chooser: the default FRIDAY Core stays e4b and the pair agrees with pickVariant", () => {
    for (const ram of [8, 12, 16, 32])
      expect(core.pickPair(ram).fast).toBe(core.pickVariant(ram, null).variant);
  });
});

describe("the recall tiers with the lite variant", () => {
  it("an 8 GB PC gets bge-m3 Q4_K_M and a 16 GB PC bge-m3 Q8_0 from the shipped manifest", () => {
    expect(core.pickRecall(7.7)).toMatchObject({
      ok: true,
      variant: "recall-lite",
      quant: "Q4_K_M",
    });
    expect(core.pickRecall(8)).toMatchObject({ ok: true, variant: "recall-lite", quant: "Q4_K_M" });
    expect(core.pickRecall(14.9)).toMatchObject({ variant: "recall-lite" });
    expect(core.pickRecall(15.8)).toMatchObject({ ok: true, variant: "recall", quant: "Q8_0" });
    expect(core.pickRecall(16)).toMatchObject({ ok: true, variant: "recall", quant: "Q8_0" });
  });

  it("recall-lite is the same bge-m3 model pinned at the gpustack repository, never a brain", () => {
    const lite = manifest.variants.find((v: Variant) => v.id === "recall-lite");
    expect(lite.caps).toEqual(["embed"]);
    expect(lite.files[0]).toMatchObject({
      disk: "friday-core-recall-lite.gguf",
      sizeHint: 437778496,
      upstream: { repo: "gpustack/bge-m3-GGUF", file: "bge-m3-Q4_K_M.gguf" },
    });
    expect(lite.files[0]).not.toHaveProperty("sha256");
    expect(lite.files[0].upstream).not.toHaveProperty("revision");
    for (const ram of [4, 8, 16, 32]) {
      expect(core.pickVariant(ram, null).variant).not.toBe("recall-lite");
      expect(core.pickPair(ram).fast).not.toBe("recall-lite");
      expect(core.pickPair(ram).best).not.toBe("recall-lite");
    }
  });

  it("the Install Manager recall state counts only the recall variant of this PC", () => {
    const catalog = req(path.join(root, "electron/installer-catalog.cjs"));
    const state = catalog.coreStateOf("/r", { ramGb: 16 }, { stat: () => undefined });
    expect(state.parts.map((p: { id: string }) => p.id)).toEqual(["e4b", "recall"]);
  });
});
