import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { models as engine } from "@/lib/friday/models-engine";
import { useModelsPage } from "../use-models-page";

/** Sync now and Heal for the provider registry, plus its hint line. */
export function ProvidersToolbar() {
  const { registry } = useModelsPage();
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
    </div>
  );
}
