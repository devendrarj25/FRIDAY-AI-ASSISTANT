import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { base, nvidia, other, igpu } from "./helpers/synthetic-pcs";

const require = createRequire(import.meta.url);
const setupPlan = require("../../electron/setup-plan.cjs");
const platform = require("../../electron/plan-platform.cjs");
const thresholds = require("../../electron/setup-thresholds.cjs");
const cudaTags = require("../../electron/cuda-tags.cjs");
const toolkit = require("../../scripts/prefetch-toolkit.cjs");
const training = require("../../scripts/setup-training.cjs");
const toolkitConfig = require("../../config/agent-toolkit.json");

// W8: the plan carries the platform (driver, VC++, WebView2, Node, Python, Git, Electron, packs, NPU), one row per toolkit
// entry, the training envs and the per-drive budgets; the toolkit and training scripts execute those rows.
const read = (rel: string) => fs.readFileSync(path.join(__dirname, "..", "..", rel), "utf8");
const win11 = {
  name: "Windows 11",
  edition: "Professional",
  build: 26100,
  vcRuntimeX64: true,
  webview2: true,
};
const VOICE = {
  root: path.join(__dirname, "..", "..", "testing", "setup-plan-fake-root"),
  exists: () => false,
  statfs: () => ({ bavail: 500 * 1024 ** 2, bsize: 1024 }),
};
const planOf = (facts: Record<string, any>, deps: Record<string, any> = {}) =>
  setupPlan.buildSetupPlan(
    { os: win11, admin: true, ...facts },
    { env: {}, installedModels: [], ...VOICE, ...deps },
  );
const driver = (plan: any) => plan.platform.find((r: any) => r.id === "gpu-driver");

