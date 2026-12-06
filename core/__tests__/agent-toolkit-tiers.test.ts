/**
 * The agent toolkit data (config/agent-toolkit.json) follows the setup plan: every tool has a category and a verdict
 * (DEFAULT, OPTIONAL, ON-DEMAND), an install record with a source and fallbacks, and the run reads them: nothing
 * OPTIONAL or ON-DEMAND is fetched by default, a GPU entry needs a matching GPU, a Home edition skips the Sandbox.
 * No network and no installs: the toolchain is a stand-in.
 */
import { describe, expect, it } from "vitest";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const toolkit = require_(path.join(root, "scripts/prefetch-toolkit.cjs"));
const manifest = require_(path.join(root, "config/agent-toolkit.json")) as {
  prefetch: Entry[];
  optional: Entry[];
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
const all = [...manifest.prefetch, ...manifest.optional, ...manifest.onDemand, ...manifest.pending];
const byId = (id: string) => all.find((entry) => entry.id === id) as Entry;

describe("toolkit data: categories, verdicts and install records", () => {
  it("gives every entry a category of the plan and a verdict that matches the list it is in", () => {
    for (const entry of all) expect(CATEGORIES, entry.id).toContain(entry.category);
    for (const entry of manifest.prefetch)
      expect(["DEFAULT", "OPTIONAL"], entry.id).toContain(entry.verdict);
    // The CUDA Toolkit is the one OPTIONAL entry inside `prefetch`; everything else there is DEFAULT.
    expect(
      manifest.prefetch.filter((entry) => entry.verdict === "OPTIONAL").map((entry) => entry.id),
    ).toEqual(["CUDA Toolkit"]);
    for (const entry of manifest.optional) expect(entry.verdict, entry.id).toBe("OPTIONAL");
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
    expect(byId("LibreOffice").minRamGb).toBe(16);
    expect(byId("Vulkan SDK").requires).toBe("amd|intel");
    expect(byId("CUDA Toolkit").requires).toBe("nvidia-gpu");
  });

  it("adds the 2026-12-06 developer tools as OPTIONAL only, each from a GitHub release with its own digest, and SQLite as a default (ffprobe is a probe of the FFmpeg entry)", () => {
    for (const id of ["just", "hyperfine", "qpdf", "Tectonic", "delta", "fzf", "ImageMagick"]) {
      expect(
        manifest.optional.some((entry) => entry.id === id),
        id,
      ).toBe(true);
      expect(
        manifest.prefetch.some((entry) => entry.id === id),
        id,
      ).toBe(false);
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

  it("moves eSpeak NG and aria2 out of the default list and keeps the optional tools out of it too", () => {
    const wanted = new Set(manifest.prefetch.map((entry) => entry.id));
    for (const id of ["eSpeak NG", "aria2", "Playwright browsers", "yt-dlp"])
      expect(wanted.has(id), id).toBe(false);
    for (const id of ["eSpeak NG", "aria2"]) {
      expect(
        manifest.onDemand.some((entry) => entry.id === id),
        id,
      ).toBe(true);
      expect(byId(id).reason, id).toBeTruthy();
    }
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
      optional: true,
      detected: have ? { [id]: have } : {},
      ...over,
    })[0];

  it("reads the GPU vendors of requires, and the older nvidia-gpu means nvidia", () => {
    expect(toolkit.gpuVendorsOf("amd|intel")).toEqual(["amd", "intel"]);
    expect(toolkit.gpuVendorsOf("nvidia-gpu")).toEqual(["nvidia"]);
    expect(toolkit.gpuVendorsOf(undefined)).toEqual([]);
  });

  it("skips a GPU tool with `no GPU available` on a PC without a matching card, and waits when nothing was measured", () => {
    expect(plan("Vulkan SDK", { facts: { gpus: [], ramGb: 16 } })).toMatchObject({
      action: "skip",
      note: "no GPU available",
    });
    expect(plan("Vulkan SDK", { facts: { gpus: ["nvidia"], ramGb: 16 } }).note).toBe(
      "no GPU available",
    );
    expect(plan("Vulkan SDK", { facts: null }).note).toContain("not measured");
    expect(plan("Vulkan SDK", { facts: { gpus: ["intel"], ramGb: 16 } }).action).toBe("install");
    expect(plan("Vulkan SDK", { facts: { gpus: ["amd"], ramGb: 16 } }).action).toBe("install");
  });

  it("skips LibreOffice under 16 GB and installs it from 16 GB", () => {
    const small = plan("LibreOffice", { facts: { gpus: [], ramGb: 8 } });
    expect(small).toMatchObject({ action: "skip" });
    expect(small.note).toBe("needs 16 GB memory (this PC has 8 GB)");
    expect(plan("LibreOffice", { facts: { gpus: [], ramGb: 32 } }).action).toBe("install");
  });

  it("installs Noto Sans Devanagari only when Nirmala UI is missing", () => {
    expect(plan("Noto Sans Devanagari", { exists: () => true })).toMatchObject({
      action: "skip",
      note: "Nirmala UI is installed and already shapes Devanagari",
    });
    expect(plan("Noto Sans Devanagari", { exists: () => false }).action).toBe("install");
  });

  it("never installs an OPTIONAL entry by default, and never an ON-DEMAND one at all", () => {
    expect(plan("yt-dlp", { optional: false }).action).toBe("skip");
    expect(plan("yt-dlp", { optional: false }).note).toContain(
      "optional, not installed by default",
    );
    expect(plan("yt-dlp", { optional: true }).action).toBe("install");
    for (const id of ["aria2", "eSpeak NG"]) {
      const row = plan(id, { optional: true });
      expect(row, id).toMatchObject({ action: "skip" });
      expect(row.note, id).toContain("on demand");
    }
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
    await toolkit.prefetchToolkit("C:/friday", {
      platform: "win32",
      env: { CI: "", GITHUB_ACTIONS: "", ...env },
      ledger: toolkit.memoryLedger(),
      toolchain,
      progressLine: () => "",
      log: (line: string) => lines.push(line),
      ...(facts === undefined ? {} : { facts }),
    });
    return { jobs: toolchain.jobs, text: lines.join("\n") };
  };

  it("fetches no optional or on-demand tool by default and names them in the later table", async () => {
    const { jobs, text } = await run({});
    for (const id of ["yt-dlp", "ExifTool", "LibreOffice", "Vulkan SDK", "aria2", "eSpeak NG"])
      expect(jobs, id).not.toContain(id);
    expect(text).toMatch(/later +yt-dlp +- +Install Manager: optional, switch on/);
    expect(text).toMatch(/later +aria2 +- +Install Manager: /);
  });

  it("fetches the optional tools this PC fits when the switch is on, and skips the rest with the reason", async () => {
    const { jobs, text } = await run(
      { FRIDAY_PREFETCH_TOOLKIT_OPTIONAL: "1" },
      { gpus: [], ramGb: 8 },
    );
    expect(jobs).toContain("yt-dlp");
    expect(jobs).toContain("ExifTool");
    expect(jobs).not.toContain("LibreOffice");
    expect(jobs).not.toContain("Vulkan SDK");
    expect(jobs).not.toContain("aria2");
    expect(text).toMatch(/skipped +Vulkan SDK +- +no GPU available/);
    expect(text).toMatch(/skipped +LibreOffice +- +needs 16 GB memory \(this PC has 8 GB\)/);
  });
});
