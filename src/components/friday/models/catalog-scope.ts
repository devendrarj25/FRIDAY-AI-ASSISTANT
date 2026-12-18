/**
 * One catalogue list with its own search, filters and paging. The Models page
 * shows the catalogue in three places (Installed models, Get models, Browse
 * cloud catalogue); each mounts a scope, so typing in one never filters another.
 * The list blocks read the scope through `useCatalogScope()`.
 */
import {
  createContext,
  createElement,
  useContext,
  useDeferredValue,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { desktopApi } from "@/lib/friday/desktop";
import { checkSupport, modelCatalog, type ModelCategory } from "@/lib/friday/model-catalog";
import {
  arrangeByFit,
  firstPage,
  modalityOf,
  onlineFit,
  type FitFilter,
} from "@/lib/friday/model-sections";
import { models as engine } from "@/lib/friday/models-engine";
import { useModelsPage } from "./use-models-page";

/**
 * installed = what is on this PC, local = every local model to get, cloud = the cloud catalogue,
 * all = both places with a Place filter (the one list that spans local and cloud).
 */
export type CatalogScopeName = "installed" | "local" | "cloud" | "all";

function useCatalogScopeState(scope: CatalogScopeName) {
  const { state, statuses } = useModelsPage();
  const [place, setPlace] = useState<"all" | "local" | "cloud">("all");
  const kind: "all" | "local" | "cloud" =
    scope === "all" ? place : scope === "cloud" ? "cloud" : "local";
  const tab: "catalog" | "installed" = scope === "installed" ? "installed" : "catalog";
  const [category, setCategory] = useState<"all" | ModelCategory>("all");
  const [modality, setModality] = useState("all");
  const [query, setQuery] = useState("");
  // Local models that cannot run on this PC stay out of the list until asked for.
  const [fit, setFit] = useState<FitFilter>("runs");
  // Filtering a long list follows typing at low priority, so the field never lags.
  const deferredQuery = useDeferredValue(query);
  const [catalogPages, setCatalogPages] = useState(1);
  const [catalogStamp, setCatalogStamp] = useState("");
  const [foundPages, setFoundPages] = useState(1);
  const [foundStamp, setFoundStamp] = useState("");

  const pool = useMemo(() => modelCatalog.filter((m) => kind === "all" || m.kind === kind), [kind]);

  const { filtered, tooBig } = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    const matching = pool.filter((m) => {
      if (category !== "all" && m.category !== category) return false;
      if (modality !== "all" && modalityOf(m).key !== modality) return false;
      if (tab === "installed" && statuses.get(m.id) === "Not installed") return false;
      if (!q) return true;
      return `${m.name} ${m.provider} ${m.category} ${m.params} ${m.format} ${m.license}`
        .toLowerCase()
        .includes(q);
    });
    // What is installed always stays; the rest is ordered by how well it runs here.
    const arranged = arrangeByFit(matching, (m) => checkSupport(m, state.system).level, {
      fit: tab === "installed" ? "all" : fit,
      measured: Boolean(state.system.probedAt),
      installed: (m) => Boolean(state.installed[m.id]) && m.kind === "local",
    });
    return { filtered: arranged.shown, tooBig: arranged.hidden };
  }, [pool, deferredQuery, category, modality, tab, statuses, fit, state.system, state.installed]);

  const catalogKey = `${query}\u001f${kind}\u001f${category}\u001f${modality}\u001f${tab}\u001f${fit}`;
  const foundKey = `${state.discoveryAt ?? 0}:${state.discovered.length}`;
  const catalogWindow = firstPage(filtered, (catalogStamp === catalogKey ? catalogPages : 1) * 40);
  const foundArranged = useMemo(
    () =>
      arrangeByFit(state.discovered, (d) => onlineFit(d, state.system).level, {
        fit,
        measured: Boolean(state.system.probedAt),
        installed: (d) => engine.isDiscoveredInstalled(d),
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- localTags is the scan the installed state reads
    [state.discovered, state.system, state.localTags, fit],
  );
  const foundWindow = firstPage(
    foundArranged.shown,
    (foundStamp === foundKey ? foundPages : 1) * 40,
  );

  // Nothing in the catalogue matches what was typed: look online without another click.
  // Only the Get models list does this, so Installed and the cloud list never start a search.
  useEffect(() => {
    if (scope !== "local") return;
    const text = deferredQuery.trim();
    if (text.length < 3 || filtered.length > 0 || state.discovering) return;
    if (!desktopApi()?.searchModels) return;
    const timer = window.setTimeout(() => void engine.discover(text), 700);
    return () => window.clearTimeout(timer);
  }, [scope, deferredQuery, filtered.length, state.discovering]);

  return {
    scope,
    tab,
    kind,
    setKind: setPlace,
    /** Rows in this list before any search or filter. */
    poolSize: pool.length,
    category,
    setCategory,
    modality,
    setModality,
    query,
    setQuery,
    fit,
    setFit,
    setCatalogPages,
    catalogStamp,
    setCatalogStamp,
    setFoundPages,
    foundStamp,
    setFoundStamp,
    filtered,
    tooBig,
    catalogKey,
    foundKey,
    catalogWindow,
    foundArranged,
    foundWindow,
  };
}

export type CatalogScopeValue = ReturnType<typeof useCatalogScopeState>;

const CatalogScopeContext = createContext<CatalogScopeValue | null>(null);

/** Gives the list blocks below it their own search, filters and paging. */
export function CatalogScope({
  scope,
  children,
}: {
  scope: CatalogScopeName;
  children: ReactNode;
}) {
  const value = useCatalogScopeState(scope);
  return createElement(CatalogScopeContext.Provider, { value }, children);
}

export function useCatalogScope(): CatalogScopeValue {
  const value = useContext(CatalogScopeContext);
  if (!value) throw new Error("useCatalogScope needs a CatalogScope above it");
  return value;
}
