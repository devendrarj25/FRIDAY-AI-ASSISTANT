/**
 * One catalogue list with its own search, filters and paging. The Models page shows the catalogue in two places (Get
 * models on the Local tab and Browse cloud catalogue on the Cloud tab); each mounts a scope, so typing in one never
 * filters the other. The list blocks read the scope through `useCatalogScope()`. The installed models are not a scope: they
 * have their own list (local/InstalledModels.tsx), and the Chat tab's list is its own too.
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
import type { ModelKind } from "@/lib/friday/model-sections";
import { runnerFor } from "@/lib/friday/model-runners";
import { catalogPool, inModelKind } from "@/lib/friday/models-local";
import { VOICE_IDS } from "./local/voice-ids";
import { useModelsPage } from "./use-models-page";

/** local = every local model to get, cloud = the cloud catalogue. */
export type CatalogScopeName = "local" | "cloud";

/** Rows each Show more adds to a catalogue list. */
export const CATALOG_PAGE = 40;
/** Rows a catalogue list draws before any Show more. */
export const CATALOG_FIRST = 12;

function useCatalogScopeState(scope: CatalogScopeName) {
  const { state, kind: asked } = useModelsPage();
  /** What the owner is looking for; a link can name it (/models?open=get&kind=ears). */
  const [kind, setKind] = useState<ModelKind | "all">(asked ?? "all");
  const [seenAsk, setSeenAsk] = useState(asked);
  if (asked !== seenAsk) {
    setSeenAsk(asked);
    if (asked) setKind(asked);
  }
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

  const pool = useMemo(() => catalogPool(modelCatalog, scope, VOICE_IDS), [scope]);

  const { filtered, unwired, tooBig } = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    const matching = pool.filter((m) => {
      if (scope === "local" && !inModelKind(m, kind)) return false;
      if (category !== "all" && m.category !== category) return false;
      if (modality !== "all" && modalityOf(m).key !== modality) return false;
      if (!q) return true;
      return `${m.name} ${m.provider} ${m.category} ${m.params} ${m.format} ${m.license}`
        .toLowerCase()
        .includes(q);
    });
    // What is installed always stays; the rest is ordered by how well it runs here.
    // A model nothing on this PC runs is no answer to "what can I get": it stands apart, with the reason.
    const stuck = (m: (typeof pool)[number]) =>
      scope === "local" && !state.installed[m.id] && !runnerFor(m).runner;
    const arranged = arrangeByFit(
      matching.filter((m) => !stuck(m)),
      (m) => checkSupport(m, state.system).level,
      {
        fit,
        measured: Boolean(state.system.probedAt),
        installed: (m) => Boolean(state.installed[m.id]) && m.kind === "local",
      },
    );
    return {
      filtered: arranged.shown,
      unwired: matching.filter(stuck),
      tooBig: arranged.hidden,
    };
  }, [scope, pool, kind, deferredQuery, category, modality, fit, state.system, state.installed]);

  const catalogKey = `${query}\u001f${scope}\u001f${kind}\u001f${category}\u001f${modality}\u001f${fit}`;
  const foundKey = `${state.discoveryAt ?? 0}:${state.discovered.length}`;
  const catalogWindow = firstPage(
    filtered,
    CATALOG_FIRST + ((catalogStamp === catalogKey ? catalogPages : 1) - 1) * CATALOG_PAGE,
  );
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
    (foundStamp === foundKey ? foundPages : 1) * CATALOG_PAGE,
  );

  // The public index is asked for the same kind; "all" means chat models, what a plain search is for.
  const searchKind = kind === "all" ? undefined : kind;

  // Nothing in the catalogue matches what was typed: look online without another click.
  // Only the Get models list does this, so the cloud list never starts a search.
  useEffect(() => {
    if (scope !== "local") return;
    const text = deferredQuery.trim();
    if (text.length < 3 || filtered.length > 0 || state.discovering) return;
    if (!desktopApi()?.searchModels) return;
    const timer = window.setTimeout(() => void engine.discover(text, "downloads", searchKind), 700);
    return () => window.clearTimeout(timer);
  }, [scope, deferredQuery, filtered.length, state.discovering, searchKind]);

  return {
    scope,
    /** Rows in this list before any search or filter. */
    poolSize: pool.length,
    kind,
    setKind,
    searchKind,
    /** Known models nothing on this PC runs. */
    unwired,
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
