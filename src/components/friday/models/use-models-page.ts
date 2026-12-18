/**
 * The state the Models page shares between its blocks: everything from
 * `useModels` and the model registry, the open tab and accordions, and the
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
  isModelSection,
  isBlockOpen,
  knowledgeLine,
  readSavedOpen,
  readSavedSection,
  writeSavedOpen,
  writeSavedSection,
  type ModelBlock,
  type ModelSection,
  type ModelsLink,
  type ModelsSummaryInput,
} from "@/lib/friday/model-sections";
import { isJobActive, jobName, models as engine } from "@/lib/friday/models-engine";
import { useModelRegistry } from "@/lib/friday/use-model-registry";
import { catalogPool, isVoiceStackModel } from "@/lib/friday/models-local";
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

function useModelsPageState(rawLink: ModelsLink | undefined) {
  // Whatever the route hands over is checked again: a section that is not one of the tabs, or a
  // block that does not exist, never reaches the page state.
  const link: ModelsLink | undefined = rawLink && {
    section: isModelSection(rawLink.section) ? rawLink.section : undefined,
    open: rawLink.open && homeOfBlock(rawLink.open) ? rawLink.open : undefined,
  };
  const state = useModels();
  const registry = useModelRegistry();
  const [section, setSectionState] = useState<ModelSection>(() => {
    const noLocal = !modelCatalog.some((m) => m.kind === "local" && state.installed[m.id]);
    const noCloud = !providers.some((p) => p.kind === "cloud" && state.providerState[p.id]?.apiKey);
    return initialSection({
      ...(link ? { link } : {}),
      saved: readSavedSection(browserStorage()),
      firstRun: noLocal && noCloud,
    });
  });
  const setSection = (next: ModelSection) => {
    setSectionState(next);
    writeSavedSection(browserStorage(), next);
  };
  const [savedOpen, setSavedOpen] = useState<Record<string, boolean>>(() =>
    readSavedOpen(browserStorage()),
  );
  const setBlockOpen = (id: string, open: boolean) =>
    setSavedOpen((prev) => {
      const next = { ...prev, [id]: open };
      writeSavedOpen(browserStorage(), next);
      return next;
    });

  // A deep link (/models?section=local&open=get) picks the tab and opens the accordion it names. The
  // link is applied once per link, while rendering, so no effect has to set state after the first paint.
  const linkKey = `${link?.section ?? ""}|${link?.open ?? ""}`;
  const [appliedLink, setAppliedLink] = useState("");
  if (link && linkKey !== "|" && appliedLink !== linkKey) {
    setAppliedLink(linkKey);
    if (link.section && link.section !== section) setSectionState(link.section);
    const target = link.open;
    const block = target ? blockById(target) : undefined;
    if (target && (!block || block.zone === "manage")) {
      setSavedOpen((prev) => ({ ...prev, [target]: true }));
    }
  }
  const scrollTarget = link?.open;
  useEffect(() => {
    if (!scrollTarget) return;
    // Scrolled twice: once when the tab has mounted, and again after its rows have laid out and moved the block.
    const scroll = () =>
      document.getElementById(`models-block-${scrollTarget}`)?.scrollIntoView({ block: "start" });
    const timers = [window.setTimeout(scroll, 60), window.setTimeout(scroll, 500)];
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [scrollTarget, linkKey]);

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
    return new Map(modelCatalog.map((m) => [m.id, engine.statusOf(m.id)] as const));
  }, [state.installed, state.providerState]);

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
    const local = modelCatalog.filter((m) => m.kind === "local" && state.installed[m.id]);
    // The installed list leaves the speech stack to the Voice tab, so the counts that name it do the same.
    const listed = local.filter((m) => !isVoiceStackModel(m.id, VOICE_IDS, m.category));
    return {
      total: modelCatalog.length,
      installed: listed.length,
      updates: values.filter((v) => v === "Update available").length,
      cloud: providers.filter((p) => p.kind === "cloud" && state.providerState[p.id]?.apiKey)
        .length,
      diskGb: local.reduce((sum, m) => sum + m.sizeGb, 0),
      running: Object.values(state.runtimes).filter((r) => r.state === "Running").length,
    };
  }, [statuses, state.installed, state.providerState, state.runtimes]);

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
    /** Manage accordions: a saved choice wins, then the block's own first-open rule. */
    isBlockOpen: (block: ModelBlock) => isBlockOpen(block, savedOpen, summary),
    /** The activity log and any other page-level disclosure: closed until opened. */
    isOpenById: (id: string) => savedOpen[id] === true,
    setBlockOpen,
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
}: {
  children: ReactNode;
  /** The validated /models search: the tab and the block a deep link names. */
  link?: ModelsLink;
}) {
  const value = useModelsPageState(link);
  return createElement(ModelsPageContext.Provider, { value }, children);
}

export function useModelsPage(): ModelsPageValue {
  const value = useContext(ModelsPageContext);
  if (!value) throw new Error("useModelsPage needs a ModelsPageProvider above it");
  return value;
}
