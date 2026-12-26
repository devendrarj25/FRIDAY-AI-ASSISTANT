/**
 * What needs the owner, one line per problem with the one step that settles it: an approval that waits, something that
 * failed its check, changed on disk or misses a program. It shows nothing when nothing is wrong.
 */
import { useState } from "react";
import { AlertTriangle, Info, Loader2, ShieldQuestion } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StatusPill } from "@/components/friday/ui";

export type SettleItem = {
  id: string;
  text: string;
  /** More of it, on hover. */
  detail?: string;
  /** `approval` is a question that waits for a yes; those come first and are always shown. */
  tone: "approval" | "destructive" | "warning";
  action: { label: string; busy?: boolean; disabled?: boolean; run: () => void };
  /** Opens the place that says why. */
  why?: () => void;
  /** The second button when it is not "Why": an approval answered in place has its "Deny" here. */
  whyLabel?: string;
};

/** Up to this many lines are simply shown; a longer list starts with the first few and "Show all N". */
const FITS = 3;
const FIRST = 2;

const ICON = {
  approval: { icon: ShieldQuestion, tone: "text-warning" },
  destructive: { icon: AlertTriangle, tone: "text-destructive" },
  warning: { icon: Info, tone: "text-warning" },
} as const;

export function SettleStrip({ items }: { items: readonly SettleItem[] }) {
  const [all, setAll] = useState(false);
  const total = items.length;
  if (!total) return null;
  const long = total > FITS;
  const approvals = items.filter((item) => item.tone === "approval");
  const problems = items.filter((item) => item.tone !== "approval");
  const visible = [
    ...approvals,
    ...(all || !long ? problems : problems.slice(0, Math.max(0, FIRST - approvals.length))),
  ];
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
        {visible.map((item) => {
          const { icon: Icon, tone } = ICON[item.tone];
          return (
            <li
              key={item.id}
              className="flex min-w-0 items-center gap-2 rounded-ctl border border-border px-2 py-1 text-xs"
              title={[item.text, item.detail].filter(Boolean).join("\n")}
            >
              <Icon className={`size-3.5 shrink-0 ${tone}`} aria-hidden="true" />
              <span className="min-w-0 break-words">{item.text}</span>
              <Button
                size="sm"
                variant="outline"
                className="h-6 shrink-0 px-2 text-note"
                disabled={Boolean(item.action.disabled || item.action.busy)}
                onClick={() => item.action.run()}
              >
                {item.action.busy ? <Loader2 className="size-3 animate-spin" /> : null}
                {item.action.label}
              </Button>
              {item.why ? (
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-6 shrink-0 px-2 text-note"
                  aria-label={`${item.whyLabel ?? "Why"}: ${item.text}`}
                  onClick={item.why}
                >
                  {item.whyLabel ?? "Why"}
                </Button>
              ) : null}
            </li>
          );
        })}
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
