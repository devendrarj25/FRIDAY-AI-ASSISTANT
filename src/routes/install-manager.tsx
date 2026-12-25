import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState, useDeferredValue, type ReactNode } from "react";
import { toast } from "sonner";
import {
  Brush,
  CheckCircle2,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  FolderOpen,
  FolderSearch,
  History,
  Minus,
  PackageSearch,
  Pause,
  Play,
  Plus,
  Power,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Square,
  Stethoscope,
  Trash2,
  Wrench,
  X,
} from "lucide-react";
import { AppShell } from "@/components/friday/AppShell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { InstallerFitPanel } from "@/components/friday/InstallerFitPanel";
import { ErrorState } from "@/components/friday/PageStates";
import { OwnToolsPanel } from "@/components/friday/OwnToolsPanel";
import { ConfirmDialog, type Confirm } from "@/components/friday/install/ConfirmDialog";
import { InstallTabs } from "@/components/friday/install/InstallTabs";
import { ModelsLinkCard } from "@/components/friday/install/ModelsLinkCard";
import { PackageTable } from "@/components/friday/install/PackageTable";
import { statusTone } from "@/components/friday/install/status-tone";
import { iconForTitle } from "@/components/friday/button-icons";
import { openFolderState, openPackageFolder } from "@/components/friday/install/open-folder";
import {
  DataTable,
  FilterTabs,
  HudPanel,
  MetricBar,
  StatTile,
  StatusPill,
  Toolbar,
  toneForStatus,
  EmptyState,
  LoadingState,
  ToggleRow,
} from "@/components/friday/ui";
import {
  installerFunctionsFor,
  liveUpdateScopes,
  type CatalogEntry,
  type CatalogStatus,
} from "@/lib/friday/catalog";
import {
  entryOf,
  formatEta,
  formatMb,
  installer,
  isJobActive,
  sizeToMb,
  type Job,
  type JobAction,
  type ServiceRow,
} from "@/lib/friday/installer-engine";
import {
  DEFAULT_INSTALL_SECTION,
  askLines,
  categoryChoices,
  gpuBundleRows,
  inList,
  isListSection,
  jobsWaitText,
  listedServices,
  matchesQuery,
  pageEntries,
  parseInstallSearch,
  phaseTone,
  queueRate,
  type CatalogStatusFilter,
  type InstallLink,
  type InstallSection,
  type ListSection,
} from "@/lib/friday/installer-sections";
import { dialOf } from "@/lib/friday/installer-fit";
import { autonomy } from "@/lib/friday/self/autonomy";
import { onVisibleSecond } from "@/lib/friday/frame-clock";
import { useInstaller } from "@/lib/friday/use-installer";
import { useInstallerCatalog } from "@/lib/friday/use-installer-catalog";
import { usePreferences } from "@/lib/friday/use-preferences";
import { preferences } from "@/lib/friday/preferences";
import {
  desktopApi,
  type InstallerAdoptItem,
  type InstallerAdoptResult,
  type InstallerCatalogRow,
} from "@/lib/friday/desktop";
import { copyText } from "@/lib/friday/clipboard";
import { brain } from "@/lib/friday/brain-engine";
import { useBrain } from "@/lib/friday/use-brain";
import { useUpdateStore } from "@/lib/friday/update-store";
import { APP_VERSION } from "@/lib/friday/version";
import { THEMES } from "@/lib/friday/appearance";
import { packsForTree } from "@/lib/friday/marketplace";
import {
  formatInstallerExtra,
  publishInstallerSession,
  registerInstallerAsk,
  type InstallerFilter,
} from "@/lib/friday/installer-awareness";

