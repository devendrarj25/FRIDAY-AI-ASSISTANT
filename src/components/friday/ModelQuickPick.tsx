import { lazy, memo, Suspense, useMemo } from "react";
import { Boxes, TriangleAlert } from "lucide-react";
import { useBrainSlice } from "@/lib/friday/use-brain";
import { shallowEqual } from "@/lib/friday/use-assistant-mode";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { BrainState } from "@/lib/friday/brain-engine";
import { modelRegistry, type RouteSurface } from "@/lib/friday/model-registry";
import { quickPick } from "@/lib/friday/model-quick-pick";
import { useModelRegistry } from "@/lib/friday/use-model-registry";
import { usePreferences } from "@/lib/friday/use-preferences";
import { cn } from "@/lib/utils";

const ModelsMenu = lazy(() =>
  import("@/components/friday/ChatMenus").then((m) => ({ default: m.ModelsMenu })),
);

/** The model of the newest answer of this surface; a turn that runs has none yet. */
const usedIn = (surface: RouteSurface) => (state: BrainState) => {
  const run = state.runs.find((row) => row.owner?.kind !== "task");
  if (!run || run.id === state.activeRunId) return { used: "" };
  const asked = state.messages.find((message) => message.runId === run.id);
  return {
    used: (asked?.source === "voice") === (surface === "voice") ? (run.answeredBy?.line ?? "") : "",
  };
};

/**
 * The model chip of both windows: the mode and the model that answers here, and one press to change it. The menu is the
 * one the chat toolbar opens (ChatMenus.tsx); `surface` says whose choice it reads and writes. Voice follows the chat
 * until it gets a choice of its own.
 */
export const ModelQuickPick = memo(function ModelQuickPick({
  surface,
  typing = false,
  className,
}: {
  surface: RouteSurface;
  /** He writes the next line: the chip says what will answer it, not what answered the last one. */
  typing?: boolean;
  className?: string;
}) {
  const registry = useModelRegistry();
  const stage = usePreferences().voice.stageModes.brain;
  const select = useMemo(() => usedIn(surface), [surface]);
  const { used } = useBrainSlice(select, shallowEqual);
  const chip = quickPick(registry, surface, { used: typing ? "" : used, stage });
  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (open) void modelRegistry.refresh();
      }}
    >
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-model-chip={surface}
          aria-label={`Model: ${chip.text}`}
          title={chip.title}
          className={cn(
            "friday-btn inline-flex h-6 min-w-0 max-w-[15rem] shrink items-center gap-1.5 rounded-ctl border px-2 text-meta-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/60",
            chip.fault
              ? "border-warning/40 bg-warning/10 text-warning"
              : "border-primary/25 bg-primary/5 text-primary hover:border-primary/40",
            className,
          )}
        >
          {chip.fault ? (
            <TriangleAlert className="size-3 shrink-0" aria-hidden="true" />
          ) : (
            <Boxes className="size-3 shrink-0" aria-hidden="true" />
          )}
          <span className="min-w-0 truncate text-meta-sm">{chip.text}</span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-80 w-72 overflow-y-auto">
        <Suspense fallback={null}>
          <ModelsMenu surface={surface} />
        </Suspense>
      </DropdownMenuContent>
    </DropdownMenu>
  );
});
