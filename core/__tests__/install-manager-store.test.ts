/**
 * The Install Manager store (src/lib/friday/installer-engine.ts) against a fake desktop bridge: the owner's OK reaches
 * the main process's autonomy gate, a refusal or a manual step is never a "failure", one update verdict for both lists,
 * a finished update that still reads old is named instead of offered again, rollback and the row buttons follow what is
 * known, Pause and a lost connection hold the real queue, a job's re-scan does not re-read every source, models and
 * their runners are the Models page's, one row per real component, and one section list. Fake bridge, no network, no
 * installer, no Windows, no clock.
 */
import { installPageSource } from "./helpers/install-page-source";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  installer,
  isJobActive,
  isNewerVersion,
  isOlderVersion,
  type Job,
  type ToolJobResult,
} from "../../src/lib/friday/installer-engine";
import {
  CATALOG_SECTIONS,
  catalog,
  installManagerSections,
  installerFunctionsFor,
  isModelOwned,
  isModelOwnedTool,
  LEGACY_CATEGORY,
  modelsHomeOf,
  sectionOf,
} from "../../src/lib/friday/catalog";
import { consentWording, INSTALLER_SCOPES, rowInKinds } from "../../src/lib/friday/installer-fit";
import { InstallerCatalogStore, updateResultOf } from "../../src/lib/friday/use-installer-catalog";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const vendor = require_("../../electron/vendor-sources.cjs") as {
  isNewerVersion: (latest: string, have: string) => boolean;
};
const toolchain = require_("../../electron/toolchain.cjs") as {
  TOOLS: Array<{ id: string; category: string; engine?: string; pipBundle?: string }>;
  toolById: (id: string) => { id: string; category: string; engine?: string } | null;
};

type Fake = {
  runToolJob: ReturnType<typeof vi.fn>;
  detectTools: ReturnType<typeof vi.fn>;
  latestToolVersions: ReturnType<typeof vi.fn>;
  cancelToolJob: ReturnType<typeof vi.fn>;
};

const store = installer as unknown as {
  state: any;
  updateTried: Record<string, string>;
  noteUpdateOutcome: (pkg: string) => void;
  desktopApi: () => unknown;
  desktopActive: boolean;
  desktopJobId: string | null;
  released: Set<string>;
};

const PKG = "ripgrep";

/** A desktop bridge whose scan reports `PKG` (and the rows given) at the versions given. */
function desktop(
  run: (job: { id: string; action: string; consent?: { granted: boolean } }) => ToolJobResult,
  tools: Array<{ id: string; version: string | null; aliasOf?: string; alsoKnownAs?: string[] }> = [
    { id: PKG, version: "14.0.0" },
  ],
): Fake {
  const fake: Fake = {
    runToolJob: vi.fn(async (job) => run(job)),
    detectTools: vi.fn(async () => ({
      at: 1,
      tools: tools.map((t) => ({
        id: t.id,
        installed: t.version !== null,
        version: t.version,
        status: t.version ? "Ready" : "Missing",
        path: null,
        manager: "winget",
        source: "github.com",
        url: "https://github.com/",
        ...(t.aliasOf ? { aliasOf: t.aliasOf } : {}),
        ...(t.alsoKnownAs ? { alsoKnownAs: t.alsoKnownAs } : {}),
      })),
    })),
    latestToolVersions: vi.fn(async () => ({ [PKG]: "14.1.0" })),
    cancelToolJob: vi.fn(async () => true),
  };
  vi.spyOn(store, "desktopApi").mockReturnValue(fake);
  store.state.bridge = "desktop";
  return fake;
}

const settle = async (job: Job | null) => {
  expect(job).toBeTruthy();
  return installer.whenSettled(job!.id);
};

beforeEach(() => {
  store.state.bridge = "simulated";
  store.state.jobs = [];
  store.state.installed = {};
  store.state.previous = {};
  store.state.latest = {};
  store.state.probe = {};
  store.state.probed = [];
  store.state.extra = [];
  store.state.verdicts = {};
  store.state.aliasOf = {};
  store.state.paused = false;
  store.state.online = true;
  store.desktopActive = false;
  store.desktopJobId = null;
  store.released.clear();
  store.updateTried = {};
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  store.state.bridge = "simulated";
  store.state.jobs = [];
  store.state.paused = false;
  store.state.online = true;
});

