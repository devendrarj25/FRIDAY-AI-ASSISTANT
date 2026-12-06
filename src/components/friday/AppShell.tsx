import { UpdateDialogs } from "./UpdateDialogs";
import { startUpdateStore } from "@/lib/friday/update-store";
import { livePoller } from "@/lib/friday/live-poll";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { ChevronsLeft, ChevronsRight, Power, RotateCw, Settings, Workflow } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FlowStudioLazyHost } from "@/components/friday/FlowStudioLazy";
import { preloadFlowStudio } from "@/components/friday/flow-studio-preload";
import { ShellPresenceContext } from "@/components/friday/shell-presence";
import { featureForPath } from "@/lib/friday/flow-adapters";
import { flowStudio } from "@/lib/friday/flow-studio-store";
import {
  createContext,
  useContext,
  useEffect,
  type ComponentProps,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { BootScreen } from "@/components/friday/BootScreen";
import { ImportBar } from "@/components/friday/ImportBar";
import { TitleStrip } from "@/components/friday/TitleStrip";
import {
  desktopApi,
  useDesktopRuntime,
  useWorkspaceRootState,
  type CompanionRemoteState,
} from "@/lib/friday/desktop";
import { useNavThumb } from "@/components/friday/nav-thumb";
import { LiveBadge, OfflineBanner } from "@/components/friday/PageStates";
import { WorkspaceSetup } from "@/components/friday/WorkspaceSetup";
import { installInteractionPause } from "@/lib/friday/interaction-pause";
import { installPerfGovernor } from "@/lib/friday/perf-governor";
import { installTruncateTitles, titleCutLabels } from "@/lib/friday/truncate-titles";
import { installRejectionToast } from "@/lib/friday/rejection-toast";
import { useAppVersion } from "@/lib/friday/version";
import { lifecycleConfirmLines, type LifecyclePreview } from "@/lib/friday/app-control";
import { watchControlNames } from "@/lib/friday/accessible-name";
import { startSystemPressure } from "@/lib/friday/system-pressure";
import { useAppearance } from "@/lib/friday/appearance";
import { useFinetuneDue } from "@/lib/friday/use-finetune-due";
import { useCharacterLink } from "@/lib/friday/character/link";
import {
  NAV_GROUPS,
  ALL_NAV_ITEMS,
  SETTINGS_NAV,
  SIDEBAR_PREF_EVENT,
  companionFeatures,
  importTargetLabel,
  resolveLandingPath,
} from "@/lib/friday/navigation";
import { capabilityRegistry, resourceRunnable } from "@/lib/friday/brain/capability-registry";
import { modelRegistry } from "@/lib/friday/brain/model-registry";
import { modelRegistry as usageRegistry } from "@/lib/friday/model-registry";
import { assistantMode } from "@/lib/friday/assistant-mode";
import { doctor, isProblem, isWarning } from "@/lib/friday/doctor-engine";
import { knownConnectors } from "@/lib/friday/connectors";
import { buildCompanionLive } from "@/lib/friday/companion-live";
import { brain } from "@/lib/friday/brain-engine";
import { observeBrain } from "@/lib/friday/brain/observe";
import { usePreferences } from "@/lib/friday/use-preferences";
import { memory } from "@/lib/friday/self/memory-engine";
import { prefOn } from "@/lib/friday/settings-runtime";
import { githubCheck } from "@/lib/friday/github-updates";
import { taskGraph } from "@/lib/friday/self/task-graph";
import { library } from "@/lib/friday/library-engine";
import { projectWorkspaces } from "@/lib/friday/project-workspace-engine";
import { formatOwnerDeskLine, hydrateOwnerDesk } from "@/lib/friday/owner-desk-hydrate";
import { publishBrowserSession } from "@/lib/friday/browser-awareness";
import { liveBrowserAvailable, loadSettings, loadTabs } from "@/lib/friday/live-browser";
import { WiringVisualizerHost } from "@/components/friday/WiringVisualizer";
import { SessionLock } from "@/components/friday/settings/SessionLock";
import { cn } from "@/lib/utils";

const ALL_ITEMS = ALL_NAV_ITEMS;

/**
 * Nested <AppShell> (every page) must not remount chrome. The root route wraps
 * the outlet once; inner calls only render the page frame so sidebar scroll
 * survives navigation. Not a second sidebar store.
 */

/** Restored if chrome ever remounts (workspace hydrate). Live navigation keeps the same <nav>. */
let savedSidebarScroll = 0;

type AppShellProps = {
  title?: string;
  subtitle?: string;
  actions?: ReactNode;
  /** Live indicator for pages that show measured or polled data. */
  live?: ComponentProps<typeof LiveBadge>;
  /** Main window mode: no scrolling, children own the full height. */
  fill?: boolean;
  children: ReactNode;
};

/** The page's own sidebar entry, so the header icon and the sidebar match. */
function pageNav(pathname: string) {
  if (pathname === SETTINGS_NAV.to) return SETTINGS_NAV;
  return ALL_ITEMS.find((item) => item.to === pathname) ?? null;
}

function AppShellPage({ title, subtitle, actions, live, fill = false, children }: AppShellProps) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const nav = pageNav(pathname);
  return (
    <main
      className={cn(
        "friday-page min-h-0 flex-1 p-3",
        // A page that owns the full height is a column: its header keeps its own height and the page takes what is
        // left. (A `h-full` child after the header was 100% of the whole main, so the page ended below the window.)
        fill ? "flex flex-col overflow-hidden" : "overflow-y-auto overflow-x-hidden",
      )}
    >
      {title ? (
        <div className="page-header mb-3 flex min-w-0 shrink-0 flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            {nav ? (
              <span
                aria-hidden="true"
                className="glass-2 grid size-8 shrink-0 place-items-center rounded-surface text-primary"
              >
                <nav.icon className="size-4" />
              </span>
            ) : null}
            <div className="min-w-0">
              <h1
                className="truncate font-display text-sm font-bold uppercase tracking-[0.16em] text-primary glow-text"
                title={title}
              >
                {title}
              </h1>
              {subtitle ? (
                <p className="truncate text-xs text-muted-foreground" title={subtitle}>
                  {subtitle}
                </p>
              ) : null}
            </div>
          </div>
          <div className="flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2">
            {live ? <LiveBadge {...live} /> : null}
            <Button
              size="sm"
              variant="outline"
              className="gap-1.5"
              title="Show this page as a flow chart"
              onPointerEnter={preloadFlowStudio}
              onFocus={preloadFlowStudio}
              onClick={() => flowStudio.open(featureForPath(pathname), "chart")}
            >
              <Workflow className="size-3.5" />
              Flow
            </Button>
            {actions}
          </div>
        </div>
      ) : null}
      {importTargetLabel(pathname) ? (
        <ImportBar target={importTargetLabel(pathname)!} className="mb-3 shrink-0" />
      ) : null}
      {fill ? (
        <div className="min-h-0 flex-1">{children}</div>
      ) : (
        <div key={pathname} className="page-enter min-w-0">
          {children}
        </div>
      )}
    </main>
  );
}

