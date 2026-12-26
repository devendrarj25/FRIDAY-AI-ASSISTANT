/** What waits for the owner's yes before it goes to a service, answered on this page: the same approval as anywhere. */
import { useMemo, useSyncExternalStore } from "react";
import { Check, ShieldQuestion, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { allowGateItem } from "@/lib/friday/self/gate-allow";
import { governance, type GovItem, type GovState } from "@/lib/friday/self/governance";
import { SMALL_BUTTON } from "../tools/tool-button";

const NOTHING: GovState = { items: [], pending: [], lastChangeAt: 0 };

export const serviceApprovals = (pending: readonly GovItem[]): GovItem[] =>
  pending.filter(
    (item) =>
      item.stage === "waiting-approval" &&
      item.evidence.some((mark) => mark.startsWith("connector:")),
  );

export function useServiceApprovals(): GovItem[] {
  const { pending } = useSyncExternalStore(
    governance.subscribe,
    governance.getSnapshot,
    () => NOTHING,
  );
  return useMemo(() => serviceApprovals(pending), [pending]);
}

/** The questions about one open service, on its own sheet: the page behind it cannot be pressed meanwhile. */
export function OwnApprovals({ id }: { id: string }) {
  const items = useServiceApprovals();
  return (
    <ServiceApprovals items={items.filter((item) => item.evidence.includes(`connector:${id}`))} />
  );
}

export function ServiceApprovals({ items }: { items: readonly GovItem[] }) {
  if (!items.length) return null;
  return (
    <ul aria-label="Waits for your yes" className="space-y-2">
      {items.map((item) => (
        <li
          key={item.id}
          className="flex flex-wrap items-center gap-2 rounded-ctl border border-warning/40 bg-warning/5 px-3 py-2 text-meta text-foreground"
        >
          <ShieldQuestion className="size-4 shrink-0 text-warning" aria-hidden="true" />
          <span className="min-w-0 flex-1 basis-60">
            {item.title}
            <span className="block text-note text-muted-foreground">{item.rationale}</span>
          </span>
          <Button size="sm" className={SMALL_BUTTON} onClick={() => allowGateItem(item.id)}>
            <Check className="size-3" /> Yes, do it
          </Button>
          <Button
            size="sm"
            variant="outline"
            className={SMALL_BUTTON}
            onClick={() => governance.reject(item.id)}
          >
            <X className="size-3" /> No
          </Button>
        </li>
      ))}
    </ul>
  );
}
