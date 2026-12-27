/**
 * What the Install Manager page works on: the open section from the address, the listed rows with their states and
 * counts, the jobs, and every action that asks first. One hook, called once by the page; its sections read what it
 * returns.
 */
import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { toast } from "sonner";
import { THEMES } from "@/lib/friday/appearance";
import { liveUpdateScopes, type CatalogEntry } from "@/lib/friday/catalog";
import { copyText } from "@/lib/friday/clipboard";
import { onVisibleSecond } from "@/lib/friday/frame-clock";
import {
  formatInstallerExtra,
  publishInstallerSession,
  registerInstallerAsk,
  type InstallerFilter,
} from "@/lib/friday/installer-awareness";
import {
  entryOf,
  formatMb,
  installer,
  isJobActive,
  sizeToMb,
  type Job,
  type JobAction,
} from "@/lib/friday/installer-engine";
import { dialOf } from "@/lib/friday/installer-fit";
import {
  categoryChoices,
  DEFAULT_INSTALL_SECTION,
  gpuBundleRows,
  inList,
  installViewOf,
  isListSection,
  listedServices,
  pageEntries,
  parseInstallSearch,
  type InstallLink,
  type InstallSection,
} from "@/lib/friday/installer-sections";
import { useCapabilityCards } from "@/lib/friday/capability-trees";
import { packsForTree } from "@/lib/friday/marketplace";
import { autonomy } from "@/lib/friday/self/autonomy";
import { useUpdateStore } from "@/lib/friday/update-store";
import { useInstaller } from "@/lib/friday/use-installer";
import { useInstallerCatalog } from "@/lib/friday/use-installer-catalog";
import { APP_VERSION } from "@/lib/friday/version";
import type { Confirm } from "./ConfirmDialog";

/** The words every bulk confirmation ends with: what the yes covers and what Windows may still ask. */
const BULK_OK_LINES = [
  "Your yes here is the OK for these jobs, so the autonomy dial does not ask again for each one.",
  "Everything comes from its official source and is checked before it runs. A tool that installs for the whole PC may still show the Windows administrator prompt.",
];

/** The row a link names, whatever its letter case. */
const findEntry = (entries: readonly CatalogEntry[], name: string) =>
  entries.find((e) => e.pkg === name) ??
  entries.find((e) => e.pkg.toLowerCase() === name.toLowerCase()) ??
  null;

