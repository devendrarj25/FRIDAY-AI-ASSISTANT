import { useCallback } from "react";
import { activityPopover, type StripTarget } from "@/lib/friday/models-strip";
import { blockById } from "@/lib/friday/model-sections";
import { useModelsPage } from "./use-models-page";

/** How long the new tab takes to mount before the block is scrolled into view. */
const SETTLE_MS = 80;

/**
 * The one way a tile, a fix button or a "Show fallback order" link takes the owner to the block that owns a thing:
 * it opens the tab, opens the block when it is a Manage accordion, and scrolls it into view (the accordion's header
 * takes focus so the keyboard lands there). `"activity"` opens the Activity popover. It only navigates: it changes no
 * model, mode or setting. The same `ModelsLink` shape is what /models?section=...&open=... carries.
 */
export function useModelsJump() {
  const { section, setSection, setBlockOpen } = useModelsPage();
  return useCallback(
    (target: StripTarget) => {
      if (target === "activity") {
        activityPopover.set(true);
        return;
      }
      if (target.section && target.section !== section) setSection(target.section);
      const id = target.open;
      if (!id) return;
      const manage = blockById(id)?.zone === "manage";
      if (manage) setBlockOpen(id, true);
      window.setTimeout(() => {
        const el = document.getElementById(`models-block-${id}`);
        if (!el) return;
        // "nearest" brings the block in without pushing the strip and the tab row off screen.
        el.scrollIntoView({ block: "nearest" });
        // A Manage accordion takes focus on its header; any other block takes it on itself, so the
        // keyboard lands on the block and not on the first control inside it.
        const target = manage ? el.querySelector<HTMLElement>("button[aria-expanded]") : null;
        if (target) target.focus({ preventScroll: true });
        else {
          if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "-1");
          el.focus({ preventScroll: true });
        }
      }, SETTLE_MS);
    },
    [section, setSection, setBlockOpen],
  );
}
