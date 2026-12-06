/**
 * The agent toolkit follows this PC's fit (R10, the owner's PC checkup): a tool whose gate fails (memory, free disk on
 * the drive its `home` names, virtualization, Windows edition, Edge, the voice plan) is NOT removed from the catalogue.
 * It is not part of this PC's plan: no row is printed, no skipped or offered line, only the plan `decisions` say why, and
 * the tool stays installable from the Install Manager. A fact that was not measured never holds a tool back, and an
 * installed tool is never held back. No network, no installs: the toolchain and the facts are stand-ins.
 */
import { describe, expect, it } from "vitest";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const toolkit = require_(path.join(root, "scripts/prefetch-toolkit.cjs"));
const manifest = require_(path.join(root, "config/agent-toolkit.json"));

type Facts = {
  gpus?: string[];
  ramGb?: number;
  diskFreeGb?: number | null;
  systemDiskFreeGb?: number | null;
  virtualMachine?: boolean | null;
  virtualization?: boolean | null;
  vramGb?: number | null;
  edge?: boolean | null;
  avx2?: boolean | null;
  metered?: boolean | null;
  voiceNeedsFallback?: boolean;
  edition?: string | null;
};
const GATED = ["WSL 2", "Docker Desktop", "Sandbox runner (Windows Sandbox)"];
const entry = (id: string) =>
  manifest.prefetch.find((row: { id: string }) => row.id === id) as Record<string, unknown>;
const good: Facts = {
  gpus: [],
  ramGb: 32,
  diskFreeGb: 500,
  systemDiskFreeGb: 500,
  virtualMachine: false,
  virtualization: true,
  edition: "Professional",
};

describe("the gates in the catalogue", () => {
  it("carries the owner's R10 gates in the catalogue, and every gated tool is still in it", () => {
    const gated = manifest.prefetch
      .filter((row: Record<string, unknown>) => toolkit.hasFitGate(row))
      .map((row: { id: string }) => row.id);
    for (const id of [
      ...GATED,
      "LibreOffice",
      "Playwright browsers",
      "ImageMagick",
      "eSpeak NG",
      "Go",
      "Rust",
      "PHP",
      "Composer",
      "Ruby",
      "OpenJDK (Temurin)",
      "Maven",
      "Gradle",
      "GCC and G++ (WinLibs)",
      ".NET SDK",
      "dotnet-script",
    ])
      expect(gated, id).toContain(id);
    // the real memory needs (Microsoft's WSL 2 and Windows Sandbox requirements, Docker Desktop's system requirements): the
    // 8 GB floor already meets all three, and no SDK carries a memory gate the floor would make false
    expect(entry("WSL 2")).toMatchObject({
      requires: "virtualization",
      minRamGb: 4,
      minDiskGb: 30,
      home: "machine",
    });
    expect(entry("Docker Desktop")).toMatchObject({
      requires: "virtualization",
      minRamGb: 4,
      minDiskGb: 60,
      home: "machine",
    });
    expect(entry("Sandbox runner (Windows Sandbox)")).toMatchObject({
      requires: "hyperv-capable",
      minRamGb: 4,
      minDiskGb: 10,
    });
    expect(entry("LibreOffice")).toMatchObject({ minDiskGb: 15 });
    // the old 8 GB gate equals the 8 GB floor (config/setup-thresholds.json), so it is gone, not repeated
    expect(entry("LibreOffice")).not.toHaveProperty("minRamGb");
    expect(entry("Playwright browsers")).toMatchObject({ requires: "edge-missing" });
    expect(entry("Playwright browsers")).not.toHaveProperty("minRamGb");
    expect(entry("ImageMagick")).toMatchObject({ minDiskGb: 10 });
    for (const id of ["Go", "Rust", "PHP", "Composer", "Ruby"]) {
      expect(entry(id), id).toMatchObject({ minDiskGb: 20 });
      expect(entry(id), id).not.toHaveProperty("minRamGb");
    }
    for (const id of [
      "OpenJDK (Temurin)",
      "Maven",
      "Gradle",
      "GCC and G++ (WinLibs)",
      ".NET SDK",
      "dotnet-script",
    ])
      expect(entry(id), id).toMatchObject({ minDiskGb: 40, home: "machine" });
    for (const id of [
      "OpenJDK (Temurin)",
      "Maven",
      "Gradle",
      "GCC and G++ (WinLibs)",
      ".NET SDK",
      "dotnet-script",
    ])
      expect(entry(id), id).not.toHaveProperty("minRamGb");
    // no memory gate in the catalogue is above the floor: every supported PC gets every tool its disk and hardware fit
    const floorGb = require_(path.join(root, "electron/setup-thresholds.cjs")).load().ramFloorGb;
    for (const row of manifest.prefetch as Array<{ id: string; minRamGb?: number }>)
      if (row.minRamGb) expect(row.minRamGb, row.id).toBeLessThanOrEqual(floorGb);
    expect(entry("eSpeak NG")["requires"]).toBe("voice-fallback");
    // The tools that were `optional` need no gate beyond what they need; the rest of the small tools install anywhere.
    for (const id of [
      "yt-dlp",
      "ExifTool",
      "scrcpy",
      "just",
      "hyperfine",
      "qpdf",
      "Tectonic",
      "delta",
      "fzf",
    ])
      expect(toolkit.hasFitGate(entry(id)), id).toBe(false);
  });
});

