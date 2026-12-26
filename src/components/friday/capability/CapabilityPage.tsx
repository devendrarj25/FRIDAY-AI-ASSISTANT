/**
 * The one page of every kind of capability: tools, plugins, skills, agents, workflows and modules. The order is the same
 * everywhere: the numbers, what waits for the owner, the tabs, then the list with its toolbar, or adding and creating,
 * or what ran, or a section of the kind's own. A page is its config (capability-config.ts) and nothing else.
 */
import { Suspense, lazy } from "react";
import {
  History,
  Loader2,
  PackagePlus,
  PowerOff,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  ToggleLeft,
  ToggleRight,
} from "lucide-react";
import { AppShell } from "@/components/friday/AppShell";
import { ConfirmDialog } from "@/components/friday/install/ConfirmDialog";
import { ErrorState } from "@/components/friday/PageStates";
import {
  SectionPageTabs,
  SectionPanel,
  type SectionBadge,
} from "@/components/friday/SectionPageTabs";
import type { Tone } from "@/components/friday/tones";
import { EmptyState, HudPanel, LoadingState } from "@/components/friday/ui";
import { Button } from "@/components/ui/button";
import { navLabel } from "@/lib/friday/navigation";
import type { CapabilityStatusKey } from "@/lib/friday/section-link";
import { needsSetup, type AttentionFix, type BulkKind } from "../tools/tool-model";
import { AddPanel } from "./AddPanel";
import { BulkBar, type BulkAction } from "./BulkBar";
import { CapabilityDetails } from "./CapabilityDetails";
import { CapabilityTable } from "./CapabilityTable";
import { CapabilityToolbar, type FilterSelect } from "./CapabilityToolbar";
import type { CapabilityConfig, Page } from "./capability-config";
import { isFilteredBy } from "./capability-filters";
import { CreatePanel } from "./CreatePanel";
import { JobsPanel } from "./JobsPanel";
import { RunsPanel, RECENT_RUNS } from "./RunsPanel";
import { SettleStrip, type SettleItem } from "./SettleStrip";
import { SummaryTiles, type SummaryTile } from "./SummaryTiles";
import { TestPanel } from "./TestPanel";
import { useCapabilityPage, type CapabilityPageState } from "./use-capability-page";
import { WordsContext, aWord } from "./words";

// The general importer (any file, folder or repository) is a large module: it is fetched with the section it is in.
const ImportBar = lazy(() =>
  import("@/components/friday/ImportBar").then((m) => ({ default: m.ImportBar })),
);

const FIX_LABEL: Record<AttentionFix, string> = {
  "test-again": "Test again",
  "write-code": "Write code",
  read: "Read it",
  install: "Install",
  doctor: "Open Doctor",
  reset: "Clear the pause",
};

const STATUS_LABEL: Record<CapabilityStatusKey, string> = {
  all: "All",
  on: "On",
  asks: "Asks",
  off: "Off",
  attention: "Needs attention",
  setup: "Needs setup",
  pinned: "Pinned",
};

const nothing = () => undefined;

export function CapabilityPage<X = undefined>({ config }: { config: CapabilityConfig<X> }) {
  return (
    <WordsContext.Provider value={config.words}>
      <PageBody config={config} />
    </WordsContext.Provider>
  );
}

