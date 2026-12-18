import { useMemo } from "react";
import { modelById, modelCatalog, registryRowMatches } from "@/lib/friday/model-catalog";
import { MODEL_JOBS } from "@/lib/friday/model-jobs";
import type { ModelRowData } from "@/lib/friday/model-row-data";
import {
  buildChatList,
  chatRowFor,
  fitForRegistryModel,
  inUseIds,
  type ChatList,
  type ChatListEntry,
} from "@/lib/friday/models-chat";
import { useModelLive } from "@/lib/friday/model-live";
import { useModelsPrefs } from "@/lib/friday/use-models-prefs";
import type { ModelsPrefs } from "@/lib/friday/models-prefs";
import { useModelsPage } from "../use-models-page";
import type { ChatSelection } from "./use-chat-selection";

export type ChatRow = { entry: ChatListEntry; row: ModelRowData };

export type ChatRows = {
  list: ChatList;
  rows: ChatRow[];
  prefs: ModelsPrefs;
  /** The registry ids that answer chat now. */
  inUse: ReadonlySet<string>;
};

/**
 * The chat list, as rows the shared `ModelRow` draws: the registry rows after the privacy and billing rules
 * (`buildChatList`), each with its chips, the jobs it was given and when the router last used it. The Brain row's
 * Change model menu and the list below it read this one list, so they never disagree about what is usable.
 */
export function useChatRows(selection: ChatSelection): ChatRows {
  const { state, registry } = useModelsPage();
  const prefs = useModelsPrefs();
  const live = useModelLive();
  const byId = live.byId;

  const list = useMemo(
    () =>
      buildChatList(registry.models, {
        showAll: registry.showAll,
        privateTarget: selection.privateTarget,
      }),
    [registry.models, registry.showAll, selection.privateTarget],
  );
  const inUse = useMemo(() => inUseIds(selection.resolution), [selection.resolution]);

  // Which of the page's jobs a live row was given, by its catalogue entry.
  const jobsOf = useMemo(() => {
    const out = new Map<string, string[]>();
    for (const job of MODEL_JOBS) {
      if (job.group !== "chat") continue;
      const assigned = state.routing[job.id];
      const spec = assigned ? modelById.get(assigned) : undefined;
      if (!spec) continue;
      for (const model of registry.models) {
        if (!registryRowMatches(spec, model)) continue;
        out.set(model.id, [...(out.get(model.id) ?? []), job.label]);
      }
    }
    return out;
  }, [state.routing, registry.models]);

  const rows = useMemo(
    () =>
      list.entries.map<ChatRow>((entry) => {
        const { model } = entry;
        const jobs = jobsOf.get(model.id);
        return {
          entry,
          row: chatRowFor(entry, {
            active: entry.usable && inUse.has(model.id),
            paidOpen: selection.paidOpen,
            killSwitch: selection.killSwitch,
            privateTarget: selection.privateTarget,
            fit: fitForRegistryModel(model, modelCatalog, state.system),
            usedByJob: jobs ? jobs.join(", ") : null,
            lastUsedAt: byId[model.id]?.lastAt || null,
          }),
        };
      }),
    [
      list.entries,
      inUse,
      jobsOf,
      byId,
      state.system,
      selection.paidOpen,
      selection.killSwitch,
      selection.privateTarget,
    ],
  );
  return { list, rows, prefs, inUse };
}
