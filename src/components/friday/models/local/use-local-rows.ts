import { useCallback, useMemo } from "react";
import { useKeepLoaded } from "@/lib/friday/capability-runtime";
import { desktopApi } from "@/lib/friday/desktop";
import {
  checkSupport,
  providerById,
  registryRowMatches,
  registryTag,
  type ModelSpec,
} from "@/lib/friday/model-catalog";
import { NEEDS_KEY_REASON } from "@/lib/friday/model-chips";
import { modelJob, jobEffectLabel } from "@/lib/friday/model-jobs";
import { rowFromCatalogModel, type ModelRowData } from "@/lib/friday/model-row-data";
import type { RegistryModel } from "@/lib/friday/model-registry";
import { buildChatList, inUseIds } from "@/lib/friday/models-chat";
import {
  installedKindOf,
  installedStateChips,
  jobWordFor,
  type CatalogPlanInput,
  type InstalledPlanInput,
} from "@/lib/friday/models-local";
import { runnerFor } from "@/lib/friday/model-runners";
import { isJobActive, ownDeleteReason } from "@/lib/friday/models-engine";
import { modelStateOf, runnerName, runnerRowOf, runsOnLine } from "@/lib/friday/runners-view";
import { useRunners } from "@/lib/friday/use-runners";
import { useModelLive } from "@/lib/friday/model-live";
import { useModelsPrefs } from "@/lib/friday/use-models-prefs";
import { useChatSelection } from "../chat/use-chat-selection";
import { useModelsPage } from "../use-models-page";
import { VOICE_IDS } from "./voice-ids";

export type LocalRows = {
  /** One installed model as a row: chips, hint and the Details data. */
  installedRow: (spec: ModelSpec) => ModelRowData;
  /** One catalogue model as a row (to download, or hosted). */
  catalogRow: (spec: ModelSpec) => ModelRowData;
  /** What the plans need to know about one model. */
  installedPlan: (spec: ModelSpec) => InstalledPlanInput;
  catalogPlan: (spec: ModelSpec) => CatalogPlanInput;
  /** The router's live row for a catalogue model, when the engine reported it. */
  registryFor: (spec: ModelSpec) => RegistryModel | undefined;
  keepSupported: boolean;
  keptIds: readonly string[];
  hiddenIds: readonly string[];
};

/**
 * The data the Local tab's lists share: for a catalogue model, whether it is loaded, kept loaded, answering chat, served
 * by a stopped engine, and what the router says about it. One place builds the row and the plan inputs, so the
 * installed list, the catalogue and the details drawer never disagree about the same model.
 */
