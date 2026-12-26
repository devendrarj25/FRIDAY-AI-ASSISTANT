/** The Modules section: every module as an app tile, and the open app in its place. */
import { Boxes, ChevronRight, Star } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CapabilityToolbar } from "@/components/friday/capability/CapabilityToolbar";
import { isFilteredBy } from "@/components/friday/capability/capability-filters";
import type { CapabilityView } from "@/components/friday/capability/capability-model";
import { ErrorState } from "@/components/friday/PageStates";
import { EmptyState, HudPanel, LoadingState, StatusPill } from "@/components/friday/ui";
import type { CapabilityStatusKey } from "@/lib/friday/section-link";
import { relativeTime, statePill } from "../tools/tool-model";
import { ModuleAppView } from "./ModuleAppView";
import { ModuleIcon } from "./module-icon";
import type { ModulesPage } from "./use-module-apps";

function Tile({ row, page }: { row: CapabilityView; page: ModulesPage }) {
  const { listing, nameOf, openApp } = page.extra;
  const listed = listing.get(row.id);
  const name = nameOf(row.id);
  const pinned = page.pinned.has(row.id);
  const used = page.usage?.toolkits[row.id];
  const does = listed?.actions?.length ?? 0;
  return (
    <li className="relative min-w-0">
      <button
        id={`module-tile-${row.id}`}
        type="button"
        aria-label={`Open ${name}`}
        className="friday-btn hud-tile flex h-full w-full flex-col gap-2 rounded-surface p-3 text-left transition-colors hover:border-primary/45 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        onClick={() => openApp(row.id)}
      >
        <span className="flex w-full items-start gap-2 pr-6">
          <ModuleIcon name={listed?.icon} className="mt-0.5 size-5 shrink-0 text-primary" />
          <span className="min-w-0 break-words text-sm font-medium text-foreground">{name}</span>
        </span>
        <span
          className="line-clamp-3 break-words text-meta text-muted-foreground"
          title={row.summary}
        >
          {row.summary}
        </span>
        <span className="mt-auto flex w-full flex-wrap items-center gap-2 text-note text-muted-foreground">
          <StatusPill {...statePill(row)} />
          {does > 1 ? <span>does {does} things</span> : null}
          <span>
            {used?.runs ? `used ${relativeTime(used.lastAt ?? null, page.now)}` : "not used yet"}
          </span>
          <ChevronRight className="ml-auto size-4 text-primary/70" aria-hidden="true" />
        </span>
      </button>
      <button
        type="button"
        aria-label={`${pinned ? "Unpin" : "Pin"} ${name}`}
        aria-pressed={pinned}
        title={pinned ? "Pinned: shown first" : "Pin: show it first"}
        className="absolute right-3 top-3 rounded-ctl text-muted-foreground transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        onClick={() => page.pin(row)}
      >
        <Star className={`size-3.5 ${pinned ? "fill-current text-primary" : ""}`} />
      </button>
    </li>
  );
}

const Grid = ({ rows, page }: { rows: CapabilityView[]; page: ModulesPage }) => (
  <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
    {rows.map((row) => (
      <Tile key={row.id} row={row} page={page} />
    ))}
  </ul>
);

const STATUS: { key: CapabilityStatusKey; label: string }[] = [
  { key: "all", label: "All" },
  { key: "on", label: "On" },
  { key: "asks", label: "Asks" },
  { key: "off", label: "Off" },
  { key: "pinned", label: "Pinned" },
];

export function ModuleApps({ page }: { page: ModulesPage }) {
  const { rows, shown, filters, extra } = page;
  if (extra.row) return <ModuleAppView key={extra.row.id} row={extra.row} page={page} />;
  if (!page.supported)
    return (
      <EmptyState
        icon={Boxes}
        title="Modules run in the desktop app"
        hint="Open FRIDAY on your PC to open a module, fill in its form and get its report."
      />
    );
  if (page.loading) return <LoadingState label="Reading your modules…" rows={4} />;
  if (page.error && !rows.length)
    return (
      <ErrorState
        title="Your modules could not be listed"
        error={page.error}
        onRetry={() => void page.reload()}
      />
    );
  if (!rows.length)
    return (
      <EmptyState
        icon={Boxes}
        title="No modules installed yet"
        hint="Add one: marketplace, zip, folder, git clone, or let FRIDAY write one."
        action={
          <Button size="sm" variant="outline" onClick={() => page.setSection("create")}>
            Add a module
          </Button>
        }
      />
    );
  const groups = [...new Set(shown.map((row) => row.category))].sort();
  const pinned = shown.filter((row) => page.pinned.has(row.id));
  // One group needs no heading of its own; the pinned ones stand first in a group of theirs.
  const grouped = filters.category === "all" && groups.length > 1;
  return (
    <HudPanel
      title="Your modules"
      hint={`${shown.length} of ${rows.length} shown`}
      // The toolbar sticks to the top while the tiles scroll; a clipped panel would hold it.
      className="overflow-visible"
    >
      {extra.lost ? (
        <p
          role="alert"
          className="mb-3 flex flex-wrap items-center gap-2 rounded-ctl border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning"
        >
          {extra.lost} is not on this PC. It may have been removed or renamed.
          <Button size="sm" variant="ghost" className="h-6 px-2 text-note" onClick={extra.closeApp}>
            Dismiss
          </Button>
        </p>
      ) : null}
      <CapabilityToolbar
        search={{
          value: filters.query,
          onChange: (query) => page.setFilters({ query }),
          label: "Search modules",
          placeholder: "Search name, category, or summary…",
          hint: "@mine, @builtin, @on, @off and @failed work as words here",
        }}
        searchRef={page.searchRef}
        selects={[]}
        status={{
          // A filter only Manage offers ("Needs attention") still counts here and says so.
          value: filters.status,
          tabs: [
            ...STATUS.map(({ key, label }) => ({
              key,
              label: `${label} (${key === "all" ? rows.length : page.countOf(key)})`,
            })),
            ...(filters.status === "attention" || filters.status === "setup"
              ? [{ key: filters.status, label: `As in Manage (${shown.length})` }]
              : []),
          ],
          onChange: (key) => page.setFilters({ status: key as CapabilityStatusKey }),
        }}
        category={{
          value: filters.category,
          tabs: [
            { key: "all", label: "All categories" },
            ...page.categories.map((key) => ({
              key,
              label: `${key} (${rows.filter((row) => row.category === key).length})`,
            })),
          ],
          onChange: (category) => page.setFilters({ category }),
        }}
        filtered={isFilteredBy(filters)}
        onClear={page.clearFilters}
      />
      <div className="mt-3 space-y-5">
        {!shown.length ? (
          <EmptyState
            icon={Boxes}
            title="No modules match this filter."
            hint="Change the filters or the search."
            action={
              <Button size="sm" variant="outline" onClick={page.clearFilters}>
                Show all
              </Button>
            }
          />
        ) : grouped ? (
          <>
            {pinned.length ? (
              <section className="space-y-2" aria-label="Pinned">
                <h3 className="label-xs text-primary">Pinned</h3>
                <Grid rows={pinned} page={page} />
              </section>
            ) : null}
            {groups.map((group) => {
              const inside = shown.filter(
                (row) => row.category === group && !page.pinned.has(row.id),
              );
              return inside.length ? (
                <section key={group} className="space-y-2" aria-label={group}>
                  <h3 className="label-xs text-primary">{group}</h3>
                  <Grid rows={inside} page={page} />
                </section>
              ) : null;
            })}
          </>
        ) : (
          <Grid rows={shown} page={page} />
        )}
      </div>
    </HudPanel>
  );
}
