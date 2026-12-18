import { useMemo } from "react";
import { Cloud } from "lucide-react";
import type { FreeGroup } from "@/lib/friday/models-cloud";
import { rowUsable } from "@/lib/friday/models-cloud";
import { chatRowFor, PRIVATE_TARGET_REASON } from "@/lib/friday/models-chat";
import { paidView } from "@/lib/friday/models-limits";
import { useBilling } from "@/lib/friday/use-billing";
import { useModelRegistry } from "@/lib/friday/use-model-registry";
import { useClock } from "../limits/use-clock";
import { ModelRow, ModelRowList, type RowMenuItem } from "../ModelRow";

const MENU: readonly RowMenuItem[] = [{ id: "details" }];

/**
 * The proven-free models of one provider, drawn by the shared model row (chips, reason line, Details). The rows only
 * show: choosing which model answers chat is the Chat tab's job, so there is no Use button here. A row the Private
 * quality target keeps off says so in its state chip, like the Chat list does.
 */
export function FreeRows({ group }: { group: FreeGroup }) {
  const { billing } = useBilling();
  const registry = useModelRegistry();
  const privateTarget = registry.qualityTarget === "private";
  const now = useClock(billing.grantUntil);
  const paidOpen = paidView(billing, now).open;
  const rows = useMemo(
    () =>
      group.rows.map((model) =>
        chatRowFor(
          {
            model,
            usable: rowUsable(model) && !privateTarget,
            reason: privateTarget ? PRIVATE_TARGET_REASON : model.disabledReason || "",
            privateBlocked: privateTarget,
          },
          {
            active: false,
            paidOpen,
            killSwitch: billing.killSwitch,
            privateTarget,
            fit: null,
            usedByJob: null,
            lastUsedAt: null,
          },
        ),
      ),
    [group.rows, privateTarget, paidOpen, billing.killSwitch],
  );
  return (
    <section aria-label={`Free models of ${group.name}`} data-free-group={group.providerId}>
      <h3 className="mb-1 flex items-center gap-1.5 text-meta text-primary">
        <Cloud className="size-3.5" aria-hidden="true" />
        {group.name}
      </h3>
      <ModelRowList label={`Proven-free models of ${group.name}`} header={false}>
        {rows.map((row) => (
          <ModelRow key={row.id} row={row} menu={MENU} favourite={false} />
        ))}
      </ModelRowList>
    </section>
  );
}
