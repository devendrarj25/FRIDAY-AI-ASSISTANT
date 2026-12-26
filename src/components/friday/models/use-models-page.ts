/**
 * The state the Models page shares between its blocks: everything from
 * `useModels` and the model registry, the open tab and sub-tab, and the
 * numbers derived from them. One provider mounts it once, and each block
 * reads only what it shows through `useModelsPage()`. The catalogue lists
 * keep their own search and filters per list (catalog-scope.tsx).
 */
import {
  createContext,
  createElement,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import { desktopApi } from "@/lib/friday/desktop";
import { checkSupport, modelCatalog, providers, routingTasks } from "@/lib/friday/model-catalog";
import { sourceCount } from "@/lib/friday/model-sources";
import {
  QUALITY_TARGET_LABELS,
  ROUTE_MODE_LABELS,
  ROUTE_STRATEGY_LABELS,
} from "@/lib/friday/model-registry";
import {
  blockById,
  homeOfBlock,
  initialSection,
  isModelKind,
  isModelSection,
  knowledgeLine,
  readSavedSection,
  viewOfLink,
  writeSavedSection,
  type ModelKind,
  type ModelSection,
  type ModelsLink,
  type ModelsSummaryInput,
} from "@/lib/friday/model-sections";
import { isJobActive, jobName, models as engine } from "@/lib/friday/models-engine";
import { useModelRegistry } from "@/lib/friday/use-model-registry";
import { catalogPool, isVoiceStackModel } from "@/lib/friday/models-local";
import { activityPopover } from "@/lib/friday/models-strip";
import { useModels } from "@/lib/friday/use-models";
import { VOICE_IDS } from "./local/voice-ids";

/** Fixed when the page loads, so every "how old is this" line on the page agrees. */
export const modelsPageClock = Date.now();

const POLICY_LABELS: Record<string, string> = {
  "free-only": "Free only",
  "free-preferred": "Free first",
  "allow-paid": "Paid",
  "paid-only": "Paid only",
};

function browserStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** How long a new sub-tab takes to mount, and then to lay out its rows, before its block is brought into view. */
const SETTLE_MS = [60, 500];

/** Brings a block into view without pushing the tab rows off the screen, and puts the keyboard on it. */
function revealBlock(id: string, focus: boolean) {
  const el = document.getElementById(`models-block-${id}`);
  if (!el) return;
  el.scrollIntoView?.({ block: "nearest" });
  if (!focus) return;
  if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "-1");
  el.focus({ preventScroll: true });
}

