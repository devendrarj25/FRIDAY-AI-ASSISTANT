/**
 * Step 10 on a slow line or a tight disk: the Full kit waits for the owner with its size, the time it would take and the
 * repair command, instead of being the last, largest download of setup. The Lite kit, a named env, the owner's switch and a
 * run by hand still install. Pure: the line and the disk are injected.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const kit = require_(path.resolve(import.meta.dirname, "../../scripts/setup-training.cjs"));

const full = { name: "friday-train-voice", kit: "full", sizeBytes: 3_000_000_000 };
const lite = { name: "friday-train-lite", kit: "lite", sizeBytes: 100_000_000 };
const roomy = { freeBytes: 500e9 };
const inSetup = { mode: "auto", inSetup: true };

describe("a Full kit that waits", () => {
  it("waits on a slow or crawl line, with its size, an ETA and the repair command", () => {
    const why = kit.deferReason(full, roomy, {
      ...inSetup,
      line: { tier: "slow", bps: 500_000 },
    });
    expect(why).toContain("deferred on this slow line");
    expect(why).toContain("about 1 h 40 min");
    expect(why).toContain("npm run setup:training");
    expect(kit.deferReason(full, roomy, { ...inSetup, line: { tier: "crawl", bps: 0 } })).toContain(
      "crawl line",
    );
  });

  it("waits on a tight disk", () => {
    const why = kit.deferReason(
      full,
      { freeBytes: 20e9 },
      { ...inSetup, line: { tier: "fast", bps: 5e7 } },
    );
    expect(why).toContain("the disk would be left tight");
    expect(why).toContain("npm run setup:training");
  });

  it("installs on a good line with room, and never defers the Lite kit", () => {
    expect(kit.deferReason(full, roomy, { ...inSetup, line: { tier: "fast", bps: 5e7 } })).toBe("");
    expect(
      kit.deferReason(lite, { freeBytes: 1e9 }, { ...inSetup, line: { tier: "crawl", bps: 1 } }),
    ).toBe("");
  });

  it("installs when named, forced, run by hand, or asked for with --now", () => {
    const slow = { tier: "crawl", bps: 1 };
    expect(kit.deferReason(full, roomy, { mode: "force", inSetup: true, line: slow })).toBe("");
    expect(kit.deferReason(full, roomy, { mode: "auto", inSetup: false, line: slow })).toBe("");
    expect(kit.deferReason(full, roomy, { ...inSetup, line: slow, now: true })).toBe("");
  });

  it("says no ETA for a line nobody measured", () => {
    expect(kit.etaText(1e9, 0)).toBe("");
    expect(kit.etaText(1e9, 1e6)).toBe("about 17 min");
  });
});