describe("a toolkit's install request (installer:enqueue-request)", () => {
  const gate = (job: { consent?: { granted: boolean } }): ToolJobResult =>
    job.consent?.granted
      ? { ok: true, version: "14.1.0" }
      : { ok: false, allowed: false, needsConsent: true, reason: "needs your OK" };

  it("queues the row without the owner's OK, so it waits at 'Needs OK'", async () => {
    const fake = desktop(gate, [{ id: PKG, version: null }]);
    store.state.probed = [PKG];
    const job = await installer.acceptToolkitRequest({
      pkg: PKG,
      action: "install",
      caller: "tools/filesystem/code-search#grep",
    });
    const waiting = await settle(job);
    expect(fake.runToolJob).toHaveBeenLastCalledWith({ id: PKG, action: "install" });
    expect(waiting?.phase).toBe("Needs OK");
  });

  it("takes only an install of a known row, and leaves an installed program alone", async () => {
    desktop(gate);
    store.state.probed = [PKG];
    expect(await installer.acceptToolkitRequest({ pkg: PKG, action: "uninstall" })).toBeNull();
    expect(
      await installer.acceptToolkitRequest({ pkg: "no-such-row", action: "install" }),
    ).toBeNull();
    expect(await installer.acceptToolkitRequest("ripgrep")).toBeNull();
    store.state.installed = { [PKG]: "14.0.0" };
    expect(await installer.acceptToolkitRequest({ pkg: PKG, action: "install" })).toBeNull();
    expect(store.state.jobs).toEqual([]);
  });

  it("is subscribed at load, whatever page is open", () => {
    const src = readFileSync(path.join(root, "src/lib/friday/installer-engine.ts"), "utf8");
    expect(src).toContain(
      "onInstallerEnqueueRequest?.((request) => void installer.acceptToolkitRequest(request))",
    );
  });
});

describe("the owner's OK reaches the autonomy gate", () => {
  const gate = (job: { consent?: { granted: boolean } }): ToolJobResult =>
    job.consent?.granted
      ? { ok: true, version: "14.1.0" }
      : {
          ok: false,
          allowed: false,
          needsConsent: true,
          reason: "this install changes the whole PC: it needs your OK",
        };

  it("a confirmed click sends consent and the job ends Done", async () => {
    const fake = desktop(gate);
    store.state.probed = [PKG];
    const done = await settle(installer.enqueue(PKG, "update", { consent: true }));
    expect(fake.runToolJob).toHaveBeenCalledWith({
      id: PKG,
      action: "update",
      consent: { granted: true },
    });
    expect(done?.phase).toBe("Done");
  });

  it("a single click without the OK stops at 'Needs OK', never Failed, with the gate's reason; Approve re-runs it with the OK", async () => {
    const fake = desktop(gate);
    store.state.probed = [PKG];
    const waiting = await settle(installer.enqueue(PKG, "install"));
    expect(fake.runToolJob).toHaveBeenLastCalledWith({ id: PKG, action: "install" });
    expect(waiting?.phase).toBe("Needs OK");
    expect(waiting?.reason).toBe("this install changes the whole PC: it needs your OK");
    expect(waiting?.error).toBeUndefined();
    // Nothing ran, so the machine is not re-read for it, and the queue is free for the next job.
    expect(fake.detectTools).not.toHaveBeenCalled();
    expect(store.desktopActive).toBe(false);
    expect(isJobActive("Needs OK")).toBe(false);

    const words = installer.consentRequest(waiting!.id, "balanced")!;
    expect(words.title).toBe(`Install ${PKG}?`);
    expect(words.lines.join(" ")).toMatch(/Balanced asks before installing/);
    expect(words.lines.at(-1)).toMatch(/needs your OK/);

    expect(installer.approve(waiting!.id)).toBe(true);
    const done = await installer.whenSettled(waiting!.id);
    expect(fake.runToolJob).toHaveBeenLastCalledWith({
      id: PKG,
      action: "install",
      consent: { granted: true },
    });
    expect(done?.phase).toBe("Done");
  });

  it("a rollback without the OK waits the same way and its dialog speaks of a rollback, not an install", async () => {
    const fake = desktop((job) =>
      job.consent?.granted
        ? { ok: true, version: "13.0.0" }
        : { ok: false, allowed: false, needsConsent: true, reason: "a rollback needs your OK" },
    );
    store.state.probed = [PKG];
    store.state.installed = { [PKG]: "14.1.0" };
    store.state.previous = { [PKG]: "13.0.0" };
    const waiting = await settle(installer.enqueue(PKG, "rollback"));
    expect(fake.runToolJob).toHaveBeenLastCalledWith({ id: PKG, action: "rollback" });
    expect(waiting?.phase).toBe("Needs OK");
    const words = installer.consentRequest(waiting!.id, "balanced")!;
    expect(words.title).toBe(`Roll back ${PKG}?`);
    expect(words.lines.join(" ")).toMatch(/Installed 14\.1\.0, goes back to 13\.0\.0/);
    expect(words.lines.join(" ")).not.toMatch(/install(s|ing)? for the whole PC/i);
    expect(words.lines.at(-1)).toMatch(/a rollback needs your OK/);
    expect(installer.approve(waiting!.id)).toBe(true);
    await installer.whenSettled(waiting!.id);
    expect(fake.runToolJob).toHaveBeenLastCalledWith({
      id: PKG,
      action: "rollback",
      consent: { granted: true },
    });
  });

  it("a new request replaces the job that waits for the OK; Decline ends it as cancelled", async () => {
    desktop(gate);
    store.state.probed = [PKG];
    const first = await settle(installer.enqueue(PKG, "install"));
    const second = await settle(installer.enqueue(PKG, "install"));
    expect(store.state.jobs.filter((j: Job) => j.phase === "Needs OK")).toHaveLength(1);
    expect(store.state.jobs.some((j: Job) => j.id === first!.id)).toBe(false);
    expect(installer.decline(second!.id)).toBe(true);
    expect(store.state.jobs.find((j: Job) => j.id === second!.id)?.phase).toBe("Cancelled");
    expect(installer.approve(second!.id)).toBe(false);
  });

  it("Update all, Install Required and the toolkit pass the OK only when the owner confirmed them", () => {
    const enqueue = vi.spyOn(installer, "enqueue").mockReturnValue(null);
    store.state.bridge = "desktop";
    store.state.probed = [PKG];
    store.state.installed = { [PKG]: "1.0.0" };
    store.state.latest = { [PKG]: "2.0.0" };
    installer.updateAll({ consent: true });
    expect(enqueue).toHaveBeenCalledWith(PKG, "update", { consent: true });
    enqueue.mockClear();
    installer.updateAll();
    expect(enqueue).toHaveBeenCalledWith(PKG, "update");
    enqueue.mockClear();
    store.state.installed = {};
    expect(installer.installMissingRequired({ consent: true })).toBeGreaterThan(0);
    expect(enqueue.mock.calls.every((call) => call[2]?.consent === true)).toBe(true);
    enqueue.mockClear();
    expect(installer.installToolkit({ consent: true })).toBeGreaterThan(0);
    expect(enqueue.mock.calls.every((call) => call[2]?.consent === true)).toBe(true);
  });
});

