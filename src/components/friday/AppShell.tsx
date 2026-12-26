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
import { featureForPath } from "@/lib/friday/flow-page-features";
import { flowStudio } from "@/lib/friday/flow-studio-store";
import {
  Children,
  createContext,
  lazy,
  Suspense,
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
import { TitleStrip } from "@/components/friday/TitleStrip";
import { useDesktopRuntime, useWorkspaceRootState, whenBootDone } from "@/lib/friday/desktop";
import { useNavThumb, useRevealOpenRow } from "@/components/friday/nav-thumb";
import { LiveBadge, OfflineBanner } from "@/components/friday/PageStates";
import { WorkspaceSetup } from "@/components/friday/WorkspaceSetup";
import { installInteractionPause } from "@/lib/friday/interaction-pause";
import { installPerfGovernor } from "@/lib/friday/perf-governor";
import { installTruncateTitles, scheduleTitleCut } from "@/lib/friday/truncate-titles";
import { installRejectionToast } from "@/lib/friday/rejection-toast";
import { useAppVersion } from "@/lib/friday/version";
import { watchControlNames } from "@/lib/friday/accessible-name";
import { startSystemPressure } from "@/lib/friday/system-pressure";
import { useAppearance } from "@/lib/friday/appearance";
import { useFinetuneDue } from "@/lib/friday/use-finetune-due";
import {
  NAV_GROUPS,
  ALL_NAV_ITEMS,
  SETTINGS_NAV,
  SIDEBAR_PREF_EVENT,
  companionFeatures,
  importTargetLabel,
} from "@/lib/friday/navigation";
import { usePreferences } from "@/lib/friday/use-preferences";
import { preferences } from "@/lib/friday/preferences";
import { useLifeDialog } from "@/components/friday/use-life-dialog";
import { applyLandingOnce } from "@/lib/friday/landing-once";
import { CommandPaletteLazy } from "@/components/friday/CommandPaletteLazy";
import { OwnerQuestionHost } from "@/components/friday/OwnerQuestionHost";
import { WiringVisualizerLazy } from "@/components/friday/WiringVisualizerLazy";
import { SessionLock } from "@/components/friday/settings/SessionLock";
import { cn } from "@/lib/utils";

const ALL_ITEMS = ALL_NAV_ITEMS;

// The import strip is on a few pages only, so its code (the import engine and the marketplace behind it) is fetched
// when one of them opens. It is prefetched in an idle slot after boot, so the first visit rarely waits.
const loadImportBar = () =>
  import("@/components/friday/ImportBar").then((m) => ({ default: m.ImportBar }));
const ImportBar = lazy(loadImportBar);

/** Calls `run` in an idle slot (at the latest after `timeoutMs`); without idle callbacks, on the next timer tick. */
function whenIdle(run: () => void, timeoutMs = 2000): () => void {
  const host = globalThis as {
    requestIdleCallback?: (cb: () => void, options?: { timeout: number }) => number;
    cancelIdleCallback?: (handle: number) => void;
  };
  if (!host.requestIdleCallback) {
    const timer = setTimeout(run, 0);
    return () => clearTimeout(timer);
  }
  const handle = host.requestIdleCallback(run, { timeout: timeoutMs });
  return () => host.cancelIdleCallback?.(handle);
}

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
  /** False on a page that draws the "Import into …" strip itself, where it adds things. */
  importStrip?: boolean;
  children: ReactNode;
};

/** The page's own sidebar entry, so the header icon and the sidebar match. */
function pageNav(pathname: string) {
  if (pathname === SETTINGS_NAV.to) return SETTINGS_NAV;
  return ALL_ITEMS.find((item) => item.to === pathname) ?? null;
}

