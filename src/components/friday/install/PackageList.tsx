/** One list of packages (Installed, Updates or the Catalog): search and filters, ticks with what to do with them, rows. */
import { useDeferredValue, useMemo, useRef, useState } from "react";
import { Download, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { BulkBar, type BulkAction } from "@/components/friday/capability/BulkBar";
import { CapabilityToolbar } from "@/components/friday/capability/CapabilityToolbar";
import { ErrorState } from "@/components/friday/PageStates";
import { EmptyState, HudPanel, LoadingState } from "@/components/friday/ui";
import type { CatalogEntry } from "@/lib/friday/catalog";
import { installer, sizeToMb } from "@/lib/friday/installer-engine";
import {
  CATALOG_FILTERS,
  inList,
  matchesQuery,
  type CatalogStatusFilter,
  type ListSection,
} from "@/lib/friday/installer-sections";
import type { Confirm } from "./ConfirmDialog";
import { ModelsLinkCard } from "./ModelsLinkCard";
import { PackageTable } from "./PackageTable";
import type { InstallPage } from "./use-install-page";

const SORTS = [
  { key: "listed", label: "As listed" },
  { key: "name", label: "Name" },
  { key: "size", label: "Largest first" },
] as const;
type Sort = (typeof SORTS)[number]["key"];

const EMPTY_TITLE: Record<ListSection, string> = {
  installed: "Nothing from this list is installed yet.",
  updates: "Everything listed is up to date.",
  catalog: "No catalog entries match this filter.",
};

export function PackageList({ page, section }: { page: InstallPage; section: ListSection }) {
  const { state, desktop, counts, entries, statuses, allCategories, query, setQuery } = page;
  const { category, setCategory, setStatus } = page;
  const tab: CatalogStatusFilter = section === "catalog" ? page.status : "all";
  // Filtering a long list follows typing at low priority, so the field never lags.
  const deferredQuery = useDeferredValue(query);
  const searchRef = useRef<HTMLInputElement>(null);
  const [sort, setSort] = useState<Sort>("listed");
  const [ticked, setTicked] = useState<ReadonlySet<string>>(() => new Set());

  const rows = useMemo((): CatalogEntry[] => {
    const shown = entries.filter((e) => {
      const status = statuses.get(e.pkg) ?? "Unknown";
      if (!inList(section, e, status, tab)) return false;
      if (category !== "all" && e.category !== category) return false;
      return matchesQuery(e, deferredQuery, state.probe[e.pkg]?.path ?? "");
    });
    if (sort === "name") shown.sort((a, b) => a.pkg.localeCompare(b.pkg));
    if (sort === "size") shown.sort((a, b) => sizeToMb(b.size) - sizeToMb(a.size));
    return shown;
  }, [entries, statuses, section, tab, category, deferredQuery, state.probe, sort]);

  const clear = () => {
    setQuery("");
    setCategory("all");
    if (section === "catalog" && tab !== "all") setStatus("all");
  };

  // Ticks only count what is still in this list; a row that left it (updated, removed) takes its tick with it.
  const here = entries.filter((e) => inList(section, e, statuses.get(e.pkg) ?? "Unknown"));
  const chosen = here.filter((e) => ticked.has(e.pkg));
  const shownPkgs = new Set(rows.map((e) => e.pkg));
  const can = (action: "install" | "update" | "repair") =>
    chosen.filter((e) => installer.actionsOf(e).actions.includes(action)).map((e) => e.pkg);
  const act = (action: "install" | "update" | "verify", pkgs: string[]) => () =>
    page.runMany(pkgs, action);
  const [toInstall, toUpdate, toVerify] = [can("install"), can("update"), can("repair")];
  /** Why a button waits: nothing is ticked, or nothing ticked can do it. */
  const none = (list: string[], why: string) =>
    list.length ? {} : { waits: chosen.length ? why : "Tick a package first" };
  const install: BulkAction = {
    key: "install",
    label: toInstall.length ? `Install (${toInstall.length})` : "Install",
    icon: Download,
    ticked: true,
    main: true,
    run: act("install", toInstall),
    ...none(toInstall, "Every ticked package is installed or not scanned yet"),
  };
  const update: BulkAction = {
    key: "update",
    label: toUpdate.length ? `Update (${toUpdate.length})` : "Update",
    icon: Download,
    ticked: true,
    main: section !== "catalog",
    run: act("update", toUpdate),
    ...none(toUpdate, "None of the ticked packages can update from here"),
  };
  const verify: BulkAction = {
    key: "verify",
    label: toVerify.length ? `Verify (${toVerify.length})` : "Verify",
    icon: ShieldCheck,
    ticked: true,
    run: act("verify", toVerify),
    ...none(toVerify, "None of the ticked packages is installed"),
  };

  /** Loading, error with Retry, preview and empty states shared by the three lists; null when the list can show. */
  const listState = (emptyTitle: string) => {
    if (!page.read && state.scanError)
      return (
        <ErrorState
          title="This PC could not be read"
          error={state.scanError}
          onRetry={() => void installer.refreshFromSystem(true)}
        />
      );
    if (!page.read) return <LoadingState label="Reading what is installed on this PC…" rows={4} />;
    if (rows.length === 0) {
      // The status filter belongs to the Catalog only: Installed and Updates ignore it, so it never counts there.
      const statusFiltered = section !== "catalog" ? false : tab !== "all";
      const filtered = Boolean(query) || category !== "all" || statusFiltered;
      return filtered ? (
        <EmptyState
          title={emptyTitle}
          hint="Nothing matches the search or filter."
          action={
            <Button size="sm" variant="outline" onClick={clear}>
              Clear filters
            </Button>
          }
        />
      ) : (
        <EmptyState title={emptyTitle} />
      );
    }
    return null;
  };

  const count = (key: CatalogStatusFilter) =>
    ({
      all: counts.all,
      installed: counts.installed,
      updates: counts.updates,
      missing: counts.missing,
      required: counts.requiredAll,
      blocking: counts.required,
    })[key];

  return (
    <>
      <HudPanel
        title={
          section === "installed"
            ? "Installed software"
            : section === "updates"
              ? "Updates available"
              : "Software Catalog"
        }
        hint={
          section === "updates"
            ? `${counts.updatable} can update here${counts.stuck ? ` · ${counts.stuck} still old after updating` : ""}`
            : `${rows.length} shown · ${desktop ? "read from this PC" : "preview engine"}`
        }
      >
        <CapabilityToolbar
          search={{
            value: query,
            onChange: setQuery,
            label: "Search packages, paths, sources or methods…",
            placeholder: "Search packages, paths, sources or methods…",
          }}
          searchRef={searchRef}
          selects={[
            {
              label: "Category",
              value: category,
              options: [
                { key: "all", label: "All categories" },
                ...allCategories.map((c) => ({ key: c, label: c })),
              ],
              onChange: setCategory,
            },
            {
              label: "Sort",
              value: sort,
              options: SORTS,
              onChange: (key) => setSort(key as Sort),
            },
          ]}
          {...(section === "catalog"
            ? {
                status: {
                  value: tab,
                  onChange: (key: string) => setStatus(key as CatalogStatusFilter),
                  tabs: CATALOG_FILTERS.map((f) => ({
                    key: f.key,
                    label: `${f.label} (${count(f.key)})`,
                  })),
                },
              }
            : {})}
          filtered={Boolean(query) || category !== "all" || tab !== "all"}
          onClear={clear}
        />
        <div className="space-y-3">
          {!desktop ? (
            <p className="text-note text-muted-foreground">
              Browser preview: the jobs below run on a simulated engine. The desktop app reads this
              PC and installs for real.
            </p>
          ) : null}
          {listState(EMPTY_TITLE[section]) ?? (
            <>
              <BulkBar
                label="Do with ticked packages"
                shown={rows.length}
                selected={chosen.length}
                hidden={chosen.filter((e) => !shownPkgs.has(e.pkg)).length}
                allShownSelected={rows.every((e) => ticked.has(e.pkg))}
                onSelectShown={(checked) =>
                  setTicked((prev) => {
                    const next = new Set(prev);
                    for (const e of rows) {
                      if (checked) next.add(e.pkg);
                      else next.delete(e.pkg);
                    }
                    return next;
                  })
                }
                onClearSelection={() => setTicked(new Set())}
                actions={
                  section === "catalog"
                    ? [install, update, verify]
                    : section === "updates"
                      ? [update]
                      : [update, verify]
                }
                busy={null}
                disabled={false}
              />
              <PackageTable
                variant={section}
                rows={rows}
                statuses={statuses}
                jobs={state.jobs}
                probe={state.probe}
                installed={state.installed}
                now={page.now}
                onRun={page.run}
                onDetails={page.openItem}
                onAsk={page.askAbout}
                onCopy={page.copyValue}
                onReview={page.reviewJob}
                confirm={(question: Confirm) => page.setPending(question)}
                ticks={{
                  has: (pkg) => ticked.has(pkg),
                  set: (pkg, on) =>
                    setTicked((prev) => {
                      const next = new Set(prev);
                      if (on) next.add(pkg);
                      else next.delete(pkg);
                      return next;
                    }),
                }}
              />
            </>
          )}
        </div>
      </HudPanel>
      <ModelsLinkCard />
    </>
  );
}
