/**
 * Draftless speculative decoding (ngram-mod) is a benchmarked candidate: off by default, on only from a measured gain,
 * never with a draft model. No network, no process: the measurements are injected.
 */
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const llama = require_(path.join(root, "electron/llama-runtime.cjs"));
const args = (tuning: unknown) =>
  llama.coreArgs({ model: "m.gguf", port: 9001, threads: 4, gpu: true, tuning });

describe("speculative decoding candidate", () => {
  it("is off by default: no flag without a measured answer", () => {
    const t = llama.launchTuning(null, { backend: "cuda", cpus: 8 });
    expect(t.speculative).toBeUndefined();
    expect(args(t)).not.toContain("--spec-type");
    expect(llama.coreArgs({ model: "m.gguf", port: 9001, threads: 4 })).not.toContain(
      "--spec-type",
    );
  });

  it("turns on only from a measured gain of at least the margin", () => {
    expect(llama.speculativeDecision({ baseTokPerSec: 30, specTokPerSec: 36 })).toMatchObject({
      enabled: true,
      reason: "measured-faster",
    });
    expect(llama.speculativeDecision({ baseTokPerSec: 30, specTokPerSec: 31 })).toMatchObject({
      enabled: false,
      reason: "not-faster-enough",
    });
    expect(llama.speculativeDecision({ baseTokPerSec: 30, specTokPerSec: 20 }).enabled).toBe(false);
  });

  it("stays off without a measurement and refuses a draft model", () => {
    expect(llama.speculativeDecision({})).toMatchObject({ enabled: false, reason: "not-measured" });
    expect(llama.speculativeDecision({ baseTokPerSec: 0, specTokPerSec: 9 }).enabled).toBe(false);
    expect(
      llama.speculativeDecision({ baseTokPerSec: 30, specTokPerSec: 60, draftModel: "d.gguf" }),
    ).toMatchObject({ enabled: false, reason: "draft-model-refused" });
  });

  it("adds --spec-type ngram-mod only when the stored decision says enabled", () => {
    const on = llama.launchTuning(null, {
      backend: "cuda",
      cpus: 8,
      speculative: llama.speculativeDecision({ baseTokPerSec: 30, specTokPerSec: 40 }),
    });
    const a = args(on);
    expect(a.slice(a.indexOf("--spec-type"), a.indexOf("--spec-type") + 2)).toEqual([
      "--spec-type",
      "ngram-mod",
    ]);
    const off = llama.launchTuning(null, {
      backend: "cuda",
      cpus: 8,
      speculative: { enabled: false },
    });
    expect(args(off)).not.toContain("--spec-type");
  });
});
