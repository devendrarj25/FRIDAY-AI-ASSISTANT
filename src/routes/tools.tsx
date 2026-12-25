import { createFileRoute, useNavigate, useSearch } from "@tanstack/react-router";
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { Loader2, RefreshCw, Wrench } from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/friday/AppShell";
import { Button } from "@/components/ui/button";
import { EmptyState, HudPanel, LoadingState } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { ConfirmDialog, type Confirm } from "@/components/friday/install/ConfirmDialog";
import { AddToolPanel } from "@/components/friday/tools/AddToolPanel";
import { CreateToolPanel } from "@/components/friday/tools/CreateToolPanel";
import { CustomToolDialog } from "@/components/friday/tools/CustomToolDialog";
import { RuntimesPanel, type RuntimeRow } from "@/components/friday/tools/RuntimesPanel";
import { ToolBulkBar } from "@/components/friday/tools/ToolBulkBar";
import type { EditRequest } from "@/components/friday/tools/ToolCodePanel";
import { ToolDetails } from "@/components/friday/tools/ToolDetails";
import { ToolJobsPanel } from "@/components/friday/tools/ToolJobsPanel";
import { ToolkitTable } from "@/components/friday/tools/ToolkitTable";
import { ToolRunsPanel, RECENT_RUNS } from "@/components/friday/tools/ToolRunsPanel";
import { ToolSettingsTransfer } from "@/components/friday/tools/ToolSettingsTransfer";
import { ToolsAttention } from "@/components/friday/tools/ToolsAttention";
import { ToolsSummary } from "@/components/friday/tools/ToolsSummary";
import { ToolsTabs } from "@/components/friday/tools/ToolsTabs";
import { ToolsToolbar } from "@/components/friday/tools/ToolsToolbar";
import { NO_FILTERS, isFiltered, type ToolFilters } from "@/components/friday/tools/tool-filters";
import {
  askPrompt,
  attentionItems,
  countTools,
  installManagerLink,
  installPkgOf,
  matchesQuery,
  matchesRisk,
  matchesStatus,
  needsSetup,
  prepareSearch,
  runtimeOutdated,
  sortToolkits,
  toolkitView,
  type ToolActionView,
  type ToolAttentionItem,
  type ToolMissing,
  type ToolRun,
  type ToolkitView,
} from "@/components/friday/tools/tool-model";
import { useToolApprovals } from "@/components/friday/tools/use-tool-approvals";
import { useToolImport } from "@/components/friday/tools/use-tool-import";
import { useToolLifecycle } from "@/components/friday/tools/use-tool-lifecycle";
import { DESKTOP_ONLY, useToolSwitches } from "@/components/friday/tools/use-tool-switches";
import { useToolTest } from "@/components/friday/tools/use-tool-test";
import { toolsBridge, useToolsLive } from "@/components/friday/tools/use-tools-live";
import { useCapabilities } from "@/lib/friday/capability-trees";
import { safeCall } from "@/lib/friday/desktop";
import { staggerEffects } from "@/lib/friday/defer-effect";
import { installer, type JobAction } from "@/lib/friday/installer-engine";
import { pinnedToolsOf, preferences, togglePinnedTool } from "@/lib/friday/preferences";
import {
  DEFAULT_TOOL_SECTION,
  parseToolsSearch,
  type ToolDetailSection,
  type ToolSection,
  type ToolStatus,
  type ToolsLink,
} from "@/lib/friday/tool-sections";
import { useInstaller } from "@/lib/friday/use-installer";
import { usePreferences } from "@/lib/friday/use-preferences";