/** `ask` sends a question about this page to FRIDAY. */
export function useInstallPage(ask: (prompt: string) => void) {
  const navigate = useNavigate();
  const link = parseInstallSearch(
    (useSearch({ strict: false, shouldThrow: false }) ?? {}) as Record<string, unknown>,
  );
  const section = link.section ?? DEFAULT_INSTALL_SECTION;
  const view = installViewOf(section, link.view);
  const status = link.status ?? "all";
  const go = (to: InstallLink) =>
    void navigate({
      to: "/install-manager",
      search: { section: to.section, view: to.view, status: to.status, item: to.item } as never,
      resetScroll: false,
    });
  const state = useInstaller();
  const catalogState = useInstallerCatalog();
  // The page's one confirmation: bulk jobs, an uninstall, a reset, and a job that waits for the owner's OK.
  const [pending, setPending] = useState<Confirm | null>(null);
  const confirm = { ask: setPending };
  // "Checked 3 min ago" moves on the shared one-second clock and re-renders at most every 30 s.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => onVisibleSecond((t) => setNow((prev) => (t - prev >= 30_000 ? t : prev))), []);
  const [category, setCategory] = useState<string>("all");
  const [query, setQuery] = useState("");
  const [follow, setFollow] = useState(true);
  const desktop = state.bridge === "desktop";
  // This run has looked at the PC: until then "0 installed" or "nothing is missing" would be a claim.
  const read = !desktop || state.probed.length > 0;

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
    void state.verdicts;
    return pageEntries(installer.listedEntries());
  }, [state.extra, state.aliasOf, state.verdicts]);
  const opened = link.item ? findEntry(entries, link.item) : null;
  const selectedPkg = opened?.pkg ?? null;
  const allCategories = useMemo(() => categoryChoices(entries), [entries]);

  const statuses = useMemo(() => {
    void state.installed;
    void state.latest;
    void state.verdicts;
    void state.probed;
    return new Map(entries.map((e) => [e.pkg, installer.statusOf(e)] as const));
  }, [entries, state.installed, state.latest, state.verdicts, state.probed]);

  const requiredMissing = useMemo(
    () => entries.filter((e) => inList("catalog", e, statuses.get(e.pkg) ?? "Unknown", "blocking")),
    [entries, statuses],
  );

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
      requiredAll: entries.filter((e) => e.requirement === "required").length,
      // Only what the scan really looked at: a row nobody has read yet is not "missing".
      required: requiredMissing.length,
    };
  })();

  const gpuRows = useMemo(
    () =>
      gpuBundleRows(catalogState.catalog, (id) => installer.entries().some((e) => e.pkg === id)),
    [catalogState.catalog],
  );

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
  // What is really installed; the built-in lists stand in only until the desktop app has answered.
  const { items } = useCapabilityCards();
  const scopes = useMemo(() => {
    const listed = (tree: "plugins" | "modules" | "skills" | "agents") =>
      items.filter((item) => item.tree === tree && !item.hidden).length ||
      packsForTree(tree).length;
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
      plugins: listed("plugins"),
      modules: listed("modules"),
      skills: listed("skills"),
      agents: listed("agents"),
      themes: THEMES.length,
      app: { check: appUpdate.lastCheck, failure: appUpdate.lastFailure },
      lastScanAt: state.lastScanAt,
    });
  }, [
    items,
    counts,
    state.installed,
    state.lastScanAt,
    appUpdate.lastCheck,
    appUpdate.lastFailure,
  ]);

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

  useEffect(() => {
    registerInstallerAsk(ask);
    return () => registerInstallerAsk(null);
  }, [ask]);

  // What the assistant sees as "the filter": the open list, else the Catalog's status filter.
  const listTab: InstallerFilter = status === "blocking" ? "required" : status;
  const sessionTab: InstallerFilter =
    isListSection(section) && section !== "catalog" ? section : listTab;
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

  const run = (pkg: string, action: JobAction) => {
    const job = installer.enqueue(pkg, action);
    if (job) toast(`${pkg} · ${action} queued`);
    else toast.error(`${pkg} is not in the installer list`);
  };

  /** One action on the ticked rows, with one question that names them all. */
  const runMany = (pkgs: readonly string[], action: "install" | "update" | "verify") => {
    const word = { install: "Install", update: "Update", verify: "Verify" }[action];
    confirm.ask({
      title: `${word} ${pkgs.length} ${pkgs.length === 1 ? "package" : "packages"}?`,
      lines: [
        `${pkgs.join(", ")}${action === "install" ? ` (about ${sizeOf(pkgs)})` : ""}.`,
        ...(action === "verify"
          ? ["Each one is read again: version, path and the files it needs. Nothing is changed."]
          : BULK_OK_LINES),
      ],
      confirmLabel: word,
      run: () => {
        const queued = pkgs.filter((pkg) =>
          Boolean(installer.enqueue(pkg, action, { consent: true })),
        ).length;
        toast[queued ? "success" : "message"](
          queued ? `${queued} ${queued === 1 ? "job" : "jobs"} queued` : "Nothing was queued",
        );
      },
    });
  };

  const scanAll = () => {
    installer.scanAll();
    toast("Detection scan started");
  };
  const verifyAll = () => {
    installer.verifyAll();
    toast("Verifying installed packages…");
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

  const place: InstallLink = {
    section,
    view: link.view,
    ...(link.status ? { status: link.status } : {}),
  };
  const openItem = (pkg: string) => go({ ...place, item: pkg });
  const closeItem = () => go(place);

  const askAbout = (pkg: string) => {
    if (link.item) closeItem();
    ask(`look at ${pkg} on the install manager`);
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

  return {
    link,
    section,
    setSection: (next: InstallSection) => go({ section: next }),
    view,
    setView: (next: string) => go({ section, view: next }),
    status,
    setStatus: (next: InstallLink["status"]) => go({ section: "catalog", status: next }),
    go,
    state,
    catalogState,
    desktop,
    read,
    now,
    pending,
    setPending,
    category,
    setCategory,
    query,
    setQuery,
    follow,
    setFollow,
    entries,
    opened,
    openItem,
    closeItem,
    allCategories,
    statuses,
    counts,
    requiredMissing,
    gpuRows,
    perCategory,
    scopes,
    activeJobs,
    waitingJobs,
    finishedJobs,
    services,
    servicesRunning,
    askAbout,
    run,
    runMany,
    scanAll,
    verifyAll,
    copySession,
    copyValue,
    sizeOf,
    reviewJob,
    onInstallRequired,
    onInstallToolkit,
    onInstallGpu,
    onUpdateAll,
    onFixIssues,
    onResetState,
  };
}

export type InstallPage = ReturnType<typeof useInstallPage>;
