/**
 * FRIDAY · the window's graphics card on a hybrid laptop (an integrated chip beside a discrete card).
 *
 * The Doctor warns when the window is measured on the integrated chip and Windows has no preference (the owner's button
 * fixes it), the graphics report says what Windows really has (never "requested" when nothing was written), the next
 * start asks Chromium for the high-performance adapter (process-local, never a Windows setting) only for a measured hybrid
 * record, and the GPU state rides the one shared GPU reader (no second nvidia-smi in the main process).
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const pref = require_(path.join(process.cwd(), "electron/gpu-preference.cjs"));
const switches = require_(path.join(process.cwd(), "electron/chromium-switches.cjs"));
const status = require_(path.join(process.cwd(), "electron/gpu-status.cjs"));
const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), "utf8");

const HYBRID = { integratedActive: true, discrete: "NVIDIA GeForce RTX 2060", forced: false };

describe("the Doctor row for Windows' graphics preference", () => {
  const notSet = { state: "not-set" };
  it("warns, with the owner's button, when the window draws on the integrated chip of a hybrid PC", () => {
    const row = pref.doctorRow(notSet, {
      adapters: 2,
      discrete: true,
      integratedActive: true,
      names: ["Intel UHD Graphics", "NVIDIA GeForce RTX 2060"],
    });
    expect(row.status).toBe("Warning");
    expect(row.fixable).toBe(true);
    expect(row.detail).toContain("Intel UHD Graphics and NVIDIA GeForce RTX 2060");
    expect(row.fix).toMatch(/Use the fast graphics card for FRIDAY/);
  });
  it("stays Ready without the measurement, with one adapter, or with High performance set", () => {
    expect(pref.doctorRow(notSet, { adapters: 2, discrete: true }).status).toBe("Ready");
    expect(
      pref.doctorRow(notSet, { adapters: 1, discrete: true, integratedActive: true }).status,
    ).toBe("Ready");
    expect(
      pref.doctorRow(
        { state: "set", value: "2" },
        { adapters: 2, discrete: true, integratedActive: true },
      ).status,
    ).toBe("Ready");
  });
  it("names what Windows really has, never what this start would like", () => {
    expect(pref.preferenceNote(null)).toBe("");
    expect(pref.preferenceNote({ state: "not-set" })).toBe("");
    expect(pref.preferenceNote({ state: "set", value: "2" })).toBe(
      "High performance set for FRIDAY",
    );
    expect(pref.preferenceNote({ state: "set", value: "1" })).toBe("Power saving set for FRIDAY");
    const main = read("electron/main.cjs");
    expect(main).not.toContain("High performance requested for FRIDAY");
  });
});

describe("the high-performance adapter switch", () => {
  it("is asked only for a measured hybrid record, or one this switch already moved", () => {
    expect(switches.highPerformanceSwitch({ lastWindow: HYBRID, env: {} })).toEqual([
      ["force_high_performance_gpu"],
    ]);
    expect(
      switches.highPerformanceSwitch({
        lastWindow: { ...HYBRID, integratedActive: false, forced: true },
        env: {},
      }),
    ).toEqual([["force_high_performance_gpu"]]);
    expect(
      switches.highPerformanceSwitch({ lastWindow: HYBRID, graphicsMode: "on", env: {} }),
    ).toHaveLength(1);
  });
  it("stays out for software drawing, graphics Off, the harness, the default preference, a plain PC or no record", () => {
    const none = (extra: Record<string, unknown>) =>
      switches.highPerformanceSwitch({ lastWindow: HYBRID, env: {}, ...extra });
    expect(none({ softwareMode: true })).toEqual([]);
    expect(none({ graphicsMode: "off" })).toEqual([]);
    expect(none({ harness: true })).toEqual([]);
    expect(none({ env: { FRIDAY_GPU_PREFERENCE: "default" } })).toEqual([]);
    expect(none({ lastWindow: { ...HYBRID, integratedActive: false } })).toEqual([]);
    expect(none({ lastWindow: { ...HYBRID, discrete: "" } })).toEqual([]);
    expect(none({ lastWindow: null })).toEqual([]);
    // The general switch list is unchanged: the hybrid switch is its own function.
    expect(switches.gpuSwitches({ env: {} })).toEqual([]);
  });
  it("is read before ready from the state file the last start wrote", () => {
    const source = read("electron/pre-ready.cjs");
    expect(source).toContain("highPerformanceSwitch");
    expect(source).toContain("readWindowRecord");
    expect(source).toContain('"gpu-state.json"');
  });
});

describe("the graphics record and the GPU state", () => {
  it("keeps the hybrid verdict in the record the CLI Doctor reads", () => {
    const record = status.statusRecord({
      hybrid: true,
      integratedActive: true,
      discreteAvailable: "NVIDIA GeForce RTX 2060",
    });
    expect(record.integratedActive).toBe(true);
    expect(record.discreteAvailable).toBe("NVIDIA GeForce RTX 2060");
    expect(status.statusRecord({}).integratedActive).toBe(false);
  });
  it("reads video memory through the one shared GPU reader and feeds the kernel on its cadence", () => {
    const main = read("electron/main.cjs");
    const start = main.indexOf("async function gpuStateNow(");
    const body = main.slice(start, main.indexOf('ipcMain.handle("gpu:state"', start));
    expect(body).not.toContain("readNvidiaGpus");
    expect(body).toContain("systemMonitor.cachedVram()");
    expect(body).toContain("createStateFileWriter");
    expect(body).toContain("integratedActive");
    expect(main).toContain("systemMonitor.onGpuSample(");
    expect(main).toContain("systemMonitor.setGpuContext(");
  });
  it("keeps the last start's window record until this start's first graphics report", () => {
    const main = read("electron/main.cjs");
    const start = main.indexOf("async function gpuStateNow(");
    const body = main.slice(start, main.indexOf('ipcMain.handle("gpu:state"', start));
    // An early state write (the kernel's first start) must not erase the record pre-ready reads for the switch.
    expect(body).toMatch(/window: lastGpuReport\s*\?/);
    expect(body).toContain("gm.readWindowRecord({ file: gpuStateFile() })");
  });
});