export const Route = createFileRoute("/tools")({
  head: () => ({
    meta: [
      { title: "Tools & Runtimes — FRIDAY" },
      {
        name: "description",
        content:
          "Manage the tools FRIDAY may use and install developer runtimes like Python, Node, Git, CUDA, llama.cpp and Ollama from official sources.",
      },
      { property: "og:title", content: "Tools & Runtimes — FRIDAY" },
      {
        property: "og:description",
        content: "Tool permissions and self-installing developer runtimes.",
      },
    ],
  }),
  // Every key is always returned (undefined when invalid): the router merges this over the raw search, so a key left
  // out would let ?status=bogus through to the page.
  validateSearch: (search: Record<string, unknown>): ToolsLink => parseToolsSearch(search),
  component: ToolsPage,
});

/** True while focus is in a field, so the page's keys never take a typed letter. */
const typing = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));

function ToolsPage() {
  const navigate = useNavigate();
  const raw = (useSearch({ strict: false, shouldThrow: false }) ?? {}) as Record<string, unknown>;
  const link = parseToolsSearch(raw);
  const { supported, loading, error, items, refresh } = useCapabilities("tools");
  const state = useInstaller();
  const [section, setSection] = useState<ToolSection>(DEFAULT_TOOL_SECTION);
  const [filters, setFilters] = useState<ToolFilters>(NO_FILTERS);
  const [sort, setSort] = useState("name");
  // Filtering a long list follows typing at low priority, so the field never lags.
  const deferredQuery = useDeferredValue(filters.query);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  /** The open toolkit, the section of its Details, and the action a search or a link pointed at. */
  const [open, setOpen] = useState<{
    id: string;
    section: ToolDetailSection;
    highlight: string;
  } | null>(null);
  const [pending, setPending] = useState<Confirm | null>(null);
  const [editing, setEditing] = useState<EditRequest | null>(null);
  /** Code typed in Details and not saved yet, per tool: closing the sheet never loses it. */
  const [unsaved, setUnsaved] = useState<Readonly<Record<string, string>>>({});
  const [refreshing, setRefreshing] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [trying, setTrying] = useState<string | null>(null);
  const prefs = usePreferences();
  const pinnedList = useMemo(() => pinnedToolsOf(prefs.fields["toolsPinned"]), [prefs.fields]);
  const pinned = useMemo(() => new Set(pinnedList), [pinnedList]);
  const searchRef = useRef<HTMLInputElement | null>(null);

  // The question closes back onto the control it came from, so the keyboard never lands at the top of the page.
  const askedFrom = useRef<HTMLElement | null>(null);
  const ask = (question: Confirm) => {
    askedFrom.current = document.activeElement as HTMLElement | null;
    setPending(question);
  };
  const closeQuestion = () => {
    setPending(null);
    window.setTimeout(() => {
      if (askedFrom.current?.isConnected) askedFrom.current.focus();
    }, 0);
  };

  // A link (/tools?section=…&tool=…&action=…&status=…) is applied once, while rendering, like the Models page.
  const linkKey = JSON.stringify(link);
  const [appliedLink, setAppliedLink] = useState("{}");
  if (appliedLink !== linkKey) {
    setAppliedLink(linkKey);
    if (link.section) setSection(link.section);
    if (link.status) setFilters({ ...NO_FILTERS, status: link.status });
    if (link.tool) setOpen({ id: link.tool, section: "actions", highlight: link.action ?? "" });
  }
  // Applied once, the link leaves the address: the same link pressed again, after the tool was closed or the filter
  // changed, is then a new one and opens again. `leave` writes what Back needs.
  useEffect(() => {
    if (Object.values(raw).some((value) => value !== undefined))
      void navigate({ to: "/tools", search: {}, replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `raw` is a new object on every render; the key says it.
  }, [linkKey, navigate]);

  const toolkits = useMemo<ToolkitView[]>(
    () => (supported ? items.map(toolkitView) : []),
    [supported, items],
  );
  // The search reads thousands of example phrases once: a few toolkits at a time, before the first letter is typed.
  useEffect(
    () =>
      staggerEffects(
        Array.from({ length: Math.ceil(toolkits.length / 3) }, (_, i) => ({
          run: () => prepareSearch(toolkits.slice(i * 3, i * 3 + 3)),
        })),
        { gapMs: 40 },
      ),
    [toolkits],
  );
  const byId = useMemo(() => new Map(toolkits.map((t) => [t.id, t])), [toolkits]);
  const installedIds = useMemo(() => items.map((item) => item.id), [items]);
  const counts = useMemo(() => countTools(toolkits), [toolkits]);
  const live = useToolsLive(supported, items, Object.keys(state.installed).sort().join(","));
  const { health, usage, reliability, recent, now, online, loadHealth, loadRuns } = live;
  /** The list was read (an empty one counts): before that no number on the page is a fact. */
  const listRead = toolkits.length > 0 || (supported && !loading && !error);
  const setupCount = toolkits.filter((t) => needsSetup(health[t.id])).length;
  const tiersReading = toolkits.some((t) => t.tierPending);
  const nameOf = useCallback((id: string) => byId.get(id)?.name ?? id, [byId]);
  const approvals = useToolApprovals();
  const problems = useMemo(
    () => attentionItems(toolkits, health, reliability),
    [toolkits, health, reliability],
  );

  const matches = (t: ToolkitView, status: ToolStatus) =>
    status === "setup"
      ? needsSetup(health[t.id])
      : status === "pinned"
        ? pinned.has(t.id)
        : matchesStatus(t, status);
  const rows = sortToolkits(
    toolkits.filter(
      (t) =>
        matches(t, filters.status) &&
        (filters.category === "all" || t.category === filters.category) &&
        (filters.source === "all" ||
          (filters.source === "builtin" ? t.origin === "app" : t.origin === "workspace")) &&
        matchesRisk(t, filters.risk) &&
        matchesQuery(t, deferredQuery),
    ),
    sort,
    usage,
    pinned,
  );
  const categories = useMemo(
    () => [...new Set(toolkits.map((t) => t.category).filter(Boolean))].sort(),
    [toolkits],
  );

  // An old id in a link opens the toolkit that took its place.
  const openRow = open
    ? (byId.get(open.id) ?? toolkits.find((t) => t.aliases.includes(open.id)) ?? null)
    : null;
  const openLost = open !== null && !openRow && supported && !loading && !error;

  const openTool = (id: string, at: ToolDetailSection = "actions", highlight = "") =>
    setOpen({ id, section: at, highlight });

  const selectedRows = toolkits.filter((t) => selected.has(t.id));
  const hiddenSelected = selectedRows.filter((t) => !rows.includes(t)).length;
  const clearSelection = () => setSelected(new Set());
  const select = (ids: string[], checked: boolean) =>
    setSelected((current) => {
      const next = new Set(current);
      for (const id of ids) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });

  const { busyIds, bulkBusy, runPlan, onToolkitSwitch, onActionSwitch, onRestore } =
    useToolSwitches({ toolkits, supported, ask, clearSelection });

  const onRefresh = async () => {
    setRefreshing(true);
    try {
      // Refresh also checks every program and Python module again (health skips its 5-minute cache).
      const [list] = await Promise.all([refresh(), loadHealth(true)]);
      if (list.ok) toast.success("Tool list refreshed.");
      else
        toast.error(list.error || "Could not read the tool folders.", {
          action: { label: "Retry", onClick: () => void onRefresh() },
        });
    } finally {
      setRefreshing(false);
    }
  };

  /** Leaves for another page; Back comes back to this section, filter and tool. */
  const leave = async (go: () => unknown) => {
    await navigate({
      to: "/tools",
      search: parseToolsSearch({
        section,
        status: filters.status === "all" ? "" : filters.status,
        tool: openRow?.id ?? "",
      }),
      replace: true,
    });
    await go();
  };
  const openInstallManager = (catalogId: string) =>
    void leave(() => navigate(installManagerLink(catalogId)));
  const onReview = () => void leave(() => navigate({ to: "/self-management" }));

  /** Install a program a toolkit misses: the owner's yes here is the OK the Install Manager would ask for. */
  const onInstall = (m: ToolMissing) => {
    if (!supported) {
      toast.error(DESKTOP_ONLY);
      return;
    }
    ask({
      title: `Install ${m.name}?`,
      lines: [
        `${m.name} comes from its official source through the Install Manager, which checks it before it runs.`,
        "A program that installs for the whole PC may still show the Windows administrator prompt.",
      ],
      confirmLabel: "Install",
      run: () => {
        // The catalogue id names its Install Manager row (`delta` is listed as `git-delta (diff viewer)`).
        const job = installer.enqueue(installPkgOf(m.catalogId), "install", { consent: true });
        if (!job) {
          toast.error(`Unknown package: ${m.catalogId}. Nothing was queued.`, {
            action: { label: "Open", onClick: () => openInstallManager(m.catalogId) },
          });
          return;
        }
        if (job.phase === "Needs OK") {
          toast.warning("Waiting for your OK in Install Manager", {
            action: { label: "Open", onClick: () => openInstallManager(m.catalogId) },
          });
          return;
        }
        toast.info(`Installing ${m.name}… Follow it in Install Manager.`, {
          action: { label: "Open", onClick: () => openInstallManager(m.catalogId) },
        });
      },
    });
  };

  const test = useToolTest({ toolkits, onInstall, onRan: live.runsChanged });
  const lifecycle = useToolLifecycle({
    refresh,
    refreshUsage: live.loadUsage,
    ask,
    onOpen: (id) => openTool(id),
    onRemoved: (id) => {
      setOpen((current) => (current?.id === id ? null : current));
      select([id], false);
    },
  });
  const bring = useToolImport({ refresh });

  /** Opens a tool on its Test section, with one of its actions and that action's example in the box. */
  const onTestShortcut = (t: ToolkitView, action?: ToolActionView) => {
    test.pick(t.id, action?.name);
    openTool(t.id, "test");
  };

  /** Details › Try: a safe action's example, put in the Test box and run now. */
  const onTry = async (t: ToolkitView, a: ToolActionView) => {
    if (!supported || a.risk !== "safe" || a.sensitive || !a.example) return;
    onTestShortcut(t, a);
    setTrying(a.key);
    try {
      await test.runExample(t, a);
    } finally {
      setTrying(null);
    }
  };

  /** Recent runs › Run again: the action and its example back in the Test box (inputs are never kept). */
  const onRunAgain = (run: ToolRun) => {
    const t = byId.get(run.id);
    if (!t) {
      toast.error(`${run.id} is no longer listed, so it cannot run again.`);
      return;
    }
    const a = t.actions.find((x) => x.name === run.action) ?? (t.single ? t.actions[0] : undefined);
    if (!a) {
      toast.error(`${t.name} has no action “${run.action}” any more.`);
      return;
    }
    onTestShortcut(t, a);
  };

  const onClearRuns = () => {
    const api = toolsBridge();
    if (!api?.clearToolRuns) return;
    ask({
      title: "Clear the tool run history?",
      lines: [
        "Every line of the run log goes: when each tool ran, the decision, the result and the time it took.",
        "Your tools, their switches and their permissions are kept. Inputs and outputs were never stored.",
      ],
      confirmLabel: "Clear history",
      destructive: true,
      run: () => {
        setClearing(true);
        void safeCall("toolpacks:runs-clear", () => api.clearToolRuns?.(), { fallback: null })
          .then((result) => {
            if (!result?.ok) {
              toast.error(result?.error || "The run history could not be cleared.");
              return;
            }
            toast.success("Run history cleared.");
            live.runsChanged();
          })
          .finally(() => setClearing(false));
      },
    });
  };

  const onPin = (t: ToolkitView) =>
    preferences.setField("toolsPinned", togglePinnedTool(prefs.fields["toolsPinned"], t.id));

  /** Details › Ask FRIDAY: chat opens with the question in the box; nothing is sent until the owner sends it. */
  const onAsk = (t: ToolkitView, a?: ToolActionView) =>
    void leave(() => navigate({ to: "/", search: { draft: askPrompt(t, a) } }));

  const onFix = (item: ToolAttentionItem) => {
    const t = byId.get(item.toolId);
    if (item.fix === "install" && item.missing) onInstall(item.missing);
    else if (item.fix === "doctor") void leave(() => navigate({ to: "/doctor" }));
    else if (!t) return;
    else if (item.fix === "test-again") void lifecycle.testAgain(t);
    else if (item.fix === "reset") void lifecycle.resetPause(t);
    else openTool(t.id, item.fix === "write-code" ? "code" : "actions");
  };

  // "/" focuses the search, Esc clears it, and "t" jumps to the Test box while a tool is open. One listener, never
  // while typing in a field.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const field = searchRef.current;
      if (event.key === "Escape" && field && event.target === field && field.value) {
        setFilters((current) => ({ ...current, query: "" }));
        return;
      }
      if (typing(event.target)) return;
      if (event.key === "/") {
        // An open tool covers the list: "/" goes to the search of its actions when it has one.
        const target = open ? document.getElementById("tool-actions-search") : field;
        if (!target) return;
        event.preventDefault();
        target.focus();
      } else if ((event.key === "t" || event.key === "T") && openRow) {
        event.preventDefault();
        if (test.row?.id !== openRow.id) test.pick(openRow.id, open?.highlight);
        setOpen((current) => current && { ...current, section: "test" });
        // After the section renders (a task, not a frame loop of its own).
        window.setTimeout(() => document.getElementById("tool-test-input")?.focus(), 0);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, openRow, test]);

  // Runtime rows follow the live installer store on the desktop; the browser preview shows none.
  const runtimes: RuntimeRow[] = supported
    ? installer
        .entries()
        .filter((entry) => state.probed.includes(entry.pkg))
        .map((entry) => {
          const latest = installer.latestOf(entry);
          return {
            name: entry.pkg,
            installed: state.installed[entry.pkg] ?? null,
            latest,
            outdated: runtimeOutdated(installer.statusOf(entry), latest),
            source: entry.source,
            size: entry.size,
            kind: entry.category,
          };
        })
    : [];
  const runtimeUpdates = runtimes.filter((r) => r.outdated).length;

  const onRuntime = (rt: RuntimeRow) => {
    if (!supported) {
      toast.error(DESKTOP_ONLY);
      return;
    }
    const action: JobAction = rt.installed ? (rt.outdated ? "update" : "repair") : "install";
    const job = installer.enqueue(rt.name, action);
    if (!job) {
      toast.error(`Unknown package: ${rt.name}. Nothing was queued.`);
      return;
    }
    const follow = { label: "Open", onClick: () => openInstallManager(rt.name) };
    if (job.phase === "Needs OK") {
      toast.warning("Waiting for your OK in Install Manager", { action: follow });
      return;
    }
    toast.info(
      `${action === "install" ? "Installing" : action === "update" ? "Updating" : "Reinstalling"} ${rt.name}… Follow it in Install Manager.`,
      { action: follow },
    );
  };

  const scanRuntimes = () => {
    if (!supported) {
      toast.error(DESKTOP_ONLY);
      return;
    }
    installer.scanAll();
    toast.info("Scanning installed runtimes…");
  };

  const showStatus = (status: ToolStatus) => {
    setSection("tools");
    setFilters((current) =>
      current.status === status && section === "tools"
        ? { ...current, status: "all" }
        : { ...NO_FILTERS, status },
    );
  };
  const statusTab = (key: ToolStatus, label: string) => ({ key, label });
  const countOf = (status: ToolStatus) => toolkits.filter((t) => matches(t, status)).length;
  const listError = !error ? null : toolkits.length ? (
    // The rows below are still the last ones read, so the reason is one line above them, not a page of its own.
    <p
      role="alert"
      className="mb-3 flex flex-wrap items-center gap-2 rounded-ctl border border-destructive/40 bg-destructive/5 px-3 py-1.5 text-xs text-destructive"
    >
      The tool list could not be read again. The rows below are the last ones read.
      <Button size="sm" variant="outline" disabled={refreshing} onClick={() => void onRefresh()}>
        Retry
      </Button>
    </p>
  ) : (
    <ErrorState
      title="Your tools could not be listed"
      error={error}
      onRetry={() => void onRefresh()}
    />
  );

  return (
    <AppShell
      title="Tools & Runtimes"
      subtitle="What FRIDAY is allowed to do, and what it keeps installed for you"
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <ToolSettingsTransfer
            toolkits={toolkits}
            pinned={pinnedList}
            onPinned={(ids) => preferences.setField("toolsPinned", ids.join(","))}
            onDone={() => void refresh()}
            ask={ask}
            supported={supported}
          />
          <Button
            size="sm"
            variant="outline"
            disabled={!supported || refreshing}
            onClick={() => onRefresh()}
          >
            {refreshing ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <RefreshCw className="size-4" />
            )}
            Refresh
          </Button>
        </div>
      }
    >
      <div className="space-y-3">
        <ToolsSummary
          counts={listRead ? counts : null}
          shown={countOf}
          setupCount={listRead && Object.keys(health).length ? setupCount : null}
          runsToday={usage ? usage.today : null}
          status={section === "tools" ? filters.status : null}
          onStatus={showStatus}
          onActivity={() => setSection("activity")}
        />
        <ToolsAttention
          items={problems}
          approvals={approvals}
          supported={supported}
          isBusy={(item) =>
            lifecycle.working(item.toolId, "test") || lifecycle.working(item.toolId, "reset")
          }
          onFix={onFix}
          onOpen={(id) => openTool(id)}
          onReview={onReview}
        />
        {openLost ? (
          <p
            role="alert"
            className="flex flex-wrap items-center gap-2 rounded-ctl border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning"
          >
            {open?.id} is not on this PC. It may have been removed or renamed.
            <Button
              size="sm"
              variant="ghost"
              className="h-6 px-2 text-note"
              onClick={() => setOpen(null)}
            >
              Dismiss
            </Button>
          </p>
        ) : null}
        {supported ? <ToolJobsPanel nameOf={nameOf} now={now} /> : null}

        <ToolsTabs
          value={section}
          onChange={setSection}
          badges={{
            tools: {
              ...(listRead ? { count: counts.toolkits } : {}),
              ...(counts.attention || setupCount
                ? { warning: `${counts.attention} need attention, ${setupCount} need setup` }
                : {}),
            },
            create: approvals.length ? { warning: "a tool waits for your approval" } : {},
            activity: usage ? { count: usage.today } : {},
            runtimes: runtimeUpdates ? { count: runtimeUpdates } : {},
          }}
        />

        <div
          role="tabpanel"
          id="tools-panel"
          aria-labelledby={`tools-tab-${section}`}
          className="space-y-4"
        >
          {section === "tools" ? (
            <HudPanel
              title="Tool permissions"
              hint={
                listRead
                  ? `${rows.length} shown · ${counts.toolkits} toolkits · ${counts.actions} actions · ${counts.installed} added by you`
                  : "risk gated"
              }
              // The toolbar inside sticks to the top while the list scrolls; a clipped panel would hold it.
              className="overflow-visible"
            >
              {supported && toolkits.length ? (
                <ToolsToolbar
                  filters={filters}
                  onFilters={(patch) => setFilters((current) => ({ ...current, ...patch }))}
                  sort={sort}
                  onSort={setSort}
                  searchRef={searchRef}
                  statuses={[
                    statusTab("all", `All (${toolkits.length})`),
                    statusTab("on", `On (${countOf("on")})`),
                    statusTab("asks", `Asks (${countOf("asks")})`),
                    statusTab("off", `Off (${countOf("off")})`),
                    statusTab("attention", `Needs attention (${counts.attention})`),
                    statusTab("setup", `Needs setup (${setupCount})`),
                    statusTab("pinned", `Pinned (${countOf("pinned")})`),
                  ]}
                  sources={{
                    builtin: counts.toolkits - counts.installed,
                    installed: counts.installed,
                  }}
                  categories={[
                    { key: "all", label: "All categories" },
                    ...categories.map((key) => {
                      const inCategory = toolkits.filter((t) => t.category === key);
                      const setup = inCategory.filter((t) => needsSetup(health[t.id])).length;
                      return {
                        key,
                        label: `${key} (${inCategory.length}${setup ? `, ${setup} to set up` : ""})`,
                      };
                    }),
                  ]}
                />
              ) : null}
              {supported && toolkits.length ? (
                <ToolBulkBar
                  shown={rows.length}
                  selected={selectedRows.length}
                  hidden={hiddenSelected}
                  allShownSelected={rows.length > 0 && rows.every((t) => selected.has(t.id))}
                  onSelectShown={(checked) =>
                    select(
                      rows.map((t) => t.id),
                      checked,
                    )
                  }
                  onClearSelection={clearSelection}
                  onBulk={(kind) => {
                    const ticked = kind === "on-selected" || kind === "off-selected";
                    runPlan(
                      kind,
                      ticked ? selectedRows : toolkits,
                      null,
                      ticked ? hiddenSelected : 0,
                    );
                  }}
                  onRestore={onRestore}
                  busy={bulkBusy}
                  disabled={busyIds.size > 0 || loading}
                  safeWaiting={tiersReading}
                />
              ) : null}

              {!supported ? (
                <EmptyState
                  icon={Wrench}
                  title="Tools run in the desktop app"
                  hint="Open FRIDAY on your PC to see, switch on and add tools."
                />
              ) : loading ? (
                <LoadingState label="Reading your tool folders…" rows={4} />
              ) : error && !toolkits.length ? (
                listError
              ) : (
                <div className="mt-3">
                  {/* A list that could not be read again keeps the rows it had, with the reason above them. */}
                  {listError}
                  {rows.length ? (
                    <ToolkitTable
                      rows={rows}
                      query={deferredQuery}
                      health={health}
                      reliability={reliability}
                      usage={usage}
                      online={online}
                      now={now}
                      pinned={pinned}
                      selected={selected}
                      busyIds={busyIds}
                      bulkBusy={bulkBusy !== null}
                      testing={test.running !== null}
                      openId={openRow?.id ?? null}
                      supported={supported}
                      lifecycle={lifecycle}
                      onSelect={(id, checked) => select([id], checked)}
                      onPin={onPin}
                      onInstall={onInstall}
                      onToolkitSwitch={onToolkitSwitch}
                      onOpen={(t, a) => openTool(t.id, "actions", a?.name)}
                      onClose={() => setOpen(null)}
                      onTest={onTestShortcut}
                    />
                  ) : (
                    <EmptyState
                      icon={Wrench}
                      title={
                        toolkits.length ? "No tools match this filter." : "No tools installed yet"
                      }
                      hint={
                        toolkits.length
                          ? "Change the filters or the search."
                          : "Add one: marketplace, zip, folder, git clone, or write your own."
                      }
                      action={
                        toolkits.length && isFiltered(filters) ? (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setFilters(NO_FILTERS);
                              searchRef.current?.focus();
                            }}
                          >
                            Clear filters
                          </Button>
                        ) : (
                          <Button size="sm" variant="outline" onClick={() => setSection("create")}>
                            Add a tool
                          </Button>
                        )
                      }
                    />
                  )}
                </div>
              )}
            </HudPanel>
          ) : null}

          {section === "create" ? (
            <>
              <AddToolPanel
                supported={supported}
                installedIds={installedIds}
                toolkits={toolkits}
                refresh={refresh}
                bring={bring}
                nameOf={nameOf}
                onOpen={(id) => openTool(id, byId.get(id)?.draft ? "code" : "about")}
              >
                <CustomToolDialog
                  taken={new Map(toolkits.map((t) => [t.id, t.name]))}
                  onDone={async (id) => {
                    await refresh();
                    if (id) openTool(id);
                  }}
                />
              </AddToolPanel>
              <CreateToolPanel
                supported={supported}
                categories={categories}
                toolkits={toolkits}
                test={test}
                testBox={!openRow}
                onOpen={(id) => openTool(id)}
                refresh={refresh}
              />
            </>
          ) : null}

          {section === "activity" ? (
            supported ? (
              <ToolRunsPanel
                runs={recent ? recent.slice(0, RECENT_RUNS) : null}
                error={live.recentError}
                now={now}
                nameOf={nameOf}
                onRetry={() => void loadRuns()}
                onRunAgain={onRunAgain}
                onClear={onClearRuns}
                clearing={clearing}
                canClear={typeof toolsBridge()?.clearToolRuns === "function"}
              />
            ) : (
              <EmptyState
                icon={Wrench}
                title="The run log is kept by the desktop app"
                hint="Open FRIDAY on your PC to see what each tool did."
              />
            )
          ) : null}

          {section === "runtimes" ? (
            <RuntimesPanel
              supported={supported}
              runtimes={runtimes}
              scanning={state.scanning}
              jobFor={(pkg) => [...state.jobs].reverse().find((job) => job.pkg === pkg)}
              onScan={scanRuntimes}
              onRuntime={onRuntime}
              onOpenInstallManager={() => void leave(() => navigate({ to: "/install-manager" }))}
            />
          ) : null}
        </div>
      </div>

      {openRow && open ? (
        <ToolDetails
          key={`details:${openRow.id}`}
          tool={openRow}
          section={open.section}
          onSection={(next) => {
            if (next === "test" && test.row?.id !== openRow.id)
              // The action a search or a link pointed at is the one to test.
              test.pick(openRow.id, open.highlight);
            setOpen((current) => current && { ...current, section: next });
          }}
          onClose={() => setOpen(null)}
          supported={supported}
          busy={bulkBusy !== null || busyIds.has(openRow.id)}
          pinned={pinned.has(openRow.id)}
          onPin={() => onPin(openRow)}
          runsVersion={live.runsVersion}
          highlight={open.highlight}
          onToggleAction={(a, next) => onActionSwitch(openRow, a, next)}
          onToolkitSwitch={() => onToolkitSwitch(openRow)}
          health={health[openRow.id]}
          reliability={reliability}
          online={online}
          onInstall={onInstall}
          onOpenInstallManager={openInstallManager}
          onAsk={(a) => onAsk(openRow, a)}
          test={test}
          onTryAction={supported ? (a) => void onTry(openRow, a) : undefined}
          trying={trying}
          lifecycle={lifecycle}
          unsavedCode={unsaved[openRow.id]}
          onUnsavedCode={(code) =>
            setUnsaved(({ [openRow.id]: _old, ...rest }) =>
              code === undefined ? rest : { ...rest, [openRow.id]: code },
            )
          }
          onEdit={setEditing}
          onReview={onReview}
          refresh={refresh}
        />
      ) : null}
      {editing ? (
        <CustomToolDialog
          key={`edit:${editing.id}`}
          edit={editing}
          taken={new Map(toolkits.map((t) => [t.id, t.name]))}
          onClose={() => setEditing(null)}
          onDone={async (id) => {
            if (id) setUnsaved(({ [id]: _saved, ...rest }) => rest);
            await refresh();
          }}
        />
      ) : null}
      <ConfirmDialog pending={pending} onClose={closeQuestion} />
    </AppShell>
  );
}