/** The numbers at the top. Each one is what its press shows: a status of the list, or Activity. */
function tilesOf(page: CapabilityPageState, listOpen: boolean, toSettle: boolean): SummaryTile[] {
  const { words, counts, listRead, health, setupCount, runsToday, filters } = page;
  const parts = words.part !== words.unit;
  const status = (
    key: CapabilityStatusKey,
    value: number | null,
    state: string,
    tone: Tone,
  ): SummaryTile => ({
    key,
    label: STATUS_LABEL[key],
    value,
    state,
    tone,
    on: listOpen && filters.status === key,
    does: `Show these ${words.many}`,
    onPress: () => page.showStatus(key),
  });
  const read = (key: CapabilityStatusKey) => (listRead ? page.countOf(key) : null);
  const setup = listRead && Object.keys(health).length ? setupCount : null;
  return [
    status(
      "on",
      read("on"),
      parts ? `${counts.on} safe ${words.parts}` : "run by themselves",
      "accent",
    ),
    status(
      "asks",
      read("asks"),
      parts ? `${counts.asks} ask you first` : "ask you first",
      "warning",
    ),
    status("off", read("off"), parts ? `${counts.off} ${words.parts} off` : "not used", "muted"),
    status(
      "attention",
      listRead ? counts.attention : null,
      // Beside a To settle strip with something in it, "all fine" would be untrue: this number counts failed checks.
      counts.attention ? "failed a check" : toSettle ? "no failed check" : "all fine",
      counts.attention ? "destructive" : "muted",
    ),
    // Other kinds say what they miss in the listing itself; when none says anything there is no number to wait for.
    ...(setup === null && page.kind !== "tools" && listRead
      ? []
      : [
          status(
            "setup",
            setup,
            setup ? (parts ? "a program to install" : "something is missing") : "all ready",
            setup ? "warning" : "muted",
          ),
        ]),
    {
      key: "runs",
      label: "Runs today",
      value: runsToday,
      state: "from the run log",
      tone: "muted",
      does: "Open Activity",
      onPress: () => page.setSection("activity"),
    },
  ];
}

function settleOf(page: CapabilityPageState): SettleItem[] {
  return [
    ...page.approvals.map((item) => ({
      id: item.id,
      text: `Waiting for your approval: ${item.title}`,
      tone: "approval" as const,
      action: { label: "Review", run: page.review },
    })),
    ...page.problems.map((item) => {
      const busy =
        page.lifecycle.working(item.toolId, "test") || page.lifecycle.working(item.toolId, "reset");
      return {
        id: item.id,
        text: item.text,
        detail: item.detail,
        tone: item.tone,
        action: {
          label: FIX_LABEL[item.fix],
          busy,
          disabled: !page.supported,
          run: () => page.fix(item),
        },
        ...(item.toolId && item.fix !== "read" && item.fix !== "write-code"
          ? { why: () => page.openItem(item.toolId) }
          : {}),
      };
    }),
  ];
}