function useModelsPageState(
  rawLink: ModelsLink | undefined,
  onGo: ((to: ModelsLink) => void) | undefined,
) {
  // Whatever the route hands over is checked again: a section that is not one of the tabs, or a
  // block that does not exist, never reaches the page state.
  const link: ModelsLink = {
    section: isModelSection(rawLink?.section) ? rawLink.section : undefined,
    view: rawLink?.view,
    open: rawLink?.open && homeOfBlock(rawLink.open) ? rawLink.open : undefined,
    kind: isModelKind(rawLink?.kind) ? rawLink.kind : undefined,
  };
  const state = useModels();
  const registry = useModelRegistry();
  // The place an address without a section opens, and the whole place where the page has no address (a test).
  const [own, setOwn] = useState<ModelsLink>(() => {
    const noLocal =
      state.imported.length === 0 &&
      !modelCatalog.some((m) => m.kind === "local" && state.installed[m.id]);
    const noCloud = !providers.some((p) => p.kind === "cloud" && state.providerState[p.id]?.apiKey);
    return {
      section: initialSection({
        saved: readSavedSection(browserStorage()),
        firstRun: noLocal && noCloud,
      }),
    };
  });
  const place = link.section ? link : own;
  const section = place.section!;
  const view = viewOfLink(section, place);
  // Only the newest press brings its block into view, and none does after the page is left.
  const reveals = useRef<number[]>([]);
  const stopReveals = () => {
    reveals.current.forEach((timer) => window.clearTimeout(timer));
    reveals.current = [];
  };
  useEffect(() => stopReveals, []);
  const go = (to: ModelsLink) => {
    stopReveals();
    if (to.section) writeSavedSection(browserStorage(), to.section);
    if (onGo) onGo(to);
    else setOwn(to);
  };
  const setSection = (next: ModelSection) => go({ section: next });
  const setView = (next: string) => go({ section, view: next });
  /** Opens the tab and sub-tab that own a block and brings it into view, also when they are open already. */
  const openBlock = (wanted: string, kind?: ModelKind) => {
    const id = blockById(wanted)?.id ?? wanted;
    const home = homeOfBlock(id);
    if (home && home !== "page") go({ section: home, open: id, ...(kind ? { kind } : {}) });
    reveals.current = SETTLE_MS.map((ms, turn) =>
      window.setTimeout(() => revealBlock(id, turn === 0), ms),
    );
  };
  // A link into the page (/models?section=local&open=get) brings its block into view; `activity` is the popover.
  const linked = link.open;
  useEffect(() => {
    if (!linked) return;
    if (linked === "activity") {
      activityPopover.set(true);
      return;
    }
    const timers = SETTLE_MS.map((ms) => window.setTimeout(() => revealBlock(linked, false), ms));
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [linked]);

  const [routeDraft, setRouteDraft] = useState("");
  const [routePreview, setRoutePreview] = useState("No dry run yet.");
  const [notified, setNotified] = useState<string[]>([]);
  const [catalogueNote, setCatalogueNote] = useState("Catalogue status is not loaded yet.");
  const [catalogueChanges, setCatalogueChanges] = useState<string[]>([]);
  const [knowledgeLines, setKnowledgeLines] = useState<string[]>([]);
  const loadKnowledge = () => {
    const status = desktopApi()?.knowledgeStatus;
    if (!status) return;
    void status()
      .then((rows) => setKnowledgeLines(Array.isArray(rows) ? rows.map(knowledgeLine) : []))
      .catch(() => setKnowledgeLines([]));
  };
  useEffect(loadKnowledge, []);

  useEffect(() => {
    const status = desktopApi()?.catalogueStatus;
    if (!status) return;
    void status()
      .then((row) => {
        if (!row) return;
        setCatalogueNote(row.summary || "Catalogue status is unavailable in this window.");
        setCatalogueChanges(Array.isArray(row.changes) ? row.changes : []);
      })
      .catch(() => setCatalogueNote("Catalogue status is unavailable in this window."));
  }, []);

  useEffect(() => {
    const fresh = state.jobs.filter((j) => !isJobActive(j.phase) && !notified.includes(j.id));
    if (fresh.length === 0) return;
    fresh.forEach((j) => {
      const name = jobName(j);
      if (j.phase === "Done") toast.success(`${name} — ${j.detail}`);
      else if (j.phase === "Failed") toast.error(`${name} failed`, { description: j.error });
      else toast(`${name} cancelled`);
    });
    const ids = fresh.map((j) => j.id);
    queueMicrotask(() => setNotified((prev) => [...prev, ...ids].slice(-60)));
  }, [state.jobs, notified]);

  const statuses = useMemo(() => {
    // statusOf reads the shared registry; these revisions keep it synchronized.
    void state.installed;
    void state.providerState;
    return new Map(
      [...modelCatalog, ...state.ownSpecs].map((m) => [m.id, engine.statusOf(m.id)] as const),
    );
  }, [state.installed, state.providerState, state.ownSpecs]);

  /**
   * What this exact PC can run well today — measured against the detected
   * VRAM/RAM — and what it could run with a bigger card. Both lists only
   * contain models FRIDAY has a real download source for.
   */
  const { recommended, stretch, fitCount } = useMemo(() => {
    // Ears and voices are the Voice tab's: Recommended for this PC lists chat, memory and image models.
    const local = modelCatalog.filter(
      (m) => m.kind === "local" && !isVoiceStackModel(m.id, VOICE_IDS, m.category),
    );
    const fitsAny = local.filter((m) => {
      const level = checkSupport(m, state.system).level;
      return level === "Supported" || level === "Optimal";
    });
    // A model nothing here runs has no source, so it is never recommended (model-runners.ts).
    const downloadable = local.filter((m) => sourceCount(m.id) > 0);
    const fits = downloadable
      .filter((m) => fitsAny.includes(m))
      .sort((a, b) => b.sizeGb - a.sizeGb)
      .slice(0, 6);
    const bigger = downloadable
      .filter((m) => !fits.includes(m) && m.vramGb > state.system.vramGb)
      .sort((a, b) => a.vramGb - b.vramGb)
      .slice(0, 5);
    return { recommended: fits, stretch: bigger, fitCount: fitsAny.length };
  }, [state.system]);

  const counts = useMemo(() => {
    const values = [...statuses.values()];
    const local = [...modelCatalog, ...state.ownSpecs].filter(
      (m) => m.kind === "local" && state.installed[m.id],
    );
    // The installed list leaves the speech stack to the Voice tab, so the counts that name it do the same.
    const listed = local.filter((m) => m.origin || !isVoiceStackModel(m.id, VOICE_IDS, m.category));
    return {
      total: modelCatalog.length,
      installed: listed.length,
      updates: values.filter((v) => v === "Update available").length,
      cloud: providers.filter((p) => p.kind === "cloud" && state.providerState[p.id]?.apiKey)
        .length,
      diskGb: local.reduce((sum, m) => sum + m.sizeGb, 0),
      running: Object.values(state.runtimes).filter((r) => r.state === "Running").length,
    };
  }, [statuses, state.installed, state.ownSpecs, state.providerState, state.runtimes]);

  const activeJobs = state.jobs.filter((j) => isJobActive(j.phase));
  const vramUsed = Object.values(state.runtimes).reduce((s, r) => s + r.vramGb, 0);
  const totalTps = Object.values(state.runtimes).reduce((s, r) => s + r.tokensPerSec, 0);

  const summary = useMemo<ModelsSummaryInput>(() => {
    const turnJobs = routingTasks.filter((t) => t.effect === "turns");
    const cloudModels = registry.models.filter((m) => m.type === "cloud");
    const sys = state.system;
    return {
      bridge: state.bridge === "desktop",
      catalogTotal: catalogPool(modelCatalog, "local", VOICE_IDS).length,
      cloudCatalog: catalogPool(modelCatalog, "cloud", VOICE_IDS).length,
      installedLocal: counts.installed,
      fitCount,
      recommended: recommended.length,
      probed: Boolean(sys.probedAt),
      systemLine: [
        sys.gpu && sys.vramGb ? `${sys.gpu} ${sys.vramGb} GB` : sys.gpu,
        sys.ramGb ? `${sys.ramGb} GB RAM` : "",
        sys.os,
      ]
        .filter(Boolean)
        .join(" - "),
      updates: counts.updates,
      running: counts.running,
      localProviders: providers.filter((p) => p.kind === "local").length,
      cloudProviders: providers.filter((p) => p.kind === "cloud").length,
      cloudConnected: counts.cloud,
      imported: state.imported.length,
      benchmarks: Object.keys(state.benchmarks).length,
      jobsSet: turnJobs.filter((t) => Boolean(state.routing[t.key])).length,
      jobsTotal: turnJobs.length,
      jobsUnused: routingTasks.filter((t) => t.effect === "none").length,
      // The picks and the strategy are the router's own stored values (the registry), not the old page-only list.
      multiPicked: registry.routeMode === "multi" ? registry.selected.length : 0,
      multiOn: registry.routeMode === "multi",
      routeModeLabel: ROUTE_MODE_LABELS[registry.routeMode].split(" (")[0] ?? "Auto",
      qualityLabel: QUALITY_TARGET_LABELS[registry.qualityTarget] ?? "Balanced",
      strategyLabel: ROUTE_STRATEGY_LABELS[registry.strategy] ?? "Auto",
      policyLabel: POLICY_LABELS[registry.policy] ?? "Free first",
      cloudModels: cloudModels.length,
      cloudUsable: cloudModels.filter((m) => m.eligible).length,
    };
  }, [state, registry, counts, fitCount, recommended.length]);

  return {
    state,
    registry,
    section,
    setSection,
    view,
    setView,
    openBlock,
    /** The kind of model the address asks Get models to show. */
    kind: place.kind,
    summary,
    routeDraft,
    setRouteDraft,
    routePreview,
    setRoutePreview,
    catalogueNote,
    setCatalogueNote,
    catalogueChanges,
    setCatalogueChanges,
    knowledgeLines,
    loadKnowledge,
    statuses,
    recommended,
    stretch,
    counts,
    activeJobs,
    vramUsed,
    totalTps,
  };
}

export type ModelsPageValue = ReturnType<typeof useModelsPageState>;

const ModelsPageContext = createContext<ModelsPageValue | null>(null);

/** Mounts the shared Models page state once; the blocks below it read it with `useModelsPage()`. */
export function ModelsPageProvider({
  children,
  link,
  onGo,
}: {
  children: ReactNode;
  /** The validated /models search: the tab, the sub-tab and the block it names. */
  link?: ModelsLink;
  /** Puts a place in the address, so Back returns to the one before. */
  onGo?: (to: ModelsLink) => void;
}) {
  const value = useModelsPageState(link, onGo);
  return createElement(ModelsPageContext.Provider, { value }, children);
}

export function useModelsPage(): ModelsPageValue {
  const value = useContext(ModelsPageContext);
  if (!value) throw new Error("useModelsPage needs a ModelsPageProvider above it");
  return value;
}
