/** One question: who asks, what the yes would do, why, what exactly changes, and the answers. */
import { useId, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { ArrowRight, Check, ChevronDown, ChevronUp, Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { answer } from "./answer";
import { Button } from "@/components/ui/button";
import { StatusPill } from "@/components/friday/ui";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { relativeTime } from "@/components/friday/tools/tool-model";
import { routeTarget } from "@/lib/friday/notifications";
import { whenText } from "@/lib/friday/task-view";
import type { WaitingItem } from "@/lib/friday/waiting";

const RISK = {
  low: { label: "low risk", tone: "muted" },
  medium: { label: "changes something", tone: "warning" },
  high: { label: "high risk", tone: "destructive" },
} as const;
const FIRST = 4;

export function WaitingCard({
  item,
  now,
  short = false,
}: {
  item: WaitingItem;
  now: number;
  /** Without the list of changes, for the overview. */
  short?: boolean;
}) {
  const navigate = useNavigate();
  const listId = useId();
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<"yes" | "no" | null>(null);
  const changes = short ? [] : (item.changes ?? []);
  const say = async (yes: boolean) => {
    setBusy(yes ? "yes" : "no");
    const went = await answer(yes ? item.approve : item.deny);
    setBusy(null);
    if (went.ok)
      toast.message(yes ? `Approved: ${item.title}` : `Denied: ${item.title}`, {
        ...(went.note ? { description: went.note } : {}),
      });
  };
  const risk = RISK[item.risk ?? "medium"];
  return (
    <li className="space-y-2 rounded-surface border border-warning/30 bg-warning/5 p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-2 text-meta text-muted-foreground">
            <span className="break-words text-foreground">{item.who}</span>
            <StatusPill label={risk.label} tone={risk.tone} />
            {item.at ? <span>asked {relativeTime(item.at, now)}</span> : null}
            {item.endsAt ? <span>· ends {whenText(item.endsAt, now)} as a no</span> : null}
          </p>
          <p className="mt-1 break-words text-sm text-foreground">{item.title}</p>
          {item.why && !short ? (
            <p className="mt-0.5 whitespace-pre-wrap break-words text-meta text-muted-foreground">
              {item.why}
            </p>
          ) : null}
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          {item.route ? (
            <Button
              size="sm"
              variant={item.approve ? "ghost" : "default"}
              onClick={() => void navigate(routeTarget(item.route!) as never)}
            >
              {item.routeLabel ?? "Open"} <ArrowRight className="size-3.5" />
            </Button>
          ) : null}
          {item.deny ? (
            <Button
              size="sm"
              variant="outline"
              disabled={busy !== null}
              aria-label={`Deny: ${item.title}`}
              onClick={() => say(false)}
            >
              {busy === "no" ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <X className="size-3.5" />
              )}
              Deny
            </Button>
          ) : null}
          {item.approve ? (
            <Button
              size="sm"
              disabled={busy !== null}
              aria-label={`Approve: ${item.title}`}
              onClick={() => say(true)}
            >
              {busy === "yes" ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Check className="size-3.5" />
              )}
              Approve
            </Button>
          ) : null}
        </div>
      </div>
      {changes.length ? (
        <div className="rounded-ctl border border-border bg-background/60 p-2">
          <p className="label-xs text-muted-foreground">What changes</p>
          <ul id={listId} className="mt-1 space-y-0.5 text-meta">
            {(all ? changes : changes.slice(0, FIRST)).map((line, index) => (
              <li key={index} className="whitespace-pre-wrap break-words">
                {line}
              </li>
            ))}
          </ul>
          {changes.length > FIRST ? (
            <Button
              size="sm"
              variant="ghost"
              className={SMALL_BUTTON}
              aria-expanded={all}
              aria-controls={listId}
              onClick={() => setAll((open) => !open)}
            >
              {all ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
              {all ? "Show fewer" : `Show all ${changes.length}`}
            </Button>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}
