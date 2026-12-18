import { toast } from "sonner";
import { ModelPanel } from "../ModelPanel";
import { Button } from "@/components/ui/button";
import { desktopApi } from "@/lib/friday/desktop";
import { useModelsPage } from "../use-models-page";

/** Catalogue and pricing evidence: Refresh now, Verify capabilities, what changed. */
export function CatalogueStatus() {
  const {
    catalogueNote,
    setCatalogueNote,
    catalogueChanges,
    setCatalogueChanges,
    knowledgeLines,
    loadKnowledge,
  } = useModelsPage();
  return (
    <ModelPanel
      title="Catalogue"
      actions={
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              void (async () => {
                const api = desktopApi();
                const refreshed = await api?.catalogueRefresh?.();
                const row = await api?.catalogueStatus?.();
                const summary =
                  row?.summary || refreshed?.plan?.reason || "Catalogue refresh requested";
                const knowledge = refreshed?.knowledge;
                const pricing = knowledge?.skipped
                  ? ` Pricing sources kept as cached (${knowledge.skipped}).`
                  : knowledge?.applied?.length
                    ? ` Pricing re-read for ${knowledge.applied.join(", ")}.`
                    : knowledge?.kept?.length
                      ? ` Pricing sources kept as cached (${knowledge.kept[0]?.reason || "no change"}).`
                      : "";
                setCatalogueNote(`${summary}${pricing}`);
                setCatalogueChanges(Array.isArray(row?.changes) ? row.changes : []);
                loadKnowledge();
                toast(`${summary}${pricing}`);
              })();
            }}
          >
            Refresh now
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              void desktopApi()
                ?.verifyCapabilities?.("")
                .then((row) => {
                  toast(row?.reason || "Capability checks stay on a free-verified model.");
                });
            }}
          >
            Verify capabilities
          </Button>
        </div>
      }
    >
      <p className="text-xs text-muted-foreground">{catalogueNote}</p>
      {knowledgeLines.length > 0 ? (
        <ul className="mt-2 space-y-1 text-xs text-muted-foreground" aria-label="Pricing evidence">
          {knowledgeLines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      ) : null}
      {catalogueChanges.length > 0 ? (
        <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
          {catalogueChanges.slice(0, 8).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      ) : null}
    </ModelPanel>
  );
}
