/**
 * Everything a capability page knows and does, for any kind: what is listed, filtered, ticked, open and waiting, and
 * every step a button of the page takes. The parts draw it; a page's own parts get the same object.
 */
import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { toast } from "sonner";
import type { Confirm } from "@/components/friday/install/ConfirmDialog";
import { useCapabilities, type CapabilityItem } from "@/lib/friday/capability-trees";
import { staggerEffects } from "@/lib/friday/defer-effect";
import { safeCall } from "@/lib/friday/desktop";
import { listedId } from "@/lib/friday/moved-ids";
import { installer } from "@/lib/friday/installer-engine";
import { preferences } from "@/lib/friday/preferences";
import type { CapabilityStatusKey, SectionAddress } from "@/lib/friday/section-link";
import { useInstaller } from "@/lib/friday/use-installer";
import { usePreferences } from "@/lib/friday/use-preferences";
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
  sortToolkits,
  type ToolActionView,
  type ToolAttentionItem,
  type ToolHealth,
  type ToolMissing,
  type ToolRun,
} from "../tools/tool-model";
import { NO_FILTERS, type CapabilityFilters } from "./capability-filters";
import {
  capabilityView,
  listedHealth,
  pinnedOf,
  togglePinned,
  type CapabilityKind,
  type CapabilityView,
} from "./capability-model";
import type { EditRequest } from "./CodePanel";
import type { Edits } from "./pack-edit";
import { useApprovals } from "./use-approvals";
import { capabilityBridge, useCapabilityLive } from "./use-capability-live";
import { useImport } from "./use-import";
import { useLifecycle } from "./use-lifecycle";
import { DESKTOP_ONLY, useSwitches } from "./use-switches";
import { useTestBox, type InvokeItem } from "./use-test-box";
import type { CapabilityWords } from "./words";

/** What the page's state needs from its config; the parts that only draw are in capability-config.ts. */
export interface PageSetup {
  kind: CapabilityKind;
  words: CapabilityWords;
  /** The page's sections and statuses (`sectionLink`); the first section is the list. */
  address: SectionAddress<string, CapabilityStatusKey, string>;
  /** The section shown when the address names none, where that is not the list. */
  opensOn?: string;
  /** The preferences field that keeps the pins. */
  pinnedField: string;
  /** Main itself asks the owner when this item is switched on (what it wants, in plain words), so the page does not ask too. */
  mainAsks?: (row: CapabilityView) => boolean;
  /** Runs an item for the Test section; without it, the shared run call of main is used. */
  invoke?: InvokeItem;
}

export type OpenItem = {
  id: string;
  /** The tab of its Details. */
  section: string;
  /** The action a search or a link pointed at. */
  highlight: string;
};

/** True while focus is in a field, so the page's keys never take a typed letter. */
const typing = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));

