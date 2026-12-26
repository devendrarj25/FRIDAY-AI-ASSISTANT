import { Search, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { desktopApi } from "@/lib/friday/desktop";
import { models as engine } from "@/lib/friday/models-engine";
import {
  AI_REFRESH_NEEDS_DESKTOP,
  SEARCH_CAPTION,
  SEARCH_ONLINE_NEEDS_DESKTOP,
} from "@/lib/friday/models-local";
import { useModelsPage } from "../use-models-page";
import { useCatalogScope } from "../catalog-scope";

/**
 * Search box plus Search online, Latest and AI refresh, with one caption under them. Models found online are local models
 * to get and show only in the Get models list, so the hosted catalogue keeps just the search box. A button the desktop
 * cannot run is disabled and says why.
 */
export function CatalogSearchActions() {
  const { state } = useModelsPage();
  const { scope, query, setQuery, searchKind } = useCatalogScope();
  const online = scope === "local";
  const canSearch = Boolean(desktopApi()?.searchModels);
  const canAi = Boolean(desktopApi()?.aiSuggestModels);
  return (
    <div className="space-y-1.5" data-catalog-search="">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-40 flex-1">
          <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          {online ? (
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void engine.discover(query, "downloads", searchKind);
              }}
              placeholder="Search models… (Enter searches online)"
              aria-label="Search models"
              className="h-8 w-full pl-7 font-mono text-xs"
            />
          ) : (
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search models…"
              aria-label="Search models"
              className="h-8 w-full pl-7 font-mono text-xs"
            />
          )}
        </div>
        {online ? (
          <>
            <Button
              size="sm"
              variant="outline"
              disabled={state.discovering || !canSearch}
              title={canSearch ? undefined : SEARCH_ONLINE_NEEDS_DESKTOP}
              onClick={() => engine.discover(query, "downloads", searchKind)}
            >
              {state.discovering ? "Searching online…" : "Search online"}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={state.discovering || !canSearch}
              onClick={() => engine.discover(query, "latest", searchKind)}
              title={
                canSearch
                  ? "Newest releases first, straight from the public index"
                  : SEARCH_ONLINE_NEEDS_DESKTOP
              }
            >
              Latest
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={state.discovering || !canAi}
              onClick={() => engine.aiRefreshCatalog(query)}
              title={
                canAi
                  ? "Let FRIDAY's cloud model suggest current models — each one verified before it is listed"
                  : AI_REFRESH_NEEDS_DESKTOP
              }
            >
              <Zap className="size-3.5" />
              AI refresh
            </Button>
          </>
        ) : null}
      </div>
      {online ? (
        <p data-search-caption="" className="text-meta-sm text-muted-foreground">
          {canSearch ? SEARCH_CAPTION : `${SEARCH_ONLINE_NEEDS_DESKTOP} ${SEARCH_CAPTION}`}
        </p>
      ) : null}
    </div>
  );
}
