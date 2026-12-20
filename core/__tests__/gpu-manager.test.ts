/**
 * The GPU manager: one state with reason codes, the per-app Windows preference parsed the way Windows writes it,
 * the Graphics/Compute choice read before the app is ready, and the placement policy. Fixture adapters and registry
 * text only: no real card, no date, no registry.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const gm = require_("../../electron/gpu-manager.cjs");
const pref = require_("../../electron/gpu-preference.cjs");
const guide = require_("../../electron/permission-guide.cjs");
const residency = require_("../../electron/model-residency.cjs");
const read = (rel: string) => fs.readFileSync(path.join(__dirname, "..", "..", rel), "utf8");

const DISCRETE = { name: "Fixture RTX 8GB", vendor: "nvidia", integrated: false, vramGb: 8 };
const INTEGRATED = { name: "Fixture Integrated", vendor: "intel", integrated: true, vramGb: null };
const compute = (gpu: unknown) => ({ gpu });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "friday-gpu-"));

describe("the Windows graphics preference", () => {
  const exe = "C:\\Program Files\\FRIDAY\\App\\FRIDAY.exe";
  it("compares paths without regard to case, slashes or 8.3 names", () => {
    expect(pref.samePath(exe, exe.toLowerCase())).toBe(true);
    expect(pref.samePath(exe, exe.replace(/\\/g, "/"))).toBe(true);
    expect(pref.samePath("C:\\PROGRA~1\\FRIDAY\\App\\FRIDAY.exe", exe)).toBe(true);
    expect(pref.samePath("\\\\?\\" + exe, exe)).toBe(true);
    expect(pref.samePath(exe, "C:\\Program Files\\Other\\App\\FRIDAY.exe")).toBe(false);
    expect(pref.samePath("", exe)).toBe(false);
  });
  it("parses 0, 1 and 2 and tells not-found from Let Windows decide", () => {
    const out = (value: string, name = exe) =>
      `HKEY_CURRENT_USER\\x\n    ${name}    REG_SZ    GpuPreference=${value};\n`;
    expect(pref.parsePreference(out("0"), exe)).toEqual({ found: true, value: "0" });
    expect(pref.parsePreference(out("1", exe.toUpperCase()), exe)).toEqual({
      found: true,
      value: "1",
    });
    expect(pref.parsePreference(out("2", exe.replace(/\\/g, "/")), exe)).toEqual({
      found: true,
      value: "2",
    });
    expect(pref.parsePreference(out("2", "C:\\Other\\a.exe"), exe).found).toBe(false);
    expect(pref.parsePreference("", exe).found).toBe(false);
  });
  it("is off only for Power saving on a discrete-compute PC, never for not set or Let Windows decide", () => {
    const set = (value: string) => ({ state: "set", value });
    expect(pref.rowIsOff({ preference: { state: "not-set" }, discreteCompute: true })).toBe(false);
    expect(pref.rowIsOff({ preference: set("0"), discreteCompute: true })).toBe(false);
    expect(pref.rowIsOff({ preference: set("2"), discreteCompute: true })).toBe(false);
    expect(pref.rowIsOff({ preference: set("1"), discreteCompute: false })).toBe(false);
    expect(pref.rowIsOff({ preference: set("1"), discreteCompute: true })).toBe(true);
    expect(pref.rowIsOff({ preference: { state: "not-set" }, faulted: true })).toBe(true);
  });
  it("the Doctor row is Ready for not set, a warning with the owner's fix for Power saving", () => {
    expect(pref.doctorRow({ state: "not-set" }, { adapters: 2, discrete: true }).status).toBe(
      "Ready",
    );
    const warn = pref.doctorRow({ state: "set", value: "1" }, { adapters: 2, discrete: true });
    expect(warn.status).toBe("Warning");
    expect(warn.fixable).toBe(true);
    expect(
      pref.doctorRow({ state: "set", value: "0" }, { adapters: 2, discrete: true }).detail,
    ).toContain("Let Windows decide");
    expect(pref.doctorRow({ state: "na" }, { adapters: 2 })).toBeNull();
  });
  it("writes only when the owner presses, and replaces Power saving only with replace", async () => {
    const calls: string[][] = [];
    const execFile = (
      _c: string,
      args: string[],
      _o: unknown,
      done: (e: unknown, out: string) => void,
    ) => {
      calls.push(args);
      done(null, args[0] === "query" ? `    ${exe}    REG_SZ    GpuPreference=1;\n` : "");
    };
    const base = { exe, execFile, platform: "win32", env: {} };
    expect((await pref.ensureHighPerformance(base)).changed).toBe(false);
    expect(calls.some((c) => c[0] === "add")).toBe(false);
    expect((await pref.ensureHighPerformance({ ...base, replace: true })).changed).toBe(true);
    expect(calls.some((c) => c[0] === "add")).toBe(true);
  });
  it("a portable run reads and writes nothing in the registry", async () => {
    const out = await pref.inspect({
      exe,
      execFile: () => {},
      platform: "win32",
      env: {},
      portable: true,
    });
    expect(out.state).toBe("na");
  });
});

describe("the merged GPU state", () => {
  const vram = (usedMb: number) => ({ totalMb: 8192, usedMb });
  it("names the adapter in use on a hybrid PC and filters virtual adapters", () => {
    const state = gm.buildState({
      facts: {
        gpus: [
          INTEGRATED,
          DISCRETE,
          { name: "Microsoft Basic Render Driver", vendor: "other", integrated: false },
        ],
      },
      compute: compute(DISCRETE),
      vram: vram(1024),
      preference: { state: "not-set" },
      mode: { graphics: "auto", compute: "auto" },
    });
    expect(state.adapters.map((a: { name: string }) => a.name)).toEqual([
      INTEGRATED.name,
      DISCRETE.name,
    ]);
    expect(state.compute.onGpu).toBe(true);
    expect(state.adapters.find((a: { inUse: boolean }) => a.inUse).name).toBe(DISCRETE.name);
    expect(state.fallback.active).toBe(false);
    expect(state.reasons).not.toContain("power-saving");
    expect(state.headline).toContain(DISCRETE.name);
    expect(state.needsOwner).toBe(false);
  });
  it("gives one human reason per fallback", () => {
    const base = {
      facts: { gpus: [DISCRETE] },
      compute: compute(DISCRETE),
      vram: vram(0),
      preference: { state: "na" },
    };
    const cpu = gm.buildState({ ...base, mode: { graphics: "auto", compute: "cpu" } });
    expect(cpu.fallback).toMatchObject({ active: true, code: "owner-cpu" });
    expect(cpu.fallback.text).toMatch(/Compute is set to CPU/);
    const none = gm.buildState({ facts: { gpus: [] }, compute: compute(null), mode: {} });
    expect(none.fallback.code).toBe("no-adapter");
    const integrated = gm.buildState({
      facts: { gpus: [INTEGRATED] },
      compute: compute(INTEGRATED),
      mode: {},
    });
    expect(integrated.fallback.code).toBe("integrated-only");
    // Unread video memory is a note, never a fallback: the card stays FRIDAY's and the engines place the layers.
    const unread = gm.buildState({ ...base, vram: null, mode: {} });
    expect(unread.compute.onGpu).toBe(true);
    expect(unread.fallback).toMatchObject({ active: false, code: "none", text: "" });
    expect(unread.reasons).toContain("vram-unread");
    expect(gm.REASON_TEXT["vram-unread"]).toMatch(/engines place models on the card themselves/);
    expect(gm.FALLBACK_CODES).not.toContain("vram-unread");
    const saving = gm.buildState({ ...base, preference: { state: "set", value: "1" }, mode: {} });
    expect(saving.reasons).toContain("power-saving");
    expect(saving.needsOwner).toBe(true);
    expect(saving.compute.onGpu).toBe(true);
    const portable = gm.buildState({
      ...base,
      preference: { state: "set", value: "1" },
      portable: true,
      mode: {},
    });
    expect(portable.reasons).not.toContain("power-saving");
    const fault = gm.buildState({ ...base, marker: { software: true }, mode: {} });
    expect(fault.reasons).toContain("driver-fault");
    expect(fault.rendering.software).toBe(true);
    expect(fault.needsOwner).toBe(true);
  });
  it("an AMD or Intel discrete card is not measured by nvidia-smi and is not called unread", () => {
    const amd = { name: "Fixture Radeon", vendor: "amd", integrated: false, vramGb: 12 };
    const state = gm.buildState({
      facts: { gpus: [amd] },
      compute: compute(amd),
      vram: null,
      mode: {},
    });
    expect(state.compute.onGpu).toBe(true);
    expect(state.reasons).not.toContain("vram-unread");
  });
  it("the permission row reads the merged state: on for Let Windows decide, off for the real problems", () => {
    const fine = guide.graphicsAnswer(
      gm.buildState({
        facts: { gpus: [DISCRETE] },
        compute: compute(DISCRETE),
        vram: vram(0),
        preference: { state: "set", value: "0" },
        mode: {},
      }),
    );
    expect(fine.state).toBe("on");
    expect(fine.detail).toContain("Fixture RTX 8GB is in use");
    const saving = guide.graphicsAnswer(
      gm.buildState({
        facts: { gpus: [DISCRETE] },
        compute: compute(DISCRETE),
        vram: vram(0),
        preference: { state: "set", value: "1" },
        mode: {},
      }),
    );
    expect(saving).toMatchObject({ state: "off", action: "use-fast-card" });
  });
});

describe("Graphics and Compute choices", () => {
  it("round-trips, repairs unknown words and defaults to Auto", () => {
    const dir = tmp();
    const file = gm.modeFile(dir);
    expect(gm.readMode({ file })).toEqual({ graphics: "auto", compute: "auto" });
    expect(gm.writeMode({ file, change: { graphics: "off" } }).mode).toEqual({
      graphics: "off",
      compute: "auto",
    });
    expect(gm.writeMode({ file, change: { compute: "cpu", graphics: "weird" } }).mode).toEqual({
      graphics: "auto",
      compute: "cpu",
    });
    expect(gm.readMode({ file })).toEqual({ graphics: "auto", compute: "cpu" });
    fs.rmSync(dir, { recursive: true, force: true });
  });
  it("migrates the old cosmetic toggle once, only while no file exists", () => {
    const file = gm.modeFile(tmp());
    expect(gm.readMode({ file, legacyGpuRender: false }).graphics).toBe("off");
    expect(gm.readMode({ file, legacyGpuRender: true }).graphics).toBe("auto");
  });
  it("decides rendering: Off is software, On ignores the fault marker, Auto follows it", () => {
    expect(
      gm.renderingDecision({ mode: { graphics: "off" }, markerSoftware: false }),
    ).toMatchObject({ software: true });
    expect(gm.renderingDecision({ mode: { graphics: "on" }, markerSoftware: true })).toMatchObject({
      software: false,
      forceHardware: true,
    });
    expect(
      gm.renderingDecision({ mode: { graphics: "auto" }, markerSoftware: true }),
    ).toMatchObject({ software: true, reason: "driver-fault" });
    expect(gm.renderingDecision({ mode: {}, markerSoftware: false }).software).toBe(false);
  });
  it("Compute feeds the speech flag", () => {
    expect(gm.sttCudaFor("gpu")).toBe("1");
    expect(gm.sttCudaFor("cpu")).toBe("0");
    expect(gm.sttCudaFor("auto")).toBe("");
  });
  it("the toggle changes the pre-ready decision (source contract)", () => {
    const pre = read("electron/pre-ready.cjs");
    expect(pre).toContain("gpuManager.readMode(");
    expect(pre).toContain("gpuManager.renderingDecision(");
    expect(pre).toContain(
      "if (!isHarness(env) && rendering.software) app.disableHardwareAcceleration();",
    );
    expect(pre).toContain("softwareMode: rendering.software");
    const main = read("electron/main.cjs");
    expect(main).toContain('ipcMain.handle("gpu:set-mode"');
    expect(main).toContain('ipcMain.handle("gpu:use-fast-card"');
    expect(main).toContain("gpuManagerApi().sttCudaFor(preReadyState.gpuMode.compute)");
    expect(main).toContain("...gpuManagerApi().kernelEnv({");
    for (const channel of [
      "gpu:state",
      "gpu:set-mode",
      "gpu:use-fast-card",
      "permissions:first-run-done",
    ]) {
      expect(read("electron/ipc-budget-table.cjs")).toContain(`"${channel}"`);
    }
    expect(read("electron/preload.cjs")).toContain(
      'gpuSetMode: (change) => ipcRenderer.invoke("gpu:set-mode", change)',
    );
  });
  it("the Windows preference is written only from the owner's button, never by the state read", () => {
    const main = read("electron/main.cjs");
    const state = main.slice(
      main.indexOf("async function gpuStateNow"),
      main.indexOf('ipcMain.handle("gpu:state"'),
    );
    expect(state).not.toContain("ensureHighPerformance");
    expect(state).not.toContain("applyGpuPreference");
  });
});

describe("placement and hysteresis", () => {
  const MB = 1024;
  it("keeps max(1 GB, 15%) free and caps at FRIDAY_MAX_VRAM_GB", () => {
    expect(gm.reserveMb(4 * MB)).toBe(MB);
    expect(gm.reserveMb(24 * MB)).toBe(Math.round(24 * MB * 0.15));
    const fits = gm.placementFor({ freeMb: 7 * MB, totalMb: 8 * MB, modelMb: 4 * MB, layers: 32 });
    expect(fits).toMatchObject({ decision: "gpu", gpuLayers: -1 });
    const partial = gm.placementFor({
      freeMb: 4 * MB,
      totalMb: 8 * MB,
      modelMb: 4 * MB,
      layers: 32,
    });
    expect(partial.decision).toBe("partial");
    expect(partial.gpuLayers).toBeGreaterThan(0);
    expect(partial.gpuLayers).toBeLessThan(32);
    const capped = gm.placementFor({
      freeMb: 7 * MB,
      totalMb: 8 * MB,
      modelMb: 4 * MB,
      layers: 32,
      capGb: 2,
    });
    expect(capped.decision).toBe("partial");
    expect(capped.budgetMb).toBe(2 * MB);
    expect(
      gm.placementFor({
        freeMb: 7 * MB,
        totalMb: 8 * MB,
        modelMb: 4 * MB,
        layers: 32,
        computeMode: "cpu",
      }).decision,
    ).toBe("cpu");
    expect(gm.placementFor({ totalMb: 8 * MB, modelMb: 4 * MB }).decision).toBe("cpu");
  });
  it("does not flip a runner on a small change in free memory", () => {
    const governor = gm.createPlacementGovernor();
    const input = (freeMb: number) => ({ freeMb, totalMb: 8 * MB_, modelMb: 4 * MB_, layers: 32 });
    const MB_ = 1024;
    expect(governor.decide("m", input(6 * MB_)).decision).toBe("gpu");
    // Just under what the whole model needs: the runner stays on the card.
    expect(governor.decide("m", input(5.05 * MB_)).decision).toBe("gpu");
    // Well under: it leaves.
    expect(governor.decide("m", input(3 * MB_)).decision).not.toBe("gpu");
    // Barely enough again: it does not come straight back.
    expect(governor.decide("m", input(5.3 * MB_)).decision).not.toBe("gpu");
    expect(governor.decide("m", input(7 * MB_)).decision).toBe("gpu");
  });
  it("reads the video memory with one retry after the PC wakes", async () => {
    let calls = 0;
    const probe = async () => (++calls === 1 ? [] : [{ vramTotalMb: 8192, vramUsedMb: 1000 }]);
    const out = await gm.readVram({ probe, wait: async () => {}, gapMs: 0 });
    expect(out).toEqual({ totalMb: 8192, usedMb: 1000 });
    expect(calls).toBe(2);
    expect(
      await gm.readVram({ probe: async () => [], retries: 1, wait: async () => {} }),
    ).toBeNull();
  });
  it("the residency owner hands the engine num_gpu only when it must", () => {
    const tiers = JSON.parse(read("config/chat-tiers.json"));
    const ttl = JSON.parse(read("config/capability-ttl.json"));
    const r = residency.createResidency({
      readTiers: () => tiers,
      readTtl: () => ttl,
      getFacts: () => ({ ramGb: 16, vramGb: 8 }),
      getPower: () => ({ onBattery: false }),
      now: () => 0,
    });
    const spec = { id: "fixture:7b", sizeBytes: 4 * 1024 * 1024 * 1024, layers: 32 };
    const gpu = (freeMb: number | null, mode = "auto") => ({
      vram: freeMb === null ? null : { totalMb: 8192, freeMb },
      maxVramGb: 0,
      compute: { mode },
    });
    // Whole model fits: the engine places it, nothing is forced.
    expect(r.placementFor(spec, gpu(7000)).options).toEqual({});
    // Partial: a layer count. CPU compute: zero layers.
    const partial = r.placementFor({ ...spec, id: "fixture:b" }, gpu(4096));
    expect(partial.decision).toBe("partial");
    expect(partial.options.num_gpu).toBeGreaterThan(0);
    expect(r.placementFor({ ...spec, id: "fixture:c" }, gpu(7000, "cpu")).options).toEqual({
      num_gpu: 0,
    });
    // Video memory not measured: the engine decides, never a forced CPU.
    expect(r.placementFor({ ...spec, id: "fixture:d" }, gpu(null))).toMatchObject({
      decision: "unknown",
      options: {},
    });
  });
  it("writes the state file the kernel reads and the kernel env", () => {
    const dir = tmp();
    const file = path.join(dir, "gpu-state.json");
    const state = gm.buildState({
      facts: { gpus: [DISCRETE] },
      compute: compute(DISCRETE),
      vram: { totalMb: 8192, usedMb: 2048 },
      mode: {},
      maxVramGb: 4,
    });
    expect(gm.writeStateFile({ file, state, now: () => 1234 })).toBe(true);
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toMatchObject({
      at: 1234,
      vramFreeMb: 6144,
      vramTotalMb: 8192,
      maxVramGb: 4,
      computeOnGpu: true,
    });
    const env = gm.kernelEnv({ state, mode: { compute: "cpu" }, maxVramGb: 4, stateFile: file });
    expect(env).toMatchObject({
      FRIDAY_GPU_COMPUTE: "cpu",
      FRIDAY_MAX_VRAM_GB: "4",
      FRIDAY_GPU_STATE: file,
    });
    fs.rmSync(dir, { recursive: true, force: true });
  });
  it("leaves the plan's fallback code alone until the first state exists", () => {
    const none = gm.kernelEnv({ state: null, mode: {} });
    expect(Object.keys(none)).not.toContain("FRIDAY_GPU_FALLBACK");
    const state = gm.buildState({ facts: { gpus: [] }, compute: compute(null), mode: {} });
    expect(gm.kernelEnv({ state, mode: {} }).FRIDAY_GPU_FALLBACK).toBe("no-adapter");
  });
  it("rewrites the state file only when the answer changed, or once a minute", () => {
    const dir = tmp();
    const file = path.join(dir, "gpu-state.json");
    let clock = 1000;
    const writer = gm.createStateFileWriter({ file, now: () => clock });
    const at = (usedMb: number) =>
      gm.buildState({
        facts: { gpus: [DISCRETE] },
        compute: compute(DISCRETE),
        vram: { totalMb: 8192, usedMb },
        mode: {},
      });
    expect(writer.write(at(1024))).toBe("written");
    clock += 5000;
    expect(writer.write(at(1024))).toBe("unchanged");
    clock += 1000;
    expect(writer.write(at(2048))).toBe("written");
    expect(JSON.parse(fs.readFileSync(file, "utf8")).vramFreeMb).toBe(6144);
    clock += 60_000;
    expect(writer.write(at(2048))).toBe("written");
    expect(JSON.parse(fs.readFileSync(file, "utf8")).at).toBe(clock);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  it("names the window drawn on the integrated chip and records it for the next start", () => {
    const dir = tmp();
    const file = path.join(dir, "gpu-state.json");
    const base = {
      facts: { gpus: [INTEGRATED, DISCRETE] },
      compute: compute(DISCRETE),
      vram: { totalMb: 8192, usedMb: 1024 },
      mode: {},
      window: { integratedActive: true, discrete: "NVIDIA Fixture" },
    };
    const state = gm.buildState({ ...base, preference: { state: "not-set" } });
    expect(state.reasons).toContain("window-on-integrated");
    expect(state.compute.onGpu).toBe(true);
    expect(state.fallback.active).toBe(false);
    expect(state.needsOwner).toBe(true);
    // High performance already set, software drawing, or the portable EXE: nothing to say.
    expect(
      gm.buildState({ ...base, preference: { state: "set", value: "2" } }).reasons,
    ).not.toContain("window-on-integrated");
    expect(gm.buildState({ ...base, marker: { software: true } }).reasons).not.toContain(
      "window-on-integrated",
    );
    expect(gm.buildState({ ...base, portable: true }).reasons).not.toContain(
      "window-on-integrated",
    );
    expect(gm.writeStateFile({ file, state })).toBe(true);
    expect(gm.readWindowRecord({ file })).toEqual({
      integratedActive: true,
      discrete: "NVIDIA Fixture",
      forced: false,
    });
    fs.writeFileSync(file, "{broken");
    expect(gm.readWindowRecord({ file })).toBeNull();
    expect(gm.readWindowRecord({ file: path.join(dir, "missing.json") })).toBeNull();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("software drawing is flagged from Chromium's own answer, early", () => {
  const gpuStatus = require_("../../electron/gpu-status.cjs");
  const base = { facts: { gpus: [DISCRETE] }, compute: compute(DISCRETE), vram: null, mode: {} };

  it("reads hardware, software and not-reported-yet from the compositing state", () => {
    expect(gpuStatus.compositingState({ gpu_compositing: "enabled_on" })).toMatchObject({
      drawing: "hardware",
      software: false,
    });
    for (const word of ["disabled_software", "disabled_off", "unavailable_off"]) {
      expect(gpuStatus.compositingState({ gpu_compositing: word })).toMatchObject({
        drawing: "software",
        software: true,
        compositing: word,
      });
    }
    // Nothing reported yet is never taken as software.
    for (const status of [null, undefined, {}, { gpu_compositing: "" }, "x"]) {
      expect(gpuStatus.compositingState(status)).toMatchObject({
        drawing: "unknown",
        software: false,
      });
    }
    expect(gpuStatus.compositingState({}, { softwareMode: true })).toMatchObject({
      drawing: "software",
      software: true,
    });
  });

  it("the report names how the window is drawn", () => {
    expect(gpuStatus.describeGpu({ gpu_compositing: "enabled_on" }, null).drawing).toBe("hardware");
    expect(gpuStatus.describeGpu({ gpu_compositing: "disabled_software" }, null).drawing).toBe(
      "software",
    );
    expect(gpuStatus.describeGpu(null, null).drawing).toBe("unknown");
    expect(gpuStatus.describeGpu({}, null, { softwareMode: true }).drawing).toBe("software");
  });

  it("a start that asked for the card but got software says so, and names its own reason", () => {
    const state = gm.buildState({
      ...base,
      chromium: { gpu_compositing: "disabled_software" },
      rendering: { software: false, forceHardware: false, reason: "auto" },
    });
    expect(state.rendering).toMatchObject({
      software: true,
      reason: "software-render",
      drawing: "software",
    });
    expect(state.reasons).toContain("software-render");
    expect(state.headline).toContain("draws in software");
  });

  it("a start that drew in hardware, or has no answer yet, is not flagged", () => {
    const hardware = gm.buildState({
      ...base,
      chromium: { gpu_compositing: "enabled_on" },
      rendering: { software: false, reason: "auto" },
    });
    expect(hardware.rendering).toMatchObject({
      software: false,
      reason: "auto",
      drawing: "hardware",
    });
    const unknown = gm.buildState({
      ...base,
      chromium: {},
      rendering: { software: false, reason: "auto" },
    });
    expect(unknown.rendering).toMatchObject({ software: false, drawing: "unknown" });
    const none = gm.buildState({ ...base });
    expect(none.rendering).toMatchObject({ software: false, drawing: "unknown" });
  });

  it("the owner's choices still name their own reason when the start was software anyway", () => {
    const off = gm.buildState({
      ...base,
      chromium: { gpu_compositing: "disabled_software" },
      rendering: gm.renderingDecision({ mode: { graphics: "off" } }),
    });
    expect(off.rendering).toMatchObject({
      software: true,
      reason: "owner-off",
      drawing: "software",
    });
    const fault = gm.buildState({
      ...base,
      chromium: { gpu_compositing: "disabled_software" },
      rendering: gm.renderingDecision({ mode: {}, markerSoftware: true }),
    });
    expect(fault.rendering).toMatchObject({ software: true, reason: "driver-fault" });
  });
});
