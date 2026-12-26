import { useState } from "react";
import {
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  History,
  Info,
  PackageSearch,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Wrench,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DetailsSheet } from "@/components/friday/capability/DetailsSheet";
import { DataTable, EmptyState, StatusPill } from "@/components/friday/ui";
import type { CatalogEntry } from "@/lib/friday/catalog";
import { installer, isJobActive, type Job, type JobAction } from "@/lib/friday/installer-engine";
import { phaseTone } from "@/lib/friday/installer-sections";
import { useInstaller } from "@/lib/friday/use-installer";
import type { Confirm } from "./ConfirmDialog";
import { openFolderState, openPackageFolder } from "./open-folder";
import { ServiceButtons } from "./ServiceButtons";
import { statusTone } from "./status-tone";

const RESULT_TONE = { success: "accent", failed: "destructive", cancelled: "warning" } as const;

/** How FRIDAY gets this package, in the words the owner would use. */
function installRoute(entry: CatalogEntry): string {
  switch (entry.method) {
    case "winget":
      return "winget; if winget is missing or refuses, the vendor's own installer from its official release feed, checked against the vendor's SHA-256";
    case "pip":
      return "pip, into FRIDAY's own Python";
    case "npm":
      return "npm, globally";
    case "vendor":
      return "the vendor's installer or archive, downloaded from several official sources and checked against a pinned SHA-256";
    case "bundled":
      return "unpacked from what FRIDAY ships with, then kept current from the official release";
    case "api-key":
      return "a key you add in Models › Cloud";
    default:
      return entry.method;
  }
}

