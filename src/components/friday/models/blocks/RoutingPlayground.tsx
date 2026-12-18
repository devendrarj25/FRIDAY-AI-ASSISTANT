import { useState } from "react";
import { ModelPanel } from "../ModelPanel";
import { Button } from "@/components/ui/button";
import { models as engine } from "@/lib/friday/models-engine";
import { useModelsPage } from "../use-models-page";

/** Routing playground: a dry run that builds a route plan and calls no model. */
export function RoutingPlayground() {
  const { routeDraft, setRouteDraft, routePreview, setRoutePreview, state } = useModelsPage();
  const [running, setRunning] = useState(false);
  const desktop = state.bridge === "desktop";
  const run = async () => {
    setRunning(true);
    try {
      setRoutePreview(await engine.previewPrompt(routeDraft));
    } finally {
      setRunning(false);
    }
  };
  return (
    <ModelPanel title="Routing playground" hint="dry run, no model is called">
      <div className="space-y-2">
        <textarea
          value={routeDraft}
          onChange={(event) => setRouteDraft(event.target.value)}
          placeholder="Ask something. This only builds a route plan."
          aria-label="Request for the dry run"
          className="h-20 w-full rounded-ctl border border-border bg-surface px-2 py-1.5 text-sm text-foreground outline-none focus:border-primary/50"
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" disabled={running} onClick={() => void run()}>
            Dry run
          </Button>
          <span className="text-meta text-muted-foreground">
            No model is called. It shows the order: privacy and billing rules, mode, job choice,
            scoring.
          </span>
        </div>
        {!desktop ? (
          <p className="text-meta text-muted-foreground">
            The router runs in the desktop app, so a dry run needs it.
          </p>
        ) : null}
        <p role="status" className="text-meta text-muted-foreground">
          {routePreview}
        </p>
      </div>
    </ModelPanel>
  );
}
