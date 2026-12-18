import { ModelPanel } from "../ModelPanel";
import { CatalogScope, useCatalogScope, type CatalogScopeName } from "../catalog-scope";
import { CatalogFilters } from "./CatalogFilters";
import { CatalogSearchActions } from "./CatalogSearchActions";
import { CatalogTable } from "./CatalogTable";
import { FoundOnline } from "./FoundOnline";
import { RecommendedModels } from "./RecommendedModels";

function CatalogPanelBody() {
  const { tab, filtered, tooBig, poolSize } = useCatalogScope();
  return (
    <ModelPanel
      title={tab === "installed" ? "Installed models" : "Master catalog"}
      hint={`${filtered.length} of ${poolSize}${
        tooBig ? ` · ${tooBig} too big for this PC hidden` : ""
      }`}
      actions={<CatalogSearchActions />}
    >
      <FoundOnline />
      <RecommendedModels />
      <CatalogFilters />
      <CatalogTable />
    </ModelPanel>
  );
}

/**
 * The model list (or the installed list): search, found online, recommended, filters and the table.
 * Each mount keeps its own search and filters, so the lists on the Local and Cloud tabs stay apart.
 */
export function CatalogPanel({ scope }: { scope: CatalogScopeName }) {
  return (
    <CatalogScope scope={scope}>
      <CatalogPanelBody />
    </CatalogScope>
  );
}
