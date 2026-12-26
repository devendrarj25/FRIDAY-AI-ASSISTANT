/**
 * Every part of FRIDAY the one system map knows, as one list: problems first, a search, status and group chips, and a
 * sheet with everything known about one part. A component registered later shows up here by itself.
 */
import { useMemo, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { ArrowRight, Copy, Network, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { CapabilityToolbar } from "@/components/friday/capability/CapabilityToolbar";
import { DetailsSheet } from "@/components/friday/capability/DetailsSheet";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import {
  DataTable,
  EmptyState,
  HudPanel,
  LoadingState,
  StatusPill,
  toneForStatus,
} from "@/components/friday/ui";
import { copyText } from "@/lib/friday/clipboard";
import { routeTarget } from "@/lib/friday/notifications";
import { checkedText } from "@/lib/friday/status-presentation";
import type { PartStatus } from "@/lib/friday/status-sections";
import { systemMap, type MapEntry } from "@/lib/friday/system-map";
import { useSystemMap } from "@/lib/friday/use-system-map";
import {
  GROUP_NAME,
  STATUS_NAME,
  isPartProblem,
  ownerRouteOf,
  partGroupTabs,
  partStatusTabs,
  shownParts,
} from "./parts-model";

export type PartsAddress = {
  status?: PartStatus | undefined;
  group?: string | undefined;
  item?: string | undefined;
};

/** Missing is red like Offline; the shared table has no word for it. */
const tone = (entry: MapEntry) =>
  entry.status === "missing" ? "destructive" : toneForStatus(STATUS_NAME[entry.status]);

export function PartsList({
  title,
  at,
  go,
}: {
  title: string;
  at: PartsAddress;
  go: (to: PartsAddress) => void;
}) {
  const navigate = useNavigate();
  const map = useSystemMap();
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const status = at.status ?? "used";
  const group = map.entries.some((entry) => entry.group === at.group) ? at.group! : "all";
  const filter = { status, group, query };
  const rows = useMemo(
    () => shownParts(map.entries, { status, group, query }),
    [map.entries, status, group, query],
  );
  const problems = map.entries.filter(isPartProblem).length;
  const open = map.entries.find((entry) => entry.id === at.item);
  const openOwner = (entry: MapEntry) => void navigate(routeTarget(ownerRouteOf(entry)) as never);

  return (
    <HudPanel
      title={title}
      icon={Network}
      hint={
        map.entries.length
          ? `${rows.length} shown of ${map.entries.length} · ${problems ? `${problems} need${problems === 1 ? "s" : ""} attention` : "all healthy"}`
          : "mapping…"
      }
      className="overflow-visible"
      actions={
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            const next = systemMap.refresh();
            toast.success(`${next.entries.length} parts read again.`);
          }}
        >
          <RefreshCw className="size-3.5" /> Refresh
        </Button>
      }
    >
      {map.entries.length ? (
        <>
          <CapabilityToolbar
            search={{
              value: query,
              onChange: setQuery,
              label: "Search the parts of FRIDAY",
              placeholder: "Search a part, a group or what it says…",
            }}
            searchRef={searchRef}
            status={{
              value: status,
              onChange: (key) => go({ status: key as PartStatus, group: at.group }),
              tabs: partStatusTabs(map.entries, filter),
            }}
            category={{
              value: group,
              onChange: (key) => go({ status, group: key === "all" ? undefined : key }),
              tabs: partGroupTabs(map.entries, filter),
            }}
            filtered={status !== "used" || group !== "all" || query.trim() !== ""}
            onClear={() => {
              setQuery("");
              go({});
            }}
          />
          {rows.length ? (
            <DataTable
              pinLast
              step={25}
              rowKey={(index) => rows[index]?.id ?? index}
              columns={["Component", "Group", "Status", "Details", "Last checked", "Do"]}
              rows={rows.map((entry) => [
                <button
                  key="n"
                  type="button"
                  className="block max-w-[16rem] truncate rounded-ctl text-left text-foreground hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  title={entry.label}
                  onClick={() => go({ status, group: at.group, item: entry.id })}
                >
                  {entry.label}
                </button>,
                <span key="g" className="text-note text-muted-foreground">
                  {GROUP_NAME[entry.group]}
                </span>,
                <StatusPill key="s" label={STATUS_NAME[entry.status]} tone={tone(entry)} />,
                <span
                  key="d"
                  className="block max-w-[20rem] truncate xl:max-w-[26rem] 2xl:max-w-[44rem] text-muted-foreground"
                  title={entry.detail}
                >
                  {entry.detail || "—"}
                  {entry.version ? ` · ${entry.version}` : ""}
                </span>,
                <span key="c" className="font-mono text-xs text-muted-foreground">
                  {checkedText(entry.verifiedAt)}
                </span>,
                <Button
                  key="o"
                  size="sm"
                  variant="outline"
                  className={SMALL_BUTTON}
                  aria-label={`Open the page of ${entry.label}`}
                  onClick={() => openOwner(entry)}
                >
                  Open <ArrowRight className="size-3.5" />
                </Button>,
              ])}
            />
          ) : (
            <EmptyState
              icon={Network}
              title={
                status === "problems" && !query.trim()
                  ? "No degraded, stopped, or missing components."
                  : "No part matches"
              }
              hint="Clear the filters to see every part."
            />
          )}
        </>
      ) : (
        <LoadingState label="Reading every part…" rows={4} />
      )}
      {open ? (
        <DetailsSheet
          title={open.label}
          {...(open.version ? { version: open.version } : {})}
          badges={<StatusPill label={STATUS_NAME[open.status]} tone={tone(open)} />}
          summary={open.detail || "This part said nothing about itself."}
          header={
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={() => openOwner(open)}>
                Open its page <ArrowRight className="size-3.5" />
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={async () =>
                  (await copyText(JSON.stringify(open, null, 2)))
                    ? toast.success("Copied what is known about this part.")
                    : toast.error("Copying was blocked")
                }
              >
                <Copy className="size-3.5" /> Copy
              </Button>
            </div>
          }
          tabs={[{ key: "about", label: "About" }]}
          value="about"
          onTab={() => undefined}
          onClose={() => go({ status: at.status, group: at.group })}
          idPrefix="part"
        >
          <dl className="space-y-2 text-xs">
            {(
              [
                ["Id", open.id],
                ["Group", GROUP_NAME[open.group]],
                ["Folder or file", open.path || "not a file of its own"],
                ["Last checked", checkedText(open.verifiedAt)],
                ["Add-on", open.optional ? "yes, FRIDAY works without it" : "no"],
              ] as const
            ).map(([label, value]) => (
              <div key={label} className="grid grid-cols-[8rem_minmax(0,1fr)] gap-3">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="break-words font-mono text-foreground">{value}</dd>
              </div>
            ))}
          </dl>
          <p className="label-xs mb-2 mt-4 text-primary">Needs</p>
          {open.dependsOn.length ? (
            <ul className="flex flex-wrap gap-1.5">
              {open.dependsOn.map((id) => {
                const needed = map.entries.find((entry) => entry.id === id);
                return (
                  <li key={id}>
                    <Button
                      size="sm"
                      variant="outline"
                      className={SMALL_BUTTON}
                      disabled={!needed}
                      title={needed ? needed.detail : "Not in the map"}
                      onClick={() => go({ status: at.status, group: at.group, item: id })}
                    >
                      {needed?.label ?? id}
                      {needed ? ` · ${STATUS_NAME[needed.status]}` : ""}
                    </Button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">Nothing else.</p>
          )}
        </DetailsSheet>
      ) : null}
    </HudPanel>
  );
}
