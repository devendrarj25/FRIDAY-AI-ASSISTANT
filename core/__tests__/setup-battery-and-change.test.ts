/**
 * Setup on a laptop: the chat model is essential and is not left unpulled because the PC is on battery, the plan table
 * and the printed Ollama settings name the same context window, and "This PC since setup" compares only stable
 * hardware facts that both runs measured.
 */
import { describe, expect, it, afterAll } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";
import { seedResolved } from "./helpers/resolved-fixture";

const resolvedFixture = seedResolved();
afterAll(() => resolvedFixture.restore());

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const plan = require_(path.join(root, "electron/setup-plan.cjs"));
const probes = require_(path.join(root, "scripts/doctor-probes.cjs"));
const prefetch = require_(path.join(root, "scripts/prefetch-models.cjs"));

const PIN = {
  kind: "pinned",
  version: "1",
  tag: "b1",
  assets: [
    {
      name: "llama-b1-bin-win-cpu-x64.zip",
      url: "https://example.invalid/x.zip",
      bytes: 1,
      sha256: "a".repeat(64),
    },
  ],
};
const deps = () => ({ llamaPin: PIN });
type Facts = Record<string, any>;
const laptop = (extra: Facts = {}): Facts => ({
  vramGb: 6,
  vramFreeGb: 5.2,
  ramGb: 15.8,
  ramFreeGb: 9,
  diskFreeGb: 200,
  gpuVendor: "nvidia",
  gpuName: "RTX 2060",
  gpus: [
    {
      vendor: "nvidia",
      name: "RTX 2060",
      vramGb: 6,
      vramCapped: false,
      driver: "576.80",
      integrated: false,
      unifiedMemory: false,
      computeCap: 7.5,
    },
  ],
  cudaReady: true,
  driverVersion: "576.80",
  cpuClass: "mid",
  arch: "x64",
  cpu: { avx2: true, avx512: false },
  vulkan: true,
  cuda: { driverCuda: "12.6", cublas12: false, cudnn9: false, runtimeFilesFound: false },
  network: { online: true, metered: false },
  power: { batteryPresent: true, onAc: false },
  health: { level: "ok", reasons: [] },
  modelDrive: { media: "ssd" },
  ...extra,
});

describe("battery does not leave the essential chat model unpulled", () => {
  it("a laptop on battery, online and not metered, pulls the tier chat model; the big extras still wait", () => {
    const p = plan.buildSetupPlan(laptop(), deps());
    expect(p.chat.action).toBe("pull");
    expect(p.chat.deferReason).toBeUndefined();
    expect(p.packages.cudaLibs.action).toBe("defer");
    expect(p.packages.cudaLibs.deferReason).toMatch(/battery/);
  });

  it("a metered line and an offline PC still defer the chat model", () => {
    const metered = plan.buildSetupPlan(
      laptop({ network: { online: true, metered: true } }),
      deps(),
    );
    expect(metered.chat.action).toBe("defer");
    expect(metered.chat.deferReason).toMatch(/metered/);
    const offline = plan.buildSetupPlan(laptop({ network: { online: false } }), deps());
    expect(offline.chat.action).toBe("defer");
  });

  it("a desktop without a battery, or with an unknown power state, is never on battery", () => {
    for (const power of [
      { batteryPresent: false, onAc: true },
      { batteryPresent: true, onAc: null },
      {},
    ]) {
      const p = plan.buildSetupPlan(laptop({ power }), deps());
      expect(p.pc.onBattery).toBe(false);
      expect(p.chat.action).toBe("pull");
    }
  });
});

describe("the plan table and the Ollama settings line name one context window", () => {
  it("prints the plan's window, not the recorded config default", () => {
    const p = plan.buildSetupPlan(laptop({ power: { batteryPresent: false, onAc: true } }), deps());
    expect(p.chat.numCtx).toBeGreaterThan(8192);
    // the recorded Ollama options carry the plan's window too (the config default 8192 is only the fallback)
    expect(p.chat.settings.options.num_ctx).toBe(p.chat.numCtx);
    const lines: string[] = [];
    prefetch.chatTargets(p.chat, (l: string) => lines.push(l), []);
    const settings = lines.find((l) => /Ollama settings for/.test(l)) || "";
    expect(settings).toContain(`context ${p.chat.numCtx},`);
    expect(settings).not.toContain("context 8192");
  });
});

describe("This PC since setup ignores what changes during a run", () => {
  const record = (pc: Facts) => ({ fingerprint: "aaa", at: "2026-12-05T10:00:00Z", pc });
  const pcOf = (f: Facts) => plan.buildSetupPlan(f, deps()).pc;

  it("a probe that did not answer, memory rounding, the line and the power state are not a change", () => {
    const before = pcOf(laptop());
    const now = pcOf(
      laptop({
        ramGb: 15.7,
        cpuClass: null,
        modelDrive: null,
        gpus: [],
        network: { online: false },
        power: { batteryPresent: true, onAc: true },
        ramFreeGb: 1,
        diskFreeGb: 3,
      }),
    );
    expect(plan.changedFacts(before, now)).toEqual([]);
    expect(probes.setupChangedRow(record(before), "bbb", now)).toEqual({
      ok: true,
      found: "same PC as at setup (2026-12-05)",
    });
  });

  it("a really different PC is named", () => {
    const before = pcOf(laptop());
    const now = pcOf(laptop({ ramGb: 32, cpuClass: "high", modelDrive: { media: "hdd" } }));
    expect(plan.changedFacts(before, now)).toEqual(
      expect.arrayContaining(["memory", "processor class", "drive type"]),
    );
    const row = probes.setupChangedRow(record(before), "bbb", now);
    expect(row.ok).toBe(false);
    expect(row.found).toMatch(/changed since setup \(2026-12-05\): .*memory/);
    const card = pcOf(
      laptop({ gpus: [{ vendor: "amd", name: "RX 7600", vramGb: 8, integrated: false }] }),
    );
    expect(plan.changedFacts(before, card)).toContain("graphics card");
  });

  it("a graphics card that appears on a PC recorded with none is a change; one that vanishes may be a probe that did not answer", () => {
    const none = pcOf(laptop({ gpus: [] }));
    const card = pcOf(
      laptop({ gpus: [{ vendor: "nvidia", name: "RTX 2060", vramGb: 6, integrated: false }] }),
    );
    expect(plan.changedFacts(none, card)).toContain("graphics card");
    expect(plan.changedFacts(card, none)).not.toContain("graphics card");
    // an old record with no card list at all says nothing about graphics
    expect(plan.changedFacts({ ramGb: 16 }, card)).not.toContain("graphics card");
  });

  it("without the recorded PC it falls back to the fingerprint", () => {
    expect(probes.setupChangedRow({ fingerprint: "a" }, "b")?.ok).toBe(false);
    expect(probes.setupChangedRow({ fingerprint: "a" }, "a")?.ok).toBe(true);
    expect(probes.setupChangedRow({}, "a")).toBeNull();
    expect(() => plan.changedFacts(null, undefined)).not.toThrow();
  });
});