export function useCapabilityPage(config: PageSetup) {
  const { kind, words, address } = config;
  const listSection = address.defaultSection;
  const firstDetail = address.details[0]!.key;
  const navigate = useNavigate();
  const raw = (useSearch({ strict: false, shouldThrow: false }) ?? {}) as Record<string, unknown>;
  const link = address.parse(raw);
  const { supported, loading, error, items, refresh, nameOfAny } = useCapabilities(kind);
  const installed = useInstaller().installed;
  const startSection = config.opensOn ?? listSection;
  const [section, showSection] = useState<string>(startSection);
  const [filters, setAllFilters] = useState<CapabilityFilters>(NO_FILTERS);
  const [sort, setSort] = useState("name");
  // Filtering a long list follows typing at low priority, so the field never lags.
  const query = useDeferredValue(filters.query);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [open, setOpen] = useState<OpenItem | null>(null);
  const [question, setQuestion] = useState<Confirm | null>(null);
  const [editing, setEditing] = useState<EditRequest | null>(null);
  /** Text typed in Code and not saved yet, per item: closing Details never loses it. */
  const [unsaved, setUnsavedMap] = useState<Readonly<Record<string, Edits>>>({});
  const [refreshing, setRefreshing] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [trying, setTrying] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);

  const prefs = usePreferences();
  // The question closes back onto the control it came from, so the keyboard never lands at the top of the page.
  const askedFrom = useRef<HTMLElement | null>(null);
  const ask = (next: Confirm) => {
    askedFrom.current = document.activeElement as HTMLElement | null;
    setQuestion(next);
  };
  const closeQuestion = () => {
    setQuestion(null);
    window.setTimeout(() => {
      if (askedFrom.current?.isConnected) askedFrom.current.focus();
    }, 0);
  };

  // A link (?section=…&item=…&action=…&status=…) is applied once, while rendering.
  const linkKey = JSON.stringify(link);
  const [appliedLink, setAppliedLink] = useState("{}");
  if (appliedLink !== linkKey) {
    setAppliedLink(linkKey);
    if (link.section) showSection(link.section);
    // The bare address: the page's own row in the side bar, or Back to where the page was opened.
    else if (linkKey === "{}") showSection(startSection);
    if (link.status) setAllFilters({ ...NO_FILTERS, status: link.status });
    if (link.item) setOpen({ id: link.item, section: firstDetail, highlight: link.action ?? "" });
  }
  // Applied once, the link leaves the address and only the section stays: the same link pressed again, after the item
  // was closed or the filter changed, is then a new one and opens again. `leave` writes what Back needs.
  const leaving = useRef(false);
  const sectionSearch = (key: string) => address.link({ section: key }).search as never;
  useEffect(() => {
    // On the way out the item has to stay in the address, and cleaning it now would call the page back.
    if (leaving.current) return;
    if (Object.entries(raw).some(([key, value]) => key !== "section" && value !== undefined))
      void navigate({
        to: address.path,
        search: sectionSearch(section),
        replace: true,
        resetScroll: false,
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `raw` is a new object on every render; the key says it.
  }, [linkKey, navigate, address.path]);
  /** Opens a section and writes it in the address, as on every other page, so Back returns to the one before. */
  const setSection = (next: string) => {
    if (next === section) return;
    showSection(next);
    void navigate({ to: address.path, search: sectionSearch(next), resetScroll: false });
  };

  const all = useMemo<CapabilityView[]>(
    () => (supported ? items.filter((item) => !item.hidden).map(capabilityView) : []),
    [supported, items],
  );
  // The search reads thousands of example phrases once: a few items at a time, before the first letter is typed.
  useEffect(
    () =>
      staggerEffects(
        Array.from({ length: Math.ceil(all.length / 3) }, (_, i) => ({
          run: () => prepareSearch(all.slice(i * 3, i * 3 + 3)),
        })),
        { gapMs: 40 },
      ),
    [all],
  );
  const byId = useMemo(() => new Map(all.map((row) => [row.id, row])), [all]);
  const pinnedField = prefs.fields[config.pinnedField];
  // A favourite of a shipped item is still found by the id it had before.
  const pinnedIds = useMemo(
    () => [...new Set(pinnedOf(pinnedField, kind).map((id) => listedId(id, byId)))],
    [pinnedField, kind, byId],
  );
  const pinned = useMemo<ReadonlySet<string>>(() => new Set(pinnedIds), [pinnedIds]);
  const setPinned = (ids: readonly string[]) =>
    preferences.setField(config.pinnedField, ids.join(","));
  const rawById = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);
  const itemOf = useCallback(
    (id: string): CapabilityItem | undefined => rawById.get(id),
    [rawById],
  );
  const counts = useMemo(() => countTools(all), [all]);
  const live = useCapabilityLive(kind, supported, items, Object.keys(installed).sort().join(","));
  const { usage, reliability } = live;
  const health = useMemo<Record<string, ToolHealth>>(() => {
    if (kind === "tools") return live.health;
    const listed = items.flatMap((item) => {
      const own = live.health[item.id] ?? listedHealth(item);
      return own ? [[item.id, own] as const] : [];
    });
    return Object.fromEntries(listed);
  }, [kind, items, live.health]);
  /** The list was read (an empty one counts): before that no number on the page is a fact. */
  const listRead = all.length > 0 || (supported && !loading && !error);
  const setupCount = all.filter((row) => needsSetup(health[row.id])).length;
  const nameOf = useCallback((id: string) => byId.get(id)?.name ?? id, [byId]);
  const approvals = useApprovals(kind);
  const problems = useMemo(
    () => attentionItems(all, health, reliability, words.units),
    [all, health, reliability, words.units],
  );

  const setFilters = (patch: Partial<CapabilityFilters>) =>
    setAllFilters((current) => ({ ...current, ...patch }));
  const clearFilters = () => setAllFilters(NO_FILTERS);
  const matches = (row: CapabilityView, status: CapabilityStatusKey) =>
    status === "setup"
      ? needsSetup(health[row.id])
      : status === "pinned"
        ? pinned.has(row.id)
        : matchesStatus(row, status);
  const countOf = (status: CapabilityStatusKey) => all.filter((row) => matches(row, status)).length;
  /** A tile or a notice opens the list on one status; the same one again shows everything. */
  const showStatus = (status: CapabilityStatusKey) => {
    setSection(listSection);
    setAllFilters((current) =>
      current.status === status && section === listSection
        ? { ...current, status: "all" }
        : { ...NO_FILTERS, status },
    );
  };
  const categories = useMemo(
    () => [...new Set(all.map((row) => row.category).filter(Boolean))].sort(),
    [all],
  );

  // An old id in a link opens the item that took its place.
  const openRow = open
    ? (byId.get(open.id) ?? all.find((row) => row.aliases.includes(open.id)) ?? null)
    : null;
  const openLost = open !== null && !openRow && supported && !loading && !error;
  const openItem = (id: string, at: string = firstDetail, highlight = "") =>
    setOpen({ id, section: at, highlight });
  const close = () => setOpen(null);

  const select = (ids: readonly string[], checked: boolean) =>
    setSelected((current) => {
      const next = new Set(current);
      for (const id of ids) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  const clearSelection = () => setSelected(new Set());
  const switches = useSwitches({
    toolkits: all,
    supported,
    ask,
    clearSelection,
    mainAsks: config.mainAsks,
  });

  const reload = async () => {
    setRefreshing(true);
    try {
      // Refresh also checks every program and Python module again (health skips its 5-minute cache).
      const [list] = await Promise.all([refresh(), live.loadHealth(true)]);
      if (list.ok) toast.success(`${words.One} list refreshed.`);
      else
        toast.error(list.error || `Could not read the ${words.one} folders.`, {
          action: { label: "Retry", onClick: () => void reload() },
        });
    } finally {
      setRefreshing(false);
    }
  };

  /** Leaves for another page; Back comes back to this section, filter and item. */
  const leave = async (go: () => unknown) => {
    const { to, search } = address.link({
      section,
      status: filters.status === "all" ? undefined : filters.status,
      item: openRow?.id,
    });
    leaving.current = true;
    try {
      await navigate({ to, search, replace: true } as never);
      await go();
    } finally {
      leaving.current = false;
    }
  };
  const openInstallManager = (catalogId?: string) =>
    void leave(() =>
      navigate(catalogId ? installManagerLink(catalogId) : { to: "/install-manager" }),
    );
  const review = () =>
    void leave(() =>
      navigate({
        to: "/self-management",
        search: { section: "autonomy", part: "approvals" } as never,
      }),
    );

  /** Install a program an item misses: the owner's yes here is the OK the Install Manager would ask for. */
  const install = (m: ToolMissing) => {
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
        const follow = { label: "Open", onClick: () => openInstallManager(m.catalogId) };
        if (!job) {
          toast.error(`Unknown package: ${m.catalogId}. Nothing was queued.`, { action: follow });
          return;
        }
        if (job.phase === "Needs OK") {
          toast.warning("Waiting for your OK in Install Manager", { action: follow });
          return;
        }
        toast.info(`Installing ${m.name}… Follow it in Install Manager.`, { action: follow });
      },
    });
  };

  const test = useTestBox({
    toolkits: all,
    invoke: config.invoke,
    onInstall: install,
    onRan: live.runsChanged,
  });
  const lifecycle = useLifecycle({
    kind,
    refresh,
    refreshUsage: live.loadUsage,
    ask,
    onOpen: (id) => openItem(id),
    onRemoved: (id) => {
      setOpen((current) => (current?.id === id ? null : current));
      select([id], false);
    },
  });
  const bring = useImport({ kind, refresh });

  /** Another tab of the open Details. */
  const setDetail = (next: string) => {
    if (next === "test" && openRow && test.row?.id !== openRow.id)
      // The action a search or a link pointed at is the one to test.
      test.pick(openRow.id, open?.highlight);
    setOpen((current) => current && { ...current, section: next });
  };
  /** Opens an item on its Test tab, with one of its actions and that action's example in the box. */
  const testItem = (row: CapabilityView, action?: ToolActionView) => {
    test.pick(row.id, action?.name);
    openItem(row.id, "test");
  };
  /** Try: a safe action's example, put in the Test box and run now. */
  const tryAction = async (row: CapabilityView, a: ToolActionView) => {
    if (!supported || a.risk !== "safe" || a.sensitive || !a.example) return;
    testItem(row, a);
    setTrying(a.key);
    try {
      await test.runExample(row, a);
    } finally {
      setTrying(null);
    }
  };
  /** Recent runs › Run again: the action and its example back in the Test box (inputs are never kept). */
  const runAgain = (run: ToolRun) => {
    const row = byId.get(run.id);
    if (!row) {
      toast.error(`${run.id} is no longer listed, so it cannot run again.`);
      return;
    }
    const a =
      row.actions.find((x) => x.name === run.action) ?? (row.single ? row.actions[0] : undefined);
    if (!a) {
      toast.error(`${row.name} has no action “${run.action}” any more.`);
      return;
    }
    testItem(row, a);
  };

  const canClearRuns = typeof capabilityBridge()?.clearToolRuns === "function";
  const clearRuns = () => {
    const api = capabilityBridge();
    if (!api?.clearToolRuns) return;
    ask({
      title: `Clear the ${kind === "tools" ? "tool " : ""}run history?`,
      lines: [
        "Every line of the run log goes, for tools, skills, plugins, agents, workflows and modules: when each one ran, the decision, the result and the time it took.",
        "The kept runs of workflows go with it, with what each step did and Undo; one that still runs or waits for you stays.",
        "What is installed, its switches and its permissions are kept. The log never held inputs or outputs.",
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

  const pin = (row: CapabilityView) =>
    preferences.setField(config.pinnedField, togglePinned(pinnedIds.join(","), kind, row.id));

  /** Chat opens with the words in the box; nothing is sent until the owner sends it. */
  const askWords = (draft: string) => void leave(() => navigate({ to: "/", search: { draft } }));
  const askFriday = (t: CapabilityView, a?: ToolActionView) => askWords(askPrompt(t, a));

  const fix = (item: ToolAttentionItem) => {
    const row = byId.get(item.toolId);
    if (item.fix === "install" && item.missing) install(item.missing);
    else if (item.fix === "doctor") void leave(() => navigate({ to: "/doctor" }));
    else if (!row) return;
    else if (item.fix === "test-again") void lifecycle.testAgain(row);
    else if (item.fix === "reset") void lifecycle.resetPause(row);
    else openItem(row.id, item.fix === "write-code" ? "code" : firstDetail);
  };

  const setUnsaved = (id: string, edits: Edits | undefined) =>
    setUnsavedMap(({ [id]: _old, ...rest }) => (edits ? { ...rest, [id]: edits } : rest));

  // "/" focuses the search, Esc clears it, and "t" jumps to the Test box while an item is open. One listener, never
  // while typing in a field.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const field = searchRef.current;
      if (event.key === "Escape" && field && event.target === field && field.value) {
        setAllFilters((current) => ({ ...current, query: "" }));
        return;
      }
      if (typing(event.target)) return;
      if (event.key === "/") {
        // Open Details cover the list: "/" goes to the search of its actions when it has one.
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

  const page = {
    kind,
    words,
    supported,
    loading,
    error,
    /** The list was read at least once. */
    listRead,
    /** Reads the list again. */
    refresh: refresh as () => Promise<unknown>,
    /** The Refresh button: list, programs and a word about it. */
    reload,
    refreshing,
    /** Every item, and the raw listed record behind one. */
    rows: all,
    itemOf,
    byId,
    nameOf,
    nameOfAny,
    counts,
    categories,
    setupCount,
    countOf,
    ...live,
    health,
    approvals,
    problems,
    section,
    setSection,
    filters,
    setFilters,
    clearFilters,
    showStatus,
    sort,
    setSort,
    query,
    searchRef: searchRef as RefObject<HTMLInputElement | null>,
    selected,
    select,
    clearSelection,
    pinned,
    pinnedIds,
    setPinned,
    pin,
    open,
    openRow,
    openLost,
    openItem,
    setDetail,
    close,
    ask,
    question,
    closeQuestion,
    leave,
    review,
    install,
    openInstallManager,
    switches,
    lifecycle,
    bring,
    test,
    testItem,
    tryAction,
    trying,
    runAgain,
    clearRuns,
    canClearRuns,
    clearing,
    askFriday,
    askWords,
    fix,
    unsaved,
    setUnsaved,
    editing,
    startEdit: setEditing,
    endEdit: () => setEditing(null),
  };

  const shown = sortToolkits(
    all.filter(
      (row) =>
        matches(row, filters.status) &&
        (filters.category === "all" || row.category === filters.category) &&
        (filters.source === "all" ||
          (filters.source === "builtin" ? row.origin === "app" : row.origin === "workspace")) &&
        matchesRisk(row, filters.risk) &&
        matchesQuery(row, query),
    ),
    sort,
    usage,
    pinned,
  );
  return { ...page, shown };
}

export type CapabilityPageState = ReturnType<typeof useCapabilityPage>;