describe("the display driver is a notice with the vendor page, never an install", () => {
  const withDriver = (v: string | null, extra: Record<string, any> = {}) =>
    planOf(
      nvidia(
        8,
        7,
        {
          driverVersion: v,
          cudaReady: v !== null,
          ...(v === null ? { cuda: { driverCuda: null } } : {}),
          ...extra,
        },
        { driver: v },
      ),
    );
  it.each([
    [null, "missing", "notice"],
    ["520.10", "below-floor", "notice"],
    ["527.40", "below-floor", "notice"],
    ["551.61", "below-floor", "notice"],
    ["570.65", "ok", "keep"],
    ["576.02", "ok", "keep"],
    ["580.88", "ok", "keep"],
  ])("NVIDIA driver %s is %s", (v, state, action) => {
    const row = driver(withDriver(v));
    expect(row.state).toBe(state);
    expect(row.action).toBe(action);
    expect(row.floor).toBe(
      require("../../config/gpu-driver-floors.json").nvidia.cuda.find((c: any) => c.cuda === "12.8")
        .minDriver,
    );
    expect(row.action).not.toBe("install");
  });
  it("names the CUDA each tier reaches and the target driver", () => {
    expect(driver(withDriver("580.88")).supportsCuda).toBe("13");
    expect(driver(withDriver("576.02")).supportsCuda).toBe("12.9");
    expect(driver(withDriver("570.65")).supportsCuda).toBe("12.8");
    expect(driver(withDriver("551.61")).supportsCuda).toBe("12.4");
    expect(driver(withDriver("530.30")).supportsCuda).toBe("12");
    expect(driver(withDriver("551.61")).target).toBe("580");
  });
  it("reads a Windows-style NVIDIA driver string", () => {
    expect(driver(withDriver("32.0.15.8088")).state).toBe("ok");
  });
  it("the notice carries the vendor page and says winget has no display-driver package", () => {
    const row = driver(withDriver("520.10"));
    expect(row.advice).toMatch(/nvidia\.com\/Download/);
    expect(row.line).toMatch(/needs 570\.65 or newer/);
    expect(row.advice).not.toMatch(/\.\s\(winget/);
    expect(row.advice).toMatch(/winget has no display-driver package/);
    expect(JSON.stringify(row)).not.toMatch(/winget install/);
  });
  it("never overwrites an OEM laptop driver", () => {
    const row = driver(
      planOf({
        ...nvidia(
          8,
          7,
          {
            power: { batteryPresent: true, onAc: true },
            oem: { manufacturer: "Dell Inc.", model: "XPS 15 9530" },
          },
          { driver: "520.10" },
        ),
      }),
    );
    expect(row.oemProtected).toBe(true);
    expect(row.advice).toMatch(/OEM driver is never overwritten/);
    expect(row.line).toMatch(/PC maker's support page/);
  });
  it("the OEM rule reads the PC maker, not the battery: a maker desktop and an unnamed laptop are not protected", () => {
    const oemOf = (facts: Record<string, any>) =>
      driver(planOf(nvidia(8, 7, facts, { driver: "520.10" }))).oemProtected;
    expect(oemOf({ oem: { manufacturer: "Dell Inc.", model: "OptiPlex 7010" } })).toBe(false);
    expect(oemOf({ power: { batteryPresent: true, onAc: true } })).toBe(false);
    expect(
      oemOf({
        power: { batteryPresent: true, onAc: true },
        oem: { manufacturer: "LENOVO", model: "82XV" },
      }),
    ).toBe(true);
  });
  it("one decision path: the planner row reads gpu-driver.cjs and the thresholds read its floors file", () => {
    expect(read("electron/plan-platform.cjs")).toContain('require("./gpu-driver.cjs")');
    expect(read("electron/plan-platform.cjs")).not.toMatch(/DRIVER_PAGES/);
    const file = require("../../config/gpu-driver-floors.json");
    const nv = thresholds.load().driverFloors.nvidia;
    expect(nv.min).toBe(file.nvidia.unusableBelow);
    expect(nv.tiers.map((t: any) => t.driver)).toEqual(["570.65", "576.02", "580"]);
    expect(require("../../config/setup-thresholds.json").driverFloors.nvidia).toBeUndefined();
    expect(cudaTags.MIN_DRIVER).toBe(file.nvidia.unusableBelow);
  });
  it("AMD and Intel have a driver date floor and no install", () => {
    const old = driver(planOf(other("amd", 12, {}, { driverDate: "2020-05-01" })));
    expect(old.state).toBe("below-floor");
    expect(old.floor).toBe(thresholds.load().driverFloors.amd.minDriverDate);
    expect(old.advice).toMatch(/amd\.com/);
    expect(driver(planOf(other("amd", 12, {}, { driverDate: "2025-05-01" }))).state).toBe("ok");
    expect(driver(planOf(other("intel", 12))).state).toBe("unmeasured");
    expect(driver(planOf(other("intel", 12, {}, { driverDate: "2019-01-01" }))).advice).toMatch(
      /intel\.com/,
    );
    expect(driver(planOf(other("amd", 12, {}, { vulkan: false }))).state).toBe("missing");
  });
  it("a PC with no graphics part has no driver to chase", () => {
    expect(driver(planOf(base({ gpus: [] }))).state).toBe("none");
  });
  it("the notices list carries the driver once, and the recorded plan keeps it", () => {
    const plan = withDriver("520.10");
    expect(plan.notices.some((n: any) => n.id === "gpu-driver")).toBe(true);
    const json = setupPlan.toJSON(plan);
    expect(json.platform.find((r: any) => r.id === "gpu-driver").state).toBe("below-floor");
    expect(json.required.some((r: any) => r.id === "gpu-driver")).toBe(false);
  });
});

describe("runtimes: VC++ from the registry, WebView2, Node, Python, Git, Electron, packs, NPU", () => {
  const rows = (facts: Record<string, any>, deps: Record<string, any> = {}): any =>
    Object.fromEntries(planOf(base(facts), deps).platform.map((r: any) => [r.id, r]));
  it("VC++ is judged by the registry version against the floor", () => {
    const floor = require("../../config/toolchain-versions.json").vcRedistMinimum;
    expect(rows({ os: { ...win11, vcRuntimeVersion: "14.30.1" } }).vcredist).toMatchObject({
      action: "install",
      floor,
    });
    expect(rows({ os: { ...win11, vcRuntimeVersion: "14.99.1" } }).vcredist.action).toBe("keep");
    expect(rows({ os: { ...win11, vcRuntimeX64: false } }).vcredist.action).toBe("install");
    expect(rows({ os: { ...win11, vcRuntimeX64: null } }).vcredist.action).toBe("unmeasured");
  });
  it("WebView2 present, missing or not measured", () => {
    expect(rows({ os: { ...win11, webview2: false } }).webview2.status).toBe("planned");
    expect(rows({ os: { ...win11, webview2: null } }).webview2.action).toBe("unmeasured");
  });
  it("an item that was not read is unmeasured, not guessed", () => {
    const r = rows({});
    expect(r.python.action).toBe("unmeasured");
    expect(r.git.action).toBe("unmeasured");
    expect(r.electron.action).toBe("unmeasured");
    expect(r["toolchain-packs"].action).toBe("unmeasured");
  });
  it("Python, Git, Electron and the packs come from what the record holds", () => {
    const r = rows(
      {},
      {
        runtimes: {
          python: { installed: true, version: "3.14.2" },
          git: { installed: false },
          electron: { cached: false, version: "45.6.1", arch: "arm64", bytes: 123 },
          venv: { present: false, path: "venv" },
        },
        versions: { pythonMinimum: "3.12.10", gitMinimum: "2.56.1" },
        exePacks: { manifest: { packs: [] }, wheels: [] },
      },
    );
    expect(r.python).toMatchObject({ action: "keep", installed: "3.14.2", floor: "3.12.10" });
    expect(r.git.action).toBe("install");
    expect(r.electron).toMatchObject({ action: "install", bytes: 123, electronArch: "arm64" });
    expect(r["python-venv"].action).toBe("install");
    expect(r["toolchain-packs"].action).toBe("keep");
  });
  it("an old Python is a planned update", () => {
    const r = rows(
      {},
      {
        runtimes: { python: { installed: true, version: "3.9.1" } },
        versions: { pythonMinimum: "3.12.10" },
      },
    );
    expect(r.python.action).toBe("install");
  });
  it("the NPU row says present, used or not, and why", () => {
    expect(rows({ npu: true }).npu).toMatchObject({ present: true, used: false });
    expect(rows({ npu: true }).npu.reason).toMatch(/not used/);
    expect(rows({}).npu.present).toBe(false);
  });
  it("every row has a reason and a status", () => {
    for (const row of planOf(nvidia(8, 7)).platform) {
      expect(typeof row.reason).toBe("string");
      expect(["present", "planned"]).toContain(row.status);
    }
  });
});

describe("toolkit rows: one per entry, the same gate the toolkit step used alone", () => {
  const pcs: Record<string, Record<string, any>> = {
    "16 GB, no virtualization, Home": base({
      os: { ...win11, edition: "Core" },
      virtualization: { enabled: false },
      memory: { totalGb: 16 },
    }),
    "24 GB Pro": base({ ramGb: 24, os: win11, virtualization: { enabled: true }, edge: true }),
    "tight system drive": base({ os: win11, systemDrive: { letter: "C:", freeGb: 12 } }),
  };
  it("a row exists for every toolkit entry", () => {
    const rows = planOf(base()).toolkit;
    expect(rows.map((r: any) => r.id)).toEqual(toolkitConfig.prefetch.map((e: any) => e.id));
  });
  it.each(Object.keys(pcs))("agrees with fitReason on %s", (name) => {
    const f = pcs[name] as Record<string, any>;
    const facts = platform.gateFactsOf(f);
    for (const row of planOf(f).toolkit) {
      const entry = toolkitConfig.prefetch.find((e: any) => e.id === row.id);
      if (
        entry.verdict === "ON-DEMAND" ||
        entry.requires?.includes("gpu") ||
        /nvidia|amd|intel/.test(entry.requires || "")
      )
        continue;
      const why = platform.fitReason(entry, facts);
      if (row.reason?.includes("(the system drive)")) continue; // the plan's own budget gate
      expect(row.state === "skipped-by-plan" ? row.reason : "").toBe(why);
    }
  });
  it("the toolkit step and the plan share ONE implementation of the gates", () => {
    expect(toolkit.fitReason).toBe(platform.fitReason);
    expect(toolkit.gateFactsOf).toBe(platform.gateFactsOf);
    expect(read("scripts/prefetch-toolkit.cjs")).not.toMatch(/^function fitReason/m);
  });
  it("toolkitPlan executes a plan row: a skipped row skips, with the plan's reason", () => {
    const entries = toolkitConfig.prefetch.filter((e: any) => e.id === "Ruby" || e.id === "Git");
    const planRows = new Map([
      ["Ruby", { id: "Ruby", state: "skipped-by-plan", reason: "this PC's plan says no" }],
      ["Git", { id: "Git", state: "planned" }],
    ]);
    const out = toolkit.toolkitPlan({
      entries,
      planRows,
      facts: null,
      detected: {},
      elevated: true,
    });
    expect(out.find((r: any) => r.id === "Ruby")).toMatchObject({
      action: "skip",
      note: "this PC's plan says no",
    });
    expect(out.find((r: any) => r.id === "Git").action).toBe("install");
  });
  it("a standard user gets the administrator notice up front, with the manual step", () => {
    const plan = planOf(base({ os: win11 }), {});
    const std = setupPlan.buildSetupPlan(
      { ...base({ os: win11 }), admin: false },
      { env: {}, installedModels: [] },
    );
    expect(plan.notices.some((n: any) => n.id === "administrator")).toBe(false);
    const note = std.notices.find((n: any) => n.id === "administrator");
    expect(note.reason).toMatch(/no administrator rights/);
    expect(note.advice).toMatch(/Install Manager/);
    expect(std.toolkit.find((r: any) => r.id === "Docker Desktop").needsAdmin).toBe(true);
    expect(std.toolkit.find((r: any) => r.id === "Docker Desktop").manual).toMatch(
      /needs administrator/,
    );
  });
  it("Windows Sandbox needs Pro or higher, Docker needs virtualization", () => {
    const home = planOf(
      base({ os: { ...win11, edition: "Core" }, virtualization: { enabled: true }, ramGb: 32 }),
    );
    expect(home.toolkit.find((r: any) => r.id.startsWith("Sandbox")).reason).toMatch(
      /Windows Home/,
    );
    const off = planOf(base({ os: win11, virtualization: { enabled: false }, ramGb: 32 }));
    expect(off.toolkit.find((r: any) => r.id === "Docker Desktop").reason).toMatch(
      /virtualization/,
    );
  });
  it("on ARM64 every row says how it runs: native or emulated", () => {
    const arm = planOf(base({ os: win11, arch: "arm64" }));
    const kinds = new Set(arm.toolkit.map((r: any) => r.arch));
    expect([...kinds].sort()).toEqual(["emulated", "native"]);
    expect(arm.toolkit.find((r: any) => r.id === "Docker Desktop").arch).toBe("native");
    expect(planOf(base({ os: win11 })).toolkit.every((r: any) => r.arch === "native")).toBe(true);
  });
  it("survives the recorded plan", () => {
    const json = setupPlan.toJSON(planOf(base({ os: win11 })));
    expect(json.toolkit.length).toBe(toolkitConfig.prefetch.length);
    expect(json.training.length).toBeGreaterThan(0);
  });
});

describe("per-drive budgets with 30 percent headroom", () => {
  it("a tight C: drive fails early and gates the machine-home tools by size", () => {
    const entries = [
      { id: "Big A", home: "machine", approxBytes: 2 * 1024 ** 3, verdict: "DEFAULT" },
      { id: "Big B", home: "machine", approxBytes: 2 * 1024 ** 3, verdict: "DEFAULT" },
      { id: "Small", home: "friday-root", approxBytes: 1024 ** 2, verdict: "DEFAULT" },
    ];
    const plan = planOf(
      base({ os: win11, systemDrive: { letter: "C:", freeGb: 4 }, diskFreeGb: 500 }),
      { entries },
    );
    const system = plan.budgets.find((b: any) => b.drive === "system");
    expect(system.freeGb).toBe(4);
    const byId: any = Object.fromEntries(plan.toolkit.map((r: any) => [r.id, r]));
    expect(byId["Big A"].state).toBe("planned");
    expect(byId["Big B"].state).toBe("skipped-by-plan");
    expect(byId["Big B"].reason).toMatch(
      /not enough disk space: needs 2\.6 GB.*\(the system drive\)$/,
    );
    expect(byId.Small.state).toBe("planned");
  });
  it("a drive that cannot hold its share is reported not ok, with its reason, in the notices", () => {
    const rows = platform.driveBudgets(
      { system: 5, friday: 500, ollama: 20 },
      { system: 20 * 1024 ** 3, friday: 10 * 1024 ** 3, ollama: 30 * 1024 ** 3 },
      thresholds.load(),
    );
    expect(rows.map((r: any) => [r.drive, r.ok])).toEqual([
      ["system", false],
      ["friday", true],
      ["ollama", false],
    ]);
    expect(rows[0].headroom).toBe(1.3);
    expect(rows[0].reason).toMatch(/system drive: needs 26 GB/);
  });
  it("Ollama's drive is its own budget when it is measured", () => {
    const plan = planOf(base({ os: win11, disk: { ollamaStoreFreeGb: 40 } }));
    expect(plan.budgets.map((b: any) => b.drive)).toEqual(
      ["system", "friday", "ollama"].filter(
        (d) => d !== "system" || plan.budgets[0].drive === "system",
      ),
    );
    expect(plan.budgets.find((b: any) => b.drive === "ollama").freeGb).toBe(40);
  });
  it("an unmeasured drive is said so and never fails", () => {
    const rows = platform.driveBudgets(
      { system: null, friday: null },
      { system: 1e12, friday: 1e12 },
      thresholds.load(),
    );
    expect(rows.every((r: any) => r.ok && r.note === "free space not measured")).toBe(true);
  });
});

describe("what waits for a network is a list with bytes in the record", () => {
  it("offline: the toolkit, voice, training and platform installs are deferred with their size", () => {
    const plan = planOf(nvidia(8, 7, { network: { online: false, metered: false } }));
    expect(plan.voice.planned).toBe(true);
    const ids = plan.deferred.items.map((x: any) => x.id);
    expect(ids).toContain("voice");
    expect(ids).toContain("training-kit");
    expect(plan.deferred.items.some((x: any) => x.kind === "tool")).toBe(true);
    expect(plan.deferred.totalBytes).toBe(
      plan.deferred.items.reduce((n: number, x: any) => n + x.bytes, 0),
    );
    expect(plan.deferred.items.every((x: any) => x.reason.length > 0)).toBe(true);
    expect(setupPlan.toJSON(plan).deferred.items.length).toBe(plan.deferred.items.length);
    expect(plan.budgets.every((b: any) => b.needBytes === 0)).toBe(true);
  });
  it("online and idle: nothing is deferred", () => {
    expect(planOf(nvidia(8, 7)).deferred.items.filter((x: any) => x.kind === "tool")).toEqual([]);
  });
});

describe("one set of thresholds", () => {
  it("the plan, setup-training and Doctor read the same numbers", () => {
    const t = thresholds.load();
    expect(t.driverFloors.nvidia.min).toBe(cudaTags.MIN_DRIVER);
    expect(t.diskLowGb).toBe(require("../../config/setup-thresholds.json").diskLowGb);
    const src = read("electron/setup-plan.cjs");
    expect(src).not.toMatch(/TRAINING_MIN_FREE_BYTES = \d/);
    expect(src).not.toMatch(/\* 0\.93/);
    const tr = read("scripts/setup-training.cjs");
    expect(tr).toContain('load("setup-thresholds.cjs")');
    expect(tr).not.toMatch(
      /const (MIN_FREE_BYTES|MIN_VRAM_MB|LITE_RESERVE_BYTES|SPACE_RESERVE_BYTES) = \d/,
    );
    expect(tr).not.toMatch(/\* 0\.93/);
  });
  it("a changed file moves every consumer", () => {
    const t = thresholds.load({
      training: { minFreeGb: 90 },
      ramSlack: 0.9,
      driverFloors: { amd: { minDriverDate: "2024-01-01" } },
    });
    expect(t.training.minFreeGb).toBe(90);
    expect(t.training.minVramMb).toBe(6000);
    expect(t.ramSlack).toBe(0.9);
    expect(t.driverFloors.amd.minDriverDate).toBe("2024-01-01");
    expect(thresholds.load({}).driverFloors.nvidia.tiers.map((x: any) => x.driver)).toEqual([
      "570.65",
      "576.02",
      "580",
    ]);
  });
  it("the training rows of the plan agree with guardEnv on the same PC", () => {
    const plan = planOf(nvidia(8, 7, {}, { computeCap: 8.6 }));
    const rows = new Map(plan.training.map((r: any) => [r.name, r]));
    const manifest = require("../../config/training-envs.json");
    for (const env of manifest.envs) {
      const short = env.name.replace(/^friday-train-/, "");
      const row: any = rows.get(short);
      if (!row) continue;
      const g = training.guardEnv(
        { ...env, kit: "full" },
        {
          freeBytes: 200 * 1024 ** 3,
          ramGb: 16,
          gpus: [
            { vendor: "nvidia", name: "x", driver: "576.80", computeCap: 8.6, vramTotalMb: 8192 },
          ],
        },
        { mode: "auto", policy: manifest.kitPolicy },
      );
      expect(row.state === "planned").toBe(g.ok);
    }
  });
  it("setup-training executes the plan's row instead of deciding again", () => {
    const env = {
      name: "friday-train-brain",
      kit: "full",
      sizeBytes: 1,
      requires: { gpu: "nvidia" },
    };
    const rows = new Map([
      ["brain", { state: "skipped-by-plan", reason: "the plan says no card" }],
    ]);
    expect(
      training.guardEnv(
        env,
        {
          gpus: [{ vendor: "nvidia", computeCap: 9, driver: "590", vramTotalMb: 24000 }],
          freeBytes: 1e13,
        },
        { mode: "auto", planRows: rows },
      ),
    ).toEqual({
      ok: false,
      reason: "the plan says no card",
    });
    const yes = new Map([["brain", { state: "planned" }]]);
    expect(
      training.guardEnv(env, { gpus: [], freeBytes: 0 }, { mode: "auto", planRows: yes }),
    ).toEqual({ ok: true });
    // the owner's switch off still wins
    expect(training.guardEnv(env, {}, { mode: "off", planRows: yes }).ok).toBe(false);
  });
  it("planTrainingRows reads the recorded plan's training rows by short name", () => {
    const map = training.planTrainingRows({
      plan: { training: [{ id: "friday-train-voice", name: "voice", state: "planned" }] },
    });
    expect(map.get("voice").state).toBe("planned");
    expect(training.planTrainingRows({ plan: {} })).toBeNull();
  });
});

describe("the closed gaps stay closed", () => {
  it("the toolkit reads the admin fact from the record, not from a second probe", () => {
    expect(read("scripts/prefetch-toolkit.cjs")).toMatch(/typeof facts\?\.admin === "boolean"/);
  });
  it("no display driver is installed by any script", () => {
    for (const file of ["electron/plan-platform.cjs", "electron/setup-plan.cjs"])
      expect(read(file)).not.toMatch(
        /winget (install|upgrade)[^"\n]*(Nvidia|AMD|Intel)[^"\n]*Driver/i,
      );
  });
  it("igpu-only PCs get a driver row without a CUDA claim", () => {
    const row = driver(planOf(igpu(16, { driverDate: "2025-01-01" })));
    expect(row.supportsCuda).toBeUndefined();
  });
});

describe("every plan row records its destination, and Doctor looks for it there", () => {
  const probes = require("../../scripts/doctor-probes.cjs");
  const plan = planOf(nvidia(8, 7, {}, { driver: "580.97" }), {
    runtimes: {
      venv: { present: true, path: "x" },
      electron: { version: "1", cached: true },
      python: { installed: true, version: "3.13" },
      git: { installed: true, version: "2.50" },
    },
    packBytes: 0,
  });
  const json = setupPlan.toJSON(plan);

  it("a PC thing sits at a system place and a FRIDAY thing under the FRIDAY folder", () => {
    const by = (id: string) => json.platform.find((r: any) => r.id === id);
    for (const id of ["gpu-driver", "vcredist", "webview2", "node", "python", "git", "electron"])
      expect(by(id)?.destination).toMatchObject({ home: "system", rel: null });
    expect(by("python-venv")?.destination).toEqual({
      home: "friday-root",
      where: "<FRIDAY_ROOT>\\runtime\\.venv",
      rel: ["runtime", ".venv"],
    });
    expect(by("toolchain-packs")?.destination.home).toBe("friday-root");
    for (const row of json.toolkit)
      expect(row.destination.home).toBe(row.home === "machine" ? "system" : "friday-root");
  });

  it("every required row has a recorded destination", () => {
    expect(json.required.length).toBeGreaterThan(0);
    for (const row of json.required)
      expect(row.destination, `row ${row.id}`).toMatchObject({ home: expect.any(String) });
    expect(json.required.find((r: any) => r.kind === "chat-model")?.destination.home).toBe(
      "system",
    );
  });

  it("Doctor finds each FRIDAY item at its recorded folder and names the one that is missing", () => {
    const root = path.join(path.sep, "fr");
    const rows = json.required.filter((r: any) => r.destination.rel);
    const all = probes.destinationRow(rows, { root, exists: () => true });
    expect(all.ok).toBe(true);
    expect(all.checked).toBeGreaterThan(0);
    const gone = path.join(root, "runtime", ".venv");
    const some = probes.destinationRow(
      [{ id: "x", destination: { home: "friday-root", where: "w", rel: ["runtime", ".venv"] } }],
      { root, exists: (p: string) => p !== gone },
    );
    expect(some).toMatchObject({ ok: false, checked: 1 });
    expect(some.found).toContain("x (w)");
    expect(
      probes.destinationRow([{ id: "d", destination: { home: "system", rel: null } }], {
        root,
        exists: () => false,
      }).checked,
    ).toBe(0);
  });
});