describe("fitReason", () => {
  const docker = entry("Docker Desktop");
  const sandbox = entry("Sandbox runner (Windows Sandbox)");

  it("says nothing for a PC that fits, and nothing when the facts are not measured", () => {
    for (const id of GATED) expect(toolkit.fitReason(entry(id), good), id).toBe("");
    expect(toolkit.fitReason(docker, null)).toBe("");
    expect(toolkit.fitReason(docker, { ramGb: 0 })).toBe("");
    expect(
      toolkit.fitReason(docker, {
        ramGb: 16,
        diskFreeGb: null,
        virtualMachine: null,
        edition: null,
      }),
    ).toBe("");
  });

  it("names the memory, the disk, the virtual machine and the Home edition", () => {
    expect(toolkit.fitReason(docker, { ...good, ramGb: 3 })).toBe(
      "needs 4 GB memory (this PC has 3 GB)",
    );
    // an 8 GB PC (7.7 reported, the floor of FRIDAY) and a 16 GB PC (15.8) fit; Windows reports a little under the nominal memory
    expect(toolkit.fitReason(docker, { ...good, ramGb: 7.7 })).toBe("");
    expect(toolkit.fitReason(docker, { ...good, ramGb: 15.8 })).toBe("");
    expect(toolkit.fitReason(docker, { ...good, ramGb: 3.8 })).toBe("");
    expect(toolkit.fitReason(docker, { ...good, ramGb: 3.5 })).toContain("needs 4 GB memory");
    // Docker Desktop's size is checked on the SYSTEM drive (its home is machine), not on the FRIDAY drive.
    expect(toolkit.fitReason(docker, { ...good, systemDiskFreeGb: 40 })).toBe(
      "needs 60 GB free disk space (the system drive has 40 GB)",
    );
    expect(toolkit.fitReason(docker, { ...good, diskFreeGb: 6.4 })).toBe("");
    expect(toolkit.fitReason(entry("Go"), { ...good, systemDiskFreeGb: 12 })).toContain(
      "system drive",
    );
    expect(toolkit.fitReason(entry("ImageMagick"), { ...good, systemDiskFreeGb: 6.4 })).toBe(
      "needs 10 GB free disk space (the system drive has 6 GB)",
    );
    // An entry whose home is the FRIDAY folder is checked against the FRIDAY drive.
    expect(
      toolkit.fitReason(
        { id: "t", minDiskGb: 10, home: "friday-root" },
        { ...good, diskFreeGb: 6.4 },
      ),
    ).toBe("needs 10 GB free disk space (the FRIDAY drive has 6 GB)");
    expect(toolkit.fitReason(docker, { ...good, virtualization: false })).toBe(
      "virtualization is turned off in the firmware",
    );
    // A guest whose hypervisor answers (nested virtualization measured on) fits; one that does not say is held back.
    expect(toolkit.fitReason(docker, { ...good, virtualMachine: true, virtualization: true })).toBe(
      "",
    );
    expect(
      toolkit.fitReason(docker, { ...good, virtualMachine: true, virtualization: null }),
    ).toContain("virtual machine");
    // Docker Desktop runs on Windows Home (WSL 2 backend); Windows Sandbox does not.
    expect(toolkit.fitReason(docker, { ...good, edition: "Core" })).toBe("");
    expect(toolkit.fitReason(sandbox, { ...good, edition: "Core" })).toContain("Windows Home");
    expect(toolkit.fitReason(sandbox, { ...good, edition: "CoreSingleLanguage" })).toContain(
      "Home",
    );
    expect(toolkit.fitReason(sandbox, { ...good, edition: "Enterprise" })).toBe("");
    expect(
      toolkit.fitReason(sandbox, { ...good, virtualMachine: true, virtualization: null }),
    ).toContain("virtual machine");
  });
});