describe("a refusal or a manual step is not a failure", () => {
  it.each([
    [
      { ok: false, notifyOnly: true, error: "this runtime is bundled in FRIDAY" },
      "this runtime is bundled in FRIDAY",
    ],
    [
      { ok: false, allowed: false, reason: "there is no update for this row" },
      "there is no update for this row",
    ],
    [{ ok: false, manual: true, error: "open the vendor page" }, "open the vendor page"],
  ])("%o ends Manual with its own reason", async (answer, reason) => {
    desktop(() => answer as ToolJobResult);
    store.state.probed = [PKG];
    const job = await settle(installer.enqueue(PKG, "update"));
    expect(job?.phase).toBe("Manual");
    expect(job?.reason).toBe(reason);
    expect(job?.detail).toBe(reason);
    expect(isJobActive("Manual")).toBe(false);
  });

  it("a real failure carries the main process's reason, not a generic line", async () => {
    desktop(() => ({ ok: false, error: "winget exited 0x8A150011" }));
    store.state.probed = [PKG];
    const job = await settle(installer.enqueue(PKG, "install", { consent: true }));
    expect(job?.phase).toBe("Failed");
    expect(job?.error).toBe("winget exited 0x8A150011");
  });
});

describe("a job's re-scan reads the machine, not every source again", () => {
  it("after a job: detect forced, latest versions from the cache; Scan all still reads both again", async () => {
    const fake = desktop(() => ({ ok: true, version: "14.1.0" }));
    store.state.probed = [PKG];
    await settle(installer.enqueue(PKG, "update", { consent: true }));
    expect(fake.detectTools).toHaveBeenLastCalledWith(true);
    expect(fake.latestToolVersions).toHaveBeenLastCalledWith(false);
    await installer.refreshFromSystem(true);
    expect(fake.latestToolVersions).toHaveBeenLastCalledWith(true);
  });
});

