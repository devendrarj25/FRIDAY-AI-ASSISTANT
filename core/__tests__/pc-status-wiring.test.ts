/**
 * The live PC detection is wired end to end: the main process passes the model cache folder, the network switch and
 * the power source to the probes; the Hardware and Status pages read the facts and the governor through the shared
 * channels with loading, offline, error (with Retry) and ready states; the heavy loads ask the governor first and
 * degrade instead of hanging. Source pins only where the code cannot run here (the Electron main process).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { GovernorStatus, HardwareFacts } from "../../src/lib/friday/desktop";
import { PcStatusPanel, type PcStatusState } from "../../src/components/friday/PcStatusPanel";

const read = (file: string) =>
  readFileSync(path.join(__dirname, "..", "..", file), "utf8").replace(/\r\n/g, "\n");
const main = read("electron/main.cjs");
const stt = read("electron/stt.cjs");

describe("main process: what the probes are given", () => {
  it("passes the data folder, the model cache folder and the network switch to both hardware probes", () => {
    const fn = /function hardwareProbeOptions\(\) \{[\s\S]*?\n\}\n/.exec(main)?.[0] ?? "";
    expect(fn).toContain("const root = getWorkspaceRoot();");
    expect(fn).toContain('modelCacheRoot: root ? path.join(root, "models") : null');
    // The network round trip is measured only when neither privacy mode nor a local-only route is on and the PC is online.
    expect(fn).toContain("allowNetwork = !egressLocalOnly() && !netStatus.isOffline();");
    expect(fn).toMatch(/catch \{\s*allowNetwork = false;/);
    expect(main).toContain(
      // Everything stays here only when privacy mode is on or chat AND voice are both kept local.
      'voicePrivacyOn() ||\n    (modelRouteMode() === "local-only" && routeChoice("voice").mode === "local-only")',
    );
    expect(main).toContain(
      'require("./net-fetch.cjs").setEgressPolicy(() => ({ localOnly: egressLocalOnly() }));',
    );
    expect(main.match(/detectHardware\(hardwareProbeOptions\(\)\)/g)?.length).toBe(2);
  });

  it("gives the facts the power source from powerMonitor, with no thermal state off macOS", () => {
    const fn = /function livePowerState\(\) \{[\s\S]*?\n\}\n/.exec(main)?.[0] ?? "";
    expect(fn).toContain("onBatteryPower: monitor.isOnBatteryPower() === true");
    expect(fn).toContain('process.platform === "darwin"');
    expect(fn).toContain(": null,");
    expect(main).toMatch(/gpuInfo: electronGpuInfo,\s*power: livePowerState\(\),/);
  });

  it("asks the probes again a few seconds later while the wider probes are still measuring", () => {
    expect(main).toContain("const HARDWARE_PENDING_RETRY_MS = 3000;");
    expect(main).toContain(
      "const freshMs = lastHardware?.capabilities ? HARDWARE_FRESH_MS : HARDWARE_PENDING_RETRY_MS;",
    );
    // First paint never waits for them: the boot probe is still the only thing the kernel start may wait on, and it is bounded.
    expect(main).toMatch(/hardwareWait = Promise\.race\(\[\s*hardwareBoot,\s*new Promise/);
    expect(main).toMatch(/await hardwareWait;/);
  });
});

describe("main process: leases at the heavy load sites", () => {
  it("builds one load-lease helper over the governor and gives it to the speech worker", () => {
    expect(main).toMatch(
      /const loadLeases = require\("\.\/load-lease\.cjs"\)\.createLoadLeases\(\{\s*governor,/,
    );
    expect(main).toContain(
      'loadHooks.afterLoad("stt", (engine) => engine.setLoadLeases(loadLeases));',
    );
    expect(main.match(/require\("\.\/load-lease\.cjs"\)/g)?.length).toBe(1);
  });

  it("asks before a local chat model loads, as voice for Auto mode and chat otherwise", () => {
    const fn = /async function leaseLocalModel\([\s\S]*?\n\}\n/.exec(main)?.[0] ?? "";
    expect(fn).toContain('request?.routingSurface === "voice" ? "voice" : "chat"');
    expect(fn).toContain("modelRouter.hardwareFit(model, routingHardwareFacts())");
    expect(fn).toContain('fit.fit === "unknown" || fit.fit === "resident"');
    // The planned placement is kept: one option, fixed, and never a CPU fallback.
    expect(fn).toContain("fixed: true,");
    // One option from the planned placement: a split fit is booked as a hybrid (GPU and RAM share), never all GPU.
    expect(fn).toContain("const { placement, option } = loadLeases.placementOf(fit);");
    expect(fn).toContain("options: [option],");
    expect(fn).not.toContain('hint: "cpu"');
    expect(fn).not.toContain('hardwareOffload?.set(model.id, "cpu")');
    expect(fn).toMatch(/loadLeases\.runLoad\(priority, \(\) =>\s*modelsApi\.ollamaWarm\(tag/);
    expect(fn).toContain('if (!governor || model?.type !== "local") return nothing;');
    const once = /async function streamOnce\(args\) \{[\s\S]*?\n\}\n/.exec(main)?.[0] ?? "";
    expect(once).toContain("const held = await leaseLocalModel(args);");
    expect(once).toContain("resourceRefused: true");
    expect(once).toMatch(/finally \{\s*held\.lease\?\.release\(\);/);
  });

  it("moves to the next model on a refusal without marking the model unhealthy", () => {
    const at = main.indexOf("if (result.resourceRefused) {");
    // The failure bookkeeping (noteChatLegFailure) is the one place that marks a model unhealthy; the refusal is handled
    // before it is reached, in the walk and, for a planned route, by the executor (skipped-refused, no failure noted).
    const health = main.indexOf(
      "noteChatLegFailure({ requestId, model, result, candidates, failures })",
      at,
    );
    expect(at).toBeGreaterThan(0);
    expect(health).toBeGreaterThan(at);
    expect(main.slice(at, health)).toContain("index += 1;\n        continue;");
    expect(read("electron/route-executor.cjs")).toContain('st.row.outcome = "skipped-refused";');
    expect(main).toContain("else if (!result.cancelled && !result.resourceRefused) {");
  });

  it("warms the fast chat model only through the prefetch slot", () => {
    // The warm is a prewarm request; the prewarm's own `warm` goes through the prefetch slot and never waits on a real load.
    expect(main).toMatch(
      /warm: \(\{ tag(?:, trigger)? \}\) => \{[\s\S]{0,200}loadLeases\s*\.runLoad\("prefetch", \(\) => warmAndPrime\(tag(?:, trigger)?\), \{\s*\/\/[^\n]*\n\s*cancel: \(\) => modelsApi\.ollamaUnload\(tag\),/,
    );
    expect(main).toMatch(
      /void stt\s*\.afterEarWarm\(\(\) => localChatTag\(\)\)\s*\.then\(\(tag\) => \{\s*if \(tag\) modelPrewarm\.request\(\{ trigger: "voice-mode"[\s\S]{0,120}\.catch\(\(\) => \{/,
    );
    // The prefetch slot is the only fire-and-forget warm; the one other call is the lease's own load. Both ask for the
    // keep_alive the residency gives that model, never a hard-coded duration.
    // Its definition, the prefetch slot, and the voice brain that comes back after llama.cpp ended by itself (voice slot).
    expect(main.match(/warmAndPrime\(tag[,)]/g)?.length).toBe(3);
    expect(main).toContain('rewarm: (tag) => loadLeases.runLoad("voice", () => warmAndPrime(tag))');
    expect(main).toMatch(
      /const keepAlive = residency\.keepAliveFor\(residencySpecOf\(tag\)\);\s*const loaded = await modelsApi\.ollamaWarm\(tag, keepAlive\);/,
    );
    expect(main.match(/modelsApi\.ollamaWarm\(/g)?.length).toBe(2);
    expect(main).not.toMatch(/ollamaWarm\(tag(?:\)|, (?!keepAlive\)|residency\.keepAliveFor\())/);
    expect(main).not.toMatch(/void modelsApi\.ollamaWarm\(tag\)/);
  });

  it("speech: leases before the worker loads and runs the load itself in the model-load slot", () => {
    expect(stt).toContain('loadLeases.runLoad("voice", run)');
    expect(stt).toContain("return slot.ran ? slot.value : run();");
    expect(stt).toContain('priority: "voice"');
    expect(stt.match(/guardedLoad\(\s*\(\) =>/g)?.length).toBe(2);
    expect(stt).toMatch(/const held = await leaseSpeechLoad\(wanted\);/);
    // The lease follows the worker: it is dropped when the worker is gone, never stacked.
    expect(stt).toContain("alive: () => holder.loading || Boolean(worker?.alive),");
    expect(stt).toContain("speechHeld?.fail();");
  });

  it("the embedding model loads in the kernel, not here: no lease call for it in the main process", () => {
    expect(main).not.toMatch(/embed[a-z]*\(.*loadLeases|loadLeases.*embed/i);
  });
});

const facts = (over: Partial<HardwareFacts> = {}): HardwareFacts => ({
  vramGb: 6,
  vramFreeGb: 5,
  ramGb: 16,
  ramFreeGb: 9,
  diskFreeGb: 300,
  gpuVendor: "nvidia",
  gpuName: "NVIDIA GeForce RTX 2060",
  gpus: [
    {
      vendor: "nvidia",
      name: "NVIDIA GeForce RTX 2060",
      vramGb: 6,
      vramCapped: false,
      driver: "556.12",
    },
  ],
  cudaReady: true,
  driverVersion: "556.12",
  npu: false,
  cpuClass: "mid",
  sources: ["nvidia-smi", "capability-probe"],
  health: { level: "tight", reasons: ["ram-small"] },
  ...over,
});
const governor: GovernorStatus = {
  ok: true,
  level: "high",
  notice: null,
  memory: { freeMb: 3000, totalMb: 16384, level: "high" },
  vram: null,
  lag: { p99Ms: 5, maxMs: 9, paused: false },
  power: { stress: "none", preferSmall: false },
  holds: [],
  leases: [],
  queued: [],
  jobs: {},
  actions: [],
};
const state = (view: PcStatusState["view"], extra: Partial<PcStatusState> = {}): PcStatusState => ({
  view,
  busy: false,
  refresh: vi.fn(),
  ...extra,
});
const html = (s: PcStatusState, only?: string[]) =>
  renderToStaticMarkup(createElement(PcStatusPanel, { state: s, ...(only ? { only } : {}) }));

describe("the PC status panel states", () => {
  it("loading: a measuring line and no numbers", () => {
    const out = html(state({ phase: "loading" }));
    expect(out).toContain("Measuring this PC…");
    expect(out).toContain("Refresh PC details");
    expect(out).not.toContain("GB");
  });

  it("offline: says where the details appear instead of showing empty rows", () => {
    const out = html(state({ phase: "offline" }));
    expect(out).toContain("PC details appear in the installed FRIDAY app");
    expect(out).not.toContain("Processor");
  });

  it("error: the message and a Retry control", () => {
    const out = html(state({ phase: "error", message: "probe failed" }));
    expect(out).toContain("This PC could not be read");
    expect(out).toContain("probe failed");
    expect(out).toContain("Retry");
  });

  it("ready: health with its reasons, every section, and the governor", () => {
    const out = html(state({ phase: "ready", facts: facts(), governor }));
    expect(out).toContain("This PC is running tight");
    expect(out).toContain("This PC has under 6 GB of memory");
    for (const id of [
      "system",
      "processor",
      "memory",
      "graphics",
      "storage",
      "network",
      "power",
      "governor",
    ]) {
      expect(out).toContain(`data-pc-section="${id}"`);
    }
    expect(out).toContain("high: idle models are being unloaded");
  });

  it("ready, still measuring: says measuring, not healthy", () => {
    const out = html(
      state({
        phase: "ready",
        facts: facts({ sources: ["nvidia-smi"], health: { level: "ok", reasons: [] } }),
        governor: null,
      }),
    );
    expect(out).toContain("Still measuring this PC");
    expect(out).toContain("measuring…");
    expect(out).not.toContain("This PC is healthy");
    expect(out).toContain("not running");
  });

  it("a tab shows only the sections it asks for, and one alone needs no second title or health box", () => {
    const ready = state({ phase: "ready", facts: facts(), governor });
    const some = html(ready, ["memory", "processor"]);
    expect(some).toContain('data-pc-section="memory"');
    expect(some).toContain('data-pc-section="processor"');
    expect(some).toContain("data-pc-health");
    expect(some).not.toContain('data-pc-section="governor"');
    const one = html(ready, ["governor"]);
    expect(one).toContain('data-pc-section="governor"');
    expect(one).toContain("high: idle models are being unloaded");
    expect(one).not.toContain("data-pc-health");
    expect(one).not.toContain('data-pc-section="memory"');
  });

  it("disables the refresh button while it is reading", () => {
    const out = html(state({ phase: "ready", facts: facts(), governor }, { busy: true } as never));
    expect(out).toMatch(/<button[^>]*disabled[^>]*>[\s\S]*Refresh PC details/);
  });
});

describe("the pages read through the shared channels, with no timer of their own", () => {
  const hook = read("src/lib/friday/use-pc-status.ts");
  it("the hook reads hardware:facts and governor:status, refreshes on mount, on request and on a change signal", () => {
    expect(hook).toContain("api.hardwareFacts(force)");
    expect(hook).toContain(".governorStatus?.()");
    expect(hook).toContain("subscribeSystemPressure(onChange)");
    expect(hook).toContain("desktopApi()?.onGovernorNotice?.(onChange)");
    expect(hook).not.toContain("setInterval");
    // The only timers are one-shot: a bounded retry while probes measure, and a debounce.
    expect(hook).toContain("const PENDING_RETRY_MAX = 3;");
  });

  it("Hardware and Status read the facts with one hook call each; Hardware shows every section of them", async () => {
    const dir = "src/components/friday";
    const system = read(`${dir}/hardware/HardwarePage.tsx`);
    const status = read(`${dir}/status/StatusPage.tsx`);
    for (const page of [system, status])
      expect(page.match(/usePcStatus\(\)/g), "one call").toHaveLength(1);
    expect(system).toContain('title="Hardware Overview"');
    expect(status).toContain("Open Hardware →");
    // The two tabs together leave no section of the facts out.
    const { pcSections } = await import("../../src/lib/friday/pc-status");
    const shown =
      read(`${dir}/hardware/PcSection.tsx`) + read(`${dir}/hardware/HardwareLimits.tsx`);
    for (const section of pcSections(facts(), governor)) expect(shown).toContain(`"${section.id}"`);
  });

  it("the channels exist end to end: preload, main handler and budget class", () => {
    const preload = read("electron/preload.cjs");
    const table = read("electron/ipc-budget-table.cjs");
    expect(preload).toContain('ipcRenderer.invoke("hardware:facts", force === true)');
    expect(preload).toContain('"governor:status"');
    expect(main.match(/ipcMain\.handle\("hardware:facts"/g)?.length).toBe(1);
    expect(main.match(/ipcMain\.handle\("governor:status"/g)?.length).toBe(1);
    expect(table).toContain('"hardware:facts": "quick"');
    expect(table).toContain('"governor:status"');
  });
});
