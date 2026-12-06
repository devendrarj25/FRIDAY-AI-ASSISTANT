/** The 6 GB card note of the brain kit: printed only, never a skip, no note on a bigger card or a skipped brain env. */
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const kit = require_(path.resolve(import.meta.dirname, "../../scripts/setup-training.cjs")) as {
  vramHeadroomNote: (rows: unknown[], facts: unknown) => string | null;
};
const brain = [{ env: "friday-train-brain", status: "install" }];

describe("vramHeadroomNote", () => {
  it("warns on a 6 GB card that the display uses part of the video memory", () => {
    const note = kit.vramHeadroomNote(brain, { gpus: [{ vramTotalMb: 6144 }] });
    expect(note).toContain("6 GB card");
    expect(note).toContain("display");
  });
  it("says nothing on a bigger card, with no card, or when the brain env is skipped", () => {
    expect(kit.vramHeadroomNote(brain, { gpus: [{ vramTotalMb: 12288 }] })).toBeNull();
    expect(kit.vramHeadroomNote(brain, { gpus: [] })).toBeNull();
    expect(
      kit.vramHeadroomNote([{ env: "friday-train-brain", status: "skipped" }], {
        gpus: [{ vramTotalMb: 6144 }],
      }),
    ).toBeNull();
  });
});