describe("a finished install or update on this PC shows what was read, never the target", () => {
  it("an update with no reported version keeps the old one while the scan cannot read; a reported one shows", async () => {
    const fake = desktop(() => ({ ok: true }));
    fake.detectTools.mockRejectedValue(new Error("scan broke"));
    store.state.probed = [PKG];
    store.state.installed = { [PKG]: "14.0.0" };
    store.state.latest = { [PKG]: "14.1.0" };
    const job = await settle(installer.enqueue(PKG, "update", { consent: true }));
    await vi.waitFor(() => expect(store.desktopActive).toBe(false));
    expect(job?.phase).toBe("Done");
    expect(job?.detail).not.toMatch(/14\.1\.0/);
    expect(store.state.installed[PKG]).toBe("14.0.0");

    fake.runToolJob.mockResolvedValue({ ok: true, version: "14.1.0" });
    const second = await settle(installer.enqueue(PKG, "update", { consent: true }));
    await vi.waitFor(() => expect(store.desktopActive).toBe(false));
    expect(second?.detail).toMatch(/updated to 14\.1\.0/);
    expect(store.state.installed[PKG]).toBe("14.1.0");
  });

  it("an install with no reported version reads as installed, not as the published version", async () => {
    const fake = desktop(() => ({ ok: true }));
    fake.detectTools.mockRejectedValue(new Error("scan broke"));
    store.state.probed = [PKG];
    store.state.latest = { [PKG]: "14.1.0" };
    const job = await settle(installer.enqueue(PKG, "install", { consent: true }));
    await vi.waitFor(() => expect(store.desktopActive).toBe(false));
    expect(job?.phase).toBe("Done");
    expect(store.state.installed[PKG]).toBe("installed");
  });
});

describe("rollback on this PC", () => {
  it("never claims the target version: it shows what the main process read, then the scan", async () => {
    desktop(() => ({ ok: true }), [{ id: PKG, version: "14.1.0" }]);
    store.state.probed = [PKG];
    store.state.installed = { [PKG]: "14.1.0" };
    store.state.previous = { [PKG]: "13.0.0" };
    expect(installer.rollbackOf(PKG)).toMatchObject({ available: true, target: "13.0.0" });
    const job = await settle(installer.enqueue(PKG, "rollback", { consent: true }));
    expect(job?.phase).toBe("Done");
    expect(job?.detail).not.toMatch(/13\.0\.0/);
    expect(store.state.installed[PKG]).toBe("14.1.0");
  });

  it("is not offered where no earlier version was recorded, and the capability list says Manual on the desktop", () => {
    store.state.installed = { [PKG]: "14.1.0" };
    expect(installer.rollbackOf(PKG).available).toBe(false);
    expect(installerFunctionsFor("desktop").find((f) => f.label === "Rollback")?.state).toBe(
      "Manual",
    );
    expect(installerFunctionsFor("simulated").find((f) => f.label === "Rollback")?.state).toBe(
      "Ready",
    );
  });
});

describe("the buttons of a row follow what is known", () => {
  const entry = () => catalog.find((e) => e.pkg === PKG)!;

  it("a row the scan did not look at offers a scan only", () => {
    store.state.bridge = "desktop";
    expect(installer.statusOf(entry())).toBe("Unknown");
    expect(installer.actionsOf(entry())).toEqual({
      actions: ["scan"],
      note: "Not scanned on this PC yet",
    });
  });

  it("not installed offers Install; installed offers Repair and Uninstall, and Update only when one exists", () => {
    store.state.bridge = "desktop";
    store.state.probed = [PKG];
    expect(installer.actionsOf(entry()).actions).toEqual(["install"]);
    store.state.installed = { [PKG]: "14.0.0" };
    expect(installer.actionsOf(entry()).actions).toEqual(["repair", "uninstall"]);
    store.state.latest = { [PKG]: "14.1.0" };
    expect(installer.actionsOf(entry()).actions).toEqual(["update", "repair", "uninstall"]);
  });

  it("a bundled runtime never offers Update and Update all skips it", () => {
    store.state.bridge = "desktop";
    store.state.probed = [PKG];
    store.state.installed = { [PKG]: "14.0.0" };
    installer.applyCatalog([
      {
        id: PKG,
        updateStatus: "update",
        installedVersion: "14.0.0",
        latestVersion: "14.1.0",
        notifyOnly: true,
      },
    ]);
    expect(installer.statusOf(entry())).toBe("Update available");
    expect(installer.actionsOf(entry())).toEqual({
      actions: ["repair", "uninstall"],
      note: "Changes with a FRIDAY update",
    });
    const enqueue = vi.spyOn(installer, "enqueue").mockReturnValue(null);
    installer.updateAll();
    expect(enqueue).not.toHaveBeenCalledWith(PKG, "update");
  });

  it("an update that ran and still reads old is named, with both versions, instead of offered again", () => {
    store.state.bridge = "desktop";
    store.state.probed = [PKG];
    store.state.installed = { [PKG]: "14.0.0" };
    store.state.latest = { [PKG]: "14.1.0" };
    expect(installer.updateStuckOf(PKG)).toBeNull();
    store.noteUpdateOutcome(PKG);
    expect(installer.updateStuckOf(PKG)).toEqual({ installed: "14.0.0", published: "14.1.0" });
    expect(installer.actionsOf(entry())).toEqual({
      actions: ["repair", "uninstall"],
      note: "Updated, still reads 14.0.0 (newest 14.1.0)",
    });
    // A newer release clears it: the update is offered again.
    store.state.latest = { [PKG]: "14.2.0" };
    expect(installer.updateStuckOf(PKG)).toBeNull();
    expect(installer.actionsOf(entry()).actions[0]).toBe("update");
  });
});

