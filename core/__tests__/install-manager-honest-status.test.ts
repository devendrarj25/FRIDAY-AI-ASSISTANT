/**
 * The Install Manager says only what was checked: the Update Manager scopes (src/lib/friday/catalog.ts) never claim
 * "Up to date" for a row nothing checked and call a missing required runtime "Missing", a saved category filter with
 * an old name lands on today's section, Clean Cache never claims "0 MB reclaimed", a failed job names the installer's
 * own error first, and Fix Issues passes the OK only when the owner confirmed it. Fake bridge, no network, no clock.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  categoryFilterOf,
  installManagerSections,
  liveUpdateScopes,
  type LiveScopeInput,
} from "../../src/lib/friday/catalog";
import { installer, type Job, type ToolJobResult } from "../../src/lib/friday/installer-engine";

const store = installer as unknown as {
  state: any;
  desktopApi: () => unknown;
  desktopActive: boolean;
  desktopJobId: string | null;
};

const BASE: LiveScopeInput = {
  version: "1.3.5.7",
  catalog: 180,
  installed: 120,
  updates: 0,
  requiredMissing: 0,
  providersConfigured: 0,
  providersTotal: 9,
  plugins: 4,
  modules: 5,
  skills: 6,
  agents: 7,
  themes: 8,
};

const scope = (input: LiveScopeInput, name: string) => {
  const row = liveUpdateScopes(input).find((s) => s.scope === name);
  expect(row, name).toBeTruthy();
  return row!;
};

describe("Update Manager scopes", () => {
  it("never shows 'Up to date' for a row nothing checked", () => {
    const rows = liveUpdateScopes(BASE);
    const upToDate = rows.filter((r) => r.state === "Up to date").map((r) => r.scope);
    // Only the dependencies were checked (by the scan) here; the application was not.
    expect(upToDate).toEqual(["Dependencies"]);
    expect(scope(BASE, "Application")).toMatchObject({ state: "Not checked", latest: "—" });
    for (const name of ["Catalog", "Plugins", "Modules", "Agents", "Skills", "Themes"])
      expect(scope(BASE, name).state, name).toBe("With FRIDAY");
  });

  it("reads the application row from the app update channel", () => {
    expect(
      scope(
        { ...BASE, app: { check: { ok: true, updateAvailable: false, version: "1.3.5.7" } } },
        "Application",
      ),
    ).toMatchObject({ state: "Up to date", latest: "1.3.5.7" });
    expect(
      scope(
        { ...BASE, app: { check: { ok: true, updateAvailable: true, version: "1.3.5.8" } } },
        "Application",
      ),
    ).toMatchObject({ state: "Update available", latest: "1.3.5.8", current: "1.3.5.7" });
    const failed = scope(
      { ...BASE, app: { check: null, failure: { error: "GitHub did not answer" } } },
      "Application",
    );
    expect(failed.state).toBe("Check failed");
    expect(failed.detail).toContain("GitHub did not answer");
    expect(scope({ ...BASE, app: { check: null } }, "Application").state).toBe("Not checked");
  });

  it("a failed or newer-failed app check is 'Check failed', never an old 'Up to date'", () => {
    const answered = scope(
      { ...BASE, app: { check: { ok: false, error: "rate limited" } } },
      "Application",
    );
    expect(answered.state).toBe("Check failed");
    expect(answered.detail).toContain("rate limited");
    const older = { ok: true, updateAvailable: false, version: "1.3.5.7", at: 100 };
    expect(
      scope(
        { ...BASE, app: { check: older, failure: { error: "offline", at: 200 } } },
        "Application",
      ).state,
    ).toBe("Check failed");
    // A check that answered after the failure decides.
    expect(
      scope(
        { ...BASE, app: { check: { ...older, at: 300 }, failure: { error: "offline", at: 200 } } },
        "Application",
      ).state,
    ).toBe("Up to date");
  });

  it("a missing required runtime is 'Missing', not an update; all present reads Installed", () => {
    const missing = scope({ ...BASE, requiredMissing: 5 }, "Required runtimes");
    expect(missing.state).toBe("Missing");
    expect(missing.current).toBe("5 missing");
    expect(liveUpdateScopes({ ...BASE, requiredMissing: 5 }).map((r) => r.state)).not.toContain(
      "Update available",
    );
    expect(scope(BASE, "Required runtimes").state).toBe("Installed");
    expect(scope({ ...BASE, updates: 3 }, "Dependencies")).toMatchObject({
      state: "Update available",
      latest: "3 newer",
    });
  });

  it("before the first scan the dependency and runtime rows are 'Not checked'", () => {
    const input = { ...BASE, lastScanAt: null, requiredMissing: 5, updates: 2 };
    expect(scope(input, "Dependencies")).toMatchObject({ state: "Not checked", latest: "—" });
    expect(scope(input, "Required runtimes").state).toBe("Not checked");
    expect(scope({ ...BASE, lastScanAt: 1 }, "Dependencies").state).toBe("Up to date");
  });

  it("AI providers read Ready only with a stored key", () => {
    expect(scope(BASE, "AI Providers").state).toBe("Not set up");
    expect(scope({ ...BASE, providersConfigured: 2 }, "AI Providers").state).toBe("Ready");
  });
});

describe("a saved category filter", () => {
  const choices = [...installManagerSections];

  it("keeps 'all' and today's section names", () => {
    expect(categoryFilterOf("all", choices)).toBe("all");
    expect(categoryFilterOf(undefined, choices)).toBe("all");
    expect(categoryFilterOf("", choices)).toBe("all");
    for (const section of choices) expect(categoryFilterOf(section, choices)).toBe(section);
  });

  it("maps an old name through sectionOf", () => {
    expect(categoryFilterOf("Voice", choices)).toBe("Voice & Audio");
    expect(categoryFilterOf("File Support", choices)).toBe("Documents & OCR");
    expect(categoryFilterOf("Web Automation", choices)).toBe("Browser & Web Automation");
  });

  it("falls back to 'all' for a name no list knows or a section the Install Manager does not list", () => {
    expect(categoryFilterOf("Nonsense", choices)).toBe("all");
    expect(categoryFilterOf("AI Runtimes", choices)).toBe("all");
    expect(categoryFilterOf(42, choices)).toBe("all");
    // Without a choice list an owner's own category name is kept as it is.
    expect(categoryFilterOf("My Tools")).toBe("My Tools");
    expect(categoryFilterOf("Voice")).toBe("Voice & Audio");
  });
});

describe("the installer store's honest answers", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    store.state.bridge = "simulated";
    store.state.jobs = [];
    store.desktopActive = false;
    store.desktopJobId = null;
  });

  it("Clean Cache never claims '0 MB reclaimed'", () => {
    store.state.bridge = "desktop";
    store.state.cacheMb = 2480;
    expect(installer.clearCacheReport()).toEqual({
      freedMb: null,
      message:
        "No installer cache of FRIDAY's own on this PC — winget, pip and npm clean their own",
    });
    expect(installer.clearCache()).toBe(0);
    store.state.bridge = "simulated";
    store.state.cacheMb = 2480;
    const cleared = installer.clearCacheReport();
    expect(cleared.freedMb).toBe(2480);
    expect(cleared.message).toMatch(/^Cache cleared — .+ reclaimed$/);
    expect(cleared.message).not.toMatch(/\b0 MB\b/);
    const empty = installer.clearCacheReport();
    expect(empty).toEqual({ freedMb: null, message: "The cache was already empty" });
  });

  const run = async (answer: ToolJobResult): Promise<Job | null> => {
    const fake = {
      runToolJob: vi.fn(async () => answer),
      detectTools: vi.fn(async () => ({ at: 1, tools: [] })),
      latestToolVersions: vi.fn(async () => ({})),
      cancelToolJob: vi.fn(async () => true),
    };
    vi.spyOn(store, "desktopApi").mockReturnValue(fake);
    store.state.bridge = "desktop";
    store.state.probed = ["ripgrep"];
    store.state.jobs = [];
    const job = installer.enqueue("ripgrep", "install", { consent: true });
    expect(job).toBeTruthy();
    return installer.whenSettled(job!.id);
  };

  it("a failure names the installer's own error first, then the gate's reason", async () => {
    const both = await run({ ok: false, error: "winget exited 1", reason: "gate words" });
    expect(both?.phase).toBe("Failed");
    expect(both?.error).toBe("winget exited 1");
    const reasonOnly = await run({ ok: false, reason: "the download was refused" });
    expect(reasonOnly?.error).toBe("the download was refused");
  });

  it("Retry does not carry an earlier OK: a plain click sends none, a confirmed one does", () => {
    const failed = (): Job =>
      ({
        id: "job-old",
        pkg: "ripgrep",
        action: "update",
        phase: "Failed",
        consent: true,
      }) as unknown as Job;
    const enqueue = vi.spyOn(installer, "enqueue").mockReturnValue(null);
    store.state.jobs = [failed()];
    installer.retry("job-old");
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue.mock.calls[0]).toEqual(["ripgrep", "update"]);
    enqueue.mockClear();
    store.state.jobs = [failed()];
    installer.retry("job-old", { consent: true });
    expect(enqueue.mock.calls[0]).toEqual(["ripgrep", "update", { consent: true }]);
    enqueue.mockClear();
    store.state.jobs = [failed()];
    installer.fixIssues();
    expect(enqueue.mock.calls.find((call) => call[0] === "ripgrep")).toEqual(["ripgrep", "update"]);
  });

  it("Fix Issues passes the OK only when the owner confirmed it", () => {
    const enqueue = vi.spyOn(installer, "enqueue").mockReturnValue(null);
    store.state.bridge = "desktop";
    store.state.installed = {};
    store.state.jobs = [];
    expect(installer.fixIssues({ consent: true })).toBeGreaterThan(0);
    expect(enqueue.mock.calls.every((call) => call[2]?.consent === true)).toBe(true);
    enqueue.mockClear();
    installer.fixIssues();
    expect(enqueue.mock.calls.length).toBeGreaterThan(0);
    expect(enqueue.mock.calls.every((call) => call[2] === undefined)).toBe(true);
  });
});
