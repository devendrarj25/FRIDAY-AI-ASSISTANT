/** Every service FRIDAY can work with: one row each, connected ones first; a row opens its details. */
import { useDeferredValue, useMemo, useRef, useState } from "react";
import { Link2, Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DataTable, EmptyState, HudPanel, LoadingState } from "@/components/friday/ui";
import type { Connector } from "@/lib/friday/connectors";
import { CapabilityToolbar } from "../capability/CapabilityToolbar";
import { SMALL_BUTTON } from "../tools/tool-button";
import { relativeTime } from "../tools/tool-model";
import {
  categoryLabel,
  matchesSearch,
  matchesStatus,
  sortServices,
  type ServiceSort,
  type ServiceStatus,
} from "./connector-model";
import { ServiceStatePill } from "./ServiceStatePill";

const STATUS: { key: ServiceStatus; label: string }[] = [
  { key: "all", label: "All" },
  { key: "connected", label: "Connected" },
  { key: "attention", label: "Needs attention" },
  { key: "open", label: "Not connected" },
];

export function ServicesSection({
  services,
  loading,
  now,
  status,
  checking,
  onStatus,
  onOpen,
  onCheck,
}: {
  services: Connector[];
  loading: boolean;
  now: number;
  status: ServiceStatus;
  /** The services being checked now. */
  checking: ReadonlySet<string>;
  onStatus: (status: ServiceStatus) => void;
  onOpen: (id: string) => void;
  onCheck: (row: Connector) => void;
}) {
  const [query, setQuery] = useState("");
  // Filtering a long list follows typing at low priority, so the field never lags.
  const wanted = useDeferredValue(query);
  const [category, setCategory] = useState("all");
  const [sort, setSort] = useState<ServiceSort>("state");
  const searchRef = useRef<HTMLInputElement | null>(null);

  const categories = useMemo(
    () => [...new Set(services.map((row) => row.category).filter(Boolean))].sort(),
    [services],
  );
  const found = useMemo(
    () =>
      services.filter(
        (row) => (category === "all" || row.category === category) && matchesSearch(row, wanted),
      ),
    [services, category, wanted],
  );
  const rows = useMemo(
    () =>
      sortServices(
        found.filter((row) => matchesStatus(row, status)),
        sort,
      ),
    [found, status, sort],
  );
  const clear = () => {
    setQuery("");
    setCategory("all");
    onStatus("all");
  };

  return (
    <HudPanel title="All services" icon={Link2} hint={`${rows.length} shown of ${services.length}`}>
      <CapabilityToolbar
        search={{
          value: query,
          onChange: setQuery,
          label: "Search services",
          placeholder: "Search name, category, or summary…",
        }}
        searchRef={searchRef}
        selects={[
          {
            label: "Category",
            value: category,
            onChange: setCategory,
            options: [
              { key: "all", label: "All categories" },
              ...categories.map((key) => ({
                key,
                label: `${categoryLabel(key)} (${services.filter((c) => c.category === key).length})`,
              })),
            ],
          },
          {
            label: "Sort",
            value: sort,
            onChange: (key) => setSort(key as ServiceSort),
            options: [
              { key: "state", label: "Connected first" },
              { key: "used", label: "Last used" },
              { key: "name", label: "Name" },
            ],
          },
        ]}
        status={{
          value: status,
          onChange: (key) => onStatus(key as ServiceStatus),
          tabs: STATUS.map(({ key, label }) => ({
            key,
            label: `${label} (${found.filter((row) => matchesStatus(row, key)).length})`,
          })),
        }}
        filtered={Boolean(query) || category !== "all" || status !== "all"}
        onClear={clear}
      />
      {loading ? (
        <LoadingState label="Reading connector state…" rows={6} />
      ) : !rows.length ? (
        <EmptyState
          icon={Link2}
          title="No service matches"
          hint="Change the search or the filters. Anything with a web address and a token works as “Custom HTTP API”."
          action={
            <Button size="sm" variant="outline" onClick={clear}>
              Clear filters
            </Button>
          }
        />
      ) : (
        <DataTable
          pinLast
          step={20}
          rowKey={(index) => rows[index]!.id}
          columns={["Service", "Category", "State", "Last used", "Do"]}
          rows={rows.map((row) => {
            return [
              <button
                key="name"
                type="button"
                data-service={row.id}
                className="block max-w-md text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                onClick={() => onOpen(row.id)}
              >
                <span className="block truncate text-foreground">{row.name}</span>
                <span className="block truncate text-meta-sm text-muted-foreground">
                  {row.connected && row.account ? `Signed in as ${row.account}` : row.description}
                </span>
              </button>,
              <span key="category" className="text-note text-muted-foreground">
                {categoryLabel(row.category)}
              </span>,
              <span key="state" title={row.lastError || undefined}>
                <ServiceStatePill service={row} />
              </span>,
              <span key="used" className="text-note text-muted-foreground">
                {row.lastUsedAt ? relativeTime(row.lastUsedAt, now) : "—"}
              </span>,
              <span key="do" className="flex items-center gap-1">
                <Button
                  size="sm"
                  variant="outline"
                  className={SMALL_BUTTON}
                  aria-label={`${row.connected ? "Open" : "Set up"} ${row.name}`}
                  onClick={() => onOpen(row.id)}
                >
                  {row.connected ? "Open" : "Set up"}
                </Button>
                {row.connected || row.lastError ? (
                  <Button
                    size="sm"
                    variant="outline"
                    className={SMALL_BUTTON}
                    aria-label={`Check ${row.name} again`}
                    disabled={!row.configured || checking.has(row.id)}
                    title={row.configured ? "Check the connection again" : "Set it up first"}
                    onClick={() => onCheck(row)}
                  >
                    {checking.has(row.id) ? (
                      <Loader2 className="size-3 animate-spin" />
                    ) : (
                      <RefreshCw className="size-3" />
                    )}
                    Re-check
                  </Button>
                ) : null}
              </span>,
            ];
          })}
        />
      )}
    </HudPanel>
  );
}
