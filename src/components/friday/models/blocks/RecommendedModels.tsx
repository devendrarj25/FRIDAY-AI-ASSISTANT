import { useState } from "react";
import { MonitorCog } from "lucide-react";
import { Button } from "@/components/ui/button";
import { inModelKind } from "@/lib/friday/models-local";
import { useCatalogScope } from "../catalog-scope";
import { CatalogRowList } from "../local/CatalogRowList";
import { checkSystem } from "../look-again";
import { useModelsPage } from "../use-models-page";

/** Bigger rigs drawn before "Show all". */
const BIGGER_RIGS_FIRST = 3;

/** Recommended for this PC, and bigger models for a bigger rig: each a short list of rows with Download. */
export function RecommendedModels() {
  const page = useModelsPage();
  const { state } = page;
  const { scope, kind } = useCatalogScope();
  const recommended = page.recommended.filter((spec) => inModelKind(spec, kind));
  const stretch = page.stretch.filter((spec) => inModelKind(spec, kind));
  const [allRigs, setAllRigs] = useState(false);
  if (scope !== "local") return null;
  // Another kind is chosen and none of the suggestions is of it: the list under this has them.
  if (kind !== "all" && recommended.length + stretch.length === 0) return null;
  const probed = Boolean(state.system.probedAt);
  const pc = [
    state.system.gpu || "CPU",
    state.system.vramGb ? `${state.system.vramGb} GB VRAM` : "",
    state.system.ramGb ? `${state.system.ramGb} GB RAM` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="space-y-5" data-recommended="">
      <section aria-label="Recommended for this PC" className="space-y-1.5">
        <p className="label-xs text-primary/80">
          Recommended for this PC ({recommended.length}) · {pc}
        </p>
        {!probed ? (
          <p className="flex flex-wrap items-center gap-2 text-meta text-muted-foreground">
            PC not checked yet.
            <Button size="sm" variant="outline" onClick={() => checkSystem()}>
              <MonitorCog className="size-3.5" aria-hidden="true" />
              Check system
            </Button>
          </p>
        ) : recommended.length === 0 ? (
          <p className="text-meta text-muted-foreground">
            No catalog model fits this machine yet — run a hardware scan.
          </p>
        ) : (
          <CatalogRowList label="Recommended for this PC" specs={recommended} />
        )}
      </section>
      {probed && stretch.length > 0 ? (
        <section aria-label="Bigger rigs" className="space-y-1.5">
          <p className="label-xs text-primary/80">
            Bigger rigs (
            {allRigs || stretch.length <= BIGGER_RIGS_FIRST
              ? stretch.length
              : `${BIGGER_RIGS_FIRST} of ${stretch.length}`}
            ) · downloadable, needs more VRAM/RAM
          </p>
          <p className="text-meta-sm text-muted-foreground">
            Shown for planning. You can still install one.
          </p>
          <CatalogRowList
            label="Bigger rigs"
            specs={allRigs ? stretch : stretch.slice(0, BIGGER_RIGS_FIRST)}
          />
          {stretch.length > BIGGER_RIGS_FIRST ? (
            <Button size="sm" variant="ghost" onClick={() => setAllRigs((on) => !on)}>
              {allRigs ? "Show fewer" : `Show all ${stretch.length}`}
            </Button>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
