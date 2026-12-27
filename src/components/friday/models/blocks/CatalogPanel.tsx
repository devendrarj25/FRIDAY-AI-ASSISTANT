import { HudPanel } from "@/components/friday/ui";
import { CatalogScope, useCatalogScope, type CatalogScopeName } from "../catalog-scope";
import { CatalogFilters } from "./CatalogFilters";
import { CatalogSearchActions } from "./CatalogSearchActions";
import { CatalogTable } from "./CatalogTable";
import { FoundOnline } from "./FoundOnline";
import { EarList } from "../VoiceEars";
import { VoiceList } from "../VoiceVoices";
import { PcPlanCard } from "./PcPlanCard";
import { RecommendedModels } from "./RecommendedModels";

function CatalogPanelBody() {
  const { scope, filtered, tooBig, poolSize, query, kind } = useCatalogScope();
  const local = scope === "local";
  // Someone who searches wants the answer first; the suggestions come back when the box is empty.
  const searching = query.trim() !== "";
  // The ears and voices FRIDAY can run are the voice registry's rows, the same ones the Voice tab picks from.
  const speech =
    kind === "ears"
      ? { label: "Ears FRIDAY can run", list: <EarList show="get" /> }
      : kind === "voices"
        ? { label: "Voices FRIDAY can speak with", list: <VoiceList show="get" /> }
        : null;
  return (
    <HudPanel
      title={local ? "Get models" : "Master catalog"}
      hint={
        speech
          ? "each one works with her voice"
          : `${filtered.length} of ${poolSize}${tooBig ? ` · ${tooBig} too big for this PC hidden` : ""}`
      }
    >
      <div className="@container space-y-5">
        <section aria-label="Find a model" className="space-y-2">
          {local ? <p className="label-xs text-primary/80">Find a model</p> : null}
          <CatalogSearchActions />
          <CatalogFilters />
        </section>
        <FoundOnline />
        {speech ? (
          <section aria-label={speech.label} className="space-y-2">
            <p className="label-xs text-primary/80">{speech.label}</p>
            {speech.list}
          </section>
        ) : (
          <>
            {searching || !local ? null : <PcPlanCard />}
            {searching ? null : <RecommendedModels />}
            <CatalogTable />
          </>
        )}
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