describe("one update truth for both lists", () => {
  it("the renderer compares versions exactly as the main process does", () => {
    const pairs: [string, string][] = [
      ["2.47.1.windows.2", "2.47.1.windows.3"],
      ["1.0.0-beta3", "1.0.0"],
      ["3.4.13-1", "3.4.13"],
      ["16.2.0", "16.2.0"],
      ["1.2.3.4", "1.2.3"],
      ["v1.2.3", "1.2.3"],
      ["0.12.3", "0.40.4"],
      ["0.9.0", "0.10.0"],
      ["2.0.0rc1", "2.0.0"],
      ["installed", "1.0.0"],
    ];
    for (const [installed, published] of pairs) {
      expect(isOlderVersion(installed, published)).toBe(
        vendor.isNewerVersion(published, installed),
      );
      expect(isNewerVersion(installed, published)).toBe(
        vendor.isNewerVersion(installed, published),
      );
    }
    expect(isOlderVersion("2.47.1.windows.2", "2.47.1.windows.3")).toBe(true);
    expect(isOlderVersion("1.0.0-beta3", "1.0.0")).toBe(true);
    expect(isOlderVersion("3.4.13-1", "3.4.13")).toBe(false);
  });

  it("the installer catalogue's verdict decides the Software Catalog row when it read the same installed release", () => {
    const entry = catalog.find((e) => e.pkg === PKG)!;
    store.state.bridge = "desktop";
    store.state.probed = [PKG];
    store.state.installed = { [PKG]: "b4500" };
    // A revision-tagged build the renderer could not compare: the catalogue says current.
    store.state.latest = { [PKG]: "b4600" };
    installer.applyCatalog([
      { id: PKG, updateStatus: "current", installedVersion: "b4500", latestVersion: "b4500" },
    ]);
    expect(installer.statusOf(entry)).toBe("Up to date");
    expect(installer.latestOf(entry)).toBe("b4500");
    installer.applyCatalog([
      {
        id: PKG,
        updateStatus: "update",
        installedVersion: "b4500",
        latestVersion: "b4600",
        checkedAt: 5,
        stale: true,
        source: "github-api",
      },
    ]);
    expect(installer.statusOf(entry)).toBe("Update available");
    expect(installer.updateCheckOf(PKG)).toEqual({
      updateStatus: "update",
      checkedAt: 5,
      stale: true,
      source: "github-api",
      error: null,
    });
  });

  it("a verdict about an older scan, or one that could not tell, falls back to the live lookup", () => {
    const entry = catalog.find((e) => e.pkg === PKG)!;
    store.state.bridge = "desktop";
    store.state.probed = [PKG];
    store.state.installed = { [PKG]: "14.1.0" };
    store.state.latest = { [PKG]: "14.1.0" };
    // The snapshot still holds the version from before the update.
    installer.applyCatalog([
      { id: PKG, updateStatus: "update", installedVersion: "14.0.0", latestVersion: "14.1.0" },
    ]);
    expect(installer.statusOf(entry)).toBe("Up to date");
    installer.applyCatalog([
      { id: PKG, updateStatus: "unknown", installedVersion: "14.1.0", latestVersion: null },
    ]);
    store.state.latest = { [PKG]: "15.0.0" };
    expect(installer.statusOf(entry)).toBe("Update available");
  });

  it("on a PC without a graphics card no NVIDIA part is required, missing or installed with the required ones", async () => {
    const { NO_GPU_PC, NVIDIA_16GB_PC, realCatalog } =
      await import("./helpers/installer-catalog-fixtures");
    const required = () =>
      installer
        .listedEntries()
        .filter((e) => e.requirement === "required")
        .map((e) => e.pkg);
    const nvidia = ["PyTorch (CUDA)", "NVIDIA Driver", "CUDA Toolkit"];
    installer.applyCatalog(realCatalog(NVIDIA_16GB_PC).rows);
    // Setup installs the driver on such a PC; PyTorch and the CUDA Toolkit are fetched only for a task that needs them.
    expect(required().filter((pkg) => nvidia.includes(pkg))).toEqual(["NVIDIA Driver"]);
    installer.applyCatalog(realCatalog(NO_GPU_PC).rows);
    expect(required().filter((pkg) => nvidia.includes(pkg))).toEqual([]);
    expect(required()).toContain("Python");
  });

  it("a catalogue row named by its real tool answers for the catalog name that shows it", () => {
    store.state.bridge = "desktop";
    store.state.aliasOf = { Transformers: "transformers" };
    installer.applyCatalog([{ id: "transformers", updateStatus: "current", notifyOnly: false }]);
    expect(installer.verdictOf("Transformers")?.updateStatus).toBe("current");
  });

  it("the catalogue store hands every read to the installer store", async () => {
    vi.stubGlobal("window", {
      friday: {
        installerCatalog: async () => ({
          ok: true,
          rows: [{ id: PKG, updateStatus: "update", installedVersion: "1", latestVersion: "2" }],
        }),
      },
    });
    await new InstallerCatalogStore().load();
    expect(installer.verdictOf(PKG)?.updateStatus).toBe("update");
  });
});