export function useLocalRows(): LocalRows {
  const { state, statuses, registry } = useModelsPage();
  const selection = useChatSelection();
  const prefs = useModelsPrefs();
  const keep = useKeepLoaded();
  const live = useModelLive();
  const runners = useRunners().state;
  const inUse = useMemo(() => inUseIds(selection.resolution), [selection.resolution]);
  const chatList = useMemo(
    () => buildChatList(registry.models, { showAll: true, privateTarget: selection.privateTarget }),
    [registry.models, selection.privateTarget],
  );
  const entryById = useMemo(
    () => new Map(chatList.entries.map((entry) => [entry.model.id, entry] as const)),
    [chatList],
  );
  const bridge: "desktop" | "simulated" = state.bridge === "desktop" ? "desktop" : "simulated";
  const canProbe = Boolean(desktopApi()?.probeModel);

  const registryFor = useCallback(
    (spec: ModelSpec) => registry.models.find((model) => registryRowMatches(spec, model)),
    [registry.models],
  );

  const effects = useMemo(
    () => ({
      embedding: jobEffectLabel(modelJob("embedding") ?? { effect: "none" }).label,
      image: jobEffectLabel(modelJob("image") ?? { effect: "none" }).label,
    }),
    [],
  );

  const installedPlan = useCallback(
    (spec: ModelSpec): InstalledPlanInput => {
      const reg = registryFor(spec);
      const entry = reg ? entryById.get(reg.id) : undefined;
      const runtime = state.runtimes[spec.id];
      const served = runnerRowOf(runners, registryTag(spec) ?? spec.engineTag);
      const loaded =
        runtime?.state === "Running" ||
        reg?.resident === true ||
        (served !== null && modelStateOf(served) === "loaded");
      const provider = state.providerState[spec.provider];
      return {
        spec,
        status: statuses.get(spec.id) ?? "Not installed",
        downloading: state.jobs.some((job) => job.modelId === spec.id && isJobActive(job.phase)),
        loaded,
        keptLoaded: keep.ids.includes(spec.id),
        keepSupported: keep.supported,
        bridge,
        hasTag: registryTag(spec) !== null || served !== null,
        canProbe,
        chat: reg
          ? {
              known: true,
              usable: entry?.usable ?? false,
              reason: entry?.reason ?? "",
              inUse: inUse.has(reg.id),
            }
          : null,
        runnerStopped:
          bridge === "desktop" &&
          Boolean(provider) &&
          provider!.checkedAt !== null &&
          !provider!.online &&
          !loaded &&
          // The main runner is started by FRIDAY when a turn needs it, so its models never wait for a Start.
          !(served?.runner === "llamacpp"),
        hidden: prefs.hidden.includes(reg?.id ?? spec.id),
        voiceStack: VOICE_IDS.has(spec.id),
        served,
        ...(spec.origin && !registryTag(spec) && !served
          ? {
              deleteReason: `Another program serves it: ${ownDeleteReason(spec)}.`,
            }
          : {}),
      };
    },
    [
      registryFor,
      entryById,
      state.runtimes,
      state.providerState,
      state.jobs,
      statuses,
      keep.ids,
      keep.supported,
      bridge,
      canProbe,
      inUse,
      prefs.hidden,
      runners,
    ],
  );

  const installedRow = useCallback(
    (spec: ModelSpec): ModelRowData => {
      const plan = installedPlan(spec);
      const reg = registryFor(spec);
      const benchmark = state.benchmarks[spec.id];
      const base = rowFromCatalogModel(spec, {
        system: state.system,
        status: plan.status,
        downloading: plan.downloading,
        loaded: plan.loaded,
        active: plan.chat?.inUse === true,
        paidOpen: selection.paidOpen,
        killSwitch: selection.killSwitch,
        privateTarget: selection.privateTarget,
        lastUsedAt: live.byId[reg?.id ?? spec.id]?.lastAt || null,
        ...(benchmark
          ? {
              benchmark: {
                tokensPerSec: benchmark.tokensPerSec,
                firstTokenMs: benchmark.firstTokenMs,
                at: benchmark.at,
              },
            }
          : {}),
        ...(reg?.capabilities ? { engineCapabilities: reg.capabilities } : {}),
      });
      const chips = installedStateChips(base.chips, {
        loaded: plan.loaded,
        runnerStopped: plan.runnerStopped,
        engine: plan.served
          ? runnerName(plan.served.runner)
          : (providerById.get(spec.provider)?.name ?? ""),
      });
      const runsOn = plan.served ? runsOnLine(plan.served, runners?.main) : "";
      const facts = plan.served
        ? [
            ...base.detail.facts.filter((fact) => fact.label !== "Runs in"),
            { label: "Runs on", value: runsOn.replace(/^Runs on /, "") },
            ...(plan.served.source
              ? [
                  {
                    label: "File",
                    value: plan.served.source === "ollama" ? "Ollama's folder" : "FRIDAY folder",
                  },
                ]
              : []),
          ]
        : base.detail.facts;
      const job = jobWordFor(installedKindOf(spec.category), effects);
      const hint = [
        spec.origin ? spec.source : "",
        spec.params,
        runsOn || providerById.get(spec.provider)?.name,
      ]
        .filter(Boolean)
        .join(" · ");
      return {
        ...base,
        id: reg?.id ?? spec.id,
        chips,
        hint,
        words: job ? [...base.words, job] : base.words,
        detail: { ...base.detail, chips, facts, id: reg?.id ?? spec.id },
      };
    },
    [
      installedPlan,
      registryFor,
      state.benchmarks,
      state.system,
      selection.paidOpen,
      selection.killSwitch,
      selection.privateTarget,
      live.byId,
      effects,
      runners?.main,
    ],
  );

  const catalogPlan = useCallback(
    (spec: ModelSpec): CatalogPlanInput => {
      const support = checkSupport(spec, state.system);
      const fit =
        support.level === "Optimal" || support.level === "Supported"
          ? "fits"
          : support.level === "Tight" || support.level === "CPU only"
            ? "slow"
            : support.level === "Unsupported"
              ? "wont-fit"
              : null;
      const provider = state.providerState[spec.provider];
      const runs = spec.kind === "local" ? runnerFor(spec) : null;
      return {
        spec,
        status: statuses.get(spec.id) ?? "Not installed",
        downloading: state.jobs.some((job) => job.modelId === spec.id && isJobActive(job.phase)),
        providerConnected: Boolean(provider?.apiKey) && provider?.online === true,
        fit,
        ...(runs && !runs.runner ? { noRunner: runs.reason } : {}),
      };
    },
    [state.system, state.providerState, state.jobs, statuses],
  );

  const catalogRow = useCallback(
    (spec: ModelSpec): ModelRowData => {
      const plan = catalogPlan(spec);
      const base = rowFromCatalogModel(spec, {
        system: state.system,
        status: plan.status,
        downloading: plan.downloading,
        paidOpen: selection.paidOpen,
        killSwitch: selection.killSwitch,
        privateTarget: selection.privateTarget,
      });
      if (plan.noRunner && plan.status !== "Installed") {
        const state3 = {
          kind: "state" as const,
          label: "Not wired yet",
          detail: "",
          text: "Not wired yet",
          tone: "muted" as const,
          icon: "archive" as const,
          reason: plan.noRunner,
        };
        const chips = { ...base.chips, state: state3, reasonLine: plan.noRunner, usable: false };
        return { ...base, chips, detail: { ...base.detail, chips } };
      }
      if (spec.kind === "local" && base.chips.state.label === "Not installed") {
        // A model to get: what matters under the row is whether this PC can run it, not "not installed".
        const detail = base.detail.fit;
        const reasonLine =
          detail && (detail.kind === "slow" || detail.kind === "wont-fit")
            ? detail.reason
            : runnerFor(spec).reason;
        const chips = { ...base.chips, reasonLine };
        return { ...base, chips, detail: { ...base.detail, chips } };
      }
      if (spec.kind === "cloud" && !plan.providerConnected) {
        const state2 = {
          kind: "state" as const,
          label: "Needs key",
          detail: "",
          text: "Needs key",
          tone: "warning" as const,
          icon: "key-round" as const,
          reason: NEEDS_KEY_REASON,
        };
        const chips = { ...base.chips, state: state2, reasonLine: state2.reason, usable: false };
        return { ...base, chips, detail: { ...base.detail, chips } };
      }
      return base;
    },
    [catalogPlan, state.system, selection.paidOpen, selection.killSwitch, selection.privateTarget],
  );

  return {
    installedRow,
    catalogRow,
    installedPlan,
    catalogPlan,
    registryFor,
    keepSupported: keep.supported,
    keptIds: keep.ids,
    hiddenIds: prefs.hidden,
  };
}
