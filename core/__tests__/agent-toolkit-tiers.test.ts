/**
 * The agent toolkit data (config/agent-toolkit.json) follows the setup plan (R10, capability-driven): every tool has a
 * category and a verdict (DEFAULT or ON-DEMAND), an install record with a source and fallbacks, and the run reads them:
 * what this PC fits is installed with no switch, an ON-DEMAND row is never part of setup, a Home edition leaves the
 * Sandbox out of the plan. There is no optional tier. No network and no installs: the toolchain is a stand-in.
 */
import { describe, expect, it } from "vitest";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const toolkit = require_(path.join(root, "scripts/prefetch-toolkit.cjs"));
const manifest = require_(path.join(root, "config/agent-toolkit.json")) as {
  prefetch: Entry[];
  onDemand: Entry[];
  pending: Entry[];
  wingetRepair: { steps: string[]; inSandbox: string };
};

type Install = {
  winget?: string;
  url?: string;
  source?: string | { sources: { kind: string; repo?: string; url?: string }[] };
  digest: string;
  fetchPolicy?: string;
  silent: string;
  license: string;
  sizeHint: number;
  fallbacks: { kind: string; ref: string }[];
};
type Entry = {
  id: string;
  category: string;
  verdict: string;
  requires?: string;
  minRamGb?: number;
  minDiskGb?: number;
  skipIfFile?: string;
  unsupportedNote?: string;
  install?: Install;
  reason?: string;
  why?: string;
  probe?: unknown;
  approxBytes?: number;
};

const CATEGORIES = [
  "Search/text",
  "Build",
  "Git",
  "Docs",
  "Languages",
  "Containers",
  "Devices",
  "Browser automation",
  "GPU SDK",
  "Download booster",
  "Office",
  "Media",
  "Big IDE",
];
const all = [...manifest.prefetch, ...manifest.onDemand, ...manifest.pending];
const byId = (id: string) => all.find((entry) => entry.id === id) as Entry;