describe("'Downloads for this PC' updates go through the one queue", () => {
  it("queues the update, waits for it, and answers in the installer:update words", async () => {
    const fake = desktop((job) =>
      job.consent?.granted
        ? { ok: true, version: "14.1.0" }
        : { ok: false, allowed: false, needsConsent: true, reason: "Balanced asks first" },
    );
    store.state.probed = [PKG];
    const updateInstallerRow = vi.fn();
    vi.stubGlobal("window", {
      friday: { installerCatalog: async () => ({ ok: true, rows: [] }), updateInstallerRow },
    });
    const catalogStore = new InstallerCatalogStore();
    expect(await catalogStore.update(PKG, "balanced")).toEqual({
      ok: false,
      allowed: false,
      needsConsent: true,
      reason: "Balanced asks first",
    });
    expect(await catalogStore.update(PKG, "balanced", { granted: true })).toEqual({
      ok: true,
      allowed: true,
      via: "consent",
    });
    expect(updateInstallerRow).not.toHaveBeenCalled();
    expect(fake.runToolJob).toHaveBeenCalledTimes(2);
    // The queue's re-scan ran after the update, so the row shows the version on disk.
    expect(fake.detectTools).toHaveBeenCalledWith(true);
    expect(store.state.jobs.filter((j: Job) => j.pkg === PKG)).toHaveLength(1);
  });

  it("maps every settled phase", () => {
    const job = (over: Partial<Job>): Job =>
      ({ id: "j", pkg: PKG, action: "update", phase: "Done", ...over }) as Job;
    expect(updateResultOf(job({ phase: "Done" }))).toEqual({ ok: true, allowed: true });
    expect(updateResultOf(job({ phase: "Manual", reason: "bundled" }))).toEqual({
      ok: false,
      allowed: false,
      reason: "bundled",
    });
    expect(updateResultOf(job({ phase: "Failed", error: "boom" }))).toEqual({
      ok: false,
      error: "boom",
    });
    expect(updateResultOf(job({ phase: "Cancelled" }))).toEqual({
      ok: false,
      error: "the update was cancelled",
    });
    expect(updateResultOf(null)).toEqual({ ok: false, error: "the update job is gone" });
  });
});

describe("the services list says loading, failed or empty, never reads forever", () => {
  it("a failed read names its cause and a good read (even an empty one) clears it", async () => {
    const toolServices = vi.fn(
      async (): Promise<{ at: number; idleMinutes: number; services: unknown[] }> => {
        throw new Error("services broke");
      },
    );
    vi.spyOn(store, "desktopApi").mockReturnValue({ toolServices });
    store.state.services = [];
    store.state.servicesAt = null;
    store.state.servicesError = null;
    await installer.refreshServices();
    expect(store.state.servicesError).toBe("services broke");
    expect(store.state.servicesAt).toBeNull();

    toolServices.mockImplementation(async () => ({ at: 1, idleMinutes: 20, services: [] }));
    await installer.refreshServices();
    expect(store.state.servicesError).toBeNull();
    expect(store.state.servicesAt).toEqual(expect.any(Number));
    expect(store.state.services).toEqual([]);
  });

  it("the Services panel has its error with Retry, loading and empty states", () => {
    const page = installPageSource();
    const panel = page.slice(page.indexOf("function ServicesPanel"));
    expect(panel).toContain("state.servicesError ? (");
    expect(panel).toContain("onRetry={() => void installer.refreshServices()}");
    expect(panel).toContain("state.servicesAt === null");
    expect(panel).toContain("No background services were found on this PC.");
  });
});

