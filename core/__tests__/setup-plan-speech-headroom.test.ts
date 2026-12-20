/**
 * Chat and speech share the card: when the voice plan puts the speech ear on the GPU, the chat plan keeps the display's
 * reserve plus that ear free at run time (Core's --fit-target and Ollama's GPU overhead), so the ear never has to step
 * down to a size that is not installed because the chat model filled the card. The pick itself is unchanged, and a
 * bigger card never gets a smaller chat model. Pure facts in, plan
 * out: no hardware, no network, no real disk, no date.
 */
import { afterAll, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { seedResolved } from "./helpers/resolved-fixture";

const resolvedFixture = seedResolved();
afterAll(() => resolvedFixture.restore());

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const plan = require_(path.join(root, "electron/setup-plan.cjs"));
const governor = require_(path.join(root, "electron/resource-governor.cjs"));
const table = JSON.parse(readFileSync(path.join(root, "config/chat-tiers.json"), "utf8"));

type Facts = Record<string, any>;
const card = (vramGb: number, ramGb = 16): Facts => ({
  vramGb,
  vramFreeGb: vramGb - 0.5,
  ramGb,
  ramFreeGb: ramGb - 4,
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
  power: { batteryPresent: true, onAc: true },
  health: { level: "ok", reasons: [] },
});

describe("speech VRAM in the card headroom", () => {
  it("the ear's figure comes from the table by size class, and only when the voice plan runs it on the GPU", () => {
    const rules = table.rules;
    expect(
      plan.speechVramOf({ planned: true, sttDevice: "cuda", sttSize: "large-v3-turbo" }, rules),
    ).toBe(table.rules.budget.gpuHeadroom.speechVramGb.large);
    expect(plan.speechVramOf({ planned: true, sttDevice: "cuda", sttSize: "small" }, rules)).toBe(
      table.rules.budget.gpuHeadroom.speechVramGb.small,
    );
    expect(
      plan.speechVramOf({ planned: true, sttDevice: "cpu", sttSize: "large-v3-turbo" }, rules),
    ).toBe(0);
    expect(plan.speechVramOf({ planned: false }, rules)).toBe(0);
  });

  it("the table's ear figures are the int8 figures of the kernel's EAR_VRAM_GB", () => {
    const stt = readFileSync(path.join(root, "kernel/stt.py"), "utf8");
    const figure = (cls: string) =>
      Number(new RegExp(`\\("${cls}", "int8_float16"\\): ([0-9.]+)`).exec(stt)?.[1]);
    expect(table.rules.budget.gpuHeadroom.speechVramGb.large).toBe(figure("large"));
    expect(table.rules.budget.gpuHeadroom.speechVramGb.small).toBe(figure("small"));
  });

  it("a 6 GB card with the ear on it keeps the display reserve plus the ear free at run time, without a smaller pick", () => {
    const ear = table.rules.budget.gpuHeadroom.speechVramGb.large;
    const display = governor.displayReserveMb(6 * 1024) / 1024;
    const head = plan.gpuHeadroomFor(6, table.rules, null, ear);
    expect(head).toBeGreaterThanOrEqual(display + ear - 0.01);
    expect(head).toBeGreaterThan(plan.gpuHeadroomFor(6, table.rules));
    const withEar = plan.chatModelFor(card(6), { speechVramGb: ear });
    const without = plan.chatModelFor(card(6));
    // The same model in the same place: the ear costs the chat model a few layers at run time, never its pick.
    expect({ tag: withEar.tag, device: withEar.device }).toEqual({
      tag: without.tag,
      device: without.device,
    });
    expect(without.device).not.toBe("cpu");
    expect(withEar.runtime.fitTargetMb).toBe(Math.round(head * 1024));
    expect(without.runtime.fitTargetMb).toBe(
      Math.round(plan.gpuHeadroomFor(6, table.rules) * 1024),
    );
    expect(withEar.runtime.fitTargetMb).toBeGreaterThan(without.runtime.fitTargetMb);
  });

  it("with the same ear, a bigger card never plans a smaller chat model or less usable memory", () => {
    const ear = table.rules.budget.gpuHeadroom.speechVramGb.large;
    let lastUsable = -Infinity;
    let lastQuality = -Infinity;
    for (const vram of [4, 6, 8, 10, 12, 16, 24]) {
      const usable = vram - plan.gpuHeadroomFor(vram, table.rules, null, ear);
      expect(usable).toBeGreaterThanOrEqual(lastUsable);
      lastUsable = usable;
      const p = plan.chatModelFor(card(vram), { speechVramGb: ear });
      const q = p.tag ? (plan.qualityOf(p.tag, table) ?? -1) : -2;
      expect(q, `${vram} GB`).toBeGreaterThanOrEqual(lastQuality);
      lastQuality = q;
    }
  });

  it("the whole plan hands the voice plan's ear to the chat plan (after the voice plan, every re-plan)", () => {
    const src = readFileSync(path.join(root, "electron/setup-plan.cjs"), "utf8");
    const pass = src.slice(src.indexOf("let voicePlan = planVoice(f, deps, first, pk);"));
    expect(pass.slice(0, 900)).toContain(
      "const speechVramGb = speechVramOf(voicePlan, loadTiers(deps)?.rules);",
    );
    expect(pass.slice(0, 900)).toMatch(/let chatPlan = planChat\(f, deps, \{[^}]*speechVramGb,/);
    expect(pass.slice(0, 2400)).toContain(
      "speechVramGb: speechVramOf(voicePlan, loadTiers(deps)?.rules)",
    );
  });
});