function AppShellPage({
  title,
  subtitle,
  actions,
  live,
  fill = false,
  importStrip = true,
  children,
}: AppShellProps) {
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
      {importStrip && importTargetLabel(pathname) ? (
        <Suspense fallback={null}>
          <ImportBar target={importTargetLabel(pathname)!} className="mb-3 shrink-0" />
        </Suspense>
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

// The overlay link reads the brain and the voice, so it loads after the first screen (a lazy chunk, mounted once the
// boot screen has gone) instead of in the first bundle.
const CharacterLinkHost = lazy(() => import("@/components/friday/CharacterLinkHost"));
const TrayCommandHost = lazy(() => import("@/components/friday/TrayCommandHost"));
const BackgroundStartupNote = lazy(() => import("@/components/friday/BackgroundStartupNote"));
const PermissionsFirstRun = lazy(() =>
  import("@/components/friday/PermissionsPanel").then((m) => ({ default: m.PermissionsFirstRun })),
);

/** Pause between two after-boot children, so their chunks and first renders do not land in one frame. */
const AFTER_BOOT_STEP_MS = 200;

/** Mounts its children one after another once the boot screen has gone, each behind its own Suspense. */
function AfterBoot({ children }: { children: ReactNode }) {
  const items = Children.toArray(children);
  const [done, setDone] = useState(false);
  const [shown, setShown] = useState(0);
  useEffect(() => whenBootDone(() => setDone(true)), []);
  useEffect(() => {
    if (!done || shown >= items.length) return undefined;
    const timer = setTimeout(() => setShown((n) => n + 1), shown === 0 ? 0 : AFTER_BOOT_STEP_MS);
    return () => clearTimeout(timer);
  }, [done, shown, items.length]);
  if (!done) return null;
  return items.slice(0, shown).map((child, index) => (
    <Suspense key={index} fallback={null}>
      {child}
    </Suspense>
  ));
}

export function AppShell(props: AppShellProps) {
  const inShell = useContext(ShellPresenceContext);
  if (inShell) return <AppShellPage {...props} />;
  return (
    <>
      <AfterBoot>
        <CharacterLinkHost />
        <TrayCommandHost />
        <BackgroundStartupNote />
        <PermissionsFirstRun />
      </AfterBoot>
      <AppShellChrome>{props.children}</AppShellChrome>
    </>
  );
}

function AppShellChrome({ children }: { children: ReactNode }) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const navigate = useNavigate();
  const pathnameRef = useRef(pathname);
  useEffect(() => {
    pathnameRef.current = pathname;
  }, [pathname]);
  const prefs = usePreferences();
  const defaultExpanded = (prefs.fields["sidebarDefault"] ?? "Expanded") === "Expanded";
  // Collapsed by default on first run unless Settings → Appearance says Expanded.
  const [savedCollapsed, setCollapsed] = useState(() => readSidebarCollapsed(defaultExpanded));
  const narrow = useNarrowWindow();
  const [peek, setPeek] = useState(false);
  if (!narrow && peek) setPeek(false);
  const collapsed = savedCollapsed || (narrow && !peek);
  const { lifeMode, lifeLines, lifeBusy, lifeAsking, askLife, confirmLife, cancelLife } =
    useLifeDialog();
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
  useRevealOpenRow(navRef, [collapsed, workspaceRoot]);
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
    let live = true;
    // The saved choice is read from disk after the first paint: it is applied once those preferences have arrived,
    // and never when the owner has already moved off the home page while they loaded.
    void applyLandingOnce({
      hydrate: () => preferences.hydrate(),
      storage: sessionStorage,
      currentPath: () => pathnameRef.current,
      go: (to) => void navigate({ to }),
      alive: () => live,
    });
    return () => {
      live = false;
    };
  }, [navigate]);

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

  // Services the first screen does not need (busy report, update check, companion publishing, owner desk) start once
  // the boot screen has gone and the page is idle (at the latest two seconds later), in a module that is fetched
  // then, so the engines they read are not in the first bundle and do not compete with the first interactions.
  useEffect(() => {
    let stop: (() => void) | null = null;
    let cancelled = false;
    let cancelIdle: (() => void) | null = null;
    const off = whenBootDone(() => {
      cancelIdle = whenIdle(() => {
        void import("@/lib/friday/shell-services").then((m) => {
          if (cancelled) return;
          stop = m.startShellServices();
        });
        void loadImportBar();
      });
    });
    return () => {
      cancelled = true;
      off();
      cancelIdle?.();
      stop?.();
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

  useEffect(() => startUpdateStore(), []);
  useEffect(() => installRejectionToast(), []);
  useEffect(() => installInteractionPause(), []);
  // Decorative loops hold still while another window is in use, and step down if the page keeps missing frames.
  useEffect(() => installPerfGovernor(), []);
  useEffect(() => installTruncateTitles(), []);
  // A new page: label whatever it cut with an ellipsis once it has laid out, in an idle slot.
  useEffect(() => scheduleTitleCut(), [pathname]);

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
                  disabled={lifeBusy || lifeAsking}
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
                disabled={lifeBusy || lifeAsking}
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
        <WiringVisualizerLazy />
        <CommandPaletteLazy onLife={askLife} />
        <OwnerQuestionHost />
        <SessionLock />
        <Dialog
          open={lifeMode !== null}
          onOpenChange={(open) => {
            if (!open) cancelLife();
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
              <Button type="button" variant="outline" disabled={lifeBusy} onClick={cancelLife}>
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
