import { HudPanel } from "@/components/friday/ui";
import { CatalogScope, useCatalogScope, type CatalogScopeName } from "../catalog-scope";
import { CatalogFilters } from "./CatalogFilters";
import { CatalogSearchActions } from "./CatalogSearchActions";
import { CatalogTable } from "./CatalogTable";
import { FoundOnline } from "./FoundOnline";
import { RecommendedModels } from "./RecommendedModels";

function CatalogPanelBody() {
  const { scope, filtered, tooBig, poolSize, query } = useCatalogScope();
  const local = scope === "local";
  // Someone who searches wants the answer first; the suggestions come back when the box is empty.
  const searching = query.trim() !== "";
  return (
    <HudPanel
      title={local ? "Get models" : "Master catalog"}
      hint={`${filtered.length} of ${poolSize}${
        tooBig ? ` · ${tooBig} too big for this PC hidden` : ""
      }`}
    >
      <div className="@container space-y-5">
        <section aria-label="Find a model" className="space-y-2">
          {local ? <p className="label-xs text-primary/80">Find a model</p> : null}
          <CatalogSearchActions />
          <CatalogFilters />
        </section>
        <FoundOnline />
        {searching ? null : <RecommendedModels />}
        <CatalogTable />
      </div>
    </HudPanel>
  );
}

/**
 * The model list to get from: recommended for this PC, find a model, found online and the master catalogue, each with its
 * own search and filters. Each mount keeps its own state, so the lists on the Local and Cloud tabs stay apart.
 */
export function CatalogPanel({ scope }: { scope: CatalogScopeName }) {
  return (
    <CatalogScope scope={scope}>
      <CatalogPanelBody />
    </CatalogScope>
  );
}
