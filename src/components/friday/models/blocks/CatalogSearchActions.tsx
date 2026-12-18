import { Search, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { models as engine } from "@/lib/friday/models-engine";
import { useModelsPage } from "../use-models-page";
import { useCatalogScope } from "../catalog-scope";

/**
 * Search box plus Search online, Latest and AI refresh. Models found online are local models to get and
 * show only in the Get models list, so Installed and the cloud list keep just the search box.
 */
export function CatalogSearchActions() {
  const { state } = useModelsPage();
  const { scope, query, setQuery } = useCatalogScope();
  const online = scope === "local" || scope === "all";
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="relative min-w-40 flex-1 sm:flex-none">
        <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
        {online ? (
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void engine.discover(query);
            }}
            placeholder="Search models… (Enter searches online)"
            aria-label="Search models"
            className="h-8 w-full pl-7 font-mono text-xs sm:w-72"
          />
        ) : (
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search models…"
            aria-label="Search models"
            className="h-8 w-full pl-7 font-mono text-xs sm:w-72"
          />
        )}
      </div>
      {online ? (
        <>
          <Button
            size="sm"
            variant="outline"
            disabled={state.discovering}
            onClick={() => engine.discover(query)}
          >
            {state.discovering ? "Searching online…" : "Search online"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={state.discovering}
            onClick={() => engine.discover(query, "latest")}
            title="Newest releases first, straight from the public index"
          >
            Latest
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={state.discovering}
            onClick={() => engine.aiRefreshCatalog(query)}
            title="Let FRIDAY's cloud model suggest current models — each one verified before it is listed"
          >
            <Zap className="size-3.5" />
            AI refresh
          </Button>
        </>
      ) : null}
    </div>
  );
}