describe("Pause, the connection, parallel jobs and the cache on this PC", () => {
  it("Pause holds the queue and Resume starts the next job", async () => {
    const fake = desktop(() => ({ ok: true }));
    store.state.probed = [PKG];
    installer.setPaused(true);
    const job = installer.enqueue(PKG, "install", { consent: true })!;
    expect(job.phase).toBe("Queued");
    expect(fake.runToolJob).not.toHaveBeenCalled();
    installer.setPaused(false);
    expect((await installer.whenSettled(job.id))?.phase).toBe("Done");
  });

  it("a lost connection holds the queue and its return starts it", async () => {
    const fake = desktop(() => ({ ok: true }));
    store.state.probed = [PKG];
    store.state.online = false;
    const job = installer.enqueue(PKG, "install", { consent: true })!;
    expect(fake.runToolJob).not.toHaveBeenCalled();
    (installer as unknown as { setOnline: (on: boolean) => void }).setOnline(true);
    expect((await installer.whenSettled(job.id))?.phase).toBe("Done");
  });

  it("runs one installer at a time and keeps no cache of its own to clean", () => {
    store.state.bridge = "desktop";
    expect(installer.parallelSupported()).toBe(false);
    installer.setConcurrency(4);
    expect(store.state.concurrency).toBe(1);
    store.state.cacheMb = 2480;
    expect(installer.clearCache()).toBe(0);
    expect(store.state.cacheMb).toBe(0);
    store.state.bridge = "simulated";
    expect(installer.parallelSupported()).toBe(true);
  });
});

describe("models and their runners are the Models page's", () => {
  const RUNNERS = [
    "Ollama",
    "LM Studio",
    "llama.cpp",
    "KoboldCpp",
    "Jan",
    "LocalAI",
    "vLLM",
    "Hugging Face runner",
    "Hugging Face CLI",
    "friday-core",
  ];

  it("are not listed, counted or bulk-queued by the Install Manager, but stay installable through the store", () => {
    const listed = installer.listedEntries().map((e) => e.pkg);
    for (const pkg of RUNNERS) {
      expect(listed).not.toContain(pkg);
      expect(installer.entries().some((e) => e.pkg === pkg)).toBe(true);
    }
    expect(listed.some((pkg) => catalog.find((e) => e.pkg === pkg)?.method === "api-key")).toBe(
      false,
    );
    expect(installer.modelEntries().map((e) => e.pkg)).toEqual(
      expect.arrayContaining([...RUNNERS, "Anthropic Claude", "OpenRouter"]),
    );
    // Libraries other features use stay.
    for (const pkg of ["ONNX Runtime", "Transformers", "PyTorch (CUDA)", "CUDA Toolkit"])
      expect(listed).toContain(pkg);
    expect(installer.matchPackage("ollama")?.pkg).toBe("Ollama");
  });

  it("each one has its place on the Models page: the runners in its download list, the providers in Cloud", () => {
    for (const entry of catalog.filter((e) => isModelOwned(e))) {
      const home = modelsHomeOf(entry)!;
      if (entry.method === "api-key") {
        expect(home).toEqual({ section: "cloud", label: "Models › Cloud" });
        continue;
      }
      expect(home).toEqual({ section: "local", label: "Models › Local" });
      // The main process lists every tool as an installer-catalogue row; the Models page's list takes this one.
      const tool = toolchain.toolById(entry.pkg);
      expect(tool, entry.pkg).toBeTruthy();
      const kind = tool!.engine ? "engine" : "tool";
      expect(
        rowInKinds({ id: tool!.id, kind, category: tool!.category }, INSTALLER_SCOPES.models),
      ).toBe(true);
      expect(
        rowInKinds(
          { id: tool!.id, kind, category: tool!.category },
          INSTALLER_SCOPES.installManager,
        ),
      ).toBe(false);
    }
    // The runtime the main process adds itself (no catalog row) is the Models page's too.
    for (const id of ["friday-runtime-llm", "stable-diffusion.cpp"]) {
      const tool = toolchain.toolById(id)!;
      expect(isModelOwnedTool(tool.id, tool.category)).toBe(true);
    }
  });
});