/**
 * Below this window width the sidebar shows as the icon rail without
 * changing the saved choice ("friday.sidebar.collapsed"); the toggle then
 * opens it for this session only.
 */
const NARROW_SIDEBAR_QUERY = "(max-width: 1199px)";

function subscribeNarrow(onChange: () => void) {
  if (typeof window === "undefined" || !window.matchMedia) return () => undefined;
  const media = window.matchMedia(NARROW_SIDEBAR_QUERY);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

function useNarrowWindow(): boolean {
  return useSyncExternalStore(
    subscribeNarrow,
    () =>
      typeof window !== "undefined" && Boolean(window.matchMedia?.(NARROW_SIDEBAR_QUERY).matches),
    () => false,
  );
}

function readSidebarCollapsed(defaultExpanded: boolean): boolean {
  if (typeof window === "undefined") return !defaultExpanded;
  const stored = localStorage.getItem("friday.sidebar.collapsed");
  if (stored === "0") return false;
  if (stored === "1") return true;
  return !defaultExpanded;
}

function HeaderChip({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone: "accent" | "primary";
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-ctl border px-2 py-1 text-meta",
        tone === "accent"
          ? "border-accent/30 bg-accent/10 text-accent"
          : "border-primary/30 bg-primary/10 text-primary",
      )}
    >
      <span className="size-1.5 rounded-full bg-current pulse-dot" />
      <span className="text-muted-foreground">{label}:</span>
      <span>{value}</span>
    </span>
  );
}

