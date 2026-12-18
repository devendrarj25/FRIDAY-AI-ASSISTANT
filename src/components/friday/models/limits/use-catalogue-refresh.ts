import { useCallback, useState } from "react";
import { desktopApi } from "@/lib/friday/desktop";
import { modelRegistry } from "@/lib/friday/model-registry";
import { refreshCatalogue } from "@/lib/friday/models-cloud";
import { useModelsPage } from "../use-models-page";
import { knowledgeStore } from "./knowledge-store";

export type CatalogueRefresh = {
  phase: "idle" | "running" | "done" | "error";
  text: string;
  run: () => Promise<void>;
};

/**
 * The one real catalogue refresh, used by "Refresh free list" (Cloud) and "Refresh now" (Limits): the main process
 * re-reads the official pricing pages (never in privacy mode), the status line and the change list are written to the
 * page, and the pricing evidence and the model rows are read again. Progress and the result are returned, so a
 * button can show them; nothing is announced by a toast alone.
 */
export function useCatalogueRefresh(): CatalogueRefresh {
  const { setCatalogueNote, setCatalogueChanges } = useModelsPage();
  const [phase, setPhase] = useState<CatalogueRefresh["phase"]>("idle");
  const [text, setText] = useState("");
  const run = useCallback(async () => {
    setPhase("running");
    setText("Reading the official pricing pages...");
    const outcome = await refreshCatalogue(desktopApi());
    setCatalogueNote(outcome.text);
    if (outcome.ok) setCatalogueChanges(outcome.changes);
    await Promise.all([knowledgeStore.load(), modelRegistry.refresh(true)]);
    setText(outcome.text);
    setPhase(outcome.ok ? "done" : "error");
  }, [setCatalogueNote, setCatalogueChanges]);
  return { phase, text, run };
}