/** One package in the details sheet: what is on this PC, what the official source has, what to do, and what was done. */
export function PackageDetails({
  entry,
  onClose,
  onRun,
  onAsk,
  onCopy,
  onReview,
  confirm,
}: {
  entry: CatalogEntry;
  onClose: () => void;
  onRun: (pkg: string, action: JobAction) => void;
  onAsk: (pkg: string) => void;
  onCopy: (label: string, value: string) => void;
  onReview: (job: Job) => void;
  confirm: (question: Confirm) => void;
}) {
  const state = useInstaller();
  const status = installer.statusOf(entry);
  const installed = state.installed[entry.pkg] ?? null;
  const probe = state.probe[entry.pkg];
  const service = installer.serviceOf(entry.pkg);
  const busyJob = state.jobs.find((j) => j.pkg === entry.pkg && isJobActive(j.phase));
  const lastJob = [...state.jobs]
    .reverse()
    .find((j) => j.pkg === entry.pkg && !isJobActive(j.phase));
  // The same rules as the row: a package the scan has not looked at offers a scan, not a repair or an uninstall.
  const { actions, note } = installer.actionsOf(entry);
  const rollback = installer.rollbackOf(entry.pkg);
  const has = (kind: (typeof actions)[number]) => actions.includes(kind);
  const also = installer.alsoKnownAs(entry.pkg);
  const folder = openFolderState(probe?.path ?? "");
  const facts: [string, string][] = [
    ["Installed", installed ?? (status === "Unknown" ? "not scanned yet" : "not installed")],
    [
      "Newest",
      installer.latestKnown(entry)
        ? `${installer.latestOf(entry)} (read from the official source)`
        : "no official source names a newer version",
    ],
    ["Where", probe?.path || "—"],
    ["Installed by", probe?.manager ?? entry.method],
    ["How FRIDAY installs it", installRoute(entry)],
    ["Size", entry.size],
    ["Needs", entry.needs?.length ? entry.needs.join(", ") : "nothing else"],
    ...(also.length ? [["Also listed as", also.join(", ")] as [string, string]] : []),
  ];
  const [tab, setTab] = useState("overview");
  const past = state.history.filter((row) => row.pkg === entry.pkg);
  return (
    <DetailsSheet
      title={entry.pkg}
      idPrefix="install-details"
      summary={[entry.category, entry.notes].filter(Boolean).join(" · ")}
      onClose={onClose}
      backTo="#install-manager-panel input"
      badges={
        <>
          <StatusPill
            label={busyJob ? busyJob.phase : status}
            tone={busyJob ? phaseTone(busyJob.phase) : statusTone(status)}
          />
          <Badge variant="outline" className="label-xs">
            {entry.requirement}
          </Badge>
          <a
            href={entry.url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 font-mono text-xs text-primary hover:underline"
          >
            {entry.source}
            <ExternalLink className="size-3" />
          </a>
        </>
      }
      header={
        <div className="flex flex-wrap gap-1.5">
          {lastJob?.phase === "Needs OK" && !busyJob ? (
            <>
              <Button
                size="sm"
                title="Read what changes on this PC, then give your OK"
                onClick={() => onReview(lastJob)}
              >
                <ShieldCheck className="size-4" /> Approve
              </Button>
              <Button
                size="sm"
                variant="ghost"
                title="Say no: nothing runs and nothing changes"
                onClick={() => {
                  if (installer.decline(lastJob.id))
                    toast(`${lastJob.pkg} · ${lastJob.action} not approved`);
                }}
              >
                Decline
              </Button>
            </>
          ) : null}
          {has("scan") ? (
            <Button size="sm" disabled={state.scanning} onClick={() => installer.scanAll()}>
              <PackageSearch className="size-4" /> Scan
            </Button>
          ) : null}
          {has("install") ? (
            <Button
              size="sm"
              disabled={Boolean(busyJob)}
              onClick={() => onRun(entry.pkg, "install")}
            >
              <Download className="size-4" /> Install
            </Button>
          ) : null}
          {has("update") ? (
            <Button
              size="sm"
              disabled={Boolean(busyJob)}
              onClick={() => onRun(entry.pkg, "update")}
            >
              <Download className="size-4" /> Update to {installer.latestOf(entry)}
            </Button>
          ) : null}
          {has("repair") ? (
            <>
              <Button
                size="sm"
                variant="outline"
                disabled={Boolean(busyJob)}
                onClick={() => onRun(entry.pkg, "verify")}
              >
                <ShieldCheck className="size-4" /> Verify
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={Boolean(busyJob)}
                title="Repair installation"
                onClick={() => onRun(entry.pkg, "repair")}
              >
                <Wrench className="size-4" /> Repair
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={Boolean(busyJob) || !rollback.available}
                title={rollback.reason}
                onClick={() => onRun(entry.pkg, "rollback")}
              >
                <RotateCcw className="size-4" /> Roll back
              </Button>
            </>
          ) : null}
          {has("uninstall") ? (
            <Button
              size="sm"
              variant="ghost"
              className="text-destructive"
              disabled={Boolean(busyJob)}
              onClick={() =>
                confirm({
                  title: `Uninstall ${entry.pkg}?`,
                  lines: [
                    `${entry.pkg} ${installed ?? ""} is removed from this PC the way it was installed.`,
                    "Your files and FRIDAY's data stay. You can install it again from the Catalog.",
                  ],
                  confirmLabel: "Uninstall",
                  destructive: true,
                  run: () => onRun(entry.pkg, "uninstall"),
                })
              }
            >
              <Trash2 className="size-4" /> Uninstall
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            disabled={!probe?.path}
            title="Copy install path"
            onClick={() => onCopy("Path", probe?.path ?? "")}
          >
            <Copy className="size-4" /> Copy path
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!folder.enabled}
            title={folder.title}
            onClick={() => openPackageFolder(entry.pkg)}
          >
            <FolderOpen className="size-4" /> Open folder
          </Button>
          <Button
            size="sm"
            variant="ghost"
            title="Ask FRIDAY about this package"
            onClick={() => onAsk(entry.pkg)}
          >
            Ask FRIDAY
          </Button>
        </div>
      }
      tabs={[
        { key: "overview", label: "Overview", icon: Info },
        { key: "history", label: "History", icon: History, count: past.length },
      ]}
      value={tab}
      onTab={setTab}
    >
      {tab === "history" ? (
        past.length === 0 ? (
          <EmptyState
            title="Nothing was done to it from here yet."
            hint="An install, update, repair or rollback of this package is listed here."
          />
        ) : (
          <DataTable
            columns={["When", "Action", "Version", "Result"]}
            rowKey={(index) => past[index]?.id ?? index}
            rows={past.map((row) => [
              <span key="w" className="text-xs text-muted-foreground">
                {new Date(row.at).toLocaleString()}
              </span>,
              <span key="a" className="text-foreground">
                {row.action}
              </span>,
              <span key="v" className="font-mono text-xs text-muted-foreground">
                {row.from ?? "—"} → {row.to ?? "—"}
              </span>,
              <StatusPill key="r" label={row.result} tone={RESULT_TONE[row.result]} />,
            ])}
          />
        )
      ) : (
        <div className="space-y-3">
          <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[10rem_1fr]">
            {facts.map(([label, value]) => (
              <div key={label} className="contents">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="break-words font-mono text-xs text-foreground">{value}</dd>
              </div>
            ))}
          </dl>
          {note ? <p className="text-note text-warning">{note}</p> : null}
          {probe?.manual ? <p className="text-note text-warning">By hand: {probe.manual}</p> : null}
          {lastJob && lastJob.phase !== "Done" ? (
            <p className="text-note text-muted-foreground">
              Last attempt: {lastJob.phase === "Manual" ? "Manual step" : lastJob.phase} —{" "}
              {lastJob.error ?? lastJob.reason ?? lastJob.detail}
            </p>
          ) : null}
          {service ? (
            <div className="flex flex-wrap items-center gap-3 rounded-ctl border border-border/60 px-3 py-2">
              <span className="text-sm">
                Service:{" "}
                <span className={service.running ? "text-success" : "text-muted-foreground"}>
                  {service.running ? "running" : service.installed ? "stopped" : "not installed"}
                </span>
              </span>
              <ServiceButtons row={service} busy={state.serviceBusy[service.id]} />
            </div>
          ) : null}
        </div>
      )}
    </DetailsSheet>
  );
}