describe("gateFactsOf reads the facts both shapes carry", () => {
  it("setup's facts (ramGb, diskFreeGb, vm, os.edition) and the hardware probe (memory, disk, capabilities)", () => {
    expect(
      toolkit.gateFactsOf({
        ramGb: 16,
        diskFreeGb: 120.5,
        vm: { isVirtual: true, why: "VMware" },
        os: { edition: "Core" },
        gpus: [
          { vendor: "NVIDIA", vramGb: 6 },
          { vendor: "nvidia", vramGb: 4 },
        ],
        systemDrive: { letter: "C:", freeGb: 80 },
        virtualization: { enabled: true, firmware: false, hypervisor: true },
        edge: true,
        cpu: { avx2: true },
        network: { metered: false },
        voiceNeedsFallback: true,
        admin: false,
      }),
    ).toEqual({
      gpus: ["nvidia"],
      vramGb: 6,
      ramGb: 16,
      diskFreeGb: 120.5,
      systemDiskFreeGb: 80,
      virtualMachine: true,
      virtualization: true,
      edition: "Core",
      edge: true,
      avx2: true,
      metered: false,
      voiceNeedsFallback: true,
      admin: false,
    });
    expect(
      toolkit.gateFactsOf({
        memory: { totalGb: 8 },
        disk: { freeGb: 40 },
        capabilities: { vm: { isVirtual: false }, os: { edition: "Professional" } },
        gpus: [],
      }),
    ).toEqual({
      gpus: [],
      vramGb: 0,
      ramGb: 8,
      diskFreeGb: 40,
      systemDiskFreeGb: null,
      virtualMachine: false,
      virtualization: null,
      edition: "Professional",
      edge: null,
      avx2: null,
      metered: null,
      voiceNeedsFallback: false,
      admin: null,
    });
    expect(toolkit.gateFactsOf({})).toMatchObject({
      ramGb: 0,
      diskFreeGb: null,
      virtualMachine: null,
      vramGb: null,
      virtualization: null,
    });
    expect(toolkit.gateFactsOf(null)).toBeNull();
  });
});

describe("the other fit values: edge, avx2, unmetered, voice plan, video memory, notHome", () => {
  const e = (extra: Record<string, unknown>) => ({ id: "x", ...extra });
  it("leaves a tool out only on a measured failure, and eSpeak NG only when the voice plan asks", () => {
    expect(toolkit.fitReason(e({ requires: "edge-missing" }), { ...good, edge: true })).toContain(
      "Edge",
    );
    expect(toolkit.fitReason(e({ requires: "edge-missing" }), { ...good, edge: false })).toBe("");
    expect(toolkit.fitReason(e({ requires: "edge-missing" }), { ...good, edge: null })).toBe("");
    expect(toolkit.fitReason(e({ requires: "avx2" }), { ...good, avx2: false })).toContain("AVX2");
    expect(toolkit.fitReason(e({ requires: "avx2" }), { ...good, avx2: null })).toBe("");
    expect(toolkit.fitReason(e({ requires: "unmetered" }), { ...good, metered: true })).toContain(
      "metered",
    );
    expect(toolkit.fitReason(e({ requires: "unmetered" }), { ...good, metered: false })).toBe("");
    expect(toolkit.fitReason(e({ requires: "nothome" }), { ...good, edition: "CoreN" })).toContain(
      "Home",
    );
    expect(
      toolkit.fitReason(e({ requires: "windows-pro,avx2" }), { ...good, avx2: false }),
    ).toContain("AVX2");
    const espeak = entry("eSpeak NG");
    expect(toolkit.fitReason(espeak, { ...good, voiceNeedsFallback: true })).toBe("");
    expect(toolkit.fitReason(espeak, { ...good, voiceNeedsFallback: false })).toContain(
      "neural voice",
    );
    expect(toolkit.fitReason(espeak, null)).toContain("neural voice");
    const card = e({ vramGb: 8 });
    expect(toolkit.fitReason(card, { ...good, vramGb: 6 })).toBe(
      "needs 8 GB video memory (this PC has 6 GB)",
    );
    expect(toolkit.fitReason(card, { ...good, vramGb: 0 })).toContain("graphics card");
    expect(toolkit.fitReason(card, { ...good, vramGb: null })).toBe("");
    expect(toolkit.fitReason(card, { ...good, vramGb: 12 })).toBe("");
    expect(toolkit.hasFitGate(card)).toBe(true);
  });
});

