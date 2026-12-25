/**
 * Fix voice and the GPU block (electron/voice-repair.cjs): a block that is not a CUDA library failing to load (a native
 * fault, two unexplained crashes in a row) is cleared and the card is tried again without the 1 GB library reinstall;
 * a cuda-libs block still repairs the libraries first; and speech that stays on the processor gets its own ear queued
 * (small, and base for the language cue) when it is missing. Fake hooks: no Python, no download, no GPU.
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const { repairVoice } = require_("../../electron/voice-repair.cjs") as {
  repairVoice: (
    request: Record<string, unknown>,
    deps: Record<string, unknown>,
  ) => Promise<{ ok: boolean; results?: Array<Record<string, unknown>> }>;
};

function deps(
  log: string[],
  block: { kind: string; cause?: string } | null,
  queued: string[] = [],
) {
  return {
    stt: {
      cudaBlocked: () => (block ? block.cause || "blocked" : ""),
      cudaBlockInfo: () =>
        block ? { at: "2030-01-01T00:00:00Z", cause: "x", kind: block.kind } : null,
      lastExitCause: () => "",
      clearCudaBlock: () => log.push("clear-block"),
      install: async (options: { keepCudaBlock?: boolean }) => {
        log.push(options.keepCudaBlock ? "install:keep-block" : "install");
        return { ok: true };
      },
      repairWeights: async () => ({ ok: true }),
      ensureCpuEar: () => {
        log.push("cpu-ear");
        return { queued };
      },
    },
    neuralVoice: { status: async () => ({ available: true }), install: async () => ({ ok: true }) },
    cudaLibs: async () => {
      log.push("cuda-libs");
      return { ok: true };
    },
    verify: async () => ({ ok: true }),
  };
}

const notes = (result: { results?: Array<Record<string, unknown>> }) =>
  JSON.stringify(result.results ?? result);

describe("Fix voice and the GPU block", () => {
  it("a native-fault or repeat-unknown block is cleared without the CUDA library reinstall", async () => {
    for (const kind of ["native-fault", "repeat-unknown"]) {
      const log: string[] = [];
      const result = await repairVoice({ steps: ["engine"] }, deps(log, { kind }));
      expect(result.ok).toBe(true);
      expect(log).not.toContain("cuda-libs");
      expect(log.slice(0, 2)).toEqual(["clear-block", "install"]);
      expect(notes(result)).toContain(`the GPU block (${kind}) was cleared`);
    }
  });

  it("a cuda-libs block still repairs the CUDA libraries first", async () => {
    const log: string[] = [];
    await repairVoice({ steps: ["engine"] }, deps(log, { kind: "cuda-libs" }));
    expect(log[0]).toBe("cuda-libs");
  });

  it("queues the processor's own ear when it is missing and says so", async () => {
    const log: string[] = [];
    const result = await repairVoice({ steps: ["engine"] }, deps(log, null, ["small", "base"]));
    expect(log).toContain("cpu-ear");
    expect(notes(result)).toContain("downloading the CPU speech model (small, base)");
  });
});
