import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { FilterTabs } from "@/components/friday/ui";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { categories } from "@/lib/friday/model-catalog";
import {
  MODALITY_FILTERS,
  MODEL_KINDS,
  type FitFilter,
  type ModelKind,
} from "@/lib/friday/model-sections";
import { installedKindOf } from "@/lib/friday/models-local";
import { SELECT_CLASS } from "../chat/chat-bits";
import { useCatalogScope } from "../catalog-scope";

/**
 * What the owner is looking for, whether it runs here, and behind More filters the exact type and what goes in and out.
 * The hosted catalogue has no kind row and no fit filter: nothing of it runs on this PC. Ears and voices are lists of
 * their own, so nothing else narrows them.
 */
export function CatalogFilters() {
  const { scope, kind, setKind, fit, setFit, category, setCategory, modality, setModality } =
    useCatalogScope();
  const [more, setMore] = useState(false);
  const speech = kind === "ears" || kind === "voices";
  const local = scope === "local";
  const exact = !local || more || category !== "all" || modality !== "all";
  // Ears and voices are kinds of their own, so the exact types name no speech type.
  const types =
    scope === "local" ? categories.filter((c) => installedKindOf(c) !== "voice") : categories;
  const modalities =
    scope === "local" ? MODALITY_FILTERS.filter((f) => !f.key.includes("audio")) : MODALITY_FILTERS;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2" data-catalog-filters="">
      {local ? (
        <div className="flex min-w-0 basis-full items-center gap-2">
          <span className="text-meta text-muted-foreground">Kind</span>
          <FilterTabs
            label="Kind of model"
            tabs={[{ key: "all", label: "All" }, ...MODEL_KINDS]}
            value={kind}
            onChange={(k) => {
              setKind(k as ModelKind | "all");
              setCategory("all");
              setModality("all");
            }}
            wrap
          />
        </div>
      ) : null}
      {local && !speech ? (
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
      {local && !speech ? (
        <Button
          size="sm"
          variant="ghost"
          aria-expanded={exact}
          onClick={() => {
            setMore(!exact);
            // Folded away, a filter must not go on hiding rows.
            if (exact) {
              setCategory("all");
              setModality("all");
            }
          }}
        >
          More filters
          <ChevronDown
            className={cn("size-3.5 transition-transform", exact && "rotate-180")}
            aria-hidden="true"
          />
        </Button>
      ) : null}
      {exact && !speech ? (
        <>
          <div className="flex min-w-0 items-center gap-2">
            <span className="text-meta text-muted-foreground">Type</span>
            <FilterTabs
              tabs={[
                { key: "all", label: "All types" },
                ...types.map((c) => ({ key: c, label: c })),
              ]}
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
        </>
      ) : null}
    </div>
  );
}
