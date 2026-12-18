import { useMemo } from "react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/friday/ui";
import { modelNameOf } from "@/lib/friday/model-row-data";
import { ownerDecisions } from "@/lib/friday/models-limits";
import { ModelPanel } from "./ModelPanel";
import { useModelsJump } from "./use-models-jump";
import { useModelsPage } from "./use-models-page";

const SHOWN = 4;

const names = (rows: ReturnType<typeof ownerDecisions>[number]["free"]) => {
  const shown = rows.slice(0, SHOWN).map(modelNameOf);
  return rows.length > SHOWN
    ? `${shown.join(", ")}, and ${rows.length - SHOWN} more`
    : shown.join(", ");
};

/**
 * Limits > Manage > Free-tier decisions: what you told FRIDAY was free (Treat key as free tier, Mark this model free),
 * read from the router's own price records. Read-only: the decisions are made and removed on the provider card in
 * Cloud > All cloud providers, so there is one place to change them.
 */
export function FreeTierDecisions() {
  const { registry } = useModelsPage();
  const jump = useModelsJump();
  const decisions = useMemo(() => ownerDecisions(registry.models), [registry.models]);
  const total = decisions.reduce((sum, d) => sum + d.free.length + d.paid.length, 0);
  const open = () => jump({ section: "cloud", open: "providers" });

  return (
    <ModelPanel title="Free-tier decisions" hint="read-only: change them on the provider card">
      <div className="space-y-3" data-free-tier-decisions="">
        {decisions.length === 0 ? (
          <EmptyState
            title="0 owner-declared free models."
            hint="Every free model here has official proof. You can still tell FRIDAY an account is on a free plan."
            action={
              <Button size="sm" variant="outline" onClick={open}>
                Open Cloud &gt; All cloud providers
              </Button>
            }
          />
        ) : (
          <>
            <p className="text-meta text-muted-foreground" data-decision-total="">
              {total} owner-declared {total === 1 ? "model" : "models"} across {decisions.length}{" "}
              {decisions.length === 1 ? "provider" : "providers"}. Official proof is never
              overridden by these.
            </p>
            <ul aria-label="Owner-declared models" className="divide-y divide-border/60">
              {decisions.map((decision) => (
                <li
                  key={decision.providerId}
                  className="py-2 text-meta"
                  data-decision={decision.providerId}
                >
                  <p className="font-medium">{decision.name}</p>
                  {decision.free.length > 0 ? (
                    <p className="text-muted-foreground">
                      Marked free by you ({decision.free.length}): {names(decision.free)}
                    </p>
                  ) : null}
                  {decision.paid.length > 0 ? (
                    <p className="text-muted-foreground">
                      Declared by you, not free ({decision.paid.length}): {names(decision.paid)}
                    </p>
                  ) : null}
                </li>
              ))}
            </ul>
            <Button size="sm" variant="outline" onClick={open}>
              Change on the provider card
            </Button>
          </>
        )}
      </div>
    </ModelPanel>
  );
}
