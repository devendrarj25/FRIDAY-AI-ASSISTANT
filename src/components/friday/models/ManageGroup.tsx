import { useId, type ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { HudPanel } from "@/components/friday/ui";
import { EmbeddedPanels } from "./ModelPanel";

/**
 * One Manage block: a panel whose header is a button that opens and closes it. The header
 * reads "{title}, {summary}, expanded|collapsed" to a screen reader, and the closed body is
 * not mounted, so a block nobody opened costs nothing.
 */
export function ManageGroup({
  id,
  title,
  summary,
  open,
  onOpenChange,
  children,
}: {
  /** The block id a deep link names; the panel's DOM id is models-block-{id}. */
  id: string;
  title: string;
  summary: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  const bodyId = useId();
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <div id={`models-block-${id}`} className="scroll-mt-4">
      <HudPanel bodyClassName="p-0">
        <h3>
          <button
            type="button"
            aria-expanded={open}
            aria-controls={bodyId}
            aria-label={`${title}, ${summary}, ${open ? "expanded" : "collapsed"}`}
            onClick={() => onOpenChange(!open)}
            className="friday-btn flex w-full min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 px-[calc(1rem*var(--friday-density-scale,1))] py-[calc(0.625rem*var(--friday-density-scale,1))] text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <span className="flex min-w-0 items-center gap-2">
              <Chevron className="size-4 shrink-0 text-primary" aria-hidden="true" />
              <span className="label-xs friday-panel-title glow-text truncate text-primary">
                {title}
              </span>
            </span>
            <span className="min-w-0 truncate text-meta text-muted-foreground">{summary}</span>
          </button>
        </h3>
        {open ? (
          <div
            id={bodyId}
            role="region"
            aria-label={title}
            className="border-t border-primary/15 p-[calc(1rem*var(--friday-density-scale,1))]"
          >
            <EmbeddedPanels>{children}</EmbeddedPanels>
          </div>
        ) : null}
      </HudPanel>
    </div>
  );
}
