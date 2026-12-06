/**
 * Review fixes of the chat planner: a mixture of experts on a split placement is costed the way its runtime
 * (`--n-cpu-moe all`) runs it, the usable RAM never shrinks for a bigger PC (also between grid points, at the speech
 * cap steps), and a malformed GGUF header cannot make the reader fetch a huge range.
 * Pure facts in, plan out: no hardware, no network, no date.
 */
import { describe, expect, it, afterAll } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { seedResolved } from "./helpers/resolved-fixture";

const resolvedFixture = seedResolved();
afterAll(() => resolvedFixture.restore());

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const plan = require_(path.join(root, "electron/setup-plan.cjs"));
const gguf = require_(path.join(root, "electron/gguf-header.cjs"));
const voice = require_(path.join(root, "electron/voice-weights.cjs"));
const table = JSON.parse(readFileSync(path.join(root, "config/chat-tiers.json"), "utf8"));

const card = (vramGb: number, ramGb: number) => ({
  vramGb,
  vramFreeGb: vramGb - 0.5,
  ramGb,
  ramFreeGb: ramGb - 2,
  diskFreeGb: 500,
  gpuVendor: "nvidia",
  gpuName: "Test NVIDIA card",
  gpus: [
    {
      vendor: "nvidia",
      name: "Test NVIDIA card",
      vramGb,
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
  power: { batteryPresent: false, onAc: true },
  health: { level: "ok", reasons: [] },
});

describe("a mixture of experts on a split placement is costed as its runtime runs it", () => {
  it("keeps every expert in RAM: the card holds only the shared share, the RAM need is the expert weights", () => {
    const p = plan.chatModelFor(card(12, 64));
    expect(p.device).toBe("hybrid");
    expect(p.runtime.nCpuMoe).toBe("all");
    const shared = table.rules.placement.moeSharedShare;
    expect(p.placement.gpuShare).toBeCloseTo(shared, 6);
    // the whole model sits in the plan's memory: the experts in RAM, so the split is far from the old half-and-half
    expect(p.memory.needGb).toBeGreaterThan(30);
    expect(p.memory.spareGb).toBeGreaterThanOrEqual(0);
    expect(p.placement.gpuShare).toBeLessThan(0.2);
  });

  it("does not claim a MoE split fits a PC whose RAM cannot hold the experts", () => {
    const p = plan.chatModelFor(card(12, 16));
    expect(p.tag).not.toMatch(/35b-a3b/);
  });

  it("a dense model keeps its layer split by the weights that fit the card", () => {
    const p = plan.chatModelFor(card(6, 16));
    expect(p.runtime.nCpuMoe).toBeNull();
    if (p.device === "hybrid")
      expect(p.placement.gpuShare).toBeGreaterThan(table.rules.placement.moeSharedShare);
  });
});

describe("usable RAM never shrinks for a bigger PC", () => {
  const rules = table.rules;
  it("is non-decreasing across every speech cap step, also between grid points", () => {
    const edges = (voice.SPEECH_CAP_STEPS as number[][]).map((s) => s[0] as number);
    expect(edges.length).toBeGreaterThan(0);
    for (const e of edges) {
      const below = plan.usableRamFor(e - 0.05, rules);
      const at = plan.usableRamFor(e, rules);
      expect(at).toBeGreaterThanOrEqual(below - 1e-9);
    }
    let prev = -Infinity;
    for (let r = 14; r <= 64; r += 0.05) {
      const v = plan.usableRamFor(Math.round(r * 100) / 100, rules);
      expect(v).toBeGreaterThanOrEqual(prev - 1e-9);
      prev = v;
    }
  });
});

describe("a malformed GGUF header is refused without a big read", () => {
  const u32 = (n: number) => {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(n);
    return b;
  };
  const u64 = (n: bigint) => {
    const b = Buffer.alloc(8);
    b.writeBigUInt64LE(n);
    return b;
  };
  const str = (s: string) => Buffer.concat([u64(BigInt(s.length)), Buffer.from(s)]);
  const header = (...kv: Buffer[]) =>
    Buffer.concat([u32(0x46554747), u32(3), u64(0n), u64(BigInt(kv.length)), ...kv]);

  it("rejects a string-array element of implausible length at once", () => {
    const entry = Buffer.concat([str("general.tags"), u32(9), u32(8), u64(1n), u64(1n << 40n)]);
    expect(() => gguf.parseGgufHeader(header(entry))).toThrow(/implausibly long/);
  });

  it("returns null without a second range request when a header needs more than the read may fetch", async () => {
    const entry = Buffer.concat([str("general.name"), u32(8), u64(1n << 30n)]);
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      return new Response(header(entry), { status: 206 });
    };
    const facts = await gguf.readGgufFacts({ url: "https://example.invalid/m.gguf", fetchImpl });
    expect(facts).toBeNull();
    expect(calls).toBeLessThanOrEqual(1);
  });
});