export const Route = createFileRoute("/install-manager")({
  head: () => ({
    meta: [
      { title: "Install Manager — FRIDAY Console" },
      {
        name: "description",
        content:
          "Detect, verify, install, repair, update and roll back every runtime, GPU stack, library and developer tool FRIDAY depends on — from official sources only. Models and their runners live on the Models page.",
      },
      { property: "og:title", content: "Install Manager — FRIDAY Console" },
      {
        property: "og:description",
        content:
          "Live software management for the FRIDAY ecosystem: official installers, real-time download queue and honest update scopes.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  // The key is always returned (undefined when invalid): the router merges this over the raw search, so a key left
  // out would let ?section=bogus through to the page. Old keys (software, health, activity) land on their new section.
  validateSearch: (search: Record<string, unknown>): InstallLink => ({
    section: parseInstallSearch(search).section,
    item: parseInstallSearch(search).item,
  }),
  component: InstallManagerPage,
});

const logTone = {
  info: "text-muted-foreground",
  ok: "text-success",
  warn: "text-warning",
  error: "text-destructive",
} as const;

/** The Catalog list's status filter, with live counts. */
const STATUS_FILTERS: { key: CatalogStatusFilter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "installed", label: "Installed" },
  { key: "updates", label: "Updates" },
  { key: "missing", label: "Not installed" },
  { key: "required", label: "Required" },
];

const ALL_CATEGORIES = { key: "all", label: "All categories" } as const;

/** The words every bulk confirmation ends with: what the yes covers and what Windows may still ask. */
const BULK_OK_LINES = [
  "Your yes here is the OK for these jobs, so the autonomy dial does not ask again for each one.",
  "Everything comes from its official source and is checked before it runs. A tool that installs for the whole PC may still show the Windows administrator prompt.",
];

function InstallManagerPage() {
  const link = Route.useSearch();
  const state = useInstaller();
  const brainState = useBrain();
  const catalogState = useInstallerCatalog();
  const navigate = useNavigate();
  // The page's one confirmation: bulk jobs, an uninstall, a reset, and a job that waits for the owner's OK.
  const [pending, setPending] = useState<Confirm | null>(null);
  const confirm = { ask: setPending };
  // "Checked 3 min ago" moves on the shared one-second clock and re-renders at most every 30 s.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => onVisibleSecond((t) => setNow((prev) => (t - prev >= 30_000 ? t : prev))), []);
  const [section, setSection] = useState<InstallSection>(
    () => link.section ?? DEFAULT_INSTALL_SECTION,
  );
  // A deep link (/install-manager?section=updates) picks the tab once per link, while rendering, like the Models page.
  const [appliedLink, setAppliedLink] = useState(link.section ?? "");
  if (link.section && appliedLink !== link.section) {
    setAppliedLink(link.section);
    setSection(link.section);
  }
  const [tab, setTab] = useState<CatalogStatusFilter>("all");
  const [category, setCategory] = useState<string>("all");
  const [query, setQuery] = useState("");
  // Filtering a long list follows typing at low priority, so the field never lags.
  const deferredQuery = useDeferredValue(query);
  const [showHistory, setShowHistory] = useState(false);
  const [follow, setFollow] = useState(true);
  const [ask, setAsk] = useState("");
  const [selectedPkg, setSelectedPkg] = useState<string | null>(null);
  // A link that names one row (/install-manager?section=catalog&item=ffmpeg, from the Tools page's Install) narrows
  // the list to it and opens its details, once per link, while rendering like the tab above.
  const [appliedItem, setAppliedItem] = useState("");
  if (link.item && appliedItem !== link.item) {
    setAppliedItem(link.item);
    setQuery(link.item);
    setTab("all");
    setCategory("all");
    setSelectedPkg(link.item);
  }
  const logRef = useRef<HTMLUListElement | null>(null);
  const desktop = state.bridge === "desktop";

  const [notified, setNotified] = useState<string[]>([]);
  useEffect(() => {
    const fresh = state.jobs.filter((j) => !isJobActive(j.phase) && !notified.includes(j.id));
    if (fresh.length === 0) return;
    fresh.forEach((j) => {
      if (j.phase === "Done") toast.success(`${j.pkg} — ${j.detail}`);
      else if (j.phase === "Needs OK")
        toast.warning(`${j.pkg} waits for your OK`, {
          description: j.reason ?? "Review it in Queue & Activity.",
        });
      else if (j.phase === "Manual")
        toast.warning(`${j.pkg} needs a manual step`, { description: j.reason ?? j.detail });
      else if (j.phase === "Failed") toast.error(`${j.pkg} failed`, { description: j.error });
      else toast(`${j.pkg} cancelled`);
    });
    const ids = fresh.map((j) => j.id);
    queueMicrotask(() => setNotified((prev) => [...prev, ...ids].slice(-80)));
  }, [state.jobs, notified]);

  // The rows this page lists: everything but the Models page's (models, runners, cloud providers, model files), one
  // row per tool.
  const entries = useMemo(() => {
    void state.extra;
    void state.aliasOf;
    return pageEntries(installer.listedEntries());
  }, [state.extra, state.aliasOf]);
  const selectedEntry = selectedPkg ? (entries.find((e) => e.pkg === selectedPkg) ?? null) : null;
  const allCategories = useMemo(() => categoryChoices(entries), [entries]);

  const statuses = useMemo(() => {
    void state.installed;
    void state.latest;
    void state.verdicts;
    void state.probed;
    return new Map(entries.map((e) => [e.pkg, installer.statusOf(e)] as const));
  }, [entries, state.installed, state.latest, state.verdicts, state.probed]);

  // Read on every store change: the action rules also follow jobs and finished updates, which the memos above do not see.
  const counts = (() => {
    const values = [...statuses.values()];
    // Update all queues only what may update from here: no bundled runtime, no update that already ran.
    const updatable = entries.filter((e) => installer.actionsOf(e).actions.includes("update"));
    return {
      all: entries.length,
      installed: values.filter((x) => x === "Up to date" || x === "Update available").length,
      updates: values.filter((x) => x === "Update available").length,
      updatable: updatable.length,
      stuck: entries.filter(
        (e) => statuses.get(e.pkg) === "Update available" && installer.updateStuckOf(e.pkg),
      ).length,
      missing: values.filter((x) => x === "Not installed").length,
      unknown: values.filter((x) => x === "Unknown").length,
      required: entries.filter((e) => e.requirement === "required" && !state.installed[e.pkg])
        .length,
    };
  })();

  const requiredMissing = useMemo(
    () => entries.filter((e) => e.requirement === "required" && !state.installed[e.pkg]),
    [entries, state.installed],
  );
  const gpuRows = useMemo(
    () =>
      gpuBundleRows(catalogState.catalog, (id) => installer.entries().some((e) => e.pkg === id)),
    [catalogState.catalog],
  );

  const rows = useMemo((): CatalogEntry[] => {
    if (!isListSection(section)) return [];
    return entries.filter((e) => {
      const status = statuses.get(e.pkg) ?? "Unknown";
      if (!inList(section, e, status, section !== "catalog" ? "all" : tab)) return false;
      if (category !== "all" && e.category !== category) return false;
      return matchesQuery(e, deferredQuery, state.probe[e.pkg]?.path ?? "");
    });
  }, [entries, statuses, section, tab, category, deferredQuery, state.probe]);

  // The linked row takes focus once, after it is drawn: the list may still be reading this PC on the first pass.
  const focusedItem = useRef("");
  useEffect(() => {
    const item = link.item;
    if (!item || focusedItem.current === item) return;
    const target = Array.from(
      document.querySelectorAll<HTMLButtonElement>("#install-panel button"),
    ).find((button) => button.textContent?.trim() === item);
    if (!target) return;
    focusedItem.current = item;
    target.scrollIntoView?.({ block: "center" });
    target.focus({ preventScroll: true });
  }, [link.item, rows]);

  const perCategory = useMemo(
    () =>
      allCategories.map((c) => {
        const items = entries.filter((e) => e.category === c);
        const installed = items.filter((e) => state.installed[e.pkg]).length;
        return {
          name: c,
          total: items.length,
          installed,
          pct: items.length ? Math.round((installed / items.length) * 100) : 0,
        };
      }),
    [allCategories, entries, state.installed],
  );

  // The app update channel's own state (Settings › Updates), so the Application row reads the real check.
  const appUpdate = useUpdateStore();
  const scopes = useMemo(() => {
    // Cloud providers are the Models page's rows; their keys are still counted for the Update Manager.
    const providers = installer.modelEntries().filter((e) => e.method === "api-key");
    return liveUpdateScopes({
      version: APP_VERSION,
      catalog: counts.all,
      installed: counts.installed,
      updates: counts.updates,
      requiredMissing: counts.required,
      providersConfigured: providers.filter((e) => state.installed[e.pkg]).length,
      providersTotal: providers.length,
      plugins: packsForTree("plugins").length,
      modules: packsForTree("modules").length,
      skills: packsForTree("skills").length,
      agents: packsForTree("agents").length,
      themes: THEMES.length,
      app: { check: appUpdate.lastCheck, failure: appUpdate.lastFailure },
      lastScanAt: state.lastScanAt,
    });
  }, [counts, state.installed, state.lastScanAt, appUpdate.lastCheck, appUpdate.lastFailure]);

  const activeJobs = state.jobs.filter((j) => isJobActive(j.phase));
  const waitingJobs = state.jobs.filter((j) => j.phase === "Needs OK");
  const finishedJobs = state.jobs
    .filter((j) => !isJobActive(j.phase) && j.phase !== "Needs OK")
    .slice(-6)
    .reverse();
  // The services this page lists: the model runners start in Models › Local, so they are left out here.
  const services = listedServices(
    state.services,
    installer.modelEntries().map((e) => e.pkg),
  );
  const servicesRunning = services.filter((x) => x.running).length;

  // Versions, states and services follow the machine: the installer store re-reads
  // them on the shared poller while this page is open and visible.
  const recent = askLines(brainState.messages);

  useEffect(() => {
    registerInstallerAsk((prompt) => {
      const result = brain.send(prompt, { extra: formatInstallerExtra(), promptOrigin: "typed" });
      if (!result.accepted) toast.error(result.message || "FRIDAY is busy.");
    });
    return () => registerInstallerAsk(null);
  }, []);

  // What the assistant sees as "the filter": the open list, else the Catalog's status filter.
  const sessionTab: InstallerFilter =
    isListSection(section) && section !== "catalog" ? section : tab;
  useEffect(() => {
    publishInstallerSession({
      desktop,
      follow,
      tab: sessionTab,
      category,
      query,
      selectedPkg,
      scanning: state.scanning,
      verifying: state.verifying,
      lastScanAt: state.lastScanAt,
      entries,
      jobs: state.jobs,
      log: state.log,
      history: state.history,
      installed: counts.installed,
      updates: counts.updates,
      missing: counts.missing,
      requiredMissing: counts.required,
    });
  }, [state, desktop, follow, sessionTab, category, query, selectedPkg, entries, counts]);

  useEffect(() => {
    if (!follow) return;
    const el = logRef.current;
    if (el) el.scrollTop = 0;
  }, [state.log, follow]);

  const run = (pkg: string, action: JobAction) => {
    const job = installer.enqueue(pkg, action);
    if (job) toast(`${pkg} · ${action} queued`);
  };

  const copySession = () => {
    void copyText(formatInstallerExtra()).then((ok) =>
      ok ? toast.success("Install Manager session copied") : toast.error("Copying was blocked"),
    );
  };

  const copyValue = (label: string, value: string) => {
    if (!value) {
      toast.message(`No ${label} to copy`);
      return;
    }
    void copyText(value).then((ok) =>
      ok ? toast.success(`${label} copied`) : toast.error("Copying was blocked"),
    );
  };

  const askAbout = (pkg: string) => {
    if (brainState.activeRunId) return;
    setSelectedPkg(pkg);
    brain.send(`look at ${pkg} on the install manager`, {
      extra: formatInstallerExtra(),
      promptOrigin: "typed",
    });
  };

  const askFriday = () => {
    const text = ask.trim();
    if (!text || brainState.activeRunId) return;
    setAsk("");
    const prompt = /install|scan|update|verify|catalog|package|toolchain/i.test(text)
      ? text
      : `${text} in the install manager`;
    brain.send(prompt, { extra: formatInstallerExtra(), promptOrigin: "typed" });
  };

  const sizeOf = (pkgs: readonly string[]) =>
    formatMb(pkgs.reduce((sum, pkg) => sum + sizeToMb(entryOf(pkg)?.size ?? ""), 0));

  /** A job that stopped at "Needs OK": the dial's own words, then Approve runs it with the OK, Decline says no. */
  const reviewJob = (job: Job) => {
    const settings = autonomy.getSnapshot();
    const words = installer.consentRequest(job.id, dialOf(settings.approvalLevel, settings.halted));
    if (!words) return;
    confirm.ask({
      ...words,
      confirmLabel:
        job.action === "rollback"
          ? "Approve rollback"
          : job.action === "update"
            ? "Approve update"
            : "Approve install",
      run: () => {
        if (installer.approve(job.id)) toast(`${job.pkg} · ${job.action} approved`);
      },
      decline: {
        label: "Decline",
        run: () => {
          if (installer.decline(job.id)) toast(`${job.pkg} · ${job.action} not approved`);
        },
      },
    });
  };

  const onInstallRequired = () => {
    if (requiredMissing.length === 0) {
      toast.message("All required packages present");
      return;
    }
    confirm.ask({
      title: `Install ${requiredMissing.length} required ${requiredMissing.length === 1 ? "package" : "packages"}?`,
      lines: [
        `${requiredMissing.map((e) => e.pkg).join(", ")} (about ${sizeOf(requiredMissing.map((e) => e.pkg))}).`,
        ...BULK_OK_LINES,
      ],
      confirmLabel: "Install Required",
      run: () => {
        const n = installer.installMissingRequired({ consent: true });
        toast[n ? "success" : "message"](
          n ? `${n} required packages queued` : "All required packages present",
        );
      },
    });
  };

  const onInstallToolkit = () => {
    confirm.ask({
      title: "Install the agent toolkit?",
      lines: [
        "Search, Git, build tools, Go, Rust, Java, WSL 2, Docker, Windows Sandbox, and CUDA on an NVIDIA PC: only what is not installed yet, in the order the toolkit needs.",
        ...BULK_OK_LINES,
      ],
      confirmLabel: "Install agent toolkit",
      run: () => {
        const n = installer.installToolkit({ consent: true });
        toast[n ? "success" : "message"](
          n ? `${n} toolkit packages queued` : "The agent toolkit is already installed",
        );
      },
    });
  };

  const onInstallGpu = () => {
    if (gpuRows.length === 0) {
      toast.message("Nothing to add for this PC's graphics card");
      return;
    }
    confirm.ask({
      title: `Install the GPU stack for this PC (${gpuRows.length})?`,
      lines: [
        `${gpuRows.map((row) => row.name).join(", ")} (about ${sizeOf(gpuRows.map((row) => row.id))}).`,
        "Only what this PC's graphics card and driver are ready for, as the fit check read them.",
        ...BULK_OK_LINES,
      ],
      confirmLabel: "Install GPU stack",
      run: () => {
        const queued = gpuRows.filter((row) =>
          Boolean(installer.enqueue(row.id, "install", { consent: true })),
        ).length;
        toast[queued ? "success" : "message"](
          queued ? `${queued} GPU packages queued` : "Nothing was queued",
        );
      },
    });
  };

  const onUpdateAll = () => {
    if (counts.updatable === 0) {
      toast.message("Everything is already up to date");
      return;
    }
    confirm.ask({
      title: `Update ${counts.updatable} package(s)?`,
      lines: [
        "Each one updates from its official source, one installer at a time. A bundled runtime changes with a FRIDAY update and is left out, and so is an update that already ran and still reads the old version.",
        ...BULK_OK_LINES,
      ],
      confirmLabel: "Update all",
      run: () => {
        const n = installer.updateAll({ consent: true });
        toast[n ? "success" : "message"](
          n ? `${n} updates queued` : "Everything is already up to date",
        );
      },
    });
  };

  /** Fix Issues retries the failed jobs and queues the missing required packages: a bulk run, so it asks first. */
  const onFixIssues = () => {
    const failed = state.jobs.filter((j) => j.phase === "Failed");
    if (failed.length === 0 && requiredMissing.length === 0) {
      toast.message("No issues detected");
      return;
    }
    confirm.ask({
      title: `Fix ${failed.length + requiredMissing.length} issue(s)?`,
      lines: [
        ...(failed.length
          ? [`Retry what failed: ${failed.map((j) => `${j.pkg} (${j.action})`).join(", ")}.`]
          : []),
        ...(requiredMissing.length
          ? [`Install what FRIDAY requires: ${requiredMissing.map((e) => e.pkg).join(", ")}.`]
          : []),
        ...BULK_OK_LINES,
      ],
      confirmLabel: "Fix Issues",
      run: () => {
        const n = installer.fixIssues({ consent: true });
        toast[n ? "success" : "message"](
          n ? `${n} jobs queued to fix issues` : "No issues detected",
        );
      },
    });
  };

  const onResetState = () => {
    confirm.ask({
      title: "Reset the installer state?",
      lines: [
        "The queue, the log and what this page remembers about installed versions are cleared, and this PC is read again.",
        "Nothing is uninstalled, and nothing under your FRIDAY folder is touched.",
      ],
      confirmLabel: "Reset State",
      destructive: true,
      run: () => {
        installer.resetEnvironment();
        toast(
          desktop
            ? "Environment reset — re-probing this machine"
            : "Environment reset to detected baseline",
        );
      },
    });
  };

  const tableProps = {
    statuses,
    jobs: state.jobs,
    probe: state.probe,
    installed: state.installed,
    now,
    onRun: run,
    onDetails: (pkg: string) => setSelectedPkg(pkg),
    onAsk: askAbout,
    onCopy: copyValue,
    onReview: reviewJob,
    confirm: (question: Confirm) => confirm.ask(question),
  };

  /** Loading, error with Retry, preview and empty states shared by the three lists; null when the list can show. */
  const listState = (emptyTitle: string) => {
    if (desktop && !state.lastScanAt && state.scanError)
      return (
        <ErrorState
          title="This PC could not be read"
          error={state.scanError}
          onRetry={() => void installer.refreshFromSystem(true)}
        />
      );
    if (desktop && !state.lastScanAt)
      return <LoadingState label="Reading what is installed on this PC…" rows={4} />;
    if (rows.length === 0) {
      // The status filter belongs to the Catalog only: Installed and Updates ignore it, so it never counts there.
      const statusFiltered = section !== "catalog" ? false : tab !== "all";
      const filtered = Boolean(query) || category !== "all" || statusFiltered;
      return filtered ? (
        <EmptyState
          title={emptyTitle}
          hint="Nothing matches the search or filter."
          action={
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setQuery("");
                setCategory("all");
                setTab("all");
              }}
            >
              Clear filters
            </Button>
          }
        />
      ) : (
        <EmptyState title={emptyTitle} />
      );
    }
    return null;
  };

  const listFilters = (
    <div className="flex flex-wrap items-center gap-2">
      <div className="relative min-w-[220px] flex-1">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search packages, paths, sources or methods…"
          aria-label="Search packages, paths, sources or methods…"
          className="h-8 pl-8 font-mono text-xs"
        />
      </div>
      <select
        aria-label="Category"
        value={category}
        onChange={(event) => setCategory(event.target.value)}
        className="h-8 rounded-ctl border border-border bg-surface px-2 text-meta text-foreground outline-none focus:border-primary/50"
      >
        {[ALL_CATEGORIES, ...allCategories.map((c) => ({ key: c, label: c }))].map((c) => (
          <option key={c.key} value={c.key}>
            {c.label}
          </option>
        ))}
      </select>
    </div>
  );

  const previewNote = !desktop ? (
    <p className="text-note text-muted-foreground">
      Browser preview: the jobs below run on a simulated engine. The desktop app reads this PC and
      installs for real.
    </p>
  ) : null;

  return (
    <AppShell
      title="Install Manager"
      subtitle="Runtimes, GPU stacks, libraries and developer tools from official sources"
      live={{ at: state.lastScanAt, everyMs: 300_000, verb: "scanned" }}
      actions={
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              installer.scanAll();
              toast("Detection scan started");
            }}
            disabled={state.scanning}
          >
            <PackageSearch className={state.scanning ? "size-4 animate-pulse" : "size-4"} />
            {state.scanning ? `Scanning ${Math.round(state.scanProgress)}%` : "Scan All"}
          </Button>
          <Button
            size="sm"
            onClick={onUpdateAll}
            disabled={counts.updatable === 0}
            title={
              counts.updatable === 0
                ? "Nothing to update"
                : "Update every listed package that has an update, from its official source"
            }
          >
            <Download className="size-4" />
            Update all
            {counts.updatable > 0 ? (
              <span className="rounded-ctl bg-primary-foreground/20 px-1.5 text-meta-sm">
                {counts.updatable}
              </span>
            ) : null}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              installer.verifyAll();
              toast("Verifying installed packages…");
            }}
            disabled={state.verifying}
            title="Read every installed package again: version, path and the files it needs"
          >
            <ShieldCheck className="size-4" /> {state.verifying ? "Verifying…" : "Verify All"}
          </Button>
          <Toolbar
            actions={[
              {
                id: "copy",
                label: "Copy",
                icon: Copy,
                onSelect: () => copySession(),
              },
              {
                id: "doctor",
                label: "Doctor →",
                icon: Stethoscope,
                onSelect: () => void navigate({ to: "/doctor" }),
              },
            ]}
          />
        </div>
      }
    >
      <div className="space-y-4">
        {!state.online && (
          <div
            role="status"
            className="rounded-surface border border-destructive/40 bg-destructive/10 px-4 py-2 text-xs text-destructive"
          >
            Network offline — downloads are halted. Jobs resume automatically when the connection
            returns.
          </div>
        )}

        {state.scanError && !state.scanning && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-surface border border-destructive/40 bg-destructive/10 px-4 py-2 text-xs text-destructive"
          >
            <span>The scan failed — {state.scanError}. Versions below may be out of date.</span>
            <Button size="sm" variant="outline" onClick={() => installer.refreshFromSystem(true)}>
              <RefreshCw className="size-3" /> Retry
            </Button>
          </div>
        )}
        {state.latestFailed && !state.scanError && !state.scanning && (
          <div
            role="status"
            className="flex flex-wrap items-center justify-between gap-2 rounded-surface border border-warning/40 bg-warning/10 px-4 py-2 text-xs text-warning"
          >
            <span>
              The newest versions could not be read just now, so "Latest" may be old. The next scan
              tries again.
            </span>
            <Button size="sm" variant="outline" onClick={() => installer.refreshFromSystem(true)}>
              <RefreshCw className="size-3" /> Try now
            </Button>
          </div>
        )}
        {waitingJobs.length > 0 && (
          <div
            role="status"
            className="flex flex-wrap items-center justify-between gap-2 rounded-surface border border-warning/40 bg-warning/10 px-4 py-2 text-xs text-warning"
          >
            <span>
              {jobsWaitText(waitingJobs.length)} for your OK before FRIDAY changes this PC:{" "}
              {waitingJobs.map((j) => `${j.pkg} (${j.action})`).join(", ")}.
            </span>
            <Button
              size="sm"
              variant="outline"
              title="FRIDAY waits for your OK before it changes this PC"
              onClick={() => reviewJob(waitingJobs[0]!)}
            >
              <ShieldCheck className="size-3" /> Review
            </Button>
          </div>
        )}

        <HudPanel
          title="Environment Summary"
          hint={
            state.lastScanAt
              ? `last scan ${new Date(state.lastScanAt).toLocaleTimeString()} · ${desktop ? "this PC" : "preview engine"}`
              : desktop
                ? "no scan yet"
                : "preview engine"
          }
        >
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-7">
              <StatTile label="Catalog" value={counts.all} state="tools listed" />
              <StatTile label="Installed" value={counts.installed} state="detected" tone="accent" />
              <StatTile
                label="Updates"
                value={counts.updates}
                state={counts.stuck ? `${counts.stuck} still old after updating` : "pending"}
                tone="warning"
              />
              <StatTile
                label="Not installed"
                value={counts.missing}
                state={counts.unknown ? `${counts.unknown} not scanned` : "available"}
                tone="muted"
              />
              <StatTile
                label="Required missing"
                value={counts.required}
                state="blocking"
                tone="magenta"
              />
              <StatTile
                label="Active jobs"
                value={activeJobs.length}
                state={
                  waitingJobs.length
                    ? `${jobsWaitText(waitingJobs.length)} for your OK`
                    : "in the queue"
                }
                tone="primary"
              />
              <StatTile
                label="Services running"
                value={servicesRunning}
                state={desktop ? `of ${services.length}` : "desktop app only"}
                tone="accent"
              />
            </div>
            {state.scanning && (
              <MetricBar
                label="Detection scan"
                value={Math.round(state.scanProgress)}
                detail="probing PATH, registry, pip and npm manifests"
                tone="accent"
              />
            )}
          </div>
        </HudPanel>

        <InstallTabs
          value={section}
          onChange={setSection}
          badges={{
            overview: counts.required
              ? {
                  warning: `${counts.required} required ${counts.required === 1 ? "package" : "packages"} missing`,
                }
              : {},
            installed: { count: counts.installed },
            updates: {
              count: counts.updates,
              ...(counts.stuck
                ? { warning: `${counts.stuck} update(s) ran and still read the old version` }
                : {}),
            },
            catalog: { count: counts.all },
            queue: {
              count: activeJobs.length,
              ...(waitingJobs.length
                ? { warning: `${jobsWaitText(waitingJobs.length)} for your OK` }
                : {}),
            },
            services: { count: servicesRunning },
          }}
        />

        <div
          role="tabpanel"
          id="install-panel"
          aria-labelledby={`install-tab-${section}`}
          className="space-y-4"
        >
          {section === "overview" && (
            <>
              <HudPanel
                title="Bundles for this PC"
                hint="one click, one confirmation, official sources"
              >
                <div className="grid gap-3 md:grid-cols-3">
                  <BundleCard
                    title="Required for FRIDAY"
                    detail={
                      requiredMissing.length
                        ? `${requiredMissing.length} missing · about ${sizeOf(requiredMissing.map((e) => e.pkg))}`
                        : "All present"
                    }
                    lines={
                      requiredMissing.length
                        ? requiredMissing.map((e) => e.pkg)
                        : ["Everything FRIDAY needs to run is installed."]
                    }
                    tone={requiredMissing.length ? "magenta" : "accent"}
                  >
                    <Button
                      size="sm"
                      variant={requiredMissing.length ? "default" : "outline"}
                      disabled={requiredMissing.length === 0}
                      onClick={onInstallRequired}
                    >
                      <Download className="size-4" /> Install Required
                    </Button>
                  </BundleCard>
                  <BundleCard
                    title="Agent toolkit"
                    detail="Only what is missing, in order"
                    lines={[
                      "Search, Git, build tools, Go, Rust, Java, WSL 2, Docker, Windows Sandbox; CUDA on an NVIDIA PC.",
                      "Some show a Windows administrator prompt.",
                    ]}
                    tone="primary"
                  >
                    <Button size="sm" variant="outline" onClick={onInstallToolkit}>
                      <Download className="size-4" /> Install agent toolkit
                    </Button>
                  </BundleCard>
                  <BundleCard
                    title="GPU stack for this PC"
                    detail={
                      !catalogState.catalog
                        ? catalogState.offline
                          ? "Desktop app only"
                          : catalogState.error
                            ? "Could not read this PC's graphics"
                            : "Reading this PC's graphics…"
                        : gpuRows.length
                          ? `${gpuRows.length} ready to add · about ${sizeOf(gpuRows.map((row) => row.id))}`
                          : "Nothing to add"
                    }
                    lines={
                      gpuRows.length
                        ? gpuRows.map((row) => row.name)
                        : [
                            "What this PC's graphics card and driver are ready for, as the fit check reads them.",
                          ]
                    }
                    tone="accent"
                  >
                    {catalogState.error && !catalogState.catalog ? (
                      <Button size="sm" variant="outline" onClick={() => catalogState.load()}>
                        <RefreshCw className="size-4" /> Retry
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={gpuRows.length === 0}
                        onClick={onInstallGpu}
                      >
                        <Cpu className="size-4" /> Install GPU stack
                      </Button>
                    )}
                  </BundleCard>
                </div>
              </HudPanel>
              <InstallerFitPanel scope="installManager" />
            </>
          )}

          {section === "installed" && (
            <>
              <ModelsLinkCard />
              <HudPanel
                title="Installed software"
                hint={`${rows.length} shown · ${desktop ? "read from this PC" : "preview engine"}`}
              >
                <div className="space-y-3">
                  {listFilters}
                  {previewNote}
                  {listState("Nothing from this list is installed yet.") ?? (
                    <PackageTable variant="installed" rows={rows} {...tableProps} />
                  )}
                </div>
              </HudPanel>
            </>
          )}

          {section === "updates" && (
            <>
              <ModelsLinkCard />
              <HudPanel
                title="Updates available"
                hint={`${counts.updatable} can update here${counts.stuck ? ` · ${counts.stuck} still old after updating` : ""}`}
              >
                <div className="space-y-3">
                  {listFilters}
                  {previewNote}
                  {listState("Everything listed is up to date.") ?? (
                    <PackageTable variant="updates" rows={rows} {...tableProps} />
                  )}
                </div>
              </HudPanel>
              <HudPanel title="Update Manager" hint="live counts across FRIDAY">
                <DataTable
                  columns={["Scope", "Current", "Latest", "Status"]}
                  rows={scopes.map((u) => [
                    <span key="s" className="text-foreground" title={u.detail}>
                      {u.scope}
                    </span>,
                    <span key="c" className="font-mono text-xs text-muted-foreground">
                      {u.current}
                    </span>,
                    <span key="l" className="font-mono text-xs text-foreground">
                      {u.latest}
                    </span>,
                    <StatusPill key="st" label={u.state} tone={toneForStatus(u.state)} />,
                  ])}
                />
              </HudPanel>
            </>
          )}

          {section === "catalog" && (
            <>
              <ModelsLinkCard />
              <HudPanel
                title="Software Catalog"
                hint={`${rows.length} shown · ${desktop ? "read from this PC" : "preview engine"}`}
                actions={
                  <FilterTabs
                    value={tab}
                    onChange={(key) => setTab(key as CatalogStatusFilter)}
                    tabs={STATUS_FILTERS.map((f) => ({
                      key: f.key,
                      label: `${f.label} (${
                        f.key === "all"
                          ? counts.all
                          : f.key === "installed"
                            ? counts.installed
                            : f.key === "updates"
                              ? counts.updates
                              : f.key === "missing"
                                ? counts.missing
                                : counts.required
                      })`,
                    }))}
                  />
                }
              >
                <div className="space-y-3">
                  {listFilters}
                  {previewNote}
                  {listState("No catalog entries match this filter.") ?? (
                    <PackageTable variant="catalog" rows={rows} {...tableProps} />
                  )}
                </div>
              </HudPanel>
            </>
          )}

          {isListSection(section) && selectedEntry ? (
            <PackageDetails
              entry={selectedEntry}
              onClose={() => setSelectedPkg(null)}
              onRun={run}
              onAsk={askAbout}
              onCopy={copyValue}
              onReview={reviewJob}
              confirm={(question) => confirm.ask(question)}
            />
          ) : null}

          {section === "queue" && (
            <div className="grid gap-4 lg:grid-cols-2">
              <HudPanel
                title="Install Queue"
                hint={`${activeJobs.length} active · ${queueRate(state.concurrency, installer.parallelSupported())}`}
                actions={
                  <div className="flex items-center gap-1">
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 px-2 text-note"
                      onClick={() => installer.setPaused(!state.paused)}
                    >
                      {state.paused ? <Play className="size-3" /> : <Pause className="size-3" />}
                      {state.paused ? "Resume" : "Pause"}
                    </Button>
                    <ConcurrencyStepper
                      value={state.concurrency}
                      supported={installer.parallelSupported()}
                    />
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 px-2 text-note"
                      onClick={() => installer.clearFinished()}
                    >
                      Clear
                    </Button>
                  </div>
                }
              >
                {activeJobs.length === 0 &&
                waitingJobs.length === 0 &&
                finishedJobs.length === 0 ? (
                  <EmptyState title="Queue idle. Install, update or repair a package to start a job." />
                ) : (
                  <ul className="space-y-3">
                    {activeJobs.map((job) => (
                      <JobRow key={job.id} job={job} />
                    ))}
                    {waitingJobs.map((job) => (
                      <li
                        key={job.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-ctl border border-warning/40 bg-warning/5 px-2 py-1.5"
                      >
                        <span className="min-w-0 text-xs text-foreground">
                          {job.pkg}{" "}
                          <span className="label-xs text-muted-foreground">{job.action}</span>
                          <span className="block text-muted-foreground">
                            {job.reason ?? "FRIDAY waits for your OK before it changes this PC"}
                          </span>
                        </span>
                        <div className="flex shrink-0 items-center gap-1">
                          <StatusPill label={job.phase} tone={phaseTone(job.phase)} />
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-6 px-2 text-note"
                            title="Read what changes on this PC, then give your OK"
                            onClick={() => reviewJob(job)}
                          >
                            <ShieldCheck className="size-3" /> Approve
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-6 px-2 text-note text-muted-foreground"
                            title="Say no: nothing runs and nothing changes"
                            onClick={() => {
                              if (installer.decline(job.id))
                                toast(`${job.pkg} · ${job.action} not approved`);
                            }}
                          >
                            Decline
                          </Button>
                        </div>
                      </li>
                    ))}
                    {finishedJobs.map((job) => (
                      <li
                        key={job.id}
                        className="flex items-center justify-between gap-2 rounded-ctl border border-border/50 px-2 py-1.5"
                      >
                        <span className="min-w-0 truncate text-xs text-foreground">
                          {job.pkg}{" "}
                          <span className="text-muted-foreground">
                            ·{" "}
                            {job.phase === "Manual"
                              ? `by hand: ${job.reason ?? job.detail}`
                              : (job.error ?? job.reason ?? job.detail)}
                          </span>
                        </span>
                        <div className="flex shrink-0 items-center gap-1">
                          <StatusPill
                            label={job.phase === "Manual" ? "Manual step" : job.phase}
                            tone={phaseTone(job.phase)}
                          />
                          {job.phase !== "Done" && (
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-6 px-2 text-note"
                              onClick={() => installer.retry(job.id)}
                            >
                              <RefreshCw className="size-3" /> Retry
                            </Button>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </HudPanel>
              <HudPanel
                title={showHistory ? "Install History" : "Installer Log"}
                hint={showHistory ? `${state.history.length} events` : `${state.log.length} lines`}
                actions={
                  <div className="flex items-center gap-1">
                    {!showHistory ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-6 px-2 text-note"
                        title="Keep the newest log line in view"
                        onClick={() => setFollow((value) => !value)}
                      >
                        {follow ? <Pause className="size-3" /> : <Play className="size-3" />}
                        {follow ? "Pause follow" : "Follow"}
                      </Button>
                    ) : null}
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 px-2 text-note"
                      onClick={() => setShowHistory((v) => !v)}
                    >
                      <History className="size-3" /> {showHistory ? "Show log" : "Show history"}
                    </Button>
                  </div>
                }
              >
                {showHistory ? (
                  state.history.length === 0 ? (
                    <EmptyState title="No install history yet." />
                  ) : (
                    <ul className="max-h-80 space-y-1 overflow-y-auto text-data">
                      {state.history.map((h) => (
                        <li key={h.id} className="flex gap-2">
                          <span className="text-muted-foreground">
                            {new Date(h.at).toLocaleTimeString()}
                          </span>
                          <span className="uppercase text-primary/80">
                            {h.action.padEnd(9, " ")}
                          </span>
                          <span className="text-foreground/90">{h.pkg}</span>
                          <span className="text-muted-foreground">
                            {h.from ?? "—"} → {h.to ?? "—"}
                          </span>
                          <span
                            className={
                              h.result === "success"
                                ? "text-success"
                                : h.result === "failed"
                                  ? "text-destructive"
                                  : "text-warning"
                            }
                          >
                            {h.result}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )
                ) : state.log.length === 0 ? (
                  <EmptyState title="The installer log is empty." />
                ) : (
                  <ul ref={logRef} className="max-h-80 space-y-1 overflow-y-auto text-data">
                    {state.log.map((l) => (
                      <li key={l.id} className="flex gap-2">
                        <span className="text-muted-foreground">{l.at}</span>
                        <span className={`uppercase ${logTone[l.level]}`}>
                          {l.level.padEnd(5, " ")}
                        </span>
                        <span className="text-foreground/90">{l.line}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </HudPanel>
            </div>
          )}

          {section === "services" && <ServicesPanel />}

          {section === "own" && <OwnToolsPanel title="Your own tools" />}

          {section === "maintenance" && (
            <>
              <div className="grid gap-4 lg:grid-cols-2">
                <HudPanel
                  title="Coverage by Category"
                  hint={`${counts.installed}/${counts.all} installed`}
                >
                  {perCategory.length === 0 ? (
                    <EmptyState title="No packages listed yet." />
                  ) : (
                    <ul className="space-y-2">
                      {perCategory.map((c) => (
                        <li key={c.name}>
                          <MetricBar
                            label={`${c.name} · ${c.installed}/${c.total}`}
                            value={c.pct}
                            tone={c.pct > 70 ? "accent" : c.pct > 35 ? "primary" : "warning"}
                          />
                        </li>
                      ))}
                    </ul>
                  )}
                </HudPanel>
                <HudPanel
                  title="Installer Capabilities"
                  hint={desktop ? "as they work on this PC" : "preview engine"}
                >
                  <div className="grid gap-1.5 sm:grid-cols-2">
                    {installerFunctionsFor(state.bridge).map((f) => (
                      <div
                        key={f.label}
                        className="flex items-center justify-between gap-2 rounded-ctl border border-border/50 px-2 py-1.5"
                      >
                        <span className="flex items-center gap-1.5 text-xs text-foreground">
                          <CheckCircle2
                            className={`size-3.5 ${f.state === "Manual" ? "text-warning" : "text-success"}`}
                          />
                          {f.label}
                        </span>
                        <span className="label-xs text-muted-foreground">{f.state}</span>
                      </div>
                    ))}
                  </div>
                </HudPanel>
              </div>
              <HudPanel
                title="Maintenance"
                hint={`cache ${formatMb(state.cacheMb)}`}
                bodyClassName="flex flex-wrap gap-2 p-4"
              >
                <Button
                  size="sm"
                  variant="outline"
                  title="Retry the jobs that failed, then queue the required packages that are missing"
                  onClick={onFixIssues}
                >
                  <Wrench className="size-4" /> Fix Issues
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    const report = installer.clearCacheReport();
                    toast[report.freedMb ? "success" : "message"](report.message);
                  }}
                >
                  <Brush className="size-4" /> Clean Cache
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    const last = state.history.find(
                      (h) => h.result === "success" && h.action !== "rollback",
                    );
                    if (!last) {
                      toast.message("Nothing to roll back yet");
                      return;
                    }
                    // Only where an earlier version was recorded; otherwise say why, and queue nothing.
                    const back = installer.rollbackOf(last.pkg);
                    if (!back.available) {
                      toast.message(`${last.pkg}: ${back.reason}`);
                      return;
                    }
                    installer.enqueue(last.pkg, "rollback");
                    toast(`Rolling back ${last.pkg}`);
                  }}
                >
                  <RotateCcw className="size-4" /> Rollback Last
                </Button>
                <Button size="sm" variant="outline" onClick={() => navigate({ to: "/doctor" })}>
                  <Stethoscope className="size-4" /> Open Doctor
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-destructive"
                  onClick={onResetState}
                >
                  <Trash2 className="size-4" /> Reset State
                </Button>
                <p className="w-full text-note text-muted-foreground">
                  Downloads come from each tool's official source, are checksum- and
                  signature-verified, installed silently and logged on this page (persisted with
                  installer state). Desktop FRIDAY also writes telemetry under{" "}
                  <span className="font-mono">&lt;FRIDAY_ROOT&gt;/logs</span>. Progress, retries and
                  rollbacks survive a reload. User data under the FRIDAY root is never destroyed by
                  install, update or rollback.
                </p>
              </HudPanel>
              <LocalBuildsPanel />
            </>
          )}

          {section === "ask" && (
            <HudPanel
              title="Ask FRIDAY"
              hint={brainState.activeRunId ? "thinking" : "same brain as Chat / Auto Mode"}
            >
              <p className="mb-2 text-xs text-muted-foreground">
                FRIDAY can see this live catalog (status, official source, probed path, queue, log).
                Say scan install manager, install python, install required, or installer status —
                those commands call the same engine.
              </p>
              <div className="mb-3 max-h-48 space-y-2 overflow-auto text-sm">
                {recent.length ? (
                  recent.map((line) => (
                    <p key={line.id} className="whitespace-pre-wrap">
                      <span className="mr-2 text-note-sm uppercase tracking-widest text-muted-foreground">
                        {line.role === "user" ? "You" : "FRIDAY"}
                      </span>
                      {line.text}
                    </p>
                  ))
                ) : (
                  <p className="text-xs text-muted-foreground">
                    No chat yet this session. Type below, or ask her what the catalog is missing.
                  </p>
                )}
              </div>
              <div className="flex gap-2">
                <Input
                  value={ask}
                  onChange={(e) => setAsk(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      askFriday();
                    }
                  }}
                  placeholder="Scan install manager · install python · installer status"
                  className="h-8 text-sm"
                  disabled={Boolean(brainState.activeRunId)}
                />
                <Button
                  size="sm"
                  disabled={!ask.trim() || Boolean(brainState.activeRunId)}
                  onClick={askFriday}
                >
                  Ask
                </Button>
              </div>
            </HudPanel>
          )}
        </div>
      </div>
      <ConfirmDialog pending={pending} onClose={() => setPending(null)} />
    </AppShell>
  );
}

/** One bundle: what it holds, its size, and the one button that queues it (after a confirmation). */
function BundleCard({
  title,
  detail,
  lines,
  tone,
  children,
}: {
  title: string;
  detail: string;
  lines: string[];
  tone: "primary" | "accent" | "magenta";
  children: ReactNode;
}) {
  return (
    <article
      aria-label={title}
      className="flex min-w-0 flex-col gap-2 rounded-surface border border-border/60 bg-muted/20 p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-medium text-foreground">{title}</h3>
        <StatusPill label={detail} tone={tone} />
      </div>
      <ul className="min-w-0 flex-1 space-y-0.5 text-meta text-muted-foreground">
        {lines.slice(0, 6).map((line) => (
          <li key={line} className="truncate" title={line}>
            {line}
          </li>
        ))}
        {lines.length > 6 ? <li>and {lines.length - 6} more</li> : null}
      </ul>
      <div>{children}</div>
    </article>
  );
}

/**
 * How many installers run side by side. The desktop runs one at a time on purpose (Windows installers and winget
 * cannot share), so the stepper is shown but locked there; the preview engine allows 1 to 6.
 */
function ConcurrencyStepper({ value, supported }: { value: number; supported: boolean }) {
  const lockedWhy = "The desktop runs one installer at a time (Windows installers cannot share)";
  return (
    <span className="flex items-center gap-0.5" role="group" aria-label="Parallel jobs">
      <Button
        size="sm"
        variant="ghost"
        className="h-6 px-1.5 text-note"
        aria-label="Fewer parallel jobs"
        title={supported ? "Fewer parallel jobs" : lockedWhy}
        disabled={!supported || value <= 1}
        onClick={() => installer.setConcurrency(Math.max(1, value - 1))}
      >
        <Minus className="size-3" />
      </Button>
      <span
        className="min-w-[1.5rem] text-center font-mono text-note text-foreground"
        title={supported ? undefined : lockedWhy}
      >
        {supported ? value : 1}
      </span>
      <Button
        size="sm"
        variant="ghost"
        className="h-6 px-1.5 text-note"
        aria-label="More parallel jobs"
        title={supported ? "More parallel jobs" : lockedWhy}
        disabled={!supported || value >= 6}
        onClick={() => installer.setConcurrency(Math.min(6, value + 1))}
      >
        <Plus className="size-3" />
      </Button>
    </span>
  );
}

/** Start / Stop / Restart for one service, with what is happening and what is allowed. */
function ServiceButtons({ row, busy }: { row: ServiceRow; busy?: string | undefined }) {
  const act = (op: "start" | "stop" | "restart") => {
    void installer.serviceAction(row.id, op).then((result) => {
      if (result.ok) toast.success(`${row.id} — ${result.message}`);
      else toast.error(`${row.id} — ${result.message}`);
    });
  };
  return (
    <div className="flex items-center gap-1">
      <Button
        size="sm"
        variant="outline"
        className="h-6 px-2 text-note"
        disabled={Boolean(busy) || !row.canStart}
        title={row.installed ? "Start it" : "Install it first"}
        onClick={() => act("start")}
      >
        <Power className="size-3" /> {busy === "start" ? "Starting…" : "Start"}
      </Button>
      <Button
        size="sm"
        variant="outline"
        className="h-6 px-2 text-note"
        disabled={Boolean(busy) || !row.canStop}
        onClick={() => act("stop")}
      >
        <Square className="size-3" /> {busy === "stop" ? "Stopping…" : "Stop"}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        className="h-6 px-2 text-note"
        disabled={Boolean(busy) || !row.canStop}
        title="Stop it and start it again"
        onClick={() => act("restart")}
      >
        <RotateCcw className="size-3" /> {busy === "restart" ? "Restarting…" : "Restart"}
      </Button>
    </div>
  );
}

const IDLE_CHOICES = [
  { minutes: 0, label: "Never stop them" },
  { minutes: 10, label: "After 10 idle minutes" },
  { minutes: 20, label: "After 20 idle minutes" },
  { minutes: 60, label: "After 1 idle hour" },
  { minutes: 180, label: "After 3 idle hours" },
];

function ServicesPanel() {
  const state = useInstaller();
  const desktop = state.bridge === "desktop";
  // Model runners (Ollama, LM Studio, the Hugging Face runner) are the Models page's: they start and stop in
  // Models › Local, so this list leaves them out. Every other service keeps its row and its buttons.
  const services = listedServices(
    state.services,
    installer.modelEntries().map((entry) => entry.pkg),
  );
  return (
    <HudPanel
      title="Background services"
      hint={`${services.filter((x) => x.running).length} running · checked every 15 s`}
      actions={
        <Button
          size="sm"
          variant="ghost"
          className="h-6 px-2 text-note"
          onClick={() => installer.refreshServices()}
        >
          <RefreshCw className="size-3" /> Refresh
        </Button>
      }
    >
      {!desktop ? (
        <EmptyState title="Services need the desktop app." />
      ) : services.length === 0 && state.servicesError ? (
        <ErrorState
          title="The services could not be read"
          error={state.servicesError}
          onRetry={() => void installer.refreshServices()}
        />
      ) : services.length === 0 && state.servicesAt === null ? (
        <LoadingState label="Reading the services on this PC…" rows={3} />
      ) : services.length === 0 ? (
        <EmptyState title="No background services were found on this PC." />
      ) : (
        <div className="space-y-3">
          <p className="text-note text-muted-foreground">
            FRIDAY starts a service when work needs it and stops the ones she started when they sit
            unused, and when she quits. A service that was already running is never stopped unless
            you press Stop. Windows services (databases) ask for administrator approval.
          </p>
          <DataTable
            columns={["Service", "What it is", "State", "Who started it", "Control"]}
            rows={services.map((row) => [
              <span key="n" className="text-foreground">
                {row.id}
              </span>,
              <span key="k" className="text-xs text-muted-foreground">
                {row.note}
                {row.needsAdmin ? " · Windows service" : ""}
              </span>,
              <StatusPill
                key="s"
                label={
                  state.serviceBusy[row.id]
                    ? "working…"
                    : row.running
                      ? "running"
                      : row.installed
                        ? "stopped"
                        : "not installed"
                }
                tone={
                  row.running ? "accent" : row.installed ? "muted" : statusTone("not installed")
                }
              />,
              <span key="o" className="text-xs text-muted-foreground">
                {row.running
                  ? row.ownedByFriday
                    ? `FRIDAY · idle ${row.idleMinutes ?? 0} min`
                    : "already running; left alone"
                  : "—"}
              </span>,
              <ServiceButtons key="c" row={row} busy={state.serviceBusy[row.id]} />,
            ])}
          />
          <label className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-muted-foreground">Stop the ones FRIDAY started:</span>
            <select
              aria-label="When to stop services FRIDAY started"
              value={state.serviceIdleMinutes}
              onChange={(event) => void installer.setServiceIdle(Number(event.target.value))}
              className="h-8 rounded-ctl border border-border bg-surface px-2 text-meta text-foreground outline-none focus:border-primary/50"
            >
              {IDLE_CHOICES.map((choice) => (
                <option key={choice.minutes} value={choice.minutes}>
                  {choice.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
    </HudPanel>
  );
}

/** How FRIDAY gets this package, in the words the owner would use. */
function installRoute(entry: CatalogEntry): string {
  switch (entry.method) {
    case "winget":
      return "winget; if winget is missing or refuses, the vendor's own installer from its official release feed, checked against the vendor's SHA-256";
    case "pip":
      return "pip, into FRIDAY's own Python";
    case "npm":
      return "npm, globally";
    case "vendor":
      return "the vendor's installer or archive, downloaded from several official sources and checked against a pinned SHA-256";
    case "bundled":
      return "unpacked from what FRIDAY ships with, then kept current from the official release";
    case "api-key":
      return "a key you add in Models › Providers";
    default:
      return entry.method;
  }
}

function PackageDetails({
  entry,
  onClose,
  onRun,
  onAsk,
  onCopy,
  onReview,
  confirm,
}: {
  entry: CatalogEntry;
  onClose: () => void;
  onRun: (pkg: string, action: JobAction) => void;
  onAsk: (pkg: string) => void;
  onCopy: (label: string, value: string) => void;
  onReview: (job: Job) => void;
  confirm: (question: Confirm) => void;
}) {
  const state = useInstaller();
  const status = installer.statusOf(entry);
  const installed = state.installed[entry.pkg] ?? null;
  const probe = state.probe[entry.pkg];
  const service = installer.serviceOf(entry.pkg);
  const busyJob = state.jobs.find((j) => j.pkg === entry.pkg && isJobActive(j.phase));
  const lastJob = [...state.jobs]
    .reverse()
    .find((j) => j.pkg === entry.pkg && !isJobActive(j.phase));
  // The same rules as the row: a package the scan has not looked at offers a scan, not a repair or an uninstall.
  const { actions, note } = installer.actionsOf(entry);
  const rollback = installer.rollbackOf(entry.pkg);
  const has = (kind: (typeof actions)[number]) => actions.includes(kind);
  const also = installer.alsoKnownAs(entry.pkg);
  const folder = openFolderState(probe?.path ?? "");
  const facts: [string, string][] = [
    ["Installed", installed ?? (status === "Unknown" ? "not scanned yet" : "not installed")],
    [
      "Newest",
      installer.latestKnown(entry)
        ? `${installer.latestOf(entry)} (read from the official source)`
        : "no official source names a newer version",
    ],
    ["Where", probe?.path || "—"],
    ["Installed by", probe?.manager ?? entry.method],
    ["How FRIDAY installs it", installRoute(entry)],
    ["Size", entry.size],
    ["Needs", entry.needs?.length ? entry.needs.join(", ") : "nothing else"],
    ...(also.length ? [["Also listed as", also.join(", ")] as [string, string]] : []),
  ];
  return (
    <HudPanel
      title="Package details"
      hint={`${entry.pkg} · ${entry.category}`}
      actions={
        <Button size="sm" variant="ghost" className="h-6 px-2 text-note" onClick={onClose}>
          <X className="size-3" /> Close
        </Button>
      }
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <StatusPill
            label={busyJob ? busyJob.phase : status}
            tone={busyJob ? phaseTone(busyJob.phase) : statusTone(status)}
          />
          <Badge variant="outline" className="label-xs">
            {entry.requirement}
          </Badge>
          <a
            href={entry.url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 font-mono text-xs text-primary hover:underline"
          >
            {entry.source}
            <ExternalLink className="size-3" />
          </a>
        </div>
        <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[10rem_1fr]">
          {facts.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="break-words font-mono text-xs text-foreground">{value}</dd>
            </div>
          ))}
        </dl>
        {entry.notes ? <p className="text-note text-muted-foreground">{entry.notes}</p> : null}
        {note ? <p className="text-note text-warning">{note}</p> : null}
        {probe?.manual ? <p className="text-note text-warning">By hand: {probe.manual}</p> : null}
        {lastJob && lastJob.phase !== "Done" ? (
          <p className="text-note text-muted-foreground">
            Last attempt: {lastJob.phase === "Manual" ? "Manual step" : lastJob.phase} —{" "}
            {lastJob.error ?? lastJob.reason ?? lastJob.detail}
          </p>
        ) : null}
        {service ? (
          <div className="flex flex-wrap items-center gap-3 rounded-ctl border border-border/60 px-3 py-2">
            <span className="text-sm">
              Service:{" "}
              <span className={service.running ? "text-success" : "text-muted-foreground"}>
                {service.running ? "running" : service.installed ? "stopped" : "not installed"}
              </span>
            </span>
            <ServiceButtons row={service} busy={state.serviceBusy[service.id]} />
          </div>
        ) : null}
        <div className="flex flex-wrap gap-1.5">
          {lastJob?.phase === "Needs OK" && !busyJob ? (
            <>
              <Button
                size="sm"
                title="Read what changes on this PC, then give your OK"
                onClick={() => onReview(lastJob)}
              >
                <ShieldCheck className="size-4" /> Approve
              </Button>
              <Button
                size="sm"
                variant="ghost"
                title="Say no: nothing runs and nothing changes"
                onClick={() => {
                  if (installer.decline(lastJob.id))
                    toast(`${lastJob.pkg} · ${lastJob.action} not approved`);
                }}
              >
                Decline
              </Button>
            </>
          ) : null}
          {has("scan") ? (
            <Button size="sm" disabled={state.scanning} onClick={() => installer.scanAll()}>
              <PackageSearch className="size-4" /> Scan
            </Button>
          ) : null}
          {has("install") ? (
            <Button
              size="sm"
              disabled={Boolean(busyJob)}
              onClick={() => onRun(entry.pkg, "install")}
            >
              <Download className="size-4" /> Install
            </Button>
          ) : null}
          {has("update") ? (
            <Button
              size="sm"
              disabled={Boolean(busyJob)}
              onClick={() => onRun(entry.pkg, "update")}
            >
              <Download className="size-4" /> Update to {installer.latestOf(entry)}
            </Button>
          ) : null}
          {has("repair") ? (
            <>
              <Button
                size="sm"
                variant="outline"
                disabled={Boolean(busyJob)}
                onClick={() => onRun(entry.pkg, "verify")}
              >
                <ShieldCheck className="size-4" /> Verify
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={Boolean(busyJob)}
                title="Repair installation"
                onClick={() => onRun(entry.pkg, "repair")}
              >
                <Wrench className="size-4" /> Repair
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={Boolean(busyJob) || !rollback.available}
                title={rollback.reason}
                onClick={() => onRun(entry.pkg, "rollback")}
              >
                <RotateCcw className="size-4" /> Roll back
              </Button>
            </>
          ) : null}
          {has("uninstall") ? (
            <Button
              size="sm"
              variant="ghost"
              className="text-destructive"
              disabled={Boolean(busyJob)}
              onClick={() =>
                confirm({
                  title: `Uninstall ${entry.pkg}?`,
                  lines: [
                    `${entry.pkg} ${installed ?? ""} is removed from this PC the way it was installed.`,
                    "Your files and FRIDAY's data stay. You can install it again from the Catalog.",
                  ],
                  confirmLabel: "Uninstall",
                  destructive: true,
                  run: () => onRun(entry.pkg, "uninstall"),
                })
              }
            >
              <Trash2 className="size-4" /> Uninstall
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            disabled={!probe?.path}
            title="Copy install path"
            onClick={() => onCopy("Path", probe?.path ?? "")}
          >
            <Copy className="size-4" /> Copy path
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!folder.enabled}
            title={folder.title}
            onClick={() => openPackageFolder(entry.pkg)}
          >
            <FolderOpen className="size-4" /> Open folder
          </Button>
          <Button
            size="sm"
            variant="ghost"
            title="Ask FRIDAY about this package"
            onClick={() => onAsk(entry.pkg)}
          >
            Ask FRIDAY
          </Button>
        </div>
      </div>
    </HudPanel>
  );
}

function JobRow({ job }: { job: Job }) {
  return (
    <li className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 truncate text-sm text-foreground">
          {job.pkg}
          <span className="ml-2 label-xs text-muted-foreground">{job.action}</span>
        </span>
        <div className="flex shrink-0 items-center gap-1">
          <span className="text-meta-sm text-muted-foreground">
            {job.phase === "Downloading" ? formatEta(job.etaSeconds) : ""}
          </span>
          <StatusPill label={job.phase} tone={phaseTone(job.phase)} />
          <Button
            size="sm"
            variant="ghost"
            className="h-6 px-1.5 text-note text-muted-foreground"
            aria-label="Cancel this install"
            title="Cancel this install"
            onClick={() => installer.cancel(job.id)}
          >
            <X className="size-3" />
          </Button>
        </div>
      </div>
      <MetricBar
        label={job.detail}
        value={Math.round(job.progress)}
        tone={
          job.phase === "Verifying" ? "accent" : job.phase === "Failed" ? "destructive" : "primary"
        }
      />
    </li>
  );
}

const adoptWords: Record<InstallerAdoptItem["result"], string> = {
  adopted: "Copied into your FRIDAY folder",
  "in-place": "Already in your FRIDAY folder",
  skipped: "Left as it is",
};

/** Models a build made on this PC already holds: found, switched on or off, and copied in on request. */
/** The icon HudPanel would give the "Local builds" title, so this header matches every panel's. */
const LocalBuildsIcon = iconForTitle("Local builds");

function LocalBuildsPanel() {
  const catalog = useInstallerCatalog();
  const prefs = usePreferences();
  const on = prefs.toggles["installUseLocalBuilds"] !== false;
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useState<InstallerAdoptResult | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [switching, setSwitching] = useState(false);

  const adoptBridge = desktopApi()?.adoptLocalBuilds;
  const found = ((catalog.catalog?.rows ?? []) as InstallerCatalogRow[]).filter(
    (row) => row.localSource,
  );

  const adopt = async () => {
    if (!adoptBridge || busy) return;
    setBusy(true);
    setFailure(null);
    try {
      const out = await adoptBridge();
      setReply(out);
      if (out.ok) {
        const copied = (out.items ?? []).filter((item) => item.result === "adopted").length;
        toast[copied ? "success" : "message"](
          copied ? `${copied} item(s) copied from a local build` : "Nothing new to copy",
        );
      } else {
        setFailure(out.error || "Some items could not be copied.");
      }
    } catch (error) {
      setFailure(String((error as Error)?.message || error));
    } finally {
      setBusy(false);
      void catalog.load();
    }
  };

  // The setting reaches the main process first, so the list read afterwards already follows it (a build switched
  // off drops its "Found on this PC" rows at once, not at the next poll).
  const switchLocalBuilds = async () => {
    if (switching) return;
    setSwitching(true);
    try {
      preferences.setToggle("installUseLocalBuilds", !on);
      await preferences.flush();
    } finally {
      setSwitching(false);
      void catalog.load();
    }
  };

  let body;
  if (catalog.offline) {
    body = (
      <EmptyState
        title="Local builds are available in the desktop app."
        hint="This preview has no access to the files on this PC."
      />
    );
  } else if (catalog.error && !catalog.catalog) {
    body = (
      <ErrorState
        title="The list of local builds could not be read"
        error={catalog.error}
        onRetry={() => void catalog.load()}
      />
    );
  } else if (!catalog.loaded) {
    body = <LoadingState label="Looking for local builds…" rows={2} />;
  } else if (!found.length) {
    body = (
      <EmptyState
        icon={FolderSearch}
        title="No local build found on this PC."
        hint="A build made with the build script on this PC shows up here, and FRIDAY then uses it before it downloads anything."
      />
    );
  } else {
    body = (
      <ul className="space-y-1.5" aria-label="Models found in a local build">
        {found.map((row) => (
          <li
            key={row.id}
            className="flex flex-wrap items-center justify-between gap-2 rounded-ctl border border-border/60 px-3 py-2 text-sm"
          >
            <span className="min-w-0 truncate text-foreground">{row.name}</span>
            <span className="text-meta text-muted-foreground" title={row.localSource?.dir}>
              Found on this PC (from a local build)
            </span>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <section
      aria-label="Local builds"
      className="space-y-3 rounded-surface border border-border/60 bg-muted/20 p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        {/* The same section header as every panel on this page: HudPanel's title icon (else its signal dot) and title. */}
        <div className="flex min-w-0 items-center gap-2">
          {LocalBuildsIcon ? (
            <LocalBuildsIcon className="size-4 shrink-0 text-primary" aria-hidden="true" />
          ) : (
            <span className="size-1.5 shrink-0 rounded-full bg-primary shadow-[0_0_10px_2px_var(--color-primary)]" />
          )}
          <h2 className="label-xs friday-panel-title glow-text truncate text-primary">
            Local builds
          </h2>
        </div>
        <Button
          size="sm"
          variant="outline"
          disabled={!on || busy || catalog.offline || !adoptBridge}
          aria-busy={busy}
          aria-label="Use local builds: copy verified models from a build on this PC"
          onClick={() => adopt()}
        >
          <FolderSearch className="size-4" /> {busy ? "Copying…" : "Use local builds"}
        </Button>
      </div>
      <ToggleRow
        label="Look for local builds before downloading"
        hint="Only files that match their checksum are used, and nothing already in your FRIDAY folder is replaced."
        on={on}
        onToggle={() => void switchLocalBuilds()}
      />
      {body}
      {failure ? (
        <ErrorState
          title="Local builds could not be used"
          error={failure}
          onRetry={() => void adopt()}
        />
      ) : null}
      {reply?.off ? (
        <p role="status" className="text-meta text-muted-foreground">
          Local builds are switched off.
        </p>
      ) : reply?.items?.length ? (
        <ul role="status" aria-label="What was copied" className="space-y-1 text-meta">
          {reply.items.map((item) => (
            <li key={`${item.origin}|${item.id}`} className="text-muted-foreground">
              <span className="text-foreground">{item.id}</span>: {adoptWords[item.result]}
              {item.result === "skipped" && item.reason ? ` (${item.reason})` : ""}
            </li>
          ))}
        </ul>
      ) : null}
      {(reply?.swept?.length ?? 0) > 0 ? (
        <p role="status" className="text-meta text-muted-foreground">
          Cleaned up {reply?.swept?.length} partly copied file(s) left by an earlier try.
        </p>
      ) : null}
    </section>
  );
}