function PageBody<X>({ config }: { config: CapabilityConfig<X> }) {
  const { kind, words, address, icon: Icon } = config;
  const state = useCapabilityPage(config);
  const useExtra = config.useExtra ?? (nothing as unknown as (page: CapabilityPageState) => X);
  const extra = useExtra(state);
  const own = config.selects ?? [];
  const whole: Page<X> = { ...state, extra };
  const page: Page<X> = {
    ...whole,
    shown: state.shown.filter((row) =>
      own.every((select) => {
        const value = state.filters.own[select.key] ?? "all";
        return value === "all" || select.match(row, value, whole);
      }),
    ),
  };
  const { rows, shown, supported, loading, error, listRead, filters, counts, section } = page;
  const listSection = address.defaultSection;
  const { switches, lifecycle, test } = page;
  const tiersReading = rows.some((row) => row.tierPending);

  const settle = [...settleOf(page), ...(config.settle?.(page) ?? [])];
  const tiles = tilesOf(page, section === listSection, settle.length > 0);
  const statuses = address.statuses.map((key) => ({
    key,
    label: `${STATUS_LABEL[key]} (${
      key === "all"
        ? rows.length
        : key === "attention"
          ? counts.attention
          : key === "setup"
            ? page.setupCount
            : page.countOf(key)
    })`,
  }));
  const selects: FilterSelect[] = [
    ...own.map((select) => ({
      label: select.label,
      value: filters.own[select.key] ?? "all",
      options: select.options(rows, page),
      onChange: (value: string) =>
        page.setFilters({ own: { ...filters.own, [select.key]: value } }),
    })),
    {
      label: "Source",
      value: filters.source,
      options: [
        { key: "all", label: "Any source" },
        { key: "builtin", label: `Built-in (${rows.length - counts.installed})` },
        { key: "installed", label: `Installed (${counts.installed})` },
      ],
      onChange: (source) => page.setFilters({ source }),
    },
    {
      label: "Risk",
      value: filters.risk,
      options: [
        { key: "all", label: "Any risk" },
        { key: "safe", label: "Safe" },
        { key: "write", label: "Write" },
        { key: "exec", label: "Exec" },
      ],
      onChange: (risk) => page.setFilters({ risk }),
    },
    {
      label: "Sort",
      value: page.sort,
      options: [
        { key: "name", label: "Name" },
        { key: "used", label: "Most used" },
        { key: "recent", label: "Recently used" },
      ],
      onChange: page.setSort,
    },
  ];

  const ticked = rows.filter((row) => page.selected.has(row.id));
  const hidden = ticked.filter((row) => !shown.includes(row)).length;
  const bulk = (kindOf: BulkKind) => () => {
    const some = kindOf === "on-selected" || kindOf === "off-selected";
    switches.runPlan(kindOf, some ? ticked : rows, null, some ? hidden : 0);
  };
  const bulkActions: BulkAction[] = [
    {
      key: "on-selected",
      label: "Turn on selected",
      icon: ToggleRight,
      ticked: true,
      main: true,
      run: bulk("on-selected"),
    },
    {
      key: "off-selected",
      label: "Turn off selected",
      icon: ToggleLeft,
      ticked: true,
      run: bulk("off-selected"),
    },
    ...(config.allSafe
      ? [
          {
            key: "on-safe",
            label: "Turn on all safe",
            icon: ShieldCheck,
            apart: true,
            title: `Turns on every safe ${words.part}; the ones that change things or run programs are left as they are`,
            run: bulk("on-safe"),
            ...(tiersReading
              ? { waits: "Reading kernel tiers… Turn on all safe waits until they arrive" }
              : {}),
          },
        ]
      : []),
    {
      key: "off-all",
      label: "Turn off all",
      icon: PowerOff,
      ...(config.allSafe ? {} : { apart: true }),
      title: `Turns off every ${words.part}`,
      run: bulk("off-all"),
    },
    {
      key: "restore",
      label: "Restore defaults",
      icon: RotateCcw,
      end: true,
      title: `Every ${words.unit} back to how FRIDAY ships it`,
      run: switches.onRestore,
    },
  ];

  const ownSection = config.sections?.[section];
  const badges: Record<string, SectionBadge> = {
    [listSection]: {
      ...(listRead ? { count: rows.length } : {}),
      ...(counts.attention || page.setupCount
        ? {
            warning: [
              counts.attention
                ? `${counts.attention} ${counts.attention === 1 ? "needs" : "need"} attention`
                : "",
              page.setupCount
                ? `${page.setupCount} ${page.setupCount === 1 ? "needs" : "need"} setup`
                : "",
            ]
              .filter(Boolean)
              .join(", "),
          }
        : {}),
    },
    create: page.approvals.length ? { warning: `a ${words.one} waits for your approval` } : {},
    activity: typeof page.runsToday === "number" ? { count: page.runsToday } : {},
    ...Object.fromEntries(
      Object.entries(config.sections ?? {}).map(([key, part]) => [key, part.badge?.(page) ?? {}]),
    ),
  };
  const icons = {
    [listSection]: Icon,
    create: PackagePlus,
    activity: History,
    ...Object.fromEntries(
      Object.entries(config.sections ?? {}).map(([key, part]) => [key, part.icon]),
    ),
  };

  const listError = !error ? null : rows.length ? (
    // The rows below are still the last ones read, so the reason is one line above them, not a page of its own.
    <p
      role="alert"
      className="mb-3 flex flex-wrap items-center gap-2 rounded-ctl border border-destructive/40 bg-destructive/5 px-3 py-1.5 text-xs text-destructive"
    >
      The {words.one} list could not be read again. The rows below are the last ones read.
      <Button size="sm" variant="outline" disabled={page.refreshing} onClick={() => page.reload()}>
        Retry
      </Button>
    </p>
  ) : (
    <ErrorState
      title={`Your ${words.many} could not be listed`}
      error={error}
      onRetry={() => void page.reload()}
    />
  );
  const desktopOnly = (title: string, hint: string) => (
    <EmptyState icon={Icon} title={title} hint={hint} />
  );

  const list = () => (
    <HudPanel
      title={config.listTitle}
      icon={Icon}
      hint={
        listRead
          ? [
              `${shown.length} shown`,
              `${rows.length} ${words.units}`,
              ...(words.part === words.unit ? [] : [`${counts.actions} ${words.parts}`]),
              `${counts.installed} added`,
            ].join(" · ")
          : "risk gated"
      }
      // The toolbar inside sticks to the top while the list scrolls; a clipped panel would hold it.
      className="overflow-visible"
    >
      {supported && rows.length ? (
        <>
          <CapabilityToolbar
            search={{
              value: filters.query,
              onChange: (query) => page.setFilters({ query }),
              label: `Search ${words.many}`,
              placeholder: config.searchPlaceholder,
              hint: "@mine, @builtin, @on, @off and @failed work as words here",
            }}
            searchRef={page.searchRef}
            selects={selects}
            status={{
              value: filters.status,
              tabs: statuses,
              onChange: (key) => page.setFilters({ status: key as CapabilityStatusKey }),
            }}
            category={{
              value: filters.category,
              tabs: [
                { key: "all", label: "All categories" },
                ...page.categories.map((key) => {
                  const inside = rows.filter((row) => row.category === key);
                  const setup = inside.filter((row) => needsSetup(page.health[row.id])).length;
                  return {
                    key,
                    label: `${key} (${inside.length}${setup ? `, ${setup} to set up` : ""})`,
                  };
                }),
              ],
              onChange: (category) => page.setFilters({ category }),
            }}
            filtered={isFilteredBy(filters)}
            onClear={page.clearFilters}
          />
          <BulkBar
            label={`Turn ${words.many} on or off in bulk`}
            shown={shown.length}
            selected={ticked.length}
            hidden={hidden}
            allShownSelected={shown.length > 0 && shown.every((row) => page.selected.has(row.id))}
            onSelectShown={(checked) =>
              page.select(
                shown.map((row) => row.id),
                checked,
              )
            }
            onClearSelection={page.clearSelection}
            actions={bulkActions}
            busy={switches.bulkBusy}
            disabled={switches.busyIds.size > 0 || loading}
          />
        </>
      ) : null}

      {!supported ? (
        desktopOnly(`${words.Many} run in the desktop app`, config.desktopHint)
      ) : loading ? (
        <LoadingState label={`Reading your ${words.one} folders…`} rows={4} />
      ) : error && !rows.length ? (
        listError
      ) : (
        <div className="mt-3">
          {/* A list that could not be read again keeps the rows it had, with the reason above them. */}
          {listError}
          {shown.length ? (
            <CapabilityTable
              rows={shown}
              icon={Icon}
              columns={(config.columns ?? []).map((column) => ({
                title: column.title,
                cell: (row) => column.cell(row, page),
              }))}
              rowActions={config.rowActions && ((row) => config.rowActions?.(row, page))}
              query={page.query}
              health={page.health}
              reliability={page.reliability}
              usage={page.usage}
              online={page.online}
              now={page.now}
              pinned={page.pinned}
              selected={page.selected}
              busyIds={switches.busyIds}
              bulkBusy={switches.bulkBusy !== null}
              testing={test.running !== null}
              openId={page.openRow?.id ?? null}
              supported={supported}
              lifecycle={lifecycle}
              onSelect={(id, checked) => page.select([id], checked)}
              onPin={page.pin}
              onInstall={page.install}
              onToolkitSwitch={switches.onToolkitSwitch}
              onOpen={(row, action) => page.openItem(row.id, undefined, action?.name)}
              onClose={page.close}
              onTest={(row) => page.testItem(row)}
            />
          ) : (
            <EmptyState
              icon={Icon}
              title={
                rows.length
                  ? `No ${words.many} match this filter.`
                  : `No ${words.many} installed yet`
              }
              hint={
                rows.length
                  ? "Change the filters or the search."
                  : "Add one: marketplace, zip, folder, git clone, or write your own."
              }
              action={
                rows.length ? (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      page.clearFilters();
                      page.searchRef.current?.focus();
                    }}
                  >
                    Clear filters
                  </Button>
                ) : (
                  <Button size="sm" variant="outline" onClick={() => page.setSection("create")}>
                    Add {aWord(words.one)}
                  </Button>
                )
              }
            />
          )}
          {config.listEnd?.(page)}
        </div>
      )}
    </HudPanel>
  );

  const create = () => (
    <>
      <AddPanel
        kind={kind}
        say={config.add}
        supported={supported}
        installedIds={rows.map((row) => row.id)}
        toolkits={rows}
        refresh={page.refresh}
        bring={page.bring}
        nameOf={page.nameOf}
        onOpen={(id) => page.openItem(id, page.byId.get(id)?.draft ? "code" : "about")}
      >
        {config.write?.(page)}
      </AddPanel>
      <CreatePanel
        kind={kind}
        supported={supported}
        categories={config.pickOnCreate ? page.categories : []}
        examples={config.examples ?? []}
        pickRisk={config.pickOnCreate === true}
        onOpen={(id) => page.openItem(id)}
        refresh={page.refresh}
      >
        {page.openRow
          ? null
          : (config.test?.(page, null) ?? (
              <TestPanel test={test} supported={supported} rows={rows} />
            ))}
      </CreatePanel>
      <Suspense fallback={null}>
        <ImportBar target={navLabel(address.path)} />
      </Suspense>
    </>
  );

  const activity = () =>
    supported ? (
      <RunsPanel
        runs={page.recent ? page.recent.slice(0, RECENT_RUNS) : null}
        error={page.recentError}
        now={page.now}
        nameOf={page.nameOf}
        askerOf={page.nameOfAny}
        actionOf={config.actionWords && ((action) => config.actionWords!(action, page))}
        onRetry={() => void page.loadRuns()}
        onRunAgain={page.runAgain}
        onClear={page.clearRuns}
        clearing={page.clearing}
        canClear={page.canClearRuns}
      />
    ) : (
      desktopOnly(
        "The run log is kept by the desktop app",
        `Open FRIDAY on your PC to see what each ${words.one} did.`,
      )
    );

  return (
    <AppShell
      title={config.title}
      subtitle={config.subtitle}
      importStrip={false}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {config.header?.(page)}
          <Button
            size="sm"
            variant="outline"
            disabled={!supported || page.refreshing}
            onClick={() => page.reload()}
          >
            {page.refreshing ? (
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
        <SummaryTiles
          label={`${words.Many} at a glance`}
          tiles={config.tiles?.(tiles, page) ?? tiles}
        />
        <SettleStrip items={settle} />
        {page.openLost ? (
          <p
            role="alert"
            className="flex flex-wrap items-center gap-2 rounded-ctl border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning"
          >
            {page.open?.id} is not on this PC. It may have been removed or renamed.
            <Button size="sm" variant="ghost" className="h-6 px-2 text-note" onClick={page.close}>
              Dismiss
            </Button>
          </p>
        ) : null}
        {supported ? <JobsPanel kind={kind} nameOf={page.nameOf} now={page.now} /> : null}

        <SectionPageTabs
          address={address}
          label={`${words.Many} page sections`}
          value={section}
          onChange={page.setSection}
          icons={icons}
          badges={badges}
        />
        <SectionPanel address={address} value={section}>
          {section === listSection
            ? list()
            : ownSection
              ? ownSection.render(page)
              : section === "create"
                ? create()
                : activity()}
        </SectionPanel>
      </div>

      {page.openRow && page.open ? (
        <CapabilityDetails
          key={`details:${page.openRow.id}`}
          row={page.openRow}
          page={page}
          config={config}
        />
      ) : null}
      {page.editing ? config.edit?.(page.editing, page, page.endEdit) : null}
      <ConfirmDialog pending={page.question} onClose={page.closeQuestion} />
    </AppShell>
  );
}
