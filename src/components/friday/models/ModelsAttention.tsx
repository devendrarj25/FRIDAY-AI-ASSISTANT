import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StatusPill } from "@/components/friday/ui";
import { desktopApi } from "@/lib/friday/desktop";
import { modelRegistry } from "@/lib/friday/model-registry";
import { modelLiveState, useModelLive } from "@/lib/friday/model-live";
import { providers } from "@/lib/friday/model-catalog";
import {
  attentionItems,
  countCooling,
  splitAttention,
  type AttentionItem,
} from "@/lib/friday/models-strip";
import { useSharedVoiceStatus } from "@/lib/friday/use-shared-voice-status";
import { useModelsJump } from "./use-models-jump";
import { useModelsPage } from "./use-models-page";

/** The most chips the row shows before "Show all N". */
const MAX_SHOWN = 4;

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
            .filter((runner) => runner.state === "runner-stopped")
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
      runnersStopped: facts.stopped,
      keyProblems: [...keyProblems].map(([id, name]) => ({ id, name })),
      quarantined: quarantinedIds.size,
      cooling,
      voiceNotReady,
      pricingAgeMs: facts.pricingAgeMs,
      updates: counts.updates,
    });
  }, [registry, state.bridge, state.providerState, counts, live.byId, now, voice.state, facts]);
}

/**
 * "Needs attention": one chip per problem, each with one fix button that takes you to the block that owns the fix.
 * Computed from existing state only. It shows nothing when nothing needs you, at most four chips, and "Show all N" for
 * the rest. It never changes a setting itself: a fix button navigates (or, for "Check again", re-reads the model list).
 */
export function ModelsAttention() {
  const items = useAttentionItems();
  const jump = useModelsJump();
  const [all, setAll] = useState(false);
  if (items.length === 0) return null;
  const { shown, hidden } = splitAttention(items, MAX_SHOWN);
  const visible = all ? items : shown;
  return (
    <section
      aria-label="Needs attention"
      data-models-attention=""
      className="hud-tile flex flex-wrap items-center gap-x-4 gap-y-2 rounded-surface px-3 py-2"
    >
      <h2 className="label-xs flex items-center gap-1.5 text-warning">
        <AlertTriangle className="size-3.5" aria-hidden="true" />
        Needs attention
        <StatusPill label={String(items.length)} tone="warning" />
      </h2>
      <ul className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
        {visible.map((item) => (
          <li
            key={item.id}
            data-attention={item.id}
            className="flex items-center gap-2 rounded-ctl border border-border px-2 py-1 text-sm"
          >
            {item.tone === "destructive" ? (
              <AlertTriangle className="size-3.5 text-destructive" aria-hidden="true" />
            ) : (
              <Info className="size-3.5 text-warning" aria-hidden="true" />
            )}
            <span className="min-w-0">{item.text}</span>
            <Button
              size="sm"
              variant="outline"
              data-no-icon=""
              className="h-7 px-2"
              onClick={() => {
                if (item.fix.kind === "refresh") void modelRegistry.refresh(true);
                else jump(item.fix.target);
              }}
            >
              {item.fix.label}
            </Button>
          </li>
        ))}
      </ul>
      {hidden > 0 ? (
        <Button
          size="sm"
          variant="ghost"
          data-no-icon=""
          aria-expanded={all}
          onClick={() => setAll((open) => !open)}
        >
          {all ? "Show fewer" : `Show all ${items.length}`}
        </Button>
      ) : null}
    </section>
  );
}
