import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const place = require("../../scripts/place-build.cjs") as {
  packsMode: (
    env: Record<string, string>,
    pc: { ramGb?: number; freeDiskBytes?: number },
  ) => string;
};

describe("setup builds the derived packs on a 16 GB PC by default", () => {
  it("prefetch-models passes this PC's total RAM and free disk to buildPacks", () => {
    const src = fs.readFileSync(path.join(root, "scripts", "prefetch-models.cjs"), "utf8");
    const call = src.slice(src.indexOf("packs.buildPacks({"));
    expect(call.slice(0, 160)).toContain("ramGb: packRamGb");
    expect(call.slice(0, 160)).toContain("freeDiskBytes: packDiskBytes");
    expect(src).toContain("os.totalmem() / 1024 ** 3");
    expect(src).toContain("fs.statfsSync(root)");
  });

  it("the mode those numbers give: derived with 15.8 GB and 4 GB free, off otherwise", () => {
    expect(place.packsMode({}, { ramGb: 15.8, freeDiskBytes: 5e9 })).toBe("derived");
    expect(place.packsMode({}, { ramGb: 15.8, freeDiskBytes: 1e9 })).toBe("off");
    expect(place.packsMode({}, { ramGb: 8, freeDiskBytes: 50e9 })).toBe("off");
    expect(place.packsMode({}, {})).toBe("off");
  });
});
