/**
 * The page's reading of config/cloud-models.json: which catalogue row stands for a cloud model that a vendor shut down.
 * The main process reads the same file (electron/cloud-models.cjs) and there the provider's live list decides. Pure.
 */
import table from "../../../config/cloud-models.json" with { type: "json" };

const RETIRED = table.retired as Readonly<Record<string, Readonly<Record<string, string>>>>;
const HANDLES = table.handles as Readonly<Record<string, string>>;

/** The catalogue id a stored one means today, or null when it was never replaced. */
export function replacedCatalogId(id: string): string | null {
  const handle = HANDLES[id];
  if (handle) return handle;
  for (const rows of Object.values(RETIRED)) {
    const next = Object.hasOwn(rows, id) ? rows[id] : undefined;
    if (next) return next;
  }
  return null;
}
