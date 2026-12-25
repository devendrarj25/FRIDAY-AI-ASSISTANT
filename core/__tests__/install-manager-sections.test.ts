/**
 * The Install Manager's arrangement: nine sections deep-linked by ?section=, lists that hold only this page's rows,
 * one action cluster per row decided by what is known about it, and every bulk, destructive or consent step behind
 * the one confirmation dialog. Pure helpers are run; the page wiring is read from source.
 */
import { afterEach, describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { CatalogEntry } from "../../src/lib/friday/catalog";
import type { InstallerCatalog, InstallerCatalogRow } from "../../src/lib/friday/desktop";
import { installer, type Job } from "../../src/lib/friday/installer-engine";
import {
  DEFAULT_INSTALL_SECTION,
  INSTALL_SECTIONS,
  LEGACY_INSTALL_SECTIONS,
  LIST_COLUMNS,
  LIST_SECTIONS,
  PANEL_SECTIONS,
  categoryChoices,
  gpuBundleRows,
  inList,
  askLines,
  isInstallSection,
  jobOf,
  jobsWaitText,
  listedServices,
  matchesQuery,
  modelsLinkCounts,
  pageEntries,
  parseInstallSearch,
  phaseTone,
  queueRate,
} from "../../src/lib/friday/installer-sections";
import { PackageTable } from "../../src/components/friday/install/PackageTable";
import { statusTone } from "../../src/components/friday/install/status-tone";
import { catalog as softwareCatalog } from "../../src/lib/friday/catalog";
import {
  openFolderState,
  openPackageFolder,
} from "../../src/components/friday/install/open-folder";

const root = path.resolve(import.meta.dirname, "../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const PAGE = read("src/routes/install-manager.tsx");
const PARTS_DIR = "src/components/friday/install";
const PARTS = readdirSync(path.join(root, PARTS_DIR))
  .filter((name) => name.endsWith(".tsx"))
  .map((name) => read(`${PARTS_DIR}/${name}`));
const TABLE = read(`${PARTS_DIR}/PackageTable.tsx`);

const entry = (over: Partial<CatalogEntry> = {}): CatalogEntry => ({
  pkg: "Git",
  category: "Developer Tools",
  source: "git-scm.com",
  url: "https://git-scm.com",
  method: "winget",
  installed: null,
  latest: "2.0.0",
  size: "60 MB",
  requirement: "required",
  ...over,
});

const job = (over: Partial<Job> = {}): Job => ({
  id: "j1",
  pkg: "Git",
  action: "install",
  phase: "Done",
  progress: 100,
  detail: "",
  bytesTotal: 0,
  bytesDone: 0,
  speedMbps: 0,
  etaSeconds: 0,
  targetVersion: "",
  startedAt: 1,
  ...over,
});

describe("sections and deep links", () => {
  it("has the nine sections in page order, For this PC first", () => {
    expect(INSTALL_SECTIONS.map((s) => s.key)).toEqual([
      "overview",
      "installed",
      "updates",
      "catalog",
      "queue",
      "services",
      "own",
      "maintenance",
      "ask",
    ]);
    expect(DEFAULT_INSTALL_SECTION).toBe("overview");
    expect(new Set(INSTALL_SECTIONS.map((s) => s.label)).size).toBe(INSTALL_SECTIONS.length);
    for (const key of LIST_SECTIONS) expect(isInstallSection(key)).toBe(true);
  });

  it("reads ?section=, maps the old six-tab keys, and drops anything else", () => {
    expect(parseInstallSearch({ section: "updates" })).toEqual({ section: "updates" });
    expect(parseInstallSearch({ section: "software" })).toEqual({ section: "catalog" });
    expect(parseInstallSearch({ section: "health" })).toEqual({ section: "maintenance" });
    expect(parseInstallSearch({ section: "activity" })).toEqual({ section: "queue" });
    expect(parseInstallSearch({ section: "bogus" })).toEqual({});
    expect(parseInstallSearch({ section: 3 })).toEqual({});
    expect(parseInstallSearch({})).toEqual({});
    // ?item= names one catalogue row and lands on a list (the Catalog unless a list was named).
    expect(parseInstallSearch({ section: "catalog", item: " ripgrep " })).toEqual({
      section: "catalog",
      item: "ripgrep",
    });
    expect(parseInstallSearch({ item: "FFmpeg" })).toEqual({ section: "catalog", item: "FFmpeg" });
    expect(parseInstallSearch({ section: "queue", item: "Git" })).toEqual({
      section: "catalog",
      item: "Git",
    });
    expect(parseInstallSearch({ section: "installed", item: "Git" })).toEqual({
      section: "installed",
      item: "Git",
    });
    expect(parseInstallSearch({ item: "x".repeat(121) })).toEqual({});
    expect(parseInstallSearch({ item: 7 })).toEqual({});
    for (const target of Object.values(LEGACY_INSTALL_SECTIONS))
      expect(isInstallSection(target)).toBe(true);
  });

  it("maps every panel to a section that exists", () => {
    for (const [title, home] of Object.entries(PANEL_SECTIONS)) {
      expect(home === "always" || home === "lists" || isInstallSection(home), title).toBe(true);
    }
  });

  it("the route validates its search with the parser and the page shows one tab row and one tab panel", () => {
    expect(PAGE).toMatch(
      /validateSearch: \(search: Record<string, unknown>\): InstallLink => \(\{\s*section: parseInstallSearch\(search\)\.section/,
    );
    // The linked row is picked once per link, and focused once it is drawn.
    expect(PAGE).toContain("item: parseInstallSearch(search).item");
    expect(PAGE).toMatch(
      /if \(link\.item && appliedItem !== link\.item\)[\s\S]{0,200}setSelectedPkg\(link\.item\)/,
    );
    expect(PAGE).toMatch(/focusedItem\.current === item\) return;[\s\S]{0,400}target\.focus\(/);
    expect(PAGE).toContain("<InstallTabs");
    expect(PAGE).toContain('role="tabpanel"');
    expect(PAGE).toContain('id="install-panel"');
    expect(read(`${PARTS_DIR}/InstallTabs.tsx`)).toContain('idPrefix="install"');
    expect(read(`${PARTS_DIR}/InstallTabs.tsx`)).toContain("<SectionTabs");
    expect(PAGE).not.toContain("<FilterTabs\n          tabs={INSTALL_SECTIONS");
  });
});

describe("the lists", () => {
  it("Installed holds what is installed, Updates what has an update, Catalog follows its status filter", () => {
    const e = entry();
    expect(inList("installed", e, "Up to date")).toBe(true);
    expect(inList("installed", e, "Update available")).toBe(true);
    expect(inList("installed", e, "Unknown")).toBe(false);
    expect(inList("installed", e, "Not installed")).toBe(false);
    expect(inList("updates", e, "Update available")).toBe(true);
    expect(inList("updates", e, "Up to date")).toBe(false);
    expect(inList("catalog", e, "Unknown")).toBe(true);
    expect(inList("catalog", e, "Unknown", "missing")).toBe(false);
    expect(inList("catalog", e, "Not installed", "missing")).toBe(true);
    expect(inList("catalog", entry({ requirement: "optional" }), "Up to date", "required")).toBe(
      false,
    );
    expect(inList("catalog", e, "Up to date", "required")).toBe(true);
  });

  it("search matches name, section, source, method and the probed path, in any case", () => {
    const e = entry();
    expect(matchesQuery(e, "")).toBe(true);
    expect(matchesQuery(e, "GIT")).toBe(true);
    expect(matchesQuery(e, "developer")).toBe(true);
    expect(matchesQuery(e, "winget")).toBe(true);
    expect(matchesQuery(e, "program files", "C:\\Program Files\\Git\\cmd\\git.exe")).toBe(true);
    expect(matchesQuery(e, "python")).toBe(false);
  });

  it("offers the categories in page order, then any other name a row brought", () => {
    const rows = [
      { category: "Databases" },
      { category: "Developer Tools" },
      { category: "Zeta (own)" },
      { category: "Developer Tools" },
      { category: "Alpha (own)" },
    ] as Pick<CatalogEntry, "category">[];
    expect(categoryChoices(rows)).toEqual([
      "Developer Tools",
      "Databases",
      "Alpha (own)",
      "Zeta (own)",
    ]);
  });

  it("keeps each list to the columns it needs, with the actions last", () => {
    for (const columns of Object.values(LIST_COLUMNS)) {
      expect(columns.length).toBeLessThanOrEqual(7);
      expect(columns.at(-1)).toBe("Actions");
    }
  });

  it("lists only this page's rows: the page reads listedEntries, never the full store list", () => {
    expect(PAGE).toContain("installer.listedEntries()");
    expect(PAGE).not.toMatch(/return installer\.entries\(\);/);
    expect(PAGE).not.toContain("<LlmEnginePanel");
    // The link to Models sits at the top of each list.
    expect(PAGE.match(/<ModelsLinkCard \/>/g)).toHaveLength(3);
  });

  it("counts the Models page's rows by section for the link card", () => {
    expect(
      modelsLinkCounts([
        { category: "AI Runtimes", method: "winget" },
        { category: "AI Runtimes", method: "vendor" },
        { category: "Cloud AI Providers", method: "api-key" },
        { category: "Developer Tools", method: "winget" },
      ]),
    ).toEqual({ local: 2, cloud: 1 });
    const card = read(`${PARTS_DIR}/ModelsLinkCard.tsx`);
    expect(card).toContain('to: "/models", search: { section: "local" }');
    expect(card).toContain('to: "/models", search: { section: "cloud" }');
    expect(card).toContain('to: "/settings", search: { section: "general" }');
  });
});

describe("row actions (a row the scan has not read offers a scan, nothing else)", () => {
  const saved = { ...installer.state };
  afterEach(() => {
    Object.assign(installer.state, saved);
  });

  const render = (status: "Unknown" | "Not installed", jobs: Job[] = []) =>
    renderToStaticMarkup(
      createElement(PackageTable, {
        variant: "catalog",
        rows: [entry({ pkg: "Git" })],
        statuses: new Map([["Git", status]]),
        jobs,
        probe: {},
        installed: {},
        now: 0,
        onRun: () => undefined,
        onDetails: () => undefined,
        onAsk: () => undefined,
        onCopy: () => undefined,
        onReview: () => undefined,
        confirm: () => undefined,
      }),
    );

  it("an Unknown desktop row gets Scan and no Install, Update, Repair or Uninstall button", () => {
    Object.assign(installer.state, { bridge: "desktop", probed: [], installed: {} });
    const html = render("Unknown");
    expect(html).toContain("Scan");
    expect(html).not.toMatch(/>\s*Install\s*</);
    expect(html).not.toMatch(/>\s*Update\s*</);
    expect(html).not.toContain("Uninstall");
    expect(html).toContain("More actions for Git");
  });

  it("a probed row that is not installed gets Install", () => {
    Object.assign(installer.state, { bridge: "desktop", probed: ["Git"], installed: {} });
    expect(render("Not installed")).toContain("Install");
  });

  it("a job that waits for the OK shows Review and a Needs OK pill, not a failure", () => {
    Object.assign(installer.state, { bridge: "desktop", probed: ["Git"], installed: {} });
    const html = render("Not installed", [job({ phase: "Needs OK", reason: "Balanced asks" })]);
    expect(html).toContain("Review");
    expect(html).toContain("Needs OK");
    expect(html).not.toContain("Last try failed");
  });

  it("the More menu shows Repair, Roll back and Uninstall only when actionsOf allows them", () => {
    expect(TABLE).toContain("installer.actionsOf(entry)");
    expect(TABLE).toMatch(
      /\{has\("repair"\) \? \(\s*<DropdownMenuItem\s+title="Repair installation"/,
    );
    expect(TABLE).toMatch(/\{has\("uninstall"\) \? \(/);
    const details = PAGE.slice(PAGE.indexOf("function PackageDetails"));
    expect(details).toContain("installer.actionsOf(entry)");
    expect(details).toContain('has("scan")');
    expect(details).toContain('has("uninstall")');
    expect(details).not.toMatch(/\{!installed \? \(/);
  });

  it("the Updates list starts its buttons under the Actions heading; the other lists keep them at the end", () => {
    Object.assign(installer.state, {
      bridge: "desktop",
      probed: ["Git"],
      installed: { Git: "1.0.0" },
    });
    const props = {
      rows: [entry({ pkg: "Git" })],
      statuses: new Map([["Git", "Update available" as const]]),
      jobs: [],
      probe: {},
      installed: { Git: "1.0.0" },
      now: 0,
      onRun: () => undefined,
      onDetails: () => undefined,
      onAsk: () => undefined,
      onCopy: () => undefined,
      onReview: () => undefined,
      confirm: () => undefined,
    };
    const updates = renderToStaticMarkup(
      createElement(PackageTable, { ...props, variant: "updates" }),
    );
    expect(updates).toContain('data-actions-align="start"');
    expect(updates).not.toContain('data-actions-align="end"');
    for (const variant of ["installed", "catalog"] as const) {
      const html = renderToStaticMarkup(createElement(PackageTable, { ...props, variant }));
      expect(html, variant).toContain('data-actions-align="end"');
    }
  });

  it("Open folder sits in the More menu and Package details, and goes through the desktop bridge", () => {
    expect(TABLE).toContain('<FolderOpen className="size-4" /> Open folder');
    expect(TABLE).toContain("onSelect={() => void openPackageFolder(entry.pkg)}");
    const details = PAGE.slice(PAGE.indexOf("function PackageDetails"));
    expect(details).toContain('<FolderOpen className="size-4" /> Open folder');
    expect(details).toContain("onClick={() => openPackageFolder(entry.pkg)}");
    expect(details).toContain("disabled={!folder.enabled}");
  });

  it("Open folder is off without the desktop bridge or a known folder, and asks main by package name only", async () => {
    const g = globalThis as { window?: unknown };
    const had = "window" in g;
    const before = g.window;
    try {
      delete g.window;
      expect(openFolderState("C:\\Tools\\Git")).toEqual({
        enabled: false,
        title: "Open folder works in the desktop app",
      });
      expect((await import("../../src/lib/friday/desktop")).toolsReveal).toBeTypeOf("function");
      expect(await openPackageFolder("Git")).toBe(false);

      const asked: string[] = [];
      g.window = {
        friday: {
          toolsReveal: async (pkg: string) => {
            asked.push(pkg);
            return pkg === "Git"
              ? { ok: true, path: "C:\\Tools\\Git" }
              : { ok: false, error: "scan this PC first" };
          },
        },
      };
      expect(openFolderState("").enabled).toBe(false);
      expect(openFolderState("C:\\Tools\\Git")).toEqual({
        enabled: true,
        title: "Open C:\\Tools\\Git",
      });
      expect(await openPackageFolder("Git")).toBe(true);
      expect(await openPackageFolder("Node")).toBe(false);
      expect(asked).toEqual(["Git", "Node"]);

      g.window = { friday: { toolsReveal: async () => Promise.reject(new Error("ipc gone")) } };
      expect(await openPackageFolder("Git")).toBe(false);
    } finally {
      if (had) g.window = before;
      else delete g.window;
    }
  });

  it("a manual step and a refusal read as a warning, never as a failure", () => {
    expect(phaseTone("Manual")).toBe("warning");
    expect(phaseTone("Needs OK")).toBe("warning");
    expect(phaseTone("Failed")).toBe("destructive");
    expect(phaseTone("Done")).toBe("accent");
  });

  it("picks the active job of a package, else its last one", () => {
    const jobs = [
      job({ id: "a", phase: "Failed" }),
      job({ id: "b", phase: "Downloading" }),
      job({ id: "c", pkg: "Node", phase: "Done" }),
    ];
    expect(jobOf(jobs, "Git")?.id).toBe("b");
    expect(
      jobOf([job({ id: "a", phase: "Failed" }), job({ id: "d", phase: "Manual" })], "Git")?.id,
    ).toBe("d");
    expect(jobOf(jobs, "Python")).toBeUndefined();
  });
});

describe("confirmation and consent", () => {
  it("asks through the shared dialog, never window.confirm", () => {
    for (const source of [PAGE, ...PARTS]) expect(source).not.toContain("window.confirm");
    expect(PAGE).toContain("<ConfirmDialog pending={pending}");
    expect(read(`${PARTS_DIR}/ConfirmDialog.tsx`)).toContain("<AlertDialog");
  });

  it("bulk jobs carry the owner's OK only from inside the confirmed run", () => {
    for (const call of [
      "installer.fixIssues({ consent: true })",
      "installer.installMissingRequired({ consent: true })",
      "installer.installToolkit({ consent: true })",
      "installer.updateAll({ consent: true })",
    ]) {
      const at = PAGE.indexOf(call);
      expect(at, call).toBeGreaterThan(0);
      const before = PAGE.slice(0, at);
      expect(before.lastIndexOf("run: () =>")).toBeGreaterThan(before.lastIndexOf("confirm.ask({"));
      expect(before.lastIndexOf("confirm.ask({")).toBeGreaterThan(0);
    }
    // A single row's Install or Update never claims the OK: the main process asks under Balanced and Ask every time.
    expect(PAGE).toContain("const job = installer.enqueue(pkg, action);");
  });

  it("Fix Issues asks first and never runs from the bare click", () => {
    const button = PAGE.slice(PAGE.indexOf('<Wrench className="size-4" /> Fix Issues') - 400);
    expect(button).toContain("onClick={onFixIssues}");
    expect(PAGE).not.toMatch(/installer\.fixIssues\(\)/);
  });

  it("a waiting job's row has Approve (through the dialog) and Decline, and Approve never sends the OK by itself", () => {
    const queue = PAGE.slice(PAGE.indexOf("{waitingJobs.map((job) => ("));
    const row = queue.slice(0, queue.indexOf("{finishedJobs.map("));
    expect(row).toContain("onClick={() => reviewJob(job)}");
    expect(row).toMatch(/<ShieldCheck className="size-3" \/> Approve/);
    expect(row).toContain("installer.decline(job.id)");
    expect(row).toContain("Decline");
    expect(row).not.toContain("installer.approve(");
    expect(row).toContain("tone={phaseTone(job.phase)}");
    const details = PAGE.slice(PAGE.indexOf("function PackageDetails"));
    expect(details).toContain("onClick={() => onReview(lastJob)}");
    expect(details).toContain("installer.decline(lastJob.id)");
    // The dialog's own buttons say what they do.
    const review = PAGE.slice(PAGE.indexOf("const reviewJob"));
    expect(review).toMatch(
      /job\.action === "rollback"\s*\?\s*"Approve rollback"\s*:\s*job\.action === "update"\s*\?\s*"Approve update"\s*:\s*"Approve install"/,
    );
    expect(review).toMatch(/decline: \{\s*label: "Decline"/);
  });

  it("Rollback Last queues nothing where no earlier version was recorded, and says why", () => {
    const button = PAGE.slice(0, PAGE.indexOf("Rollback Last"));
    const handler = button.slice(button.lastIndexOf("onClick={() => {"));
    expect(handler).toContain("installer.rollbackOf(last.pkg)");
    expect(handler.indexOf("if (!back.available)")).toBeGreaterThan(-1);
    expect(handler.indexOf("if (!back.available)")).toBeLessThan(
      handler.indexOf('installer.enqueue(last.pkg, "rollback")'),
    );
  });

  it("a cancel's Promise reaches the shared Button, so it shows the wait (loading-states.test.ts)", () => {
    for (const source of [PAGE, TABLE]) {
      expect(source).not.toContain("void installer.cancel(");
      expect(source).toContain("onClick={() => installer.cancel(job.id)}");
    }
  });

  it("Clean Cache says what really happened, never '0 MB reclaimed'", () => {
    expect(PAGE).toContain("installer.clearCacheReport()");
    expect(PAGE).not.toContain("formatMb(installer.clearCache())");
  });

  it("the download cards pass the OK only after their confirm, and a dismissed consent dialog declines", () => {
    const panel = read("src/components/friday/InstallerFitPanel.tsx");
    expect(panel).toContain('installer.enqueue(target.id, "install", { consent: true })');
    expect(panel).toMatch(/opts\?\.consent\s*\?\s*installer\.enqueue/);
    expect(panel).toContain(
      "run: () => installThen(props, row, target, askConfirm, { consent: true })",
    );
    expect(panel).toContain("installer.consentRequest(id, dialOf(");
    expect(panel).toContain("if (installer.decline(id))");
    expect(panel).toContain("onOpenChange={(next) => !next && closeDialog()}");
  });

  it("uninstall and Reset State are confirmed as destructive", () => {
    expect(TABLE).toMatch(/confirmLabel: "Uninstall",\s*destructive: true/);
    expect(PAGE).toMatch(/confirmLabel: "Uninstall",\s*destructive: true/);
    expect(PAGE).toMatch(/confirmLabel: "Reset State",\s*destructive: true/);
    const reset = PAGE.slice(PAGE.indexOf("const onResetState"));
    expect(reset.indexOf("confirm.ask(")).toBeLessThan(
      reset.indexOf("installer.resetEnvironment()"),
    );
  });

  it("a job that waits for the OK is reviewed with the dial's words, approved or declined", () => {
    const review = PAGE.slice(PAGE.indexOf("const reviewJob"));
    expect(review).toContain("installer.consentRequest(job.id, dialOf(");
    expect(review).toContain("installer.approve(job.id)");
    expect(review).toContain("installer.decline(job.id)");
    expect(PAGE).toContain('j.phase === "Needs OK"');
  });

  it("the queue hint reads how many installers really run at once", () => {
    expect(queueRate(2, true)).toBe("2 parallel");
    expect(queueRate(1, true)).toBe("one at a time");
    // The desktop runs one installer at a time whatever number is stored.
    expect(queueRate(2, false)).toBe("one at a time");
    expect(queueRate(6, false)).toBe("one at a time");
    expect(queueRate(Number.NaN, true)).toBe("one at a time");
    expect(PAGE).toContain("queueRate(state.concurrency, installer.parallelSupported())");
    expect(PAGE).not.toContain("${state.concurrency} parallel");
  });

  it("the parallel-jobs stepper stays within 1 to 6 and is locked where the desktop runs one at a time", () => {
    const stepper = PAGE.slice(PAGE.indexOf("function ConcurrencyStepper"));
    expect(stepper).toContain("installer.setConcurrency(Math.max(1, value - 1))");
    expect(stepper).toContain("installer.setConcurrency(Math.min(6, value + 1))");
    expect(stepper).toContain("disabled={!supported || value <= 1}");
    expect(stepper).toContain("disabled={!supported || value >= 6}");
    expect(PAGE).toContain("supported={installer.parallelSupported()}");
    // Where the desktop runs one at a time, the stepper shows 1 like the hint, never a stored number that does not run.
    expect(stepper).toContain("{supported ? value : 1}");
  });
});

describe("live and honest", () => {
  it("no timers of its own, a real live badge, and no literal 'live' claim", () => {
    for (const source of [PAGE, ...PARTS]) {
      expect(source).not.toContain("setInterval");
      expect(source).not.toContain("useLivePoll");
    }
    expect(PAGE).toContain("live={{ at: state.lastScanAt, everyMs: 300_000");
    expect(PAGE).not.toMatch(/subtitle="[^"]*· live"/);
    expect(PAGE).toContain("onVisibleSecond(");
  });

  it("each list has loading, error with Retry, empty with a reset, and a preview note", () => {
    const states = PAGE.slice(PAGE.indexOf("const listState"));
    expect(states).toContain("<ErrorState");
    expect(states).toContain("onRetry={() => void installer.refreshFromSystem(true)}");
    expect(states).toContain("<LoadingState");
    expect(states).toContain("<EmptyState");
    expect(states).toContain("Clear filters");
    expect(PAGE).toContain("Browser preview: the jobs below run on a simulated engine.");
    expect(PAGE.match(/listState\("/g)).toHaveLength(3);
  });

  it("the Catalog's status filter counts as a filter only on the Catalog", () => {
    // Installed and Updates ignore the status filter, so an empty Installed list never offers to clear it.
    const states = PAGE.slice(PAGE.indexOf("const listState"), PAGE.indexOf("const listFilters"));
    expect(states).toMatch(
      /const statusFiltered = section !== "catalog" \? false : tab !== "all";/,
    );
    expect(states).toContain('category !== "all" || statusFiltered');
    expect(states).not.toMatch(/category !== "all" \|\| tab !== "all"/);
  });
});

describe("the GPU stack bundle", () => {
  const fit = (over: Partial<InstallerCatalogRow["fit"]> = {}) =>
    ({
      state: "supported",
      recommended: true,
      reasons: [],
      needs: null,
      ...over,
    }) as unknown as InstallerCatalogRow["fit"];
  const row = (over: Partial<InstallerCatalogRow>): InstallerCatalogRow =>
    ({
      id: "CUDA runtime libraries",
      kind: "engine",
      name: "CUDA runtime libraries",
      category: "GPU & Acceleration",
      optional: true,
      installed: false,
      installedVersion: null,
      latestVersion: "13.0",
      updateStatus: "unknown",
      source: null,
      checkedAt: null,
      stale: false,
      pinnedAnswer: false,
      fit: fit(),
      ...over,
    }) as InstallerCatalogRow;
  const catalog = (rows: InstallerCatalogRow[]) => ({ rows }) as unknown as InstallerCatalog;

  it("takes only GPU rows this PC is ready for, not installed, that the Install Manager installs", () => {
    const has = (id: string) => id !== "Not in the store";
    const picked = gpuBundleRows(
      catalog([
        row({}),
        row({ id: "Installed already", installed: true }),
        row({ id: "Limited", fit: fit({ state: "limited" }) }),
        row({ id: "Not recommended", fit: fit({ recommended: false }) }),
        row({ id: "Not GPU", category: "Developer Tools" }),
        row({ id: "Not in the store" }),
        row({ id: "Unpublished", needsRelease: true }),
        row({ id: "Unknown yet", installed: null }),
      ]),
      has,
    );
    expect(picked.map((r) => r.id)).toEqual(["CUDA runtime libraries"]);
    expect(gpuBundleRows(null, has)).toEqual([]);
  });
});

describe("Your own tools", () => {
  it("has its own section and shows loading, error with Retry, empty and preview states", () => {
    expect(PAGE).toMatch(/section === "own" && <OwnToolsPanel title="Your own tools" \/>/);
    const panel = read("src/components/friday/OwnToolsPanel.tsx");
    expect(panel).toContain("info === undefined ? (");
    expect(panel).toContain("<LoadingState");
    expect(panel).toMatch(/info === null \? \(\s*<ErrorState[^>]*onRetry=\{reload\}/);
    expect(panel).toContain("No tools of your own yet.");
    expect(panel).toContain("Adding a tool needs the desktop app.");
  });
});

describe("models and their runners live only in Models", () => {
  it("the lists leave out the model files (whisper.cpp's ggml weights) and keep the engine and the tools", () => {
    const listed = pageEntries(softwareCatalog).map((e) => e.pkg);
    expect(listed).not.toContain("ggml-base");
    expect(listed).not.toContain("ggml-tiny");
    expect(listed).toContain("whisper.cpp");
    expect(listed).toContain("Git");
    expect(pageEntries([entry({ url: "https://example.org/weights/model.gguf" })])).toEqual([]);
    expect(PAGE).toContain("return pageEntries(installer.listedEntries());");
  });

  it("Services lists every service but the model runners, which start in Models › Local", () => {
    const svc = (id: string, over: Record<string, unknown> = {}) => ({
      id,
      supported: true,
      installed: true,
      ...over,
    });
    const services = [
      svc("Ollama", { running: true }),
      svc("LM Studio"),
      svc("Hugging Face runner"),
      svc("Docker Desktop", { running: true }),
      svc("PostgreSQL"),
      svc("Redis (Memurai)", { installed: false }),
    ];
    const kept = listedServices(services, ["Ollama", "LM Studio", "Hugging Face runner", "OpenAI"]);
    expect(kept.map((s) => s.id)).toEqual(["Docker Desktop", "PostgreSQL", "Redis (Memurai)"]);
    expect(listedServices(services, []).map((s) => s.id)).toHaveLength(6);
    const panel = PAGE.slice(PAGE.indexOf("function ServicesPanel"));
    expect(panel).toContain("listedServices(");
    expect(panel).toMatch(/rows=\{services\.map\(/);
    expect(panel).not.toContain("Managed in Models");
    // The tile and the tab count the same list the panel shows.
    expect(PAGE).toContain("const servicesRunning = services.filter((x) => x.running).length;");
    expect(PAGE).toContain("`of ${services.length}`");
  });
});

describe("one look across the page", () => {
  const saved = { ...installer.state };
  afterEach(() => {
    Object.assign(installer.state, saved);
  });

  it('"Not installed" reads neutral on this page, while the shared tone keeps its own colours', () => {
    expect(statusTone("Not installed")).toBe("muted");
    expect(statusTone("not installed")).toBe("muted");
    expect(statusTone("Up to date")).toBe("accent");
    expect(statusTone("failed")).toBe("destructive");
    Object.assign(installer.state, { bridge: "desktop", probed: ["Git"], installed: {} });
    const html = renderToStaticMarkup(
      createElement(PackageTable, {
        variant: "catalog",
        rows: [entry({ pkg: "Git" })],
        statuses: new Map([["Git", "Not installed" as const]]),
        jobs: [],
        probe: {},
        installed: {},
        now: 0,
        onRun: () => undefined,
        onDetails: () => undefined,
        onAsk: () => undefined,
        onCopy: () => undefined,
        onReview: () => undefined,
        confirm: () => undefined,
      }),
    );
    const pill = /<span class="friday-chip[^"]*"[^>]*>Not installed<\/span>/.exec(html)?.[0] ?? "";
    expect(pill).toContain("text-muted-foreground");
    expect(pill).not.toContain("destructive");
    const services = PAGE.slice(PAGE.indexOf("function ServicesPanel"));
    expect(services).toContain('statusTone("not installed")');
    expect(services).not.toMatch(/row\.installed \? "muted" : "warning"/);
    const details = PAGE.slice(PAGE.indexOf("function PackageDetails"));
    expect(details).toContain("statusTone(status)");
  });

  it('the Needs OK lines agree with their number: "1 job waits", "N jobs wait"', () => {
    expect(jobsWaitText(1)).toBe("1 job waits");
    expect(jobsWaitText(2)).toBe("2 jobs wait");
    expect(PAGE).not.toContain("job(s)");
    expect(PAGE).toContain(
      "{jobsWaitText(waitingJobs.length)} for your OK before FRIDAY changes this PC",
    );
  });

  it('the Catalog reads "read from this PC" like Installed, never "kernel bridge"', () => {
    expect(PAGE).not.toContain("kernel bridge");
    expect(PAGE.match(/\$\{desktop \? "read from this PC" : "preview engine"\}/g)).toHaveLength(2);
  });

  it("Local builds wears the same section header as the other panels", () => {
    const panel = PAGE.slice(PAGE.indexOf("function LocalBuildsPanel"));
    expect(panel).toContain(
      '<span className="size-1.5 shrink-0 rounded-full bg-primary shadow-[0_0_10px_2px_var(--color-primary)]" />',
    );
    expect(panel).toMatch(
      /<h2 className="label-xs friday-panel-title glow-text truncate text-primary">\s*Local builds/,
    );
    expect(panel).not.toContain('<h2 className="text-sm text-foreground">Local builds</h2>');
    // The title icon is the one HudPanel would pick for this title, drawn the same size and colour.
    expect(PAGE).toContain('const LocalBuildsIcon = iconForTitle("Local builds");');
    expect(panel).toContain(
      '<LocalBuildsIcon className="size-4 shrink-0 text-primary" aria-hidden="true" />',
    );
    const hud = read("src/components/friday/ui.tsx");
    expect(hud).toContain(
      'className="label-xs friday-panel-title glow-text truncate text-primary"',
    );
  });

  it("the Installed Location column takes the width, and a long path still cuts with its full text as a title", () => {
    expect(TABLE).not.toContain("max-w-[240px]");
    expect(TABLE).toContain("max-w-[clamp(16rem,36vw,40rem)] truncate");
    Object.assign(installer.state, {
      bridge: "desktop",
      probed: ["Git"],
      installed: { Git: "2.0.0" },
    });
    const path = "C:\\FRIDAY\\toolchain\\friday-python\\a\\very\\long\\folder";
    const html = renderToStaticMarkup(
      createElement(PackageTable, {
        variant: "installed",
        rows: [entry({ pkg: "Git" })],
        statuses: new Map([["Git", "Up to date" as const]]),
        jobs: [],
        probe: { Git: { path } },
        installed: { Git: "2.0.0" },
        now: 0,
        onRun: () => undefined,
        onDetails: () => undefined,
        onAsk: () => undefined,
        onCopy: () => undefined,
        onReview: () => undefined,
        confirm: () => undefined,
      }),
    );
    expect(html).toMatch(
      /class="block max-w-\[clamp\(16rem,36vw,40rem\)\] truncate[^"]*" title="C:/,
    );
  });

  it("Update wears the download icon in every list of the page", () => {
    expect(TABLE).toContain('<Download className="size-3" /> Update');
    expect(PAGE).toContain('<Download className="size-4" /> Update to');
    expect(TABLE).not.toContain("RefreshCw");
  });

  it("Ask FRIDAY shows nothing before a question is asked, then the thread from the first question", () => {
    const m = (role: "user" | "friday", text: string) => ({ id: text, role, text });
    expect(askLines([m("friday", "Hey.")])).toEqual([]);
    expect(askLines([])).toEqual([]);
    const thread = [m("friday", "Hey."), m("user", "install python"), m("friday", "Queued.")];
    expect(askLines(thread).map((x) => x.text)).toEqual(["install python", "Queued."]);
    const long = Array.from({ length: 20 }, (_, i) => m(i % 2 ? "friday" : "user", `t${i}`));
    expect(askLines(long)).toHaveLength(8);
    expect(askLines(long).at(-1)?.text).toBe("t19");
    expect(PAGE).toContain("const recent = askLines(brainState.messages);");
  });

  it("the Update Manager's Application row reads the app update store, and the scan time", () => {
    expect(PAGE).toContain("const appUpdate = useUpdateStore();");
    expect(PAGE).toContain("app: { check: appUpdate.lastCheck, failure: appUpdate.lastFailure },");
    expect(PAGE).toContain("lastScanAt: state.lastScanAt,");
  });

  it("Clean Cache says what really happened, from clearCacheReport", () => {
    expect(PAGE).toContain("const report = installer.clearCacheReport();");
    expect(PAGE).toContain('toast[report.freedMb ? "success" : "message"](report.message);');
    expect(PAGE).not.toMatch(/installer\.clearCache\(\)/);
  });
});
