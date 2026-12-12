/**
 * PC facts are SENSITIVE: a turn that hands them to a model is marked private (local models only), and the engine
 * reads that mark into the private route. Decoy values are built from parts so no real name sits in the source.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { coreBrain } from "../../src/lib/friday/brain/core-brain";
import { PC_FACTS_HEADER } from "../../src/lib/friday/brain/pc-awareness";

const decoyCard = ["Decoy", "GPU", "9000"].join(" ");
const bridge = {
  hardwareFacts: async () => ({
    ok: true,
    facts: {
      gpus: [{ vendor: "x", name: decoyCard, vramGb: 12, vramCapped: false, driver: null }],
      cudaReady: false,
      ramGb: 16,
      ramFreeGb: 8,
      npu: false,
    },
  }),
};

afterEach(() => vi.unstubAllGlobals());

describe("PC facts stay on this PC", () => {
  it("marks a turn that carries them private and live, so it is neither cloud-bound nor learned", async () => {
    vi.stubGlobal("window", { friday: bridge });
    const cognition = await coreBrain.cognize("what gpu do I have", {
      mode: "manual",
      allowTools: false,
    });
    expect(cognition.privateFacts).toBe(true);
    expect(cognition.liveContext).toBe(true);
    expect(cognition.notes.join(" ")).toMatch(/PC facts attached as SENSITIVE/);
    expect(JSON.stringify(cognition)).toContain(PC_FACTS_HEADER.slice(0, 30));
  });

  it("leaves an ordinary turn unmarked", async () => {
    vi.stubGlobal("window", { friday: bridge });
    const cognition = await coreBrain.cognize("tell me a short joke", {
      mode: "manual",
      allowTools: false,
    });
    expect(cognition.privateFacts).toBeUndefined();
  });

  it("is read by the engine into the private route, beside the attachment screen", () => {
    const engine = readFileSync(resolve(__dirname, "../../src/lib/friday/brain-engine.ts"), "utf8");
    expect(engine).toMatch(/cognition\.privateFacts === true/);
    expect(engine).toMatch(/this\.privateRuns\.set\(run\.id, ownerText\)/);
  });
});
