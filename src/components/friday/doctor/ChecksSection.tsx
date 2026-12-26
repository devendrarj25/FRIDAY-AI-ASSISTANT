/** Every check of the last scan, one row each, by area: find, filter, tick what can be repaired, open the rest. */
import { useDeferredValue, useMemo, useState, type RefObject } from "react";
import {
  ChevronDown,
  ChevronRight,
  ClipboardCopy,
  Download,
  ListChecks,
  ShieldCheck,
  Stethoscope,
  Wrench,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { EmptyState, HudPanel, StatusPill } from "@/components/friday/ui";
import { BulkBar } from "@/components/friday/capability/BulkBar";
import { CapabilityToolbar } from "@/components/friday/capability/CapabilityToolbar";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { filterChecks } from "@/lib/friday/doctor-awareness";
import { isHealthy, type DoctorCheck } from "@/lib/friday/doctor-engine";
import { DOCTOR_FILTERS, type DoctorFilter } from "@/lib/friday/doctor-sections";
import { CheckIcon } from "./CheckIcon";
import { checkPill, groupChecks } from "./doctor-model";
import type { StepGate } from "./NextStepButton";

const FILTER_LABEL: Record<DoctorFilter, string> = {
  all: "All",
  problems: "Problems",
  warnings: "Warnings",
  healthy: "Healthy",
  fixable: "Fixable",
  owner: "Only you",
  optional: "Optional",
};

/** How many rows an area shows before "Show all", while no filter is on: what is worst stands first. */
const FIRST = 5;

const canRepair = (check: DoctorCheck) => Boolean(check.fixable) && !isHealthy(check.status);

export function ChecksSection({
  checks,
  filter,
  onFilter,
  query,
  onQuery,
  searchRef,
  picked,
  onPicked,
  gate,
  fixing,
  onFixPicked,
  onFixAll,
  onCopyReport,
  onExport,
  onOpen,
}: {
  checks: readonly DoctorCheck[];
  filter: DoctorFilter;
  onFilter: (filter: DoctorFilter) => void;
  query: string;
  onQuery: (query: string) => void;
  searchRef: RefObject<HTMLInputElement | null>;
  picked: readonly string[];
  onPicked: (ids: string[]) => void;
  gate: StepGate;
  fixing: boolean;
  onFixPicked: () => void;
  onFixAll: () => void;
  onCopyReport: () => void;
  onExport: () => void;
  onOpen: (check: DoctorCheck) => void;
}) {
  const [area, setArea] = useState("all");
  const [whole, setWhole] = useState<ReadonlySet<string>>(() => new Set());
  const [folded, setFolded] = useState<Readonly<Record<string, boolean>>>({});
  // Filtering a long list follows typing at low priority, so the field never lags.
  const wanted = useDeferredValue(query);
  const areas = useMemo(() => groupChecks(checks), [checks]);
  const inArea = useMemo(
    () => (area === "all" ? [...checks] : checks.filter((check) => check.group === area)),
    [checks, area],
  );
  const shown = useMemo(
    () => filterChecks(inArea, { filter, query: wanted }),
    [inArea, filter, wanted],
  );
  const groups = useMemo(() => groupChecks(shown), [shown]);
  const found = useMemo(() => filterChecks(inArea, { query: wanted }), [inArea, wanted]);
  const repairs = checks.filter(canRepair);
  const shownRepairs = shown.filter(canRepair).map((check) => check.id);
  const filtered = filter !== "all" || Boolean(query) || area !== "all";
  const clear = () => {
    onQuery("");
    setArea("all");
    onFilter("all");
  };
  const tick = (id: string) =>
    onPicked(picked.includes(id) ? picked.filter((one) => one !== id) : [...picked, id]);
  const none = repairs.length ? undefined : "No check has a safe repair now";
  return (
    <HudPanel
      title="All checks"
      icon={Stethoscope}
      hint={`${shown.length} of ${checks.length} checks`}
      className="overflow-visible"
    >
      <CapabilityToolbar
        search={{
          value: query,
          onChange: onQuery,
          label: "Search checks",
          placeholder: "Search by name, area or cause…",
        }}
        searchRef={searchRef}
        selects={[
          {
            label: "Area",
            value: area,
            onChange: setArea,
            options: [
              { key: "all", label: "Every area" },
              ...areas.map((group) => ({
                key: group.name,
                label: `${group.name} (${group.checks.length})`,
              })),
            ],
          },
        ]}
        status={{
          value: filter,
          onChange: (key) => onFilter(key as DoctorFilter),
          tabs: DOCTOR_FILTERS.map((key) => ({
            key,
            label: `${FILTER_LABEL[key]} (${filterChecks(found, { filter: key }).length})`,
          })),
        }}
        filtered={filtered}
        onClear={clear}
      />
      <div className="mb-3">
        <BulkBar
          label="Repairs and report"
          shown={shownRepairs.length}
          selected={picked.length}
          hidden={picked.filter((id) => !shown.some((check) => check.id === id)).length}
          allShownSelected={
            shownRepairs.length > 0 && shownRepairs.every((id) => picked.includes(id))
          }
          onSelectShown={(on) =>
            onPicked(
              on
                ? [...new Set([...picked, ...shownRepairs])]
                : picked.filter((id) => !shownRepairs.includes(id)),
            )
          }
          onClearSelection={() => onPicked([])}
          busy={fixing ? (picked.length ? "picked" : "all") : null}
          disabled={gate.busy}
          actions={[
            {
              key: "every",
              label: "Select all fixable",
              icon: ListChecks,
              run: () => onPicked(repairs.map((check) => check.id)),
              ...(none ? { waits: none } : {}),
            },
            {
              key: "picked",
              label: `Fix Selected (${picked.length})`,
              icon: Wrench,
              run: onFixPicked,
              ticked: true,
              main: true,
              ...(gate.held ? { waits: gate.held } : {}),
            },
            {
              key: "all",
              label: "Fix All Safe Issues",
              icon: ShieldCheck,
              run: onFixAll,
              ...(gate.held || none ? { waits: gate.held || none! } : {}),
            },
            {
              key: "copy",
              label: "Copy report",
              icon: ClipboardCopy,
              run: onCopyReport,
              apart: true,
            },
            { key: "export", label: "Export report", icon: Download, run: onExport },
          ]}
        />
      </div>
      {!groups.length ? (
        <EmptyState
          icon={Stethoscope}
          title={filtered ? "No check matches" : "No check was read"}
          hint={filtered ? "Change the search, the area or the filter." : "Run a quick scan."}
        />
      ) : null}
      <div className="space-y-2">
        {groups.map((group) => {
          // Without a filter an area where all is well stays closed; a search or a filter shows what it found.
          const open = folded[group.name] ?? (filtered || group.bad > 0);
          const rows =
            filtered || whole.has(group.name) ? group.checks : group.checks.slice(0, FIRST);
          return (
            <section key={group.name} aria-label={group.name}>
              <button
                type="button"
                aria-expanded={open}
                onClick={() => setFolded((now) => ({ ...now, [group.name]: !open }))}
                className="flex w-full items-center gap-2 rounded-ctl border border-border bg-surface/40 px-2 py-1.5 text-left text-sm hover:border-primary/45 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                {open ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
                <span className="min-w-0 flex-1 truncate text-foreground">{group.name}</span>
                <span className="text-meta text-muted-foreground">
                  {group.checks.length} {group.checks.length === 1 ? "check" : "checks"}
                </span>
                {group.bad ? (
                  <StatusPill label={`${group.bad} to settle`} tone="warning" />
                ) : (
                  <StatusPill label="ok" tone="accent" />
                )}
              </button>
              {open ? (
                <ul className="divide-y divide-border/60 px-2">
                  {rows.map((check) => (
                    <li key={check.id} className="flex items-center gap-2 py-1.5">
                      <Checkbox
                        checked={picked.includes(check.id)}
                        onCheckedChange={() => tick(check.id)}
                        disabled={!canRepair(check) || gate.busy}
                        title={canRepair(check) ? "Tick to repair" : "Nothing to repair here"}
                        aria-label={`Select ${check.label}`}
                      />
                      <CheckIcon check={check} />
                      <button
                        type="button"
                        data-check={check.id}
                        aria-label={`Details of ${check.label}`}
                        onClick={() => onOpen(check)}
                        className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 rounded-ctl text-left hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                      >
                        <span className="text-sm">{check.label}</span>
                        <span
                          className="min-w-0 flex-1 basis-40 truncate text-meta-sm text-muted-foreground"
                          title={check.detail}
                        >
                          {check.detail}
                        </span>
                      </button>
                      <StatusPill {...checkPill(check)} />
                      {canRepair(check) ? (
                        <Button
                          size="sm"
                          variant="outline"
                          className={SMALL_BUTTON}
                          disabled={gate.busy || Boolean(gate.held)}
                          {...(gate.held ? { title: gate.held } : {})}
                          aria-label={`Repair: ${check.label}`}
                          onClick={() => gate.onRepair(check)}
                        >
                          <Wrench className="size-3.5" />
                          {gate.repairing.includes(check.id) ? "Repairing…" : "Repair"}
                        </Button>
                      ) : null}
                    </li>
                  ))}
                  {rows.length < group.checks.length ? (
                    <li className="py-1">
                      <Button
                        size="sm"
                        variant="ghost"
                        className={SMALL_BUTTON}
                        onClick={() => setWhole((now) => new Set([...now, group.name]))}
                      >
                        Show all {group.checks.length} of {group.name}
                      </Button>
                    </li>
                  ) : null}
                </ul>
              ) : null}
            </section>
          );
        })}
      </div>
    </HudPanel>
  );
}
