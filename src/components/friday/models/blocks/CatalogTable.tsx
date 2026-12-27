import { useState } from "react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/friday/ui";
import { CATALOG_PAGE, useCatalogScope } from "../catalog-scope";
import { CatalogRowList } from "../local/CatalogRowList";
import { CATALOG_EMPTY_LINE } from "@/lib/friday/models-local";

/** The master catalogue as shared rows, with Show more. Cloud rows offer Connect; local rows Download or Update. */
export function CatalogTable() {
  const {
    scope,
    filtered,
    catalogWindow,
    catalogKey,
    catalogStamp,
    setCatalogStamp,
    setCatalogPages,
    poolSize,
    unwired,
  } = useCatalogScope();
  const [showUnwired, setShowUnwired] = useState(false);
  const title =
    scope === "local"
      ? `Master catalog (${poolSize} known models)`
      : `Master catalog (${poolSize} hosted models)`;
  return (
    <section aria-label="Master catalog" className="space-y-2" data-catalog-scope={scope}>
      <p className="label-xs text-primary/80">{title}</p>
      {filtered.length === 0 ? (
        <EmptyState
          title="No model matches."
          hint={scope === "local" ? CATALOG_EMPTY_LINE : "Clear the search or the filters."}
        />
      ) : (
        <CatalogRowList label="Master catalog" specs={catalogWindow.rows} />
      )}
      <div className="flex flex-wrap items-center gap-2">
        {catalogWindow.more ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setCatalogStamp(catalogKey);
              setCatalogPages((pages) => (catalogStamp === catalogKey ? pages + 1 : 2));
            }}
          >
            Show {Math.min(CATALOG_PAGE, filtered.length - catalogWindow.rows.length)} more
          </Button>
        ) : null}
        <span role="status" className="text-meta text-muted-foreground">
          Showing {catalogWindow.rows.length} of {filtered.length}
        </span>
        {unwired.length ? (
          <Button
            size="sm"
            variant="ghost"
            aria-expanded={showUnwired}
            onClick={() => setShowUnwired((on) => !on)}
          >
            {showUnwired ? "Hide" : "Show"} not wired yet ({unwired.length})
          </Button>
        ) : null}
      </div>
      {showUnwired && unwired.length ? (
        <CatalogRowList label="Not wired yet" specs={unwired} header={false} />
      ) : null}
    </section>
  );
}
