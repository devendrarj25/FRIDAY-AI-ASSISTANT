/**
 * The agent toolkit follows this PC's fit (the owner's PC checkup): a tool whose gate fails (memory, free disk,
 * virtualization, Windows edition) is NOT removed from the catalogue. It is skipped for this run with its reason, listed
 * once under "Offered, not installed" in the closing check, and stays installable from the Install Manager. A fact that
 * was not measured never holds a tool back. No network, no installs: the toolchain and the facts are stand-ins.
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
  virtualMachine?: boolean | null;
  edition?: string | null;
};
const GATED = ["WSL 2", "Docker Desktop", "Sandbox runner (Windows Sandbox)"];
const entry = (id: string) =>
  manifest.prefetch.find((row: { id: string }) => row.id === id) as Record<string, unknown>;
const good: Facts = {
  gpus: [],
  ramGb: 32,
  diskFreeGb: 500,
  virtualMachine: false,
  edition: "Professional",
};

describe("the gates in the catalogue", () => {
  it("only the container tools carry a fit gate, and every one is still in the catalogue", () => {
    const gated = manifest.prefetch
      .filter((row: Record<string, unknown>) => toolkit.hasFitGate(row))
      .map((row: { id: string }) => row.id);
    expect(gated.sort()).toEqual([...GATED].sort());
    expect(entry("WSL 2")).toMatchObject({ requires: "virtualization", minRamGb: 4, minDiskGb: 5 });
    expect(entry("Docker Desktop")).toMatchObject({
      requires: "virtualization",
      minRamGb: 4,
      minDiskGb: 10,
    });
    expect(entry("Sandbox runner (Windows Sandbox)")).toMatchObject({
      requires: "hyperv-capable",
      minRamGb: 4,
      minDiskGb: 1,
    });
    // The older GPU gates are untouched.
    expect(entry("CUDA Toolkit")["requires"]).toBe("nvidia-gpu");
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
    expect(toolkit.fitReason(docker, { ...good, diskFreeGb: 6.4 })).toBe(
      "needs 10 GB free disk space (the FRIDAY drive has 6 GB)",
    );
    expect(toolkit.fitReason(docker, { ...good, virtualMachine: true })).toContain(
      "virtual machine",
    );
    // Docker Desktop runs on Windows Home (WSL 2 backend); Windows Sandbox does not.
    expect(toolkit.fitReason(docker, { ...good, edition: "Core" })).toBe("");
    expect(toolkit.fitReason(sandbox, { ...good, edition: "Core" })).toContain("Windows Home");
    expect(toolkit.fitReason(sandbox, { ...good, edition: "CoreSingleLanguage" })).toContain(
      "Home",
    );
    expect(toolkit.fitReason(sandbox, { ...good, edition: "Enterprise" })).toBe("");
    expect(toolkit.fitReason(sandbox, { ...good, virtualMachine: true })).toContain(
      "virtual machine",
    );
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
        gpus: [{ vendor: "NVIDIA" }, { vendor: "nvidia" }],
      }),
    ).toEqual({
      gpus: ["nvidia"],
      ramGb: 16,
      diskFreeGb: 120.5,
      virtualMachine: true,
      edition: "Core",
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
      ramGb: 8,
      diskFreeGb: 40,
      virtualMachine: false,
      edition: "Professional",
    });
    expect(toolkit.gateFactsOf({})).toMatchObject({
      ramGb: 0,
      diskFreeGb: null,
      virtualMachine: null,
    });
    expect(toolkit.gateFactsOf(null)).toBeNull();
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

  it("offers a tool this PC does not fit, with its reason, and installs the rest", () => {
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

  it("never holds back a tool that is already installed", () => {
    const rows = plan(
      { ...good, ramGb: 2, virtualMachine: true },
      { "Docker Desktop": { installed: true, version: "4.0.0" } },
    );
    expect(rows.find((r) => r.id === "Docker Desktop")?.action).not.toBe("skip");
  });
});

describe("prefetchToolkit lists what it offers", () => {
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
    await toolkit.prefetchToolkit("C:/friday", {
      ...win,
      toolchain,
      stamps,
      ledger: toolkit.memoryLedger(),
      facts,
      log: (l: string) => lines.push(l),
    });
    return { jobs, tally, lines: lines.join("\n") };
  }

  it("a PC that does not fit: the three are skipped, nothing is installed, and the tally lists them for the closing check", async () => {
    const { jobs, tally, lines } = await run({
      ...good,
      ramGb: 3,
      virtualMachine: true,
      edition: "Core",
    });
    expect(jobs).toEqual([]);
    expect(lines).toMatch(/skipped +Docker Desktop +- +this PC is a virtual machine/);
    expect(lines).toMatch(/skipped +WSL 2/);
    const stage = tally.find((t) => t.name === "agent-tools");
    // The count adds the three offered tools to the ones the Install Manager keeps for later (same on every PC).
    const baseline = (await run(good)).tally.find((t) => t.name === "agent-tools");
    expect(stage?.counts["skipped"]).toBe((baseline?.counts["skipped"] ?? 0) + 3);
    expect(stage?.opts["skippedRows"]).toEqual([
      { item: "WSL 2", reason: expect.stringContaining("virtual machine") },
      { item: "Docker Desktop", reason: expect.stringContaining("virtual machine") },
      {
        item: "Sandbox runner (Windows Sandbox)",
        reason: expect.stringContaining("virtual machine"),
      },
    ]);
  });

  it("a PC that fits installs all three; one that was not measured does too", async () => {
    for (const facts of [good, null]) {
      const { jobs, tally } = await run(facts);
      expect(jobs).toEqual(GATED);
      const stage = tally.find((t) => t.name === "agent-tools");
      expect(stage?.opts["skippedRows"]).toEqual([]);
    }
  });

  it("an installed Docker Desktop is kept on a PC that would not fit it", async () => {
    const { jobs } = await run({ ...good, ramGb: 3, virtualMachine: true }, ["Docker Desktop"]);
    expect(jobs).not.toContain("Docker Desktop");
  });
});
