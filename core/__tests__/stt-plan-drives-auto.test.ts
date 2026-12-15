/**
 * FRIDAY · Auto listens with the size this PC's plan chose (the audit's first finding: the plan said turbo on a CUDA card or
 * base on a weak CPU while Auto always loaded small, and the Doctor and the picker named the plan's size).
 */
import { describe, expect, it } from "vitest";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const install = require_(path.resolve(process.cwd(), "electron/voice-install.cjs"));
const weights = require_(path.resolve(process.cwd(), "electron/voice-weights.cjs"));

const boot = (input: Record<string, unknown>) => install.bootModel({ requested: "auto", ...input });

describe("bootModel with a plan", () => {
  it("uses the planned size when it is on disk", () => {
    const r = boot({ planned: "large-v3-turbo", installed: ["small", "large-v3-turbo"] });
    expect(r.model).toBe("large-v3-turbo");
    expect(r.upgrade).toBeNull();
  });

  it("uses the largest installed size that does not pass the plan, and names the plan as the upgrade", () => {
    const r = boot({ planned: "large-v3-turbo", installed: ["base", "small"] });
    expect(r.model).toBe("small");
    expect(r.upgrade).toBe("large-v3-turbo");
  });

  it("never passes the plan: a weak PC planned for base listens with base even when small is on disk", () => {
    const r = boot({ planned: "base", installed: ["base", "small"] });
    expect(r.model).toBe("base");
    expect(r.upgrade).toBeNull();
  });

  it("starts on a quick size when nothing that fits is on disk", () => {
    const r = boot({ planned: "large-v3-turbo", installed: [] });
    expect(r.model).toBe("base");
    expect(r.upgrade).toBe("large-v3-turbo");
    expect(boot({ planned: "base", installed: [] }).model).toBe("base");
  });

  it("an installed size above the plan is not used while a smaller one fits", () => {
    expect(boot({ planned: "small", installed: ["small", "large-v3"] }).model).toBe("small");
  });

  it("without a plan the older rules stand, and a locked size or a failed load still wins", () => {
    expect(boot({ baseCached: true, smallCached: true }).model).toBe("small");
    expect(
      install.bootModel({ requested: "medium", planned: "base", installed: ["base"] }).model,
    ).toBe("medium");
    expect(
      boot({ planned: "small", installed: ["small"], failed: true, baseCached: true }).model,
    ).toBe("base");
  });

  it("every size the plan can name is one bootModel knows", () => {
    for (const size of Object.keys(weights.STT_CATALOG)) {
      expect(boot({ planned: size, installed: [size] }).model).toBe(size);
    }
  });
});
