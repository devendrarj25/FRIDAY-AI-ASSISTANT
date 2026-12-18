import { ModelPanel } from "../ModelPanel";
import { Button } from "@/components/ui/button";
import { models as engine } from "@/lib/friday/models-engine";
import { useModelsPage } from "../use-models-page";

/** Routing playground: a dry run that builds a route plan and calls no model. */
export function RoutingPlayground() {
  const { routeDraft, setRouteDraft, routePreview, setRoutePreview } = useModelsPage();
  return (
    <ModelPanel title="Routing playground" hint="dry run, no model is called">
      <div className="space-y-2">
        <textarea
          value={routeDraft}
          onChange={(event) => setRouteDraft(event.target.value)}
          placeholder="Ask something. This only builds a route plan."
          className="h-20 w-full rounded-ctl border border-border bg-surface px-2 py-1.5 text-sm text-foreground outline-none focus:border-primary/50"
        />
        <Button
          size="sm"
          variant="outline"
          onClick={() => engine.previewPrompt(routeDraft).then(setRoutePreview)}
        >
          Dry run
        </Button>
        <p className="text-meta text-muted-foreground">{routePreview}</p>
      </div>
    </ModelPanel>
  );
}