function CharacterLinkHost() {
  useCharacterLink();
  return null;
}

export function AppShell(props: AppShellProps) {
  const inShell = useContext(ShellPresenceContext);
  if (inShell) return <AppShellPage {...props} />;
  return (
    <>
      <CharacterLinkHost />
      <AppShellChrome>{props.children}</AppShellChrome>
    </>
  );
}

function AppShellChrome({ children }: { children: ReactNode }) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const navigate = useNavigate();
  const prefs = usePreferences();
  const defaultExpanded = (prefs.fields["sidebarDefault"] ?? "Expanded") === "Expanded";
  // Collapsed by default on first run unless Settings → Appearance says Expanded.
  const [savedCollapsed, setCollapsed] = useState(() => readSidebarCollapsed(defaultExpanded));
  const narrow = useNarrowWindow();
  const [peek, setPeek] = useState(false);
  if (!narrow && peek) setPeek(false);
  const collapsed = savedCollapsed || (narrow && !peek);
  const [lifeMode, setLifeMode] = useState<"restart" | "shutdown" | null>(null);
  const [lifeLines, setLifeLines] = useState<string[]>([]);
  const [lifeBusy, setLifeBusy] = useState(false);
  const navRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const el = navRef.current;
    if (!el) return;
    el.scrollTop = savedSidebarScroll;
  }, []);
  // Desktop only: workspace scan on startup + hot-reload notifications.
  useDesktopRuntime();
  useFinetuneDue();
  // Saved theme / font / density / motion, applied on every page.
  useAppearance();
  // A control with no name (a plain select or input next to a visible label) is read as its label by a screen
  // reader and by voice control. See lib/friday/accessible-name.ts.
  useEffect(() => watchControlNames(document.body), []);
  // Battery or low memory lightens the effects; the PC going to sleep saves what is waiting.
  useEffect(() => startSystemPressure(), []);
  // First run: FRIDAY cannot work before it has a primary folder to scan.
  const workspaceRoot = useWorkspaceRootState();
  // The sidebar mounts once the workspace is chosen, so that is a re-place trigger too.
  const navThumbRef = useNavThumb(navRef, [pathname, collapsed, workspaceRoot]);
  // One version for the whole app (package.json → installed EXE version).
  const appVersion = useAppVersion();

  const [seenDefault, setSeenDefault] = useState(defaultExpanded);
  if (seenDefault !== defaultExpanded) {
    setSeenDefault(defaultExpanded);
    setCollapsed(readSidebarCollapsed(defaultExpanded));
  }

  useEffect(() => {
    const onPref = () => setCollapsed(readSidebarCollapsed(defaultExpanded));
    window.addEventListener(SIDEBAR_PREF_EVENT, onPref);
    window.addEventListener("storage", onPref);
    return () => {
      window.removeEventListener(SIDEBAR_PREF_EVENT, onPref);
      window.removeEventListener("storage", onPref);
    };
  }, [defaultExpanded]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (sessionStorage.getItem("friday.landing.applied")) return;
    sessionStorage.setItem("friday.landing.applied", "1");
    const dest = resolveLandingPath(prefs.fields["landingPage"]);
    if (dest && dest !== pathname) {
      void navigate({ to: dest });
    }
  }, [navigate, pathname, prefs.fields]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key === ",") {
        event.preventDefault();
        void navigate({ to: "/settings" });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigate]);

  useEffect(() => {
    const api = desktopApi() as { reportBusy?: (busy: boolean) => void } | null;
    const send = () => api?.reportBusy?.(taskGraph.busy());
    send();
    const unsub = taskGraph.subscribe(send);
    return () => {
      unsub();
    };
  }, []);

  useEffect(() => {
    if (!prefOn("updateCheck", false)) return;
    void githubCheck().catch(() => undefined);
  }, []);

  useEffect(() => {
    const onBye = () => {
      if (prefOn("clearWorkingOnQuit", false)) memory.clearTier("working");
    };
    window.addEventListener("beforeunload", onBye);
    return () => window.removeEventListener("beforeunload", onBye);
  }, []);

  useEffect(() => {
    void hydrateOwnerDesk();
    void (async () => {
      const [saved, settings] = await Promise.all([loadTabs(), loadSettings()]);
      publishBrowserSession({
        desktop: liveBrowserAvailable(),
        mounted: false,
        tabs: (saved.tabs ?? []).map((tab) => ({
          id: tab.id,
          url: tab.url,
          title: tab.title || tab.url,
        })),
        activeId: saved.activeId,
        engine: settings.searchEngine,
        proxyMode: settings.proxyMode,
      });
    })();
  }, []);

  // Single source of truth for the phone: the sections here AND the one
  // capability registry the brain routes with (models, tools, skills, agents,
  // modules, plugins, workflows) are published to the companion. A capability
  // added anywhere shows up on the phone with no companion-specific wiring.
  // Coarse live facts (voice state, doctor totals, connectors, cloud health)
  // ride in the same file so a desktop change reaches an already-open phone
  // without a refresh or restart.
  useEffect(() => {
    // The registry notifies on every live health tick, and most ticks carry an
    // identical list. Publishing each one rewrote the companion file and made
    // the "config reloaded" toast reappear, so an unchanged snapshot is simply
    // not published.
    let lastPublished = "";
    let remoteCache: CompanionRemoteState | null = null;
    const publish = () => {
      const snapshot = capabilityRegistry.getSnapshot();
      const doc = doctor.getSnapshot();
      const voice = assistantMode.getSnapshot();
      const cloud = (() => {
        try {
          return [
            ...new Set(
              modelRegistry
                .list()
                .filter((model) => model.kind === "cloud" && model.available)
                .map((model) => model.provider),
            ),
          ];
        } catch {
          return [] as string[];
        }
      })();
      const usage = (() => {
        try {
          return usageRegistry.getSnapshot();
        } catch {
          return {
            routeMode: "auto",
            qualityTarget: "balanced",
            policy: "free-preferred",
            selected: [] as string[],
            models: [] as Array<{ id: string; coolingDown: boolean }>,
          };
        }
      })();
      const observed = observeBrain();
      const brainSnap = brain.getSnapshot();
      const activeRun = brainSnap.runs.find((run) => run.id === brainSnap.activeRunId);
      const runningStage = activeRun?.stages.find((stage) => stage.state === "running");
      const inFlight = Boolean(activeRun);
      const payload = {
        features: companionFeatures(),
        capabilities: snapshot.resources.map((r) => ({
          id: r.id,
          type: r.type,
          name: r.name,
          ref: r.ref,
          available: r.available,
          health: r.health,
          detail: r.detail,
          runnable: resourceRunnable(r),
        })),
        live: buildCompanionLive({
          voice: voice.voiceState,
          listening: voice.listening,
          error: Boolean(voice.error),
          mode: voice.mode,
          doctorProblems: doc.checks.filter((c) => isProblem(c.status)).length,
          doctorWarnings: doc.checks.filter((c) => isWarning(c.status)).length,
          doctorScanning: doc.scanning,
          connectors: knownConnectors().map((c) => ({
            id: c.id,
            name: c.name,
            connected: c.connected,
          })),
          cloud,
          routeMode: usage.routeMode,
          qualityTarget: usage.qualityTarget,
          policy: usage.policy,
          selected: usage.selected,
          coolingModelIds: usage.models
            .filter((model) => model.coolingDown)
            .map((model) => model.id),
          workGoal: inFlight ? observed.goal : null,
          workStep: inFlight ? runningStage?.label || observed.intent?.label || null : null,
          workStatus: inFlight ? activeRun?.state || null : null,
          workTool: inFlight ? observed.tool : null,
          remote: remoteCache,
          ...(formatOwnerDeskLine() ? { desk: formatOwnerDeskLine() } : {}),
        }),
      };
      const signature = JSON.stringify(payload);
      if (signature === lastPublished) return;
      lastPublished = signature;
      void desktopApi()?.publishCompanionFeatures?.(payload);
    };
    const refreshRemote = () => {
      const api = desktopApi();
      if (!api?.companionRemote) {
        remoteCache = null;
        publish();
        return;
      }
      void api
        .companionRemote()
        .then((state) => {
          remoteCache = state ?? null;
          publish();
        })
        .catch(() => {
          remoteCache = null;
          publish();
        });
    };
    // Seven stores notify this on their own schedules (a streaming run, a health tick, a voice level). Building and
    // comparing the whole snapshot for each notification was a steady cost; a burst is published once.
    let publishTimer: ReturnType<typeof setTimeout> | null = null;
    const schedulePublish = () => {
      publishTimer ??= setTimeout(() => {
        publishTimer = null;
        publish();
      }, 250);
    };
    publish();
    refreshRemote();
    const offRemote = livePoller().subscribe(
      "shell.companion-remote",
      refreshRemote,
      15000,
      undefined,
      false,
    );
    const offCap = capabilityRegistry.subscribe(schedulePublish);
    const offDoc = doctor.subscribe(schedulePublish);
    const offVoice = assistantMode.subscribe(schedulePublish);
    const offUsage = usageRegistry.subscribe(schedulePublish);
    const offBrain = brain.subscribe(schedulePublish);
    const offLibrary = library.subscribe(schedulePublish);
    const offProjects = projectWorkspaces.subscribe(schedulePublish);
    return () => {
      if (publishTimer) clearTimeout(publishTimer);
      offRemote();
      offCap();
      offDoc();
      offVoice();
      offUsage();
      offBrain();
      offLibrary();
      offProjects();
    };
  }, []);

  const toggleCollapsed = () => {
    // A narrow window only opens or closes the rail for now; the saved
    // choice stays what the owner set on a wide window.
    if (narrow) {
      setPeek((open) => !open);
      return;
    }
    setCollapsed((c) => {
      localStorage.setItem("friday.sidebar.collapsed", c ? "0" : "1");
      return !c;
    });
  };

  const askLife = async (mode: "restart" | "shutdown") => {
    if (lifeBusy) return;
    const api = desktopApi();
    const preview = (await api?.lifecyclePreview?.()) ?? ({} as LifecyclePreview);
    setLifeLines(lifecycleConfirmLines(preview));
    setLifeMode(mode);
  };

  const confirmLife = async () => {
    if (!lifeMode || lifeBusy) return;
    setLifeBusy(true);
    const api = desktopApi();
    if (lifeMode === "shutdown") await api?.shutdownApp?.("Shutdown requested from the sidebar.");
    else await (api?.restartApp ?? api?.confirmRestart)?.("Restart requested from the sidebar.");
  };

  useEffect(() => startUpdateStore(), []);
  useEffect(() => installRejectionToast(), []);
  useEffect(() => installInteractionPause(), []);
  // Decorative loops hold still while another window is in use, and step down if the page keeps missing frames.
  useEffect(() => installPerfGovernor(), []);
  useEffect(() => installTruncateTitles(), []);
  // A new page: label whatever it cut with an ellipsis once it has laid out.
  useEffect(() => {
    const id = window.setTimeout(() => titleCutLabels(), 600);
    return () => window.clearTimeout(id);
  }, [pathname]);

  if (workspaceRoot === undefined) return null;
  if (workspaceRoot === null) return <WorkspaceSetup />;

  return (
    <ShellPresenceContext.Provider value={true}>
      <div className="friday-shell flex h-screen w-full flex-col overflow-hidden bg-background">
        <BootScreen />
        <UpdateDialogs />
        <FlowStudioLazyHost />
        {/* The only FRIDAY branding: the custom top strip. */}
        <TitleStrip />
        <div className="friday-interactive-region flex min-h-0 flex-1">
          <aside
            aria-label="FRIDAY sections"
            data-collapsed={collapsed ? "true" : "false"}
            className={cn(
              "friday-sidebar hidden shrink-0 flex-col border-r border-primary/20 bg-sidebar transition-[width] duration-200 lg:flex",
              collapsed ? "w-16" : "w-60",
            )}
          >
            {/* Scrollable navigation — same DOM across routes (root chrome). */}
            <nav
              ref={navRef}
              className="relative min-h-0 flex-1 overflow-y-auto p-2"
              onScroll={(event) => {
                savedSidebarScroll = event.currentTarget.scrollTop;
              }}
            >
              <span
                ref={navThumbRef}
                aria-hidden="true"
                data-on="false"
                className="friday-nav-thumb"
              />
              {NAV_GROUPS.map((group) => (
                <div key={group.group} className="mb-3">
                  {!collapsed ? (
                    <p className="label-xs px-2.5 py-1.5 text-primary/50">{group.group}</p>
                  ) : (
                    <div className="mx-2 my-2 border-t border-primary/10" />
                  )}
                  <div className="space-y-0.5">
                    {group.items.map((item) => {
                      const active = pathname === item.to;
                      return (
                        <Link
                          key={item.to}
                          to={item.to}
                          title={item.label}
                          aria-label={collapsed ? item.label : undefined}
                          aria-current={active ? "page" : undefined}
                          className={cn(
                            "friday-nav-link relative flex items-center gap-2.5 rounded-ctl border px-2.5 py-2 text-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                            collapsed && "justify-center px-0",
                            active
                              ? "border-primary/50 bg-primary/12 text-primary glow-ring"
                              : "border-transparent text-muted-foreground hover:border-primary/25 hover:bg-primary/6 hover:text-foreground",
                          )}
                        >
                          {active ? <span aria-hidden="true" className="nav-active-bar" /> : null}
                          <item.icon className="size-4 shrink-0" />
                          {!collapsed ? <span className="truncate">{item.label}</span> : null}
                        </Link>
                      );
                    })}
                  </div>
                </div>
              ))}
            </nav>

            {/* Fixed bottom: collapse + single settings, then version */}
            <div className="shrink-0 border-t border-primary/15 p-2">
              <div className={cn("flex gap-1.5", collapsed && "flex-col")}>
                <button
                  type="button"
                  onClick={toggleCollapsed}
                  aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
                  title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
                  aria-expanded={!collapsed}
                  className="friday-btn grid flex-1 place-items-center rounded-ctl border border-primary/20 bg-surface py-2 text-muted-foreground transition-colors hover:border-primary/50 hover:text-primary"
                >
                  {collapsed ? (
                    <ChevronsRight className="size-4" />
                  ) : (
                    <ChevronsLeft className="size-4" />
                  )}
                </button>
                <button
                  type="button"
                  aria-label="Restart FRIDAY"
                  title="Restart FRIDAY"
                  disabled={lifeBusy}
                  onClick={() => askLife("restart")}
                  className="grid flex-1 place-items-center rounded-ctl border border-primary/20 bg-surface py-2 text-muted-foreground transition-colors hover:border-primary/50 hover:text-primary disabled:opacity-50"
                >
                  <RotateCw className="size-4" />
                </button>
                <Link
                  to="/settings"
                  aria-label="Settings"
                  title="Settings"
                  aria-current={pathname === "/settings" ? "page" : undefined}
                  className={cn(
                    "friday-btn grid flex-1 place-items-center rounded-ctl border py-2 transition-colors",
                    pathname === "/settings"
                      ? "border-primary/50 bg-primary/12 text-primary"
                      : "border-primary/20 bg-surface text-muted-foreground hover:border-primary/50 hover:text-primary",
                  )}
                >
                  <Settings className="size-4" />
                </Link>
              </div>
              <button
                type="button"
                aria-label="Shutdown FRIDAY"
                title="Shutdown FRIDAY"
                disabled={lifeBusy}
                onClick={() => askLife("shutdown")}
                className="mt-1.5 flex w-full items-center justify-center gap-2 rounded-ctl border border-destructive/40 bg-surface py-2 text-destructive transition-colors hover:bg-destructive hover:text-destructive-foreground disabled:opacity-50"
              >
                <Power className="size-4 shrink-0" />
                {!collapsed ? <span className="truncate text-xs">Shutdown FRIDAY</span> : null}
              </button>
              {!collapsed ? (
                <div className="hud-tile mt-2 rounded-surface px-2.5 py-2">
                  <p className="text-meta text-primary">FRIDAY {appVersion.label}</p>
                  <p className="text-meta-sm text-muted-foreground">Build {appVersion.build}</p>
                </div>
              ) : (
                <p className="mt-2 text-center text-meta-sm text-muted-foreground">
                  {appVersion.label}
                </p>
              )}
            </div>
          </aside>

          <div className="flex min-w-0 flex-1 flex-col">
            <nav className="flex shrink-0 gap-1 overflow-x-auto border-b border-primary/15 bg-sidebar px-2 py-1.5 lg:hidden">
              {ALL_ITEMS.map((item) => (
                <Link
                  key={item.to}
                  to={item.to}
                  className={cn(
                    "whitespace-nowrap rounded-ctl border px-2.5 py-1.5 text-meta",
                    pathname === item.to
                      ? "border-primary/50 bg-primary/12 text-primary"
                      : "border-transparent text-muted-foreground",
                  )}
                >
                  {item.label}
                </Link>
              ))}
              <Link
                to={SETTINGS_NAV.to}
                className={cn(
                  "whitespace-nowrap rounded-ctl border px-2.5 py-1.5 text-meta",
                  pathname === SETTINGS_NAV.to
                    ? "border-primary/50 bg-primary/12 text-primary"
                    : "border-transparent text-muted-foreground",
                )}
              >
                {SETTINGS_NAV.label}
              </Link>
            </nav>

            <OfflineBanner />
            {children}
          </div>
        </div>
        <WiringVisualizerHost />
        <SessionLock />
        <Dialog
          open={lifeMode !== null}
          onOpenChange={(open) => {
            if (!open && !lifeBusy) setLifeMode(null);
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>
                {lifeMode === "shutdown" ? "Shut FRIDAY down?" : "Restart FRIDAY?"}
              </DialogTitle>
              <DialogDescription>
                Active work on this PC is listed below. Start at login stays as you set it.
              </DialogDescription>
            </DialogHeader>
            <ul className="space-y-1 text-sm text-muted-foreground">
              {lifeLines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={lifeBusy}
                onClick={() => setLifeMode(null)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={lifeBusy}
                onClick={() => confirmLife()}
              >
                {lifeMode === "shutdown" ? "Shut down" : "Restart"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </ShellPresenceContext.Provider>
  );
}

export { HudPanel as Panel, StatusDot } from "@/components/friday/ui";
