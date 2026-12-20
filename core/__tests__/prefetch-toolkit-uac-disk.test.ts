/**
 * Step 3 (the agent toolkit) before its install loop: one banner when rows may show a Windows administrator prompt (UAC)
 * and nobody runs setup elevated, and one check of the rows' sizes against the free space of the target drive, with a
 * named reason when short. No network, no installs, no real disk: the toolchain and the free space are stand-ins.
 */
import { describe, expect, it } from "vitest";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const toolkit = require_(path.join(root, "scripts/prefetch-toolkit.cjs"));
const manifest = require_(path.join(root, "config/agent-toolkit.json"));

type Row = { id: string; uac?: boolean; elevated?: boolean; approxBytes: number };
const rowsOf = (): Row[] => manifest.prefetch;

describe("rows that show a UAC prompt are marked", () => {
  it("marks the winget MSI and EXE installers, and the plan rows carry the mark", () => {
    const marked = rowsOf()
      .filter((row) => row.uac)
      .map((row) => row.id)
      .sort();
    for (const id of ["Git", "7-Zip", "CMake", "Go", "PowerShell 7", "Graphviz", "Ruby"]) {
      expect(marked, id).toContain(id);
    }
    // Pandoc's official MSI is a per-user package and is run per user (ALLUSERS=2 MSIINSTALLPERUSER=1): no prompt, no mark.
    expect(marked).not.toContain("Pandoc");
    expect(require_(path.join(root, "electron/toolchain.cjs")).toolById("Pandoc")?.msiPerUser).toBe(
      true,
    );
    expect(
      String(require_("node:fs").readFileSync(path.join(root, "electron/toolchain.cjs"), "utf8")),
    ).toMatch(/T\("Pandoc"[\s\S]{0,900}msiPerUser: true/);
    const plan = toolkit.toolkitPlan({ detected: {}, elevated: true }) as Array<{
      id: string;
      uac?: boolean;
    }>;
    expect(plan.find((row) => row.id === "Git")?.uac).toBe(true);
    expect(plan.find((row) => row.id === "ripgrep")?.uac).toBeUndefined();
  });

  it("does not turn a UAC row into an administrator-only row (a quick build still installs Git)", () => {
    const quick = toolkit.toolkitPlan({ detected: {}, elevated: false }) as Array<{
      id: string;
      action: string;
    }>;
    expect(quick.find((row) => row.id === "Git")?.action).toBe("install");
  });
});

describe("diskPlan", () => {
  const rows = [
    { id: "A", action: "install", bytes: 600e6 },
    { id: "B", action: "install", bytes: 900e6 },
    { id: "C", action: "keep", bytes: 5e9 },
  ];
  it("is fine when the free space covers the sum with room to spare", () => {
    const plan = toolkit.diskPlan(rows, 50e9);
    expect(plan.ok).toBe(true);
    expect(plan.blocked).toEqual({});
  });
  it("names the sum and the free space when short, and blocks what no longer fits", () => {
    const plan = toolkit.diskPlan(rows, 2e9);
    expect(plan.ok).toBe(false);
    expect(plan.reason).toMatch(/^not enough disk space: needs [\d.]+ GB, [\d.]+ GB free$/);
    expect(plan.blocked["B"]).toBe(plan.reason);
    expect(plan.blocked["A"]).toBeUndefined();
  });
  it("never blocks on a number it could not measure", () => {
    expect(toolkit.diskPlan(rows, null).ok).toBe(true);
    expect(toolkit.diskPlan(rows, 0).ok).toBe(true);
    expect(toolkit.diskPlan(rows, Number.NaN).ok).toBe(true);
  });
});

function stub(missing: string[]) {
  const jobs: string[] = [];
  const have = new Set(
    rowsOf()
      .map((row) => row.id)
      .filter((id) => !missing.includes(id)),
  );
  return {
    jobs,
    detectTools: async () => ({
      tools: [...have].map((id) => ({
        id,
        installed: true,
        version: id === ".NET SDK" ? "10.0.100" : "1.0.0",
      })),
    }),
    wingetUpgrades: async () => ({}),
    toolById: (id: string) => ({ id }),
    latestFor: async () => null,
    isElevated: async () => false,
    runJob: async (job: { id: string }, emit: (e: unknown) => void) => {
      jobs.push(job.id);
      emit({ id: job.id, progress: 100 });
      have.add(job.id);
      return { ok: true, probe: { version: "1.0.0" } };
    },
  };
}
async function run(missing: string[], extra: Record<string, unknown> = {}, elevated = false) {
  const tools = stub(missing);
  tools.isElevated = async () => elevated;
  const lines: string[] = [];
  const rows = await toolkit.prefetchToolkit("C:/friday", {
    platform: "win32",
    env: { CI: "", GITHUB_ACTIONS: "" },
    ledger: toolkit.memoryLedger(),
    toolchain: tools,
    progressLine: () => "",
    log: (line: string) => lines.push(line),
    ...extra,
  });
  return { rows, lines, text: lines.join("\n"), jobs: tools.jobs };
}

describe("the UAC banner", () => {
  it("is one line, before the first install, naming how many rows may prompt", async () => {
    const { lines, jobs } = await run(["Git", "7-Zip", "ripgrep"]);
    const banner = lines.filter((line) => /administrator prompt/i.test(line));
    expect(banner).toHaveLength(1);
    expect(banner[0]).toMatch(/Git, 7-Zip may each show/);
    expect(banner[0]).toMatch(/administrator window/i);
    expect(jobs).toContain("Git");
    expect(lines.indexOf(banner[0]!)).toBeLessThan(
      lines.findIndex((line) => /fetching Git/.test(line)),
    );
  });
  it("is not printed when setup already runs elevated, or when no row can prompt", async () => {
    expect((await run(["Git", "7-Zip"], {}, true)).text).not.toMatch(/administrator prompt/i);
    expect((await run(["ripgrep"])).text).not.toMatch(/administrator prompt/i);
  });
});

describe("the disk check before the rows", () => {
  it("names the reason and fails the rows that no longer fit, without running them", async () => {
    const { rows, text, jobs } = await run(["Git", "CMake", "Go"], { freeBytes: 1.1e9 });
    expect(text).toMatch(/not enough disk space: needs [\d.]+ GB, [\d.]+ GB free/);
    const failed = rows.filter((row: { ok: boolean }) => !row.ok);
    expect(failed.length).toBeGreaterThan(0);
    expect(failed[0].error).toMatch(/^not enough disk space/);
    for (const row of failed) expect(jobs).not.toContain(row.id);
  });
  it("installs everything when the free space is plenty or unknown", async () => {
    expect((await run(["Git", "CMake"], { freeBytes: 500e9 })).jobs).toEqual(["Git", "CMake"]);
    expect((await run(["Git", "CMake"], { freeBytes: null })).jobs).toEqual(["Git", "CMake"]);
  });
});