describe("toolkitPlan", () => {
  const plan = (fitFacts: Facts | null, detected: Record<string, unknown> = {}) =>
    toolkit.toolkitPlan({ fitFacts, detected, entries: GATED.map(entry), update: false }) as Array<{
      id: string;
      action: string;
      gated?: boolean;
      note?: string;
    }>;

  it("leaves a tool this PC does not fit out of its plan, with its reason, and installs the rest", () => {
    const rows = plan({ ...good, ramGb: 2 });
    expect(rows.map((r) => r.id)).toEqual(GATED);
    for (const row of rows) {
      expect(row.action, row.id).toBe("skip");
      expect(row.gated, row.id).toBe(true);
    }
    expect(rows[2]?.note).toContain("needs 4 GB memory");
    expect(plan(good).map((r) => r.action)).toEqual(["install", "install", "install"]);
    expect(plan(null).map((r) => r.action)).toEqual(["install", "install", "install"]);
  });

  it("the owner's override (force) installs what this PC does not fit", () => {
    const rows = toolkit.toolkitPlan({
      fitFacts: { ...good, ramGb: 2 },
      detected: {},
      entries: GATED.map(entry),
      force: true,
    });
    expect(rows.map((r: { action: string }) => r.action)).toEqual([
      "install",
      "install",
      "install",
    ]);
  });

  it("records every absent tool as a decision {id, role, reason}", () => {
    const rows = plan({ ...good, ramGb: 2 });
    const decisions = toolkit.toolkitDecisions(rows, { onDemand: [] });
    expect(decisions).toEqual(
      GATED.map((id) => ({ id, role: "tool", reason: expect.stringContaining("memory") })),
    );
  });

  it("never holds back a tool that is already installed", () => {
    const rows = plan(
      { ...good, ramGb: 2, virtualMachine: true },
      { "Docker Desktop": { installed: true, version: "4.0.0" } },
    );
    expect(rows.find((r) => r.id === "Docker Desktop")?.action).not.toBe("skip");
  });
});

describe("prefetchToolkit prints nothing for what this PC does not carry", () => {
  const win = { platform: "win32", env: { CI: "", GITHUB_ACTIONS: "" } };

  async function run(facts: Facts | null, installed: string[] = []) {
    const present = manifest.prefetch
      .map((row: { id: string }) => row.id)
      .filter((id: string) => !GATED.includes(id) || installed.includes(id));
    const jobs: string[] = [];
    const tally: Array<{
      name: string;
      counts: Record<string, number>;
      opts: Record<string, unknown>;
    }> = [];
    const lines: string[] = [];
    const toolchain = {
      detectTools: async () => ({
        tools: present.map((id: string) => ({
          id,
          installed: true,
          version: id === ".NET SDK" ? "10.0.100" : "1.0.0",
        })),
      }),
      wingetUpgrades: async () => ({}),
      toolById: (id: string) => ({ id }),
      latestFor: async () => null,
      runJob: async (job: { id: string }) => {
        jobs.push(job.id);
        return { ok: true };
      },
    };
    const stamps = {
      fresh: () => null,
      record: () => undefined,
      clear: () => undefined,
      tally: (name: string, counts: Record<string, number>, opts: Record<string, unknown>) =>
        tally.push({ name, counts, opts }),
    };
    const rows = await toolkit.prefetchToolkit("C:/friday", {
      ...win,
      toolchain,
      stamps,
      ledger: toolkit.memoryLedger(),
      facts,
      log: (l: string) => lines.push(l),
    });
    return { jobs, tally, lines: lines.join("\n"), decisions: rows.decisions };
  }

  it("a PC that does not fit: nothing is installed, no row or skipped line is printed, and the decisions carry the reasons", async () => {
    const { jobs, tally, lines, decisions } = await run({
      ...good,
      ramGb: 3,
      virtualMachine: true,
      virtualization: null,
      edition: "Core",
    });
    expect(jobs).toEqual([]);
    expect(lines).not.toMatch(/skipped|offered|optional|Docker Desktop|WSL 2/i);
    const stage = tally.find((t) => t.name === "agent-tools");
    expect(stage?.counts["skipped"]).toBe(0);
    expect(stage?.opts["skippedRows"]).toBeUndefined();
    for (const id of GATED)
      expect(
        decisions.find((d: { id: string }) => d.id === id),
        id,
      ).toMatchObject({
        role: "tool",
        reason: expect.stringContaining("virtual machine"),
      });
  });

  it("a PC that fits installs all three; one that was not measured does too", async () => {
    for (const facts of [good, null]) {
      const { jobs, decisions } = await run(facts);
      expect(jobs).toEqual(GATED);
      for (const id of GATED) expect(decisions.map((d: { id: string }) => d.id)).not.toContain(id);
    }
  });

  it("an installed Docker Desktop is kept on a PC that would not fit it", async () => {
    const { jobs } = await run({ ...good, ramGb: 3, virtualMachine: true }, ["Docker Desktop"]);
    expect(jobs).not.toContain("Docker Desktop");
  });
});
