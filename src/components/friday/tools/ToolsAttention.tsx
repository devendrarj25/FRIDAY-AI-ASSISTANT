/**
 * What needs the owner, one line per problem with the one step that settles it: an approval that waits (asked here, in
 * chat or by voice), a tool that failed its check or changed on disk, an action paused after failures, a missing
 * program. It reads what the page already knows and shows nothing when nothing is wrong.
 */
import { useState } from "react";
import { AlertTriangle, Info, Loader2, ShieldQuestion } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StatusPill } from "@/components/friday/ui";
import type { GovItem } from "@/lib/friday/self/governance";
import type { AttentionFix, ToolAttentionItem } from "./tool-model";

/** Up to this many lines are simply shown; a longer list starts with the first few and "Show all N". */
const FITS = 3;
const FIRST = 2;

const FIX_LABEL: Record<AttentionFix, string> = {
  "test-again": "Test again",
  "write-code": "Write code",
  read: "Read it",
  install: "Install",
  doctor: "Open Doctor",
  reset: "Clear the pause",
};

export function ToolsAttention({
  items,
  approvals,
  isBusy,
  supported,
  onFix,
  onOpen,
  onReview,
}: {
  items: ToolAttentionItem[];
  approvals: GovItem[];
  isBusy: (item: ToolAttentionItem) => boolean;
  supported: boolean;
  onFix: (item: ToolAttentionItem) => void;
  onOpen: (toolId: string) => void;
  onReview: () => void;
}) {
  const [all, setAll] = useState(false);
  const total = items.length + approvals.length;
  if (!total) return null;
  const long = total > FITS;
  const visible = all || !long ? items : items.slice(0, Math.max(0, FIRST - approvals.length));
  const row = "flex min-w-0 items-center gap-2 rounded-ctl border border-border px-2 py-1 text-xs";
  return (
    <section
      aria-label="Needs attention"
      className="hud-tile flex flex-wrap items-start justify-between gap-x-4 gap-y-2 rounded-surface px-3 py-2"
    >
      <h2 className="label-xs flex min-h-10 items-center gap-1.5 text-warning">
        <AlertTriangle className="size-3.5" aria-hidden="true" />
        To settle
        <StatusPill label={String(total)} tone="warning" />
      </h2>
      <ul
        // Under the heading and Show all while the page is narrow, between them when it is wide.
        className="order-last flex w-full min-w-0 flex-wrap items-center gap-2 lg:order-none lg:w-auto lg:flex-1"
      >
        {approvals.map((item) => (
          <li key={item.id} className={row} title={`Waiting for your approval: ${item.title}`}>
            <ShieldQuestion className="size-3.5 shrink-0 text-warning" aria-hidden="true" />
            <span className="min-w-0 break-words">Waiting for your approval: {item.title}</span>
            <Button
              size="sm"
              variant="outline"
              className="h-6 shrink-0 px-2 text-note"
              onClick={() => onReview()}
            >
              Review
            </Button>
          </li>
        ))}
        {visible.map((item) => (
          <li
            key={item.id}
            className={row}
            title={[item.text, item.detail].filter(Boolean).join("\n")}
          >
            {item.tone === "destructive" ? (
              <AlertTriangle className="size-3.5 shrink-0 text-destructive" aria-hidden="true" />
            ) : (
              <Info className="size-3.5 shrink-0 text-warning" aria-hidden="true" />
            )}
            <span className="min-w-0 break-words">{item.text}</span>
            <Button
              size="sm"
              variant="outline"
              className="h-6 shrink-0 px-2 text-note"
              disabled={!supported || isBusy(item)}
              onClick={() => onFix(item)}
            >
              {isBusy(item) ? <Loader2 className="size-3 animate-spin" /> : null}
              {FIX_LABEL[item.fix]}
            </Button>
            {item.toolId && item.fix !== "read" && item.fix !== "write-code" ? (
              <Button
                size="sm"
                variant="ghost"
                className="h-6 shrink-0 px-2 text-note"
                aria-label={`Why: ${item.text}`}
                onClick={() => onOpen(item.toolId)}
              >
                Why
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {long ? (
        <Button
          size="sm"
          variant="ghost"
          className="my-1 h-7 px-2 text-note"
          aria-expanded={all}
          onClick={() => setAll((open) => !open)}
        >
          {all ? "Show fewer" : `Show all ${total}`}
        </Button>
      ) : null}
    </section>
  );
}