describe("one row per real component", () => {
  it("the catalog names each package once", () => {
    const names = catalog.map((e) => e.pkg);
    expect(names.filter((name, i) => names.indexOf(name) !== i)).toEqual([]);
  });

  it("after a scan, several names of one tool show as one row, under the real tool's name when the catalog has it", () => {
    // The scan as toolchain reports it: the real tool with the names it answers for, and one alias row per name.
    const groups = new Map<string, string[]>();
    for (const entry of catalog) {
      const real = toolchain.toolById(entry.pkg)?.id;
      if (real && real !== entry.pkg) groups.set(real, [...(groups.get(real) ?? []), entry.pkg]);
    }
    expect(groups.size).toBeGreaterThan(3);
    store.state.bridge = "desktop";
    store.state.aliasOf = Object.fromEntries(
      [...groups].flatMap(([real, names]) => names.map((name) => [name, real] as const)),
    );
    const listed = installer.listedEntries().map((e) => e.pkg);
    expect(listed.filter((name, i) => listed.indexOf(name) !== i)).toEqual([]);
    for (const [real, names] of groups) {
      const shown = [real, ...names].filter((name) => listed.includes(name));
      if (names.every((name) => isModelOwned(catalog.find((e) => e.pkg === name)!))) continue;
      expect(shown, real).toHaveLength(1);
      if (catalog.some((e) => e.pkg === real)) expect(shown).toEqual([real]);
    }
    expect(installer.listedEntries().map((e) => e.pkg)).toContain("OpenCV (Python)");
    expect(listed).not.toContain("OpenCV");
    expect(installer.alsoKnownAs("OpenCV (Python)")).toEqual(["OpenCV"]);
    expect(listed.filter((name) => name === "Redis" || name === "Redis (server)")).toEqual([
      "Redis",
    ]);
  });

  it("the scan's alias answers are read into the alias map", async () => {
    desktop(
      () => ({ ok: true }),
      [
        { id: "OpenCV (Python)", version: "4.10.0", alsoKnownAs: ["OpenCV"] },
        { id: "OpenCV", version: "4.10.0", aliasOf: "OpenCV (Python)" },
      ],
    );
    await installer.refreshFromSystem(true);
    expect(store.state.aliasOf).toEqual({ OpenCV: "OpenCV (Python)" });
  });
});

describe("one section list", () => {
  it("every catalog row is in a section, and the Install Manager's sections leave out the Models page's two", () => {
    for (const entry of catalog) expect(CATALOG_SECTIONS, entry.pkg).toContain(entry.category);
    expect(installManagerSections).not.toContain("AI Runtimes");
    expect(installManagerSections).not.toContain("Cloud AI Providers");
    expect(installManagerSections.length).toBe(CATALOG_SECTIONS.length - 2);
    // No section is a leftover of one row.
    for (const section of installManagerSections)
      expect(catalog.filter((e) => e.category === section).length, section).toBeGreaterThan(1);
  });

  it("every category the main process or the shipped extensions use lands in a section", () => {
    for (const tool of toolchain.TOOLS)
      expect(sectionOf(tool.id, tool.category), `${tool.id} (${tool.category})`).not.toBeNull();
    const shipped = JSON.parse(
      readFileSync(path.join(root, "config/install-extensions.json"), "utf8"),
    ) as { tools: Array<{ id: string; category?: string }> };
    for (const tool of shipped.tools)
      if (tool.category) expect(sectionOf(tool.id, tool.category), tool.id).not.toBeNull();
    for (const [legacy, now] of Object.entries(LEGACY_CATEGORY))
      expect(sectionOf("x", legacy)).toBe(now);
    expect(sectionOf("LibreOffice", "Developer Tools")).toBe("Documents & OCR");
    expect(sectionOf("x", "no such section")).toBeNull();
  });

  it("a tool the scan finds that the catalog lacks is filed under today's section name", async () => {
    desktop(() => ({ ok: true }), [{ id: "Brand New Tool", version: "1.0.0" }]);
    const fake = store.desktopApi() as Fake;
    fake.detectTools.mockResolvedValue({
      at: 1,
      tools: [
        {
          id: "Brand New Tool",
          installed: true,
          version: "1.0.0",
          status: "Ready",
          path: null,
          manager: "pip",
          source: "pypi.org",
          url: "https://pypi.org/",
          category: "Python AI Libraries",
        },
      ],
    });
    await installer.refreshFromSystem(true);
    expect(
      store.state.extra.find((e: { pkg: string }) => e.pkg === "Brand New Tool")?.category,
    ).toBe("Python Libraries");
  });
});

describe("the consent words", () => {
  it("name an update or a whole-PC install, and what the dial says", () => {
    const row = { name: "Git", installedVersion: "2.40.0", latestVersion: "2.47.1", source: "npm" };
    expect(consentWording(row, "balanced").title).toBe("Update Git?");
    expect(consentWording(row, "balanced", "install")).toEqual({
      title: "Install Git?",
      lines: [
        "Balanced asks before installing a tool for the whole PC.",
        "Newest 2.47.1 (npm), from its official source.",
        "It installs for the whole PC, in Windows' own folders. Nothing changes until you agree.",
      ],
    });
    expect(consentWording(row, "ask", "install").lines[0]).toMatch(/Ask every time/);
  });
});
