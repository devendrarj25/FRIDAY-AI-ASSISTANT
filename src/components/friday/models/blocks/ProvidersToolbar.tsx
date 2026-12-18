import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { models as engine } from "@/lib/friday/models-engine";
import { useModelsPage } from "../use-models-page";

/** Sync now and Heal for the provider registry, plus its hint line and the newest line of what they did. */
export function ProvidersToolbar() {
  const { registry, state } = useModelsPage();
  const latest = state.log[0];
  return (
    <div className="flex flex-wrap items-center gap-2 lg:col-span-2">
      <Button size="sm" variant="outline" onClick={() => engine.syncKnowledge()}>
        <RefreshCw className="size-4" />
        Sync now
      </Button>
      <Button size="sm" variant="outline" onClick={() => engine.healProviders()}>
        Heal
      </Button>
      {registry.hint ? <p className="text-meta-sm text-muted-foreground">{registry.hint}</p> : null}
      {latest ? (
        <p
          role={latest.level === "error" ? "alert" : "status"}
          aria-live="polite"
          className="basis-full text-meta-sm text-muted-foreground"
          data-providers-latest=""
        >
          Latest: {latest.line}
        </p>
      ) : null}
    </div>
  );
}
