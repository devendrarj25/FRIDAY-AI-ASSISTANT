import { FilterTabs } from "@/components/friday/ui";
import { categories } from "@/lib/friday/model-catalog";
import { MODALITY_FILTERS, type FitFilter } from "@/lib/friday/model-sections";
import { useCatalogScope } from "../catalog-scope";

/** Fit, source, type and input-output filters for the catalogue list. */
export function CatalogFilters() {
  const { scope, fit, setFit, kind, setKind, category, setCategory, modality, setModality } =
    useCatalogScope();
  return (
    <div className="mb-3 space-y-2">
      {kind !== "cloud" ? (
        <FilterTabs
          tabs={[
            { key: "runs", label: "Runs on this PC" },
            { key: "all", label: "Everything" },
          ]}
          value={fit}
          onChange={(k) => setFit(k as FitFilter)}
        />
      ) : null}
      {scope === "all" ? (
        <FilterTabs
          tabs={[
            { key: "all", label: "All sources" },
            { key: "local", label: "Local" },
            { key: "cloud", label: "Cloud" },
          ]}
          value={kind}
          onChange={(k) => setKind(k as typeof kind)}
        />
      ) : null}
      <FilterTabs
        tabs={[
          { key: "all", label: "All types" },
          ...categories.map((c) => ({ key: c, label: c })),
        ]}
        value={category}
        onChange={(k) => setCategory(k as typeof category)}
      />
      <FilterTabs
        tabs={[
          { key: "all", label: "Any input → output" },
          ...MODALITY_FILTERS.map((f) => ({ key: f.key, label: f.label })),
        ]}
        value={modality}
        onChange={setModality}
      />
    </div>
  );
}