describe("toolkit data: categories, verdicts and install records", () => {
  it("gives every entry a category of the plan and a verdict that matches the list it is in", () => {
    for (const entry of all) expect(CATEGORIES, entry.id).toContain(entry.category);
    for (const entry of manifest.prefetch) expect(entry.verdict, entry.id).toBe("DEFAULT");
    expect((manifest as Record<string, unknown>)["optional"]).toBeUndefined();
    for (const entry of manifest.onDemand) expect(entry.verdict, entry.id).toBe("ON-DEMAND");
    for (const entry of manifest.pending) expect(entry.verdict, entry.id).toBe("DEFAULT");
  });

  it("keeps an install record for every new tool: source, silent flags, licence, size hint, fallback and the digest it is checked against", () => {
    const withRecord = all.filter((entry) => entry.install);
    expect(withRecord.map((entry) => entry.id).sort()).toEqual(
      [
        "Android Platform Tools (adb)",
        "CUDA Toolkit",
        "ExifTool",
        "ImageMagick",
        "LibreOffice",
        "Noto Sans Devanagari",
        "Playwright browsers",
        "Vulkan SDK",
        "aria2",
        "bat",
        "Tectonic",
        "delta",
        "eSpeak NG",
        "fd",
        "fzf",
        "hyperfine",
        "just",
        "qpdf",
        "scrcpy",
        "yt-dlp",
      ].sort(),
    );
    for (const entry of withRecord) {
      const install = entry.install as Install;
      expect(install.license, entry.id).toBeTruthy();
      expect(install.silent, entry.id).toBeTruthy();
      expect(install.sizeHint, entry.id).toBeGreaterThan(0);
      expect(install.fallbacks.length, entry.id).toBeGreaterThanOrEqual(1);
      expect(install.digest, entry.id).toBeTruthy();
      expect(install.source, entry.id).toBeTruthy();
      if (install.url) expect(install.url, entry.id).toMatch(/^https:\/\//);
      // No hash, version or address is kept here: the pin resolver answers them at run time.
      expect(JSON.stringify(install), entry.id).not.toMatch(/[0-9a-f]{64}/);
      if (typeof install.source !== "string")
        expect(install.source!.sources.length, entry.id).toBeGreaterThanOrEqual(1);
    }
  });

  it("records the sources, choices and licences the plan names, and no version", () => {
    const install = (id: string) => byId(id).install as Install;
    expect(install("Playwright browsers")).toMatchObject({
      channel: "msedge",
      downloadHostEnv: "PLAYWRIGHT_DOWNLOAD_HOST",
    });
    const first = (id: string) =>
      (install(id).source as { sources: Record<string, string>[] }).sources[0];
    expect(first("Playwright browsers")).toMatchObject({ kind: "pypi-wheel", name: "playwright" });
    expect(first("yt-dlp")).toMatchObject({ kind: "github-releases", repo: "yt-dlp/yt-dlp" });
    expect(first("scrcpy")).toMatchObject({ kind: "github-releases", repo: "Genymobile/scrcpy" });
    expect(first("ExifTool")?.["url"]).toContain("exiftool.org");
    expect(first("LibreOffice")?.["url"]).toContain("download.documentfoundation.org");
    expect(first("Vulkan SDK")?.["url"]).toContain("vulkan.lunarg.com");
    expect(install("CUDA Toolkit").source).toBe("CUDA Toolkit");
    expect(install("aria2").license).toContain("GPL-2.0");
    expect(install("eSpeak NG").license).toContain("GPL");
    expect(byId("LibreOffice")).toMatchObject({ minDiskGb: 15 });
    expect(byId("LibreOffice")).not.toHaveProperty("minRamGb");
    expect(byId("Vulkan SDK").requires).toBe("amd|intel");
    expect(byId("CUDA Toolkit").requires).toBe("nvidia-gpu");
  });

  it("carries the 2026-12-06 developer tools as fit-gated defaults, each from a GitHub release with its own digest, and SQLite as a default (ffprobe is a probe of the FFmpeg entry)", () => {
    for (const id of ["just", "hyperfine", "qpdf", "Tectonic", "delta", "fzf", "ImageMagick"]) {
      expect(
        manifest.prefetch.some((entry) => entry.id === id),
        id,
      ).toBe(true);
      expect(byId(id).verdict, id).toBe("DEFAULT");
      expect(byId(id).install?.digest, id).toContain("digest");
    }
    for (const id of ["just", "hyperfine", "qpdf", "Tectonic", "delta", "fzf"]) {
      const source = byId(id).install?.source as { sources: { kind: string; asset: string }[] };
      expect(source.sources[0]?.kind, id).toBe("github-releases");
      expect(() => new RegExp(source.sources[0]?.asset ?? "("), id).not.toThrow();
    }
    expect(byId("Tectonic").why).toContain("network");
    for (const id of ["SQLite"]) {
      expect(
        manifest.prefetch.some((entry) => entry.id === id),
        id,
      ).toBe(true);
      expect(byId(id).verdict, id).toBe("DEFAULT");
    }
  });

  it("keeps aria2, the CUDA Toolkit and the Vulkan SDK out of setup as Install Manager rows, and plans eSpeak NG only on the voice plan's say-so", () => {
    const wanted = new Set(manifest.prefetch.map((entry) => entry.id));
    for (const id of ["aria2", "CUDA Toolkit", "Vulkan SDK"]) {
      expect(wanted.has(id), id).toBe(false);
      expect(
        manifest.onDemand.some((entry) => entry.id === id),
        id,
      ).toBe(true);
      expect(byId(id).reason, id).toBeTruthy();
    }
    for (const id of ["Playwright browsers", "yt-dlp", "LibreOffice"])
      expect(wanted.has(id), id).toBe(true);
    expect(wanted.has("eSpeak NG")).toBe(true);
    expect(byId("eSpeak NG").requires).toBe("voice-fallback");
    expect(byId("eSpeak NG").verdict).toBe("DEFAULT");
    expect(byId("Noto Sans Devanagari").skipIfFile).toContain("Nirmala");
  });

  it("installs fd, bat and adb by default from a resolved source, and holds nothing back as pending", () => {
    expect(manifest.pending).toEqual([]);
    for (const id of ["fd", "bat", "Android Platform Tools (adb)"]) {
      const entry = manifest.prefetch.find((row) => row.id === id) as unknown as Entry & {
        awaits?: string;
        install: { source: unknown; sizeHint: number };
      };
      expect(entry, id).toBeTruthy();
      expect(entry.verdict, id).toBe("DEFAULT");
      expect(entry.awaits, id).toBeUndefined();
      expect(entry.probe, id).toBeTruthy();
      expect(entry.install.source, id).toBeTruthy();
      expect(entry.install.sizeHint, id).toBeGreaterThan(0);
    }
    const repoOf = (id: string) =>
      (byId(id).install?.source as { sources: { repo: string }[] }).sources[0]?.repo;
    expect(repoOf("fd")).toBe("sharkdp/fd");
    expect(repoOf("bat")).toBe("sharkdp/bat");
    expect(byId("Android Platform Tools (adb)").install?.source).toBe(
      "Android Platform Tools (adb)",
    );
  });

  it("writes the winget repair step as data", () => {
    expect(manifest.wingetRepair.steps[0]).toContain("Add-AppxPackage -RegisterByFamilyName");
    expect(manifest.wingetRepair.inSandbox).toBe("Repair-WinGetPackageManager");
  });

  it("words the Windows Home skip of the Sandbox row exactly", () => {
    expect(byId("Sandbox runner (Windows Sandbox)").unsupportedNote).toBe(
      "skipped: Windows Home has no Windows Sandbox",
    );
  });
});

describe("toolkit plan: verdicts, GPU, memory, fonts and Home", () => {
  const plan = (id: string, over: Record<string, unknown> = {}, have: unknown = undefined) =>
    toolkit.toolkitPlan({
      entries: [byId(id)],
      detected: have ? { [id]: have } : {},
      ...over,
    })[0];

  it("reads the GPU vendors of requires, and the older nvidia-gpu means nvidia", () => {
    expect(toolkit.gpuVendorsOf("amd|intel")).toEqual(["amd", "intel"]);
    expect(toolkit.gpuVendorsOf("nvidia-gpu")).toEqual(["nvidia"]);
    expect(toolkit.gpuVendorsOf(undefined)).toEqual([]);
    expect(toolkit.gpuVendorsOf("virtualization,avx2")).toEqual([]);
  });

  it("waits for a measured GPU on a GPU row handed to the plan, and says `no GPU available` without a matching card", () => {
    const vulkan = { ...byId("Vulkan SDK"), verdict: "DEFAULT" };
    const run = (facts: unknown) =>
      toolkit.toolkitPlan({ entries: [vulkan], detected: {}, facts })[0];
    expect(run({ gpus: [], ramGb: 16 })).toMatchObject({
      action: "skip",
      note: "no GPU available",
    });
    expect(run({ gpus: ["nvidia"], ramGb: 16 }).note).toBe("no GPU available");
    expect(run(null).note).toContain("not measured");
    expect(run({ gpus: ["intel"], ramGb: 16 }).action).toBe("install");
    expect(run({ gpus: ["amd"], ramGb: 16 }).action).toBe("install");
  });

  it("installs LibreOffice at the 8 GB floor with 15 GB free on the system drive (no RAM gate below the floor), and leaves it out on a tight drive", () => {
    const facts = { gpus: [], ramGb: 16, diskFreeGb: 300, systemDiskFreeGb: 200 };
    expect(plan("LibreOffice", { facts }).action).toBe("install");
    // an unmeasured or any memory reading is never a reason to skip it: the floor is the only memory line
    expect(plan("LibreOffice", { facts: { ...facts, ramGb: 15.8 } }).action).toBe("install");
    const tight = plan("LibreOffice", { facts: { ...facts, systemDiskFreeGb: 9 } });
    expect(tight).toMatchObject({ action: "skip", gated: true });
    expect(tight.note).toContain("system drive");
  });

  it("installs Playwright browsers only when Edge is missing (no RAM gate at or below the 8 GB floor)", () => {
    const facts = { gpus: [], ramGb: 16, edge: false };
    expect(plan("Playwright browsers", { facts }).action).toBe("install");
    expect(plan("Playwright browsers", { facts: { ...facts, edge: true } }).action).toBe("skip");
  });

  it("installs Noto Sans Devanagari only when Nirmala UI is missing", () => {
    expect(plan("Noto Sans Devanagari", { exists: () => true })).toMatchObject({
      action: "skip",
      note: "Nirmala UI is installed and already shapes Devanagari",
    });
    expect(plan("Noto Sans Devanagari", { exists: () => false }).action).toBe("install");
  });

  it("installs the small tools on every PC, and never an ON-DEMAND entry", () => {
    for (const id of ["yt-dlp", "ExifTool", "scrcpy", "just", "fzf"])
      expect(plan(id, { facts: { gpus: [], ramGb: 4 } }).action, id).toBe("install");
    for (const id of ["aria2", "CUDA Toolkit"]) {
      const row = plan(id);
      expect(row, id).toMatchObject({ action: "skip" });
      expect(row.note, id).toContain("on demand");
    }
  });

  it("plans eSpeak NG only when the voice plan could place no neural voice", () => {
    expect(
      plan("eSpeak NG", { facts: { gpus: [], ramGb: 16, voiceNeedsFallback: false } }).action,
    ).toBe("skip");
    expect(
      plan("eSpeak NG", { facts: { gpus: [], ramGb: 16, voiceNeedsFallback: true } }).action,
    ).toBe("install");
    // An installed copy is kept.
    expect(
      plan("eSpeak NG", { facts: { gpus: [], ramGb: 16 } }, { installed: true, version: "1.52" })
        .action,
    ).toBe("keep");
  });

  it("says `skipped: Windows Home has no Windows Sandbox` on a Home edition and keeps the old text elsewhere", () => {
    const id = "Sandbox runner (Windows Sandbox)";
    const home = {
      installed: false,
      unsupported: true,
      manual: "not available on this Windows edition (Microsoft Windows 11 Home)",
    };
    expect(plan(id, {}, home).note).toBe("skipped: Windows Home has no Windows Sandbox");
    expect(plan(id, {}, { ...home, manual: "not available on this Windows edition" }).note).toBe(
      "not available on this Windows edition",
    );
  });

  it("skips an entry whose Install Manager row is not shipped yet, with a reason", () => {
    expect(plan("yt-dlp", { known: () => false })).toMatchObject({ action: "skip" });
    expect(plan("yt-dlp", { known: () => false }).note).toContain("Install Manager row");
  });
});

describe("toolkit run reads the new lists", () => {
  const stub = () => {
    const jobs: string[] = [];
    return {
      jobs,
      detectTools: async () => ({ tools: [] }),
      wingetUpgrades: async () => ({}),
      toolById: (id: string) => ({ id }),
      latestFor: async () => null,
      runJob: async (job: { id: string }) => {
        jobs.push(job.id);
        return { ok: true };
      },
    };
  };
  const run = async (env: Record<string, string>, facts?: unknown) => {
    const toolchain = stub();
    const lines: string[] = [];
    const rows = await toolkit.prefetchToolkit("C:/friday", {
      platform: "win32",
      env: { CI: "", GITHUB_ACTIONS: "", ...env },
      ledger: toolkit.memoryLedger(),
      toolchain,
      progressLine: () => "",
      log: (line: string) => lines.push(line),
      ...(facts === undefined ? {} : { facts }),
    });
    return { jobs: toolchain.jobs, text: lines.join("\n"), decisions: rows.decisions };
  };

  it("installs every tool this PC fits with no switch, and prints no optional, skipped or later wording", async () => {
    const { jobs, text } = await run(
      {},
      { gpus: [], ramGb: 32, diskFreeGb: 500, systemDiskFreeGb: 500 },
    );
    for (const id of ["yt-dlp", "ExifTool", "LibreOffice", "Go", "OpenJDK (Temurin)", "WSL 2"])
      expect(jobs, id).toContain(id);
    for (const id of ["Vulkan SDK", "CUDA Toolkit", "aria2", "eSpeak NG"])
      expect(jobs, id).not.toContain(id);
    expect(text).not.toMatch(/\b(skipped|optional|offered|later)\b|on demand|OPTIONAL=1/i);
  });

  it("leaves out what a small PC cannot run well, without a row, and records it as a decision", async () => {
    const { jobs, text, decisions } = await run(
      {},
      { gpus: [], ramGb: 3, diskFreeGb: 100, systemDiskFreeGb: 25, virtualization: true },
    );
    expect(jobs).toContain("yt-dlp");
    expect(jobs).toContain("ExifTool");
    expect(jobs).toContain("Go");
    expect(jobs).toContain("LibreOffice");
    // the SDKs need 40 GB free on the system drive; this PC has 25. Docker Desktop and WSL 2 keep their real memory
    // need (4 GB), which this measured 3 GB PC does not meet (a PC below the 8 GB floor stops at setup before this).
    for (const id of ["OpenJDK (Temurin)", ".NET SDK", "Docker Desktop"])
      expect(jobs, id).not.toContain(id);
    expect(jobs).not.toContain("WSL 2");
    expect(text).not.toMatch(/\b(skipped|optional|offered)\b|OpenJDK|Docker Desktop/i);
    expect(decisions.find((d: { id: string }) => d.id === "Docker Desktop")).toMatchObject({
      role: "tool",
      reason: "needs 4 GB memory (this PC has 3 GB)",
    });
    // A full system drive leaves out what is installed on it, by the same record.
    const full = await run({}, { gpus: [], ramGb: 32, diskFreeGb: 500, systemDiskFreeGb: 12 });
    expect(full.jobs).not.toContain("Go");
    expect(full.jobs).not.toContain("LibreOffice");
    expect(full.jobs).toContain("yt-dlp");
    expect(full.decisions.find((d: { id: string }) => d.id === "Go")?.reason).toBe(
      "needs 20 GB free disk space (the system drive has 12 GB)",
    );
  });

  it("an 8 GB PC (the floor) with room on the system drive gets every tool its disk fits, WSL 2 and Docker Desktop included", async () => {
    const { jobs } = await run(
      {},
      { gpus: [], ramGb: 7.7, diskFreeGb: 300, systemDiskFreeGb: 300, virtualization: true },
    );
    for (const id of ["OpenJDK (Temurin)", ".NET SDK", "Docker Desktop", "WSL 2", "LibreOffice"])
      expect(jobs, id).toContain(id);
  });

  it("FRIDAY_PREFETCH_TOOLKIT_OPTIONAL=1 is a silent owner override that installs everything the plan carries, whatever the PC measures", async () => {
    const { jobs, text } = await run(
      { FRIDAY_PREFETCH_TOOLKIT_OPTIONAL: "1" },
      { gpus: [], ramGb: 8, diskFreeGb: 50, systemDiskFreeGb: 20 },
    );
    for (const id of ["LibreOffice", "OpenJDK (Temurin)", "Docker Desktop", "eSpeak NG"])
      expect(jobs, id).toContain(id);
    expect(jobs).not.toContain("aria2");
    expect(text).not.toContain("FRIDAY_PREFETCH_TOOLKIT_OPTIONAL");
  });

  it("plans eSpeak NG when the voice plan sets facts.voiceNeedsFallback", async () => {
    const { jobs } = await run({}, { gpus: [], ramGb: 16, voiceNeedsFallback: true });
    expect(jobs).toContain("eSpeak NG");
  });
});
