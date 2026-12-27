/**
 * The shared hardware facts reach the voice budget and the Doctor "This PC" rows: the `hardware:facts` channel runs
 * from the renderer API through the preload allowlist and the budget table to the main handler, `voice:budget` and
 * `voice:verify` hand the resolved facts to `probeHardware`, and `thisPcRows` reports them (or loading, offline,
 * error) without inventing a number. Fake facts only: no GPU, no network, no real PC.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { HardwareFacts } from "../../src/lib/friday/desktop";
import { cudaReasonLine, thisPcRows } from "../../src/lib/friday/voice-diagnostics-rows";

const require = createRequire(import.meta.url);
const root = join(__dirname, "..", "..");
const read = (file: string) => readFileSync(join(root, file), "utf8").replace(/\r\n/g, "\n");
const table = require("../../electron/ipc-budget-table.cjs") as {
  CHANNEL_CLASS: Record<string, string>;
};
const weights = require("../../electron/voice-weights.cjs") as {
  probeHardware: (deps?: Record<string, unknown>) => {
    gpu: { vramGb: number; cudaRuntimeReady: boolean };
  };
  voiceInstallPlan: (
    root: string,
    probe: unknown,
    deps?: Record<string, unknown>,
  ) => { budget: { sttSize: string; speechBudgetGb: number } };
};

const facts = (extra: Partial<HardwareFacts> = {}): HardwareFacts => ({
  vramGb: null,
  vramFreeGb: null,
  ramGb: 16,
  ramFreeGb: 9.5,
  diskFreeGb: 120,
  gpuVendor: null,
  gpuName: null,
  gpus: [],
  cudaReady: false,
  driverVersion: null,
  npu: false,
  cpuClass: "mid",
  sources: ["os-memory-live", "model-drive"],
  ...extra,
});
const nvidia16 = facts({
  vramGb: 16,
  vramFreeGb: 12.4,
  ramGb: 32,
  ramFreeGb: 20,
  gpuVendor: "nvidia",
  gpuName: "NVIDIA Test Card",
  gpus: [
    { vendor: "nvidia", name: "NVIDIA Test Card", vramGb: 16, vramCapped: false, driver: "552.22" },
  ],
  cudaReady: true,
  driverVersion: "552.22",
  cpuClass: "high",
  sources: ["nvidia-smi", "electron-gpuInfo", "os-memory-live", "model-drive"],
});
const rowOf = (rows: ReturnType<typeof thisPcRows>, part: string) =>
  rows.find((row) => row.label.includes(part));

describe("hardware:facts IPC chain", () => {
  it("is typed in desktop.ts, allowlisted in preload, quick in the budget table and handled in main", () => {
    expect(read("src/lib/friday/desktop.ts")).toMatch(
      /hardwareFacts\?: \(\s*force\?: boolean,?\s*\) => Promise<\{[^}]*facts\?: HardwareFacts/,
    );
    expect(read("electron/preload.cjs")).toMatch(
      /hardwareFacts: \(force\) => ipcRenderer\.invoke\("hardware:facts", force === true\)/,
    );
    expect(table.CHANNEL_CLASS["hardware:facts"]).toBe("quick");
    const main = read("electron/main.cjs");
    expect(main).toMatch(
      /ipcMain\.handle\("hardware:facts", async \(_e, force\) => \{\s*try \{\s*return \{ ok: true, facts: await currentHardwareFacts\(force === true\) \}/,
    );
    expect(main.match(/ipcMain\.handle\("hardware:facts"/g)?.length).toBe(1);
  });

  it("never throws and returns no secret: the handler catches and the facts carry only measured fields", () => {
    const main = read("electron/main.cjs");
    const handler = /ipcMain\.handle\("hardware:facts"[\s\S]*?\n\}\);/.exec(main)?.[0] ?? "";
    expect(handler).toContain("catch (error)");
    expect(handler).toContain("ok: false");
    expect(handler).not.toMatch(/api_key|token|secret|password/i);
    const fn = /async function currentHardwareFacts[\s\S]*?\n\}\n/.exec(main)?.[0] ?? "";
    expect(fn.match(/catch \{/g)?.length).toBe(2);
    expect(fn).toContain("return routingHardwareFacts()");
  });

  it("keeps hardware:detect on the same cached job", () => {
    const main = read("electron/main.cjs");
    expect(main).toMatch(
      /ipcMain\.handle\("hardware:detect", \(_e, force = false\) => detectHardwareCached\(force\)\)/,
    );
  });
});

describe("voice:budget and voice:verify receive the shared facts", () => {
  it("voice:budget resolves the facts first, passes them to probeHardware and sizes speech by TOTAL video memory only", () => {
    const main = read("electron/main.cjs");
    const handler = /async function readVoiceBudget\(\)[\s\S]*?\n\}\n/.exec(main)?.[0] ?? "";
    // The channel delegates to readVoiceBudget, which the startup plan task shares.
    expect(main).toContain('ipcMain.handle("voice:budget", () => readVoiceBudget());');
    expect(handler).toContain("const facts = await currentHardwareFacts();");
    expect(handler).toContain("weights.probeHardware({");
    expect(handler).toContain("hardwareFacts: () => facts,");
    // nvidia-smi is read asynchronously and remembered: the handler never starts it synchronously.
    expect(handler).toContain("await weights.refreshNvidiaSmi();");
    expect(handler).toContain("nvidiaSmi: weights.cachedNvidiaSmi,");
    // No chat-share input any more: the budget is the probe alone, and the helpers that measured the share are gone.
    expect(handler).toContain("weights.budgetForProbe(probe);");
    expect(handler).not.toContain("llmResidentVramGb");
    expect(main).not.toContain("voiceChatVramGb");
    expect(main).not.toContain("residentLlmVramGb");
    expect(read("electron/setup-plan.cjs")).not.toMatch(/chatVramGb|llmResidentVramGb/);
  });

  it("voice:verify passes the resolved facts and lets them override anything the renderer sent", () => {
    const main = read("electron/main.cjs");
    // The channel hands the payload to runVoiceVerify, the one place that resolves the facts.
    expect(main).toContain(
      'ipcMain.handle("voice:verify", (_e, payload) => runVoiceVerify(payload));',
    );
    const handler = /async function runVoiceVerify\(payload\)[\s\S]*?\n\}\n/.exec(main)?.[0] ?? "";
    expect(handler).toMatch(
      /\.\.\.options,\s*hardwareFacts: \(\) => facts,\s*nvidiaSmi: weights\.cachedNvidiaSmi,\s*cudaRuntimeReady,/,
    );
    // The same total-memory-only decision as voice:budget, so Voice Diagnostics and setup agree.
    expect(handler).not.toContain("llmResidentVramGb");
    const verify = read("electron/voice-verify.cjs");
    expect(verify).toMatch(
      /\.\.\.\(typeof hardwareFacts === "function" \? \{ hardwareFacts \} : \{\}\)/,
    );
    expect(verify).toMatch(/cudaRuntimeReady === true \? \{ cudaRuntimeReady: true \} : \{\}/);
    // The driver's card list reaches the probe from the asynchronous, remembered read, never from a blocking nvidia-smi.
    expect(verify).toMatch(/typeof nvidiaSmi === "function" \? \{ nvidiaSmi \} : \{\}/);
    expect(handler).toContain("await weights.refreshNvidiaSmi();");
  });

  it("voice:budget hands the last budget and the card size to the speech worker env", () => {
    const main = read("electron/main.cjs");
    const handler = /async function readVoiceBudget\(\)[\s\S]*?\n\}\n/.exec(main)?.[0] ?? "";
    expect(handler).toContain("void stt.setSpeechProfile(budget, {");
    expect(handler).toContain("cardVramGb: probe.gpu?.vramGb,");
    expect(handler).toContain("computeCap: probe.gpu?.computeCap,");
    expect(read("electron/stt.cjs")).toContain("...speechGpuEnv(),");
  });

  it("no resident-model memory is read for speech: the chat engine's running list never reaches the voice budget", () => {
    const main = read("electron/main.cjs");
    expect(main).not.toMatch(/async function residentLlmVramGb/);
    for (const handler of ["voice:budget", "voice:verify"]) {
      const body =
        handler === "voice:budget"
          ? (/async function readVoiceBudget\(\)[\s\S]*?\n\}\n/.exec(main)?.[0] ?? "")
          : (new RegExp(`ipcMain\\.handle\\("${handler}"[\\s\\S]*?\\n\\}\\);`).exec(main)?.[0] ??
            "");
      expect(body).toContain("currentHardwareFacts()");
      expect(body).not.toMatch(/ollamaRunning|llmResidentVramGb|voiceChatVramGb/);
    }
  });

  it("the facts change the budget: a 16 GB NVIDIA card with CUDA ready listens on the GPU, no GPU stays on the CPU", () => {
    const os = {
      totalmem: () => 32 * 1024 ** 3,
      freemem: () => 20 * 1024 ** 3,
      cpus: () => new Array(16).fill({}),
      platform: () => "win32",
    };
    const noSmi = (): string => {
      throw new Error("no nvidia-smi");
    };
    // The facts' cudaReady is the NVIDIA driver only: the GPU size needs the kernel's own runtime verdict too.
    const driverProbe = weights.probeHardware({
      os,
      nvidiaSmi: noSmi,
      hardwareFacts: () => nvidia16,
    });
    expect(driverProbe.gpu.cudaRuntimeReady).toBe(false);
    // the driver alone never says CUDA works, but it keeps the GPU row planned and marks it deferred
    const driverBudget = weights.voiceInstallPlan("", driverProbe, { exists: () => false }).budget;
    expect(driverBudget).toMatchObject({ sttSize: "large-v3-turbo", sttDevice: "cuda" });
    expect(driverBudget).toHaveProperty("gpuDeferred.needs", "cuda-runtime");
    expect(driverProbe.gpu.cudaRuntimeReady).toBe(false);
    const gpuProbe = weights.probeHardware({
      os,
      nvidiaSmi: noSmi,
      hardwareFacts: () => nvidia16,
      cudaRuntimeReady: true,
    });
    expect(gpuProbe.gpu.vramGb).toBe(16);
    expect(gpuProbe.gpu.cudaRuntimeReady).toBe(true);
    const gpuPlan = weights.voiceInstallPlan("", gpuProbe, { exists: () => false });
    const cpuProbe = weights.probeHardware({ os, nvidiaSmi: noSmi, hardwareFacts: () => facts() });
    const cpuPlan = weights.voiceInstallPlan("", cpuProbe, { exists: () => false });
    expect(gpuPlan.budget.sttSize).toBe("large-v3-turbo");
    expect(cpuPlan.budget.sttSize).not.toBe("large-v3-turbo");
    const unmeasuredFree = weights.probeHardware({
      os,
      nvidiaSmi: noSmi,
      hardwareFacts: () => ({ ...nvidia16, vramFreeGb: null }),
      cudaRuntimeReady: true,
    });
    // TOTAL video memory decides: an unmeasured free figure changes nothing, and the planned chat memory (the old
    // `llmResidentVramGb` input) is accepted and ignored: a 4, 14 or 15 GB share changes nothing
    for (const llmResidentVramGb of [0, 4, 14, 15]) {
      const plan = weights.voiceInstallPlan("", unmeasuredFree, {
        exists: () => false,
        ...(llmResidentVramGb > 0 ? { llmResidentVramGb } : {}),
      });
      expect(plan.budget).toMatchObject({
        sttSize: "large-v3-turbo",
        sttCompute: "int8_float16",
        sttDevice: "cuda",
      });
    }
    expect(cpuPlan.budget).toMatchObject({ sttDevice: "cpu", sttCompute: "int8" });
  });

  it("the tiny English ear (moonshine-en) is a voice-plan extra of a lite or low-end PC only, never of a GPU or mid PC", () => {
    // scripts/check-environment.cjs reads these extras for its Moonshine row: a GPU PC (quality profile) must not list it,
    // or setup, Doctor and the build call it open and Doctor loops on a voice repair for a model setup never fetches.
    const os = {
      totalmem: () => 16 * 1024 ** 3,
      freemem: () => 9 * 1024 ** 3,
      cpus: () => new Array(12).fill({}),
      platform: () => "win32",
    };
    const noSmi = (): string => {
      throw new Error("no nvidia-smi");
    };
    const extrasOf = (hardware: HardwareFacts, cudaRuntimeReady = false) => {
      const probe = weights.probeHardware({
        os,
        nvidiaSmi: noSmi,
        hardwareFacts: () => hardware,
        ...(cudaRuntimeReady ? { cudaRuntimeReady: true } : {}),
      });
      const plan = weights.voiceInstallPlan("", probe, { exists: () => false }) as unknown as {
        budget: { profile: string };
        extras: { id: string }[];
      };
      return { profile: plan.budget.profile, ids: plan.extras.map((extra) => extra.id) };
    };
    const gpu = extrasOf(nvidia16, true);
    expect(gpu.profile).toBe("quality");
    expect(gpu.ids).not.toContain("moonshine-en");
    expect(extrasOf(facts()).ids).not.toContain("moonshine-en");
    const low = extrasOf(facts({ cpuClass: "low", ramGb: 4 }));
    expect(low.profile).toBe("lite");
    expect(low.ids).toContain("moonshine-en");
  });
});

describe("This PC rows", () => {
  it("shows an NVIDIA 16 GB card with CUDA ready, memory, disk, CPU class and the probes that agreed", () => {
    const rows = thisPcRows({ phase: "ready", facts: nvidia16 });
    expect(rows).toHaveLength(7);
    expect(rowOf(rows, "graphics card")?.value).toBe("NVIDIA Test Card");
    expect(rowOf(rows, "video memory")?.value).toBe("16 GB · 12.4 GB");
    expect(rowOf(rows, "CUDA ready")?.value).toMatch(/^yes: .*552\.22.*CUDA 12/);
    expect(rowOf(rows, "this PC: memory")?.value).toBe("32 GB · 20 GB");
    expect(rowOf(rows, "model drive")?.value).toBe("120 GB");
    expect(rowOf(rows, "processor class")?.value).toBe("high");
    expect(rowOf(rows, "probes")?.value).toBe(
      "nvidia-smi · electron-gpuInfo · os-memory-live · model-drive",
    );
    expect(rows.some((row) => row.bad)).toBe(false);
  });

  it("says no GPU was found and measures nothing it was not given", () => {
    const rows = thisPcRows({ phase: "ready", facts: facts() });
    expect(rowOf(rows, "graphics card")).toMatchObject({ value: "no GPU found", bad: true });
    expect(rowOf(rows, "video memory")?.value).toBe("not measured · not measured");
    expect(rowOf(rows, "CUDA ready")?.value).toBe("no: no GPU was found");
  });

  it("names the reason CUDA is not ready", () => {
    const amd = facts({
      gpuVendor: "amd",
      gpus: [{ vendor: "amd", name: "AMD Card", vramGb: 8, vramCapped: false, driver: "31.0" }],
    });
    expect(cudaReasonLine(amd)).toBe("no: the GPU is not NVIDIA, so CUDA does not apply");
    const noDriver = facts({
      gpuVendor: "nvidia",
      gpus: [{ vendor: "nvidia", name: "N", vramGb: 8, vramCapped: false, driver: null }],
    });
    expect(cudaReasonLine(noDriver)).toBe("no: no NVIDIA driver version could be read");
    const old = facts({
      gpuVendor: "nvidia",
      driverVersion: "472.12",
      gpus: [{ vendor: "nvidia", name: "N", vramGb: 8, vramCapped: false, driver: "472.12" }],
    });
    expect(cudaReasonLine(old)).toMatch(/472\.12 does not report CUDA 12 \(driver 527 or newer/);
  });

  it("flags a nearly full model drive and an empty probe list", () => {
    const rows = thisPcRows({ phase: "ready", facts: facts({ diskFreeGb: 2, sources: [] }) });
    expect(rowOf(rows, "model drive")).toMatchObject({ value: "2 GB", bad: true });
    expect(rowOf(rows, "probes")?.bad).toBe(true);
  });

  it("says loading, offline and error on every row, and the error points at refresh", () => {
    for (const view of [
      { phase: "loading" as const },
      { phase: "offline" as const },
      { phase: "error" as const, message: "no answer" },
    ]) {
      const rows = thisPcRows(view);
      expect(rows).toHaveLength(7);
      expect(new Set(rows.map((row) => row.value)).size).toBe(1);
    }
    expect(thisPcRows({ phase: "offline" })[0]?.value).toBe("shown in the installed FRIDAY app");
    const err = thisPcRows({ phase: "error", message: "timed out" });
    expect(err[0]).toMatchObject({ bad: true });
    expect(err[0]?.value).toContain("timed out");
    expect(err[0]?.value).toContain("refresh this PC");
  });

  it("the Voice diagnostics page reads the facts once, refreshes on its button and runs no timer", () => {
    const page = read("src/components/friday/VoiceDiagnostics.tsx");
    expect(page).toContain("api.hardwareFacts(force)");
    expect(page).toContain("...thisPcRows(pc)");
    expect(page).toContain("Refresh this PC");
    expect(page).not.toMatch(/setInterval|setTimeout/);
  });
});
