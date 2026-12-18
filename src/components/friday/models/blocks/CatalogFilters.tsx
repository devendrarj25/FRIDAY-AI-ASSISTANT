import { FilterTabs } from "@/components/friday/ui";
import { categories } from "@/lib/friday/model-catalog";
import { MODALITY_FILTERS, type FitFilter } from "@/lib/friday/model-sections";
import { installedKindOf } from "@/lib/friday/models-local";
import { SELECT_CLASS } from "../chat/chat-bits";
import { useCatalogScope } from "../catalog-scope";

/** Fit, type and input-output filters for the catalogue list. The hosted catalogue has no fit filter: nothing runs on this PC. */
export function CatalogFilters() {
  const { scope, fit, setFit, category, setCategory, modality, setModality } = useCatalogScope();
  // Ears and voices are the Voice tab's, so the Get models list offers no speech type to pick.
  const types =
    scope === "local" ? categories.filter((c) => installedKindOf(c) !== "voice") : categories;
  const modalities =
    scope === "local" ? MODALITY_FILTERS.filter((f) => !f.key.includes("audio")) : MODALITY_FILTERS;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2" data-catalog-filters="">
      {scope === "local" ? (
        <div className="flex items-center gap-2">
          <span className="text-meta text-muted-foreground">Fit</span>
          <FilterTabs
            tabs={[
              { key: "runs", label: "Runs on this PC" },
              { key: "all", label: "Everything" },
            ]}
            value={fit}
            onChange={(k) => setFit(k as FitFilter)}
          />
        </div>
      ) : null}
      <div className="flex min-w-0 items-center gap-2">
        <span className="text-meta text-muted-foreground">Type</span>
        <FilterTabs
          tabs={[{ key: "all", label: "All types" }, ...types.map((c) => ({ key: c, label: c }))]}
          value={category}
          onChange={(k) => setCategory(k as typeof category)}
          wrap
        />
      </div>
      <label className="flex items-center gap-2 text-meta text-muted-foreground">
        <span>I/O</span>
        <select
          aria-label="Input and output"
          value={modality}
          onChange={(event) => setModality(event.target.value)}
          className={SELECT_CLASS}
        >
          <option value="all">Any input → output</option>
          {modalities.map((f) => (
            <option key={f.key} value={f.key}>
              {f.label}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}
