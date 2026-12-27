import { useCallback } from "react";
import { activityPopover, type StripTarget } from "@/lib/friday/models-strip";
import { useModelsPage } from "./use-models-page";

/**
 * The one way a tile, a fix button or a "Show fallback order" link takes the owner to the block that owns a thing: it
 * opens the tab and sub-tab, brings the block into view and puts the keyboard on it. `"activity"` opens the Activity
 * popover. It only navigates: it changes no model, mode or setting. The same `ModelsLink` shape is what
 * /models?section=...&open=... carries.
 */
export function useModelsJump() {
  const { setSection, openBlock } = useModelsPage();
  return useCallback(
    (target: StripTarget) => {
      if (target === "activity") activityPopover.set(true);
      else if (target.open) openBlock(target.open, target.kind);
      else if (target.section) setSection(target.section);
    },
    [setSection, openBlock],
  );
}
