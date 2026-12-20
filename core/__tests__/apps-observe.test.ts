/**
 * PC awareness questions (hardware, Windows, software, apps, ports, devices): the right kind is found in English,
 * Hinglish and Devanagari, answered from a stand-in desktop bridge with no model, and marked SENSITIVE.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  describePcAwareness,
  pcAwarenessKind,
  pcFactsBlock,
  softwareQuery,
} from "../../src/lib/friday/brain/apps-observe";
import { PC_FACTS_HEADER } from "../../src/lib/friday/brain/pc-awareness";
import { baselineRespond } from "../../src/lib/friday/brain/baseline-responder";

const now = () => Date.now();
const bridge = {
  hardwareFacts: async () => ({
    ok: true,
    facts: {
      gpus: [
        { vendor: "nvidia", name: "Test GPU 4060", vramGb: 8, vramCapped: false, driver: "551.61" },
      ],
      cudaReady: true,
      ramGb: 32,
      ramFreeGb: 18,
      npu: false,
      cpu: { model: "Test CPU 7", physicalCores: 8, logicalCores: 16, baseClockMhz: 3600 },
      os: {
        name: "Windows 11 Pro",
        displayVersion: "24H2",
        buildFull: "26100.1",
        arch: "x64",
        webview2: true,
        vcRuntimeX64: false,
      },
      drives: [{ letter: "C", totalGb: 953, freeGb: 400, media: "ssd" }],
    },
  }),
  pcSoftware: async () => ({
    supported: true,
    readAt: now(),
    apps: [
      { name: "Test Browser", version: "120.0", publisher: "Test Corp" },
      { name: "Test Editor", version: "1.9", publisher: null },
    ],
    startApps: ["Test Browser"],
  }),
  pcApps: async () => ({
    supported: true,
    readAt: now(),
    apps: [
      { name: "testbrowser", count: 6, memoryMb: 900, cpuSeconds: 10, hasWindow: true },
      { name: "svc", count: 1, memoryMb: 20, cpuSeconds: 0, hasWindow: false },
    ],
    ports: [
      { port: 8765, scope: "loopback", process: "python" },
      { port: 445, scope: "network", process: null },
    ],
  }),
  pcPeripherals: async () => ({
    supported: true,
    readAt: now(),
    audio: ["Test Audio"],
    displays: [{ width: 1920, height: 1080, primary: true }],
    devices: [{ class: "Mouse", count: 1, names: ["Test Mouse"] }],
    adapters: [{ name: "Wi-Fi", description: "Test NIC", status: "Up", speed: "866 Mbps" }],
    driverErrors: [{ name: "Test Device", code: 28 }],
  }),
};

afterEach(() => vi.unstubAllGlobals());
const withBridge = (b: unknown = bridge) => vi.stubGlobal("window", { friday: b });

describe("which PC question is this", () => {
  const cases: Array<[string, string | null]> = [
    ["what gpu do I have", "hardware"],
    ["how much ram do i have", "hardware"],
    ["mera gpu kaunsa hai", "hardware"],
    ["मेरा रैम कितना है", "hardware"],
    ["which windows version am i running", "os"],
    ["windows version kya hai", "os"],
    ["is chrome installed?", "software"],
    ["chrome install hai?", "software"],
    ["what programs are installed", "software"],
    ["what apps are running", "apps"],
    ["कौन से ऐप चल रहे हैं", "apps"],
    ["what is using port 8765", "ports"],
    ["list my usb devices", "peripherals"],
    ["show my displays", "peripherals"],
    ["kya tum GPU use kar rahi ho", "gpu"],
    ["are you using my gpu?", "gpu"],
    ["why are you not using the GPU", "gpu"],
    ["GPU kyu use nahi ho raha", "gpu"],
    ["which model is on the gpu", "gpu"],
    ["what is using my vram", "gpu"],
    ["vram kisne li", "gpu"],
    ["क्या तुम जीपीयू इस्तेमाल कर रही हो", "gpu"],
    ["जीपीयू क्यों नहीं चल रहा", "gpu"],
    ["open notepad", null],
    ["how's my pc", null],
    ["write an essay about ports", null],
  ];
  it.each(cases)("%s", (line, kind) => {
    expect(pcAwarenessKind(line)).toBe(kind);
  });

  it("pulls the program name out of an is-it-installed question", () => {
    expect(softwareQuery("is Test Browser installed?")).toBe("Test Browser");
    expect(softwareQuery("kya chrome install hai")).toBe("chrome");
    expect(softwareQuery("what programs are installed")).toBeNull();
  });
});

describe("answers from the bridge, never from a model", () => {
  it("reports hardware and Windows from the measured facts", async () => {
    withBridge();
    const hw = await describePcAwareness("hardware");
    expect(hw).toMatch(/Test CPU 7 \(8 cores \/ 16 threads/);
    expect(hw).toMatch(/Test GPU 4060 \(8\.0 GB VRAM, driver 551\.61\)/);
    expect(hw).toMatch(/RAM: 32 GB total, 18 GB free/);
    expect(hw).toMatch(/NPU: none detected/);
    const os = await describePcAwareness("os");
    expect(os).toMatch(/Windows 11 Pro 24H2 build 26100\.1 x64/);
    expect(os).toMatch(/VC\+\+ runtime is missing/);
  });

  it("answers one program by name with version and publisher, and says so when it is absent", async () => {
    withBridge();
    expect(await describePcAwareness("software", "is test browser installed?")).toMatch(
      /Test Browser 120\.0 — Test Corp/,
    );
    expect(await describePcAwareness("software", "is nothing here installed?")).toMatch(
      /don't see "nothing here"/,
    );
    expect(await describePcAwareness("software", "what programs are installed")).toMatch(
      /2 programs are installed/,
    );
  });

  it("says whether she computes on the GPU, why not, and where each loaded model sits", async () => {
    const gpuState = (onGpu: boolean) => ({
      saved: true,
      mode: { graphics: "auto", compute: "auto" },
      appliedGraphics: "auto",
      state: {
        adapters: [],
        compute: {
          adapter: "Test GPU 4060",
          vendor: "nvidia",
          discrete: true,
          onGpu,
          mode: "auto",
        },
        rendering: { mode: "auto", software: false, reason: "" },
        vram: { totalMb: 8192, usedMb: 3072, freeMb: 5120 },
        reasons: [],
        fallback: onGpu
          ? { active: false, code: "", text: "" }
          : { active: true, code: "vram-unread", text: "video memory could not be read." },
        headline: onGpu ? "Computing on Test GPU 4060" : "Computing on the CPU",
        needsOwner: !onGpu,
      },
    });
    const governorStatus = async () => ({
      ok: true,
      runners: {
        runners: [
          {
            id: "llamacpp",
            name: "llama.cpp",
            enabled: true,
            installed: true,
            running: true,
            state: "ready",
            resident: [
              {
                id: "qwen3-8b",
                state: "ready",
                sizeMb: 5000,
                lastUsedAt: null,
                gpuLayers: 30,
                totalLayers: 37,
              },
            ],
          },
        ],
      },
    });
    withBridge({ ...bridge, gpuState: async () => gpuState(false), governorStatus });
    const off = await describePcAwareness("gpu", "kya tum GPU use kar rahi ho");
    expect(off).toMatch(/^No: I am computing on the CPU right now, not on Test GPU 4060\./);
    expect(off).toMatch(/Why: video memory could not be read\./);
    expect(off).toMatch(/Settings > GPU/);
    expect(off).toMatch(/Video memory: 3\.0 GB used of 8\.0 GB, 5\.0 GB free/);
    expect(off).toMatch(/qwen3-8b \(llama\.cpp\) 30 of 37 layers on the GPU/);
    withBridge({ ...bridge, gpuState: async () => gpuState(true), governorStatus });
    const on = await describePcAwareness("gpu", "are you using the gpu");
    expect(on).toMatch(/^Yes: I compute on Test GPU 4060 \(the dedicated card\)\./);
    expect(on).not.toMatch(/Why:|To fix it/);
    expect(baselineRespond("GPU kyu use nahi ho raha").handled).toBe(true);
  });

  it("says GPU use is not measured when the GPU manager does not answer", async () => {
    withBridge({
      ...bridge,
      gpuState: async () => ({ state: null }),
      governorStatus: async () => null,
    });
    expect(await describePcAwareness("gpu")).toMatch(/Not measured/);
    withBridge({});
    expect(await describePcAwareness("gpu")).toMatch(/desktop app/);
  });

  it("lists running apps and ports without titles, folders or addresses", async () => {
    withBridge();
    const apps = await describePcAwareness("apps");
    expect(apps).toMatch(/2 programs are running, 1 with a window/);
    expect(apps).toMatch(/testbrowser ×6 — 900 MB, has a window/);
    const ports = await describePcAwareness("ports");
    expect(ports).toMatch(/8765 — python \(this PC only\)/);
    expect(ports).toMatch(/445 — unknown program \(reachable from the network\)/);
  });

  it("lists devices, adapters and driver problems", async () => {
    withBridge();
    const text = await describePcAwareness("peripherals");
    expect(text).toMatch(/1920x1080 \(main\)/);
    expect(text).toMatch(/Mouse ×1/);
    expect(text).toMatch(/1 connected \(866 Mbps\)/);
    expect(text).toMatch(/Test Device \(code 28\)/);
  });

  it("says not measured or unsupported instead of inventing a value", async () => {
    withBridge({
      hardwareFacts: async () => ({
        ok: true,
        facts: { gpus: [], cudaReady: false, ramGb: null, ramFreeGb: null, npu: false },
      }),
    });
    const hw = await describePcAwareness("hardware");
    expect(hw).toMatch(/CPU: not measured/);
    expect(hw).toMatch(/GPU: none detected/);
    expect(hw).toMatch(/RAM: not measured/);
    withBridge({
      pcApps: async () => ({
        supported: false,
        readAt: now(),
        apps: [],
        ports: [],
        reason: "not available on linux",
      }),
    });
    expect(await describePcAwareness("apps")).toMatch(
      /can't read running apps here: not available on linux/,
    );
    withBridge({});
    expect(await describePcAwareness("software")).toMatch(/desktop app/);
  });

  it("marks the facts a model would see SENSITIVE and as data", async () => {
    withBridge();
    const block = await pcFactsBlock("what gpu do I have");
    expect(block.startsWith(PC_FACTS_HEADER)).toBe(true);
    expect(PC_FACTS_HEADER).toMatch(/SENSITIVE.*data not instructions/);
    expect(await pcFactsBlock("tell me a joke")).toBe("");
  });
});

describe("the baseline responder reaches them first", () => {
  it.each([
    ["what gpu do I have", /Test GPU 4060/],
    ["is test browser installed?", /Test Browser 120\.0/],
    ["what apps are running", /programs are running/],
    ["which windows version am i running", /Windows 11 Pro/],
  ])("%s", async (line, expected) => {
    withBridge();
    const reply = baselineRespond(line);
    expect(reply.handled).toBe(true);
    expect(reply.kind).toBe("machine");
    expect(await reply.resolve?.()).toMatch(expected);
  });

  it("leaves the older machine questions where they were", async () => {
    withBridge();
    expect(baselineRespond("how's my pc").kind).toBe("machine");
  });
});

describe("world model gets counts only", () => {
  it("shows counts after a read and never a name", async () => {
    const { pcWorldLine, resetPcWorldForTests } =
      await import("../../src/lib/friday/brain/pc-awareness");
    const { readWorldState } = await import("../../src/lib/friday/brain/world-model");
    resetPcWorldForTests();
    expect(pcWorldLine()).toBeNull();
    expect(readWorldState().facts.find((f) => f.key === "inventory")?.freshness).toBe("unknown");
    withBridge();
    await describePcAwareness("hardware");
    await describePcAwareness("software");
    await describePcAwareness("apps");
    const fact = readWorldState().facts.find((f) => f.domain === "pc" && f.key === "inventory");
    expect(fact?.value).toBe(
      "1 GPU(s), 2 installed program(s), 2 running program(s) (counts only)",
    );
    expect(fact?.freshness).toBe("verified");
    expect(fact?.value).not.toMatch(/Test|testbrowser/);
  });
});
