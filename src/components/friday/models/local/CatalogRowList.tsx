import { memo } from "react";
import type { ModelSpec } from "@/lib/friday/model-catalog";
import { NEEDS_KEY_REASON } from "@/lib/friday/model-chips";
import { planCatalogMenu, planCatalogPrimary } from "@/lib/friday/models-local";
import { ModelRow, ModelRowList } from "../ModelRow";
import { useModelsJump } from "../use-models-jump";
import { toRowMenu, toRowPrimary } from "./local-menu";
import { useLocalRows } from "./use-local-rows";

/**
 * Catalogue models as shared rows with the download variant: Download (or Update) for a local model, Connect for a hosted
 * one whose provider has no key, and Details and Official source in More. Managing a model that is on this PC is the
 * Installed list's job, so an installed row here only says so.
 */
function CatalogRowListImpl({
  label,
  specs,
  header = true,
}: {
  label: string;
  specs: readonly ModelSpec[];
  header?: boolean;
}) {
  const tools = useLocalRows();
  const jump = useModelsJump();
  // Every hosted row without a key would print the same sentence: say it once above the list.
  const needsKey = specs.some((spec) => {
    const { chips } = tools.catalogRow(spec);
    return !chips.usable && chips.reasonLine === NEEDS_KEY_REASON;
  });
  return (
    <ModelRowList label={label} header={header} sharedReason={needsKey ? NEEDS_KEY_REASON : ""}>
      {specs.map((spec) => {
        const handlers = {
          prefsId: spec.id,
          hidden: false,
          connect: () => jump({ section: "cloud", open: "connect" }),
        };
        return (
          <ModelRow
            key={spec.id}
            row={tools.catalogRow(spec)}
            primary={toRowPrimary(planCatalogPrimary(tools.catalogPlan(spec)), spec, handlers)}
            menu={toRowMenu(planCatalogMenu(), spec, handlers).map((item) =>
              item.id === "official-source" ? { ...item, label: "Official source" } : item,
            )}
          />
        );
      })}
    </ModelRowList>
  );
}

export const CatalogRowList = memo(CatalogRowListImpl);
