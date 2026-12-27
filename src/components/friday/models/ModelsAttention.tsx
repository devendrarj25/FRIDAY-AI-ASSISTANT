import { useEffect, useMemo, useState } from "react";
import { SettleStrip } from "@/components/friday/capability/SettleStrip";
import { desktopApi } from "@/lib/friday/desktop";
import { modelRegistry } from "@/lib/friday/model-registry";
import { modelLiveState, useModelLive } from "@/lib/friday/model-live";
import { providers } from "@/lib/friday/model-catalog";
import { attentionItems, countCooling, type AttentionItem } from "@/lib/friday/models-strip";
import { mainRunnerFault, stoppedWorthSaying } from "@/lib/friday/runners-view";
import { useRunners } from "@/lib/friday/use-runners";
import { useSharedVoiceStatus } from "@/lib/friday/use-shared-voice-status";
import { useModelsJump } from "./use-models-jump";
import { useModelsPage } from "./use-models-page";

/**
 * What the row needs beyond the page state: the runners the desktop says are stopped (one read when the registry
 * refreshes, on the shared poller) and the age of the oldest pricing source (one read on open). Both are reads of
 * existing status calls; neither starts a timer.
 */
function useAttentionFacts(registryAt: number) {
  const [stopped, setStopped] = useState<{ id: string; name: string }[]>([]);
  const [pricingAgeMs, setPricingAgeMs] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    const api = desktopApi();
    void api
      ?.localModelStatus?.()
      .then((row) => {
        if (!live || !row) return;
        setStopped(
          row.runners
            // Only what FRIDAY can really start: an engine she cannot find also answers "stopped".
            .filter((runner) => runner.state === "runner-stopped" && runner.canStart)
            .map((runner) => ({ id: runner.id, name: runner.name })),
        );
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [registryAt]);
  useEffect(() => {
    let live = true;
    void desktopApi()
      ?.knowledgeStatus?.()
      .then((rows) => {
        if (!live || !Array.isArray(rows)) return;
        const ages = rows
          .map((row) => row.ageMs)
          .filter((age): age is number => typeof age === "number");
        setPricingAgeMs(ages.length ? Math.max(...ages) : null);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  return { stopped, pricingAgeMs };
}

/** The problems the page can name from state it already holds, worst first. Exported for the tests of the row. */
export function useAttentionItems(): AttentionItem[] {
  const { state, registry, counts } = useModelsPage();
  const runners = useRunners().state;
  const live = useModelLive();
  const voice = useSharedVoiceStatus();
  const facts = useAttentionFacts(registry.at);
  const now = live.now || live.at;

  return useMemo(() => {
    const loaded = registry.at > 0;
    const usable = registry.models.filter((m) => m.available && m.eligible);
    const quarantinedIds = new Set(
      Object.entries(live.byId)
        .filter(([, row]) => modelLiveState(row, now).state === "Quarantined")
        .map(([id]) => id),
    );
    const { cooling } = countCooling(registry.models, quarantinedIds);
    const keyProblems = new Map<string, string>();
    for (const m of registry.models) {
      if (m.healthCategory === "invalid_key") {
        keyProblems.set(m.providerId, m.providerName || m.provider || m.providerId);
      }
    }
    for (const p of providers) {
      const ps = state.providerState[p.id];
      if (p.kind === "cloud" && ps?.apiKey && ps.error && !ps.checking)
        keyProblems.set(p.id, p.name);
    }
    const voiceNotReady: string[] = [];
    if (voice.state.phase === "ready") {
      const local = voice.state.status.local;
      if (local.stt && local.stt.available === false) voiceNotReady.push("the ear");
      if (local.tts && local.tts.ok === false) voiceNotReady.push("the voice");
    }
    return attentionItems({
      bridge: state.bridge === "desktop",
      // Without the desktop app the registry never loads, so a PC with nothing installed and no key is named from the
      // stored state instead: that is the first-run picture.
      registryLoaded: loaded || state.bridge !== "desktop",
      noChatModel: loaded
        ? usable.length === 0
        : state.bridge !== "desktop" && counts.installed === 0 && counts.cloud === 0,
      noCloudProvider: counts.cloud === 0,
      runnersStopped: stoppedWorthSaying(facts.stopped, runners),
      mainRunner: mainRunnerFault(runners),
      keyProblems: [...keyProblems].map(([id, name]) => ({ id, name })),
      quarantined: quarantinedIds.size,
      cooling,
      voiceNotReady,
      pricingAgeMs: facts.pricingAgeMs,
      updates: counts.updates,
    });
  }, [
    registry,
    state.bridge,
    state.providerState,
    counts,
    live.byId,
    now,
    voice.state,
    facts,
    runners,
  ]);
}

/**
 * What needs the owner on this page, worst first, each with one fix button that takes him to the block that owns the
 * fix. Computed from existing state only. It never changes a setting itself: a fix button navigates (or, for "Check
 * again", re-reads the model list).
 */
export function ModelsAttention() {
  const items = useAttentionItems();
  const jump = useModelsJump();
  return (
    <SettleStrip
      items={items.map((item) => ({
        id: item.id,
        text: item.text,
        ...(item.detail ? { detail: item.detail } : {}),
        tone: item.tone === "destructive" ? "destructive" : "warning",
        action: {
          label: item.fix.label,
          run: () => {
            if (item.fix.kind === "refresh") void modelRegistry.refresh(true);
            else jump(item.fix.target);
          },
        },
      }))}
    />
  );
}
