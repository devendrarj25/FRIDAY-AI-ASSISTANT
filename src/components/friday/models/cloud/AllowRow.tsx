import { memo, useMemo } from "react";
import type { ModelChip } from "@/lib/friday/model-chips";
import type { RegistryModel } from "@/lib/friday/model-registry";
import { rowFromRegistryModel } from "@/lib/friday/model-row-data";
import { proofCacheOf } from "@/lib/friday/models-chat";
import { waitingReason, waitsForBilling, type WaitContext } from "@/lib/friday/models-cloud";
import { ModelRow, type RowMenuItem } from "../ModelRow";

const MENU: readonly RowMenuItem[] = [{ id: "details" }];

/** The state chip of a row that is not in the list. A local chip: the router never sees it. */
const NOT_SELECTED: ModelChip = {
  kind: "state",
  label: "Not selected",
  detail: "",
  text: "Not selected",
  tone: "muted",
  icon: "ban",
  reason: "It is not in the allowlist, so the router will not use it once a list is saved.",
};

/**
 * One cloud model of the allowlist: the shared row with its own checkbox. A model that is in the list but cannot
 * answer yet because of the billing rules says so ("Allowed - waiting for paid access") and why, in the reason line;
 * a model that is not in the list says "Not selected".
 */
function AllowRowImpl({
  model,
  checked,
  onToggle,
  ctx,
}: {
  model: RegistryModel;
  checked: boolean;
  onToggle: (id: string, on: boolean) => void;
  ctx: WaitContext & { privateTarget: boolean };
}) {
  const row = useMemo(() => {
    const proof = proofCacheOf(model);
    const base = rowFromRegistryModel(model, {
      paidOpen: ctx.paidOpen,
      killSwitch: ctx.killSwitch,
      privateTarget: ctx.privateTarget,
      allowedWaitingForPaid: checked && waitsForBilling(model),
      ...(proof.cached ? { cached: true } : {}),
      ...(proof.cachedAgeMs !== undefined ? { cachedAgeMs: proof.cachedAgeMs } : {}),
    });
    const wait = checked ? waitingReason(model, ctx) : "";
    const notChecked = !checked && base.chips.state.label === "Allowed - waiting for paid access";
    const chips = {
      ...base.chips,
      ...(notChecked ? { state: NOT_SELECTED, usable: false } : {}),
      reasonLine:
        wait ||
        (notChecked ? model.disabledReason || "" : "") ||
        (checked ? "" : base.chips.reasonLine),
    };
    return { ...base, chips, detail: { ...base.detail, chips } };
  }, [model, checked, ctx]);

  return (
    <ModelRow
      row={row}
      selection={{
        variant: "checkbox",
        checked,
        onCheckedChange: (on) => onToggle(model.id, on),
      }}
      menu={MENU}
      favourite={false}
    />
  );
}

export const AllowRow = memo(AllowRowImpl);
