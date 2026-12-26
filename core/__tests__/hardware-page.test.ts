// @vitest-environment jsdom
/**
 * Hardware, pressed: six readings that never invent a number, each opening its own facts; limits, and Windows Security
 * with an honest answer when it cannot be opened or read.
 */
import { createElement } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { HardwarePage } from "../../src/components/friday/hardware/HardwarePage";
import { gauges, mainDisk } from "../../src/components/friday/hardware/gauges";
import type { LiveMetrics, SystemSample } from "../../src/lib/friday/use-live-metrics";
import { click } from "./helpers/dom-mount";
import { button, hearToasts, openPage, preparePage, textOf, until } from "./helpers/press-page";

const metric = (value: number, available = true) => ({
  label: "",
  value,
  detail: "why",
  available,
});
const live = (available = true): LiveMetrics => ({
  cpu: metric(12, available),
  gpu: metric(41, available),
  ram: metric(50, available),
  vram: metric(30, available),
  net: { up: "", down: "", series: [1, 2] },
  uptime: "1 d",
  live: available,
  at: 1,
});
const sample = {
  at: 1,
  cpu: { percent: 12, cores: 8, model: "Test CPU" },
  ram: { percent: 50, usedGb: 8, freeGb: 8, totalGb: 16 },
  gpu: { available: true, name: "Card A", temperatureC: 64, percent: 41 },
  disks: [
    { id: "C:", totalGb: 100, freeGb: 5, percent: 95 },
    { id: "D:", totalGb: 500, freeGb: 300, percent: 40 },
  ],
  uptime: "1 d",
} as unknown as SystemSample;
const none = { detected: null, facts: null, sensors: null };

describe("the six readings", () => {
  it("shows a dash with the reason for what was not measured, also in the preview", () => {
    const shown = gauges({ live: live(false), sample: null, ...none });
    expect(shown.map((gauge) => gauge.key)).toEqual([
      "cpu",
      "gpu",
      "ram",
      "vram",
      "disk",
      "temperature",
    ]);
    // The preview carries made-up numbers: none of them reaches the page.
    for (const gauge of shown) expect(gauge.text, gauge.key).toBe("—");
    for (const gauge of shown) expect(gauge.sub, gauge.key).not.toBe("");
  });

  it("reads the drive FRIDAY lives on, and the graphics card's heat when the board says none", () => {
    const facts = { drives: [{ letter: "D:", holdsDataRoot: true }], gpus: [] } as never;
    expect(mainDisk(sample, facts)?.id).toBe("D:");
    expect(mainDisk(sample, null)?.id).toBe("C:");
    // Before the sampler answers, the measured facts carry the drive.
    const measured = { drives: [{ letter: "C:", totalGb: 200, freeGb: 50 }], gpus: [] } as never;
    expect(mainDisk(null, measured)).toMatchObject({ id: "C:", percent: 75 });
    const shown = gauges({ live: live(), sample, ...none, facts });
    const by = Object.fromEntries(shown.map((gauge) => [gauge.key, gauge]));
    expect(by["cpu"]).toMatchObject({ text: "12%", sub: "8 cores" });
    expect(by["disk"]).toMatchObject({ text: "40%", sub: "D: · 300 GB free" });
    expect(by["temperature"]).toMatchObject({ text: "64°C", sub: "graphics card" });
  });
});

describe("the page", () => {
  let said: string[] = [];
  let answers: { open: boolean; items: object[] | Error };
  beforeAll(preparePage);
  beforeEach(() => {
    said = hearToasts();
    answers = {
      open: true,
      items: [
        { id: "av", label: "Virus protection", state: "on", detail: "Defender" },
        { id: "fw", label: "Firewall", state: "off", detail: "all profiles" },
      ],
    };
    const known: Record<string, unknown> = {
      isDesktop: true,
      systemMetrics: async () => sample,
      subscribeSystemMetrics: async () => sample,
      detectSecurity: async () => {
        if (answers.items instanceof Error) throw answers.items;
        return { detectedAt: 5, supported: true, items: answers.items };
      },
      openWindowsSecurity: async () => ({ ok: answers.open }),
      detectHardware: async () => ({
        detectedAt: 5,
        platform: "win32",
        arch: "x64",
        cpu: { model: "Test CPU", cores: 8, speedMhz: null },
        memory: { totalGb: 16, freeGb: 8 },
        gpus: [],
        cuda: { available: false, version: null },
        plan: {
          backend: "cpu",
          reason: "no card",
          threads: 7,
          maxRamGb: 11,
          maxVramGb: 0,
          fallback: "cpu",
          backgroundThrottle: true,
        },
      }),
    };
    (window as unknown as { friday: unknown }).friday = new Proxy(known, {
      get: (target, key: string) =>
        key in target
          ? target[key]
          : /^on[A-Z]/.test(key)
            ? () => () => undefined
            : async () => null,
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
    delete (window as { friday?: unknown }).friday;
  });
  const open = (at = "/system") => openPage(createElement(HardwarePage), at);
  const panel = () => textOf(document.getElementById("system-panel"));

  // First: the shared sampler keeps the last reading it got.
  it("in the browser preview it says where the readings are", async () => {
    delete (window as { friday?: unknown }).friday;
    const view = await open();
    expect(panel()).toContain("Disk usage is measured in the FRIDAY desktop app.");
    expect(button("Open Windows Security")?.hasAttribute("disabled")).toBe(true);
    await view.unmount();
  });

  it("each reading opens the facts it stands for", async () => {
    const view = await open();
    expect(panel()).toContain("Graphics cards");
    await click(button(/^RAM /));
    expect(panel()).toContain("This PC, measured now");
    await click(button(/^Disk /));
    expect(panel()).toContain("Storage");
    await click(button(/^Temperature /));
    expect(panel()).toContain("Motherboard");
    await view.unmount();
  });

  it("Limits says what FRIDAY may use, in plain words", async () => {
    const view = await open("/system?section=limits");
    await until(() => panel().includes("7 of 8"), "the plan");
    expect(panel()).toContain("11 GB (70% cap)");
    expect(panel()).toContain("the processor takes over");
    expect(button("Change the limits")?.getAttribute("href")).toContain("section=performance");
    await view.unmount();
  });

  it("a protection that is off is named on top, and opening Windows Security says how it went", async () => {
    const view = await open("/system?section=security");
    await until(() => panel().includes("all profiles"), "the list");
    expect(textOf(document.body)).toContain("Firewall is off in Windows.");
    await click(button("Open Windows Security"));
    await until(() => said.length === 1, "a notice");
    answers.open = false;
    await click(button("Open Windows Security"));
    await until(() => said.length === 2, "a second notice");
    expect(said).toEqual([
      "success: Windows Security is open.",
      "error: Windows Security could not be opened: it is a part of Windows.",
    ]);
    await view.unmount();
  });

  it("a read that fails says why and can be tried again", async () => {
    answers.items = new Error("PowerShell did not answer");
    const view = await open("/system?section=security");
    await until(() => panel().includes("PowerShell did not answer"), "the reason");
    answers.items = [{ id: "av", label: "Virus protection", state: "on", detail: "Defender" }];
    await click(button("Retry"));
    await until(() => panel().includes("Virus protection"), "the list");
    await view.unmount();
  });
});
