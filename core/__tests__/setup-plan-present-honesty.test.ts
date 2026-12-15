/**
 * Plan, ledger and closing consistency of `npm run setup` (Windows UNVERIFIED, Linux unit tests only): the plan says
 * `present` for the GPU libraries the ledger already verified, the WHY of a model names the place the WHERE column
 * names, the packs row nets only what still downloads, and the closing counts stages verified earlier as KEPT.
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const hw = require_("../../electron/hardware.cjs") as {
  hardwareFacts: (raw: unknown, deps?: any) => any;
};
const plan = require_("../../electron/setup-plan.cjs") as {
  buildSetupPlan: (f: any, d?: any) => any;
};
const models = require_("../../scripts/prefetch-models.cjs") as {
  planItems: (p: any) => Array<{ item: string; choice: string; why: string }>;
  getsLines: (p: any, o?: any) => string[];
};
const stamp = require_("../../scripts/verified-stamp.cjs");
const notices = require_("../../scripts/setup-notices.cjs");
const readiness = require_("../../scripts/setup-readiness.cjs");

function rtxFacts() {
  return hw.hardwareFacts(
    {
      platform: "win32 10.0.26300",
      arch: "x64",
      cpu: { model: "Core i7", cores: 16, threads: 16, physicalCores: 8 },
      memory: { totalGb: 16, freeGb: 10 },
      disk: { freeGb: 300 },
      drives: [],
      gpus: [
        {
          vendor: "nvidia",
          name: "NVIDIA GeForce RTX 2060",
          vramTotalMb: 6144,
          vramKnown: true,
          vramUsedMb: null,
          vramSource: "nvidia-smi",
          driver: "581.80",
          computeCap: "7.5",
        },
      ],
      cuda: { driverAvailable: true, driverCudaVersion: "13.0" },
      capabilities: {
        cpu: { avx2: true, avx: true, avx512: false },
        vm: { isVirtual: false },
        power: { batteryPresent: false, onAc: true },
        network: { online: true },
        vulkan: { loaderPresent: true, driverCount: 1 },
      },
    },
    { freeRamGb: 10 },
  );
}

describe("G4: the GPU libraries the ledger verified are present in the plan", () => {
  it("installed['cuda-libs'] and the ORT libs id turn install into present and cost no bytes", () => {
    const f = rtxFacts();
    const before = plan.buildSetupPlan(f, {});
    const ortId = before.packages.ortLibs.id;
    expect(before.packages.cudaLibs.action).toBe("install");
    expect(before.packages.ortLibs.action).toBe("install");
    const after = plan.buildSetupPlan(f, { installed: { "cuda-libs": true, [ortId]: true } });
    expect(after.packages.cudaLibs.action).toBe("present");
    expect(after.packages.ortLibs.action).toBe("present");
    expect(after.download.totalBytes).toBeLessThan(before.download.totalBytes);
    const rows = models.planItems(after);
    expect(rows.find((r) => r.item === "CUDA libraries")?.choice).toBe("present");
    expect(rows.find((r) => r.item === ortId)?.choice).toBe("present");
  });
});

describe("G5: the WHY names the place the WHERE column names", () => {
  const chat = (device: string) => ({
    action: "pull",
    tag: "qwen3.5:9b",
    tier: "gpu-6",
    fastModel: { tag: "qwen3.5:2b", sizeGb: 2.7, device: "gpu" },
    bestModel: { tag: "qwen3.5:9b", sizeGb: 6.6, quant: "Q4_K_M", device },
    installedTags: [],
  });
  it.each([
    ["hybrid", "on the GPU and CPU", "GPU+CPU"],
    ["split", "on the GPU and CPU", "GPU+CPU"],
    ["gpu", "on the GPU", "GPU"],
    ["cpu", "on the CPU", "CPU"],
  ])("%s", (device, words, where) => {
    const rows = models.planItems({ pc: {}, chat: chat(device), download: { totalBytes: 0 } });
    expect(rows.find((r) => r.item === "Chat best")?.why).toContain(`Q4_K_M ${words}`);
    const table = models.getsLines(
      { pc: {}, chat: chat(device), download: { totalBytes: 1e9 } },
      { width: 100 },
    );
    expect(table.join("\n")).toMatch(new RegExp(`qwen3.5:9b\\s+${where.replace("+", "\\+")}\\s`));
  });
});

describe("G7: the packs row nets only what still downloads", () => {
  it("a held pick does not shrink the packs row", () => {
    const p = {
      pc: { online: true },
      download: { totalBytes: 9.6e9 },
      chosen: [
        { role: "fast", pick: "a", where: "GPU", sizeBytes: 2.7e9, fetchBytes: 0 },
        { role: "best", pick: "b", where: "CPU", sizeBytes: 6.6e9, fetchBytes: 6.6e9 },
      ],
    };
    const text = models.getsLines(p, { width: 100 }).join("\n");
    expect(text).toMatch(/Packs and tools[^\n]*3\.0 GB/);
  });
  it("the closing table keeps the packs row of the plan after the picks became held", () => {
    // Setup recorded the total when both picks still fetched (9.3 GB of 12.9 GB); at the end they are held (fetchBytes 0).
    const p = {
      pc: { online: true },
      download: { totalBytes: 12.9e9, picksFetchBytes: 9.3e9 },
      chosen: [
        { role: "fast", pick: "a", where: "GPU", sizeBytes: 2.7e9, fetchBytes: 0 },
        { role: "best", pick: "b", where: "CPU", sizeBytes: 6.6e9, fetchBytes: 0 },
      ],
    };
    const text = models.getsLines(p, { width: 100 }).join("\n");
    expect(text).toMatch(/Packs and tools[^\n]*3\.6 GB/);
    expect(text).not.toMatch(/Packs and tools[^\n]*1[0-9]\.[0-9] GB/);
  });
  it("buildSetupPlan marks a held model fetchBytes 0", () => {
    const f = rtxFacts();
    const first = plan.buildSetupPlan(f, {});
    const tags = first.chat.chosen.map((r: any) => r.pick);
    const held = plan.buildSetupPlan(f, { installedModels: [{ name: tags[0] }] });
    const row = held.chosen.find((r: any) => r.pick === tags[0]);
    expect(row.fetchBytes).toBe(0);
    const open = first.chosen.find((r: any) => r.pick === tags[0]);
    expect(open.fetchBytes).toBe(open.sizeBytes);
  });
});

describe("G6: stages verified earlier count KEPT with their real number", () => {
  it("a stamp with its own fingerprint and counts is read and reported kept", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-g6-"));
    try {
      const now = Date.now();
      const ago = now - 60 * 60000;
      for (const [name, kept] of [
        ["agent-tools", 45],
        ["gpu-libs", 2],
        ["engines", 2],
      ] as const)
        stamp.record(name, {
          root,
          now: ago,
          fingerprint: "custom-" + name,
          counts: { installed: 0, kept },
        });
      const got = stamp.readStamps({ root, now, trustFingerprint: true });
      expect(got["agent-tools"].counts.kept).toBe(45);
      expect(stamp.readStamps({ root, now })["agent-tools"]).toBeUndefined();
      const run = notices.readRun({ root, since: new Date(now - 5 * 60000).toISOString(), now });
      const model = notices.resultModel({ ...run, now });
      const row = (name: string) => model.stages.find((r: any) => r.name === name);
      expect(row("Agent tools")?.kept).toBe(45);
      expect(row("GPU libraries")?.kept).toBe(2);
      expect(row("Model runners")?.kept).toBe(2);
      expect(row("Agent tools")?.done).toBe(0);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("G6b: the closing names what the interrupted run fetched", () => {
  it("splits the shortfall into the earlier run and what was already here", () => {
    const lines = readiness.detailLines({
      planned: 26.1e9,
      bytes: 21.5e9,
      earlierBytes: 3.1e9,
      width: 100,
    });
    const text = lines.join(" ").replace(/\s+/g, " ");
    expect(text).toContain("3.1 GB was fetched by the interrupted run before this one");
    expect(text).toContain("1.5 GB was already on this PC");
  });
  it("says nothing of an earlier run when there was none", () => {
    const text = readiness.detailLines({ planned: 26.1e9, bytes: 21.5e9, width: 100 }).join(" ");
    expect(text).not.toContain("interrupted run");
  });
});
