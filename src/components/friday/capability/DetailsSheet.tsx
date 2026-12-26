/**
 * One item opened over its page: a wide sheet on the right, so the list stays where it was. The header says what it is
 * and what to do; the tabs below hold the rest. Closing it gives the focus back to the button that opened it.
 */
import { useState, type ReactNode } from "react";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { SectionTabs, type SectionTab } from "@/components/friday/ui";

/** What is wrong and the steps that settle it, in place, not only in a toast. */
export function Trouble({ children }: { children: ReactNode }) {
  return (
    <div
      role="alert"
      className="space-y-1.5 rounded-ctl border border-destructive/40 bg-destructive/5 p-2.5 text-meta"
    >
      {children}
    </div>
  );
}

export function DetailsSheet({
  title,
  version,
  badges,
  summary,
  header,
  tabs,
  value,
  onTab,
  onClose,
  idPrefix,
  focusId,
  backTo,
  children,
}: {
  title: string;
  version?: string;
  /** Pills after the name. */
  badges?: ReactNode;
  summary: string;
  /** Notes and buttons under the summary. */
  header?: ReactNode;
  tabs: SectionTab[];
  value: string;
  onTab: (key: string) => void;
  onClose: () => void;
  /** The tabs are `{prefix}-tab-{key}` and the panel is `{prefix}-panel`. */
  idPrefix: string;
  /** The field that takes the cursor when the sheet opens. */
  focusId?: string | undefined;
  /** Where the focus goes when the button that opened the sheet is gone. */
  backTo?: string | undefined;
  children: ReactNode;
}) {
  const [opener] = useState(() =>
    typeof document === "undefined" ? null : (document.activeElement as HTMLElement | null),
  );
  return (
    <Sheet open onOpenChange={(next) => !next && onClose()}>
      <SheetContent
        side="right"
        // Opaque: a long working panel stays readable, and its pinned column does not stand out, in light and in dark.
        className="flex w-full flex-col gap-0 bg-card! p-0 sm:max-w-3xl"
        onOpenAutoFocus={(event) => {
          const box = focusId ? document.getElementById(focusId) : null;
          if (!box) return;
          event.preventDefault();
          box.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const back =
            opener?.isConnected && opener !== document.body
              ? opener
              : backTo
                ? document.querySelector<HTMLElement>(backTo)
                : null;
          back?.focus();
        }}
        onInteractOutside={(event) => {
          // A press on a toast (Retry, Open) is not a press on the page behind.
          const target = event.detail.originalEvent.target;
          if (target instanceof Element && target.closest("[data-sonner-toaster]"))
            event.preventDefault();
        }}
      >
        <div
          className="flex min-h-0 flex-1 flex-col"
          data-capability-row
          aria-label={`Details of ${title}`}
          role="group"
        >
          <SheetHeader className="max-h-[55%] shrink-0 space-y-2 overflow-y-auto border-b border-primary/15 p-4 pr-12 text-left">
            <div className="flex flex-wrap items-center gap-2">
              <SheetTitle className="min-w-0 break-words font-display text-base text-primary glow-text">
                {title}
              </SheetTitle>
              {version ? (
                <span className="font-mono text-note text-muted-foreground">v{version}</span>
              ) : null}
              {badges}
            </div>
            <SheetDescription className="break-words text-xs">{summary}</SheetDescription>
            {header}
          </SheetHeader>
          <div className="shrink-0 px-4 pt-2">
            <SectionTabs
              label={`Sections of ${title}`}
              idPrefix={idPrefix}
              tabs={tabs}
              value={value}
              onChange={onTab}
            />
          </div>
          <div
            role="tabpanel"
            id={`${idPrefix}-panel`}
            aria-labelledby={`${idPrefix}-tab-${value}`}
            className="min-h-0 flex-1 overflow-y-auto p-4"
          >
            {children}
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
