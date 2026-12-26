import { useEffect, useState, type ReactNode } from "react";
import {
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  Info,
  MessageSquare,
  MoreHorizontal,
  PackageSearch,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Wrench,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { DataTable, StatusPill } from "@/components/friday/ui";
import type { CatalogEntry, CatalogStatus } from "@/lib/friday/catalog";
import {
  formatEta,
  installer,
  isJobActive,
  type Job,
  type JobAction,
  type JobPhase,
} from "@/lib/friday/installer-engine";
import {
  refreshInventoryRows,
  setupNotesByPkg,
  type SetupRowNote,
} from "@/lib/friday/installer-awareness";
import { checkedText, sourceLabel } from "@/lib/friday/installer-fit";
import {
  LIST_COLUMNS,
  METHOD_LABEL,
  jobOf,
  phaseTone,
  type ListSection,
} from "@/lib/friday/installer-sections";
import type { Confirm } from "./ConfirmDialog";
import { openFolderState, openPackageFolder } from "./open-folder";
import { statusTone } from "./status-tone";

const REQUIREMENT_DOT = {
  required: "bg-destructive",
  recommended: "bg-primary",
  optional: "bg-muted-foreground/50",
} as const;

export type PackageTableProps = {
  variant: ListSection;
  rows: CatalogEntry[];
  statuses: ReadonlyMap<string, CatalogStatus>;
  jobs: readonly Job[];
  probe: Readonly<Record<string, { path: string | null } | undefined>>;
  installed: Readonly<Record<string, string | null | undefined>>;
  now: number;
  onRun: (pkg: string, action: JobAction) => void;
  onDetails: (pkg: string) => void;
  onAsk: (pkg: string) => void;
  onCopy: (label: string, value: string) => void;
  onReview: (job: Job) => void;
  confirm: (question: Confirm) => void;
  /** Ticks in front of the rows, for the bulk bar above; left out, the table has none. */
  ticks?: { has: (pkg: string) => boolean; set: (pkg: string, on: boolean) => void };
};

/**
 * What setup recorded for the rows it did not leave ready (the root index, IPC inventory:read), read again after each
 * scan. Empty in the browser preview or before the first read.
 */
let notesForcedForScan: number | null = null;
function useSetupNotes(): ReadonlyMap<string, SetupRowNote> {
  const scannedAt = installer.getSnapshot().lastScanAt;
  const [notes, setNotes] = useState<ReadonlyMap<string, SetupRowNote>>(() => new Map());
  useEffect(() => {
    let live = true;
    // Only a new scan re-reads the disk; a tab switch or a second table reads the cached index.
    const force = Boolean(scannedAt) && scannedAt !== notesForcedForScan;
    if (force) notesForcedForScan = scannedAt;
    void refreshInventoryRows(force).then((index) => {
      if (live && index) setNotes(setupNotesByPkg(index.items));
    });
    return () => {
      live = false;
    };
  }, [scannedAt]);
  return notes;
}

function StatusCell({
  entry,
  status,
  job,
  setupNote,
}: {
  entry: CatalogEntry;
  status: CatalogStatus;
  job?: Job | undefined;
  setupNote?: SetupRowNote | undefined;
}) {
  if (job && isJobActive(job.phase)) {
    return (
      <span className="flex items-center gap-1.5">
        <StatusPill
          label={`${job.phase} ${Math.round(job.progress)}%`}
          tone={phaseTone(job.phase)}
        />
        {job.phase === "Downloading" && job.etaSeconds > 0 ? (
          <span className="text-meta-sm text-muted-foreground">{formatEta(job.etaSeconds)}</span>
        ) : null}
      </span>
    );
  }
  return (
    <span className="flex items-center gap-1">
      <StatusPill label={status} tone={statusTone(status)} />
      {job?.phase === "Needs OK" ? (
        <span title={job.reason ?? "waits for your OK"}>
          <StatusPill label="Needs OK" tone="warning" />
        </span>
      ) : job?.phase === "Manual" ? (
        <span title={job.reason ?? job.detail}>
          <StatusPill label="Manual step" tone="warning" />
        </span>
      ) : job?.phase === "Failed" ? (
        <span title={job.error ?? job.detail}>
          <StatusPill label="Last try failed" tone="destructive" />
        </span>
      ) : null}
      {installer.serviceOf(entry.pkg)?.running ? (
        <StatusPill label="running" tone="accent" />
      ) : null}
      {setupNote && status !== "Up to date" ? (
        <span title={setupNote.note}>
          <StatusPill label={setupNote.label} tone={setupNote.tone} />
        </span>
      ) : null}
    </span>
  );
}

/**
 * One row's buttons: the one action that matters now (Install, Update, Scan, Cancel or Review), then a More menu with
 * Details, Repair, Roll back, Copy install path, Open folder, the official page, Ask FRIDAY and Uninstall (confirmed
 * first). A row
 * the scan has not looked at offers a scan, never a repair or an uninstall of something nobody knows is there.
 */
export function RowActions({
  entry,
  job,
  path,
  props,
  align = "end",
}: {
  entry: CatalogEntry;
  job?: Job | undefined;
  path: string;
  /**
   * Where the buttons sit in their column. The Updates list has few, short columns, so its Actions column is wide:
   * there the buttons start under the "Actions" heading instead of leaving an empty band after Size.
   */
  align?: "start" | "end";
  props: Pick<
    PackageTableProps,
    "onRun" | "onDetails" | "onAsk" | "onCopy" | "onReview" | "confirm"
  >;
}) {
  const { actions, note } = installer.actionsOf(entry);
  const busy = Boolean(job && isJobActive(job.phase));
  const rollback = installer.rollbackOf(entry.pkg);
  const has = (kind: (typeof actions)[number]) => actions.includes(kind);
  const folder = openFolderState(path);
  let primary: ReactNode = null;
  if (busy && job) {
    primary = (
      <Button
        size="sm"
        variant="ghost"
        className="h-6 px-2 text-note text-muted-foreground"
        title="Cancel this install"
        onClick={() => installer.cancel(job.id)}
      >
        <X className="size-3" /> Cancel
      </Button>
    );
  } else if (job?.phase === "Needs OK") {
    primary = (
      <Button
        size="sm"
        variant="outline"
        className="h-6 px-2 text-note"
        title="FRIDAY waits for your OK before it changes this PC"
        onClick={() => props.onReview(job)}
      >
        <ShieldCheck className="size-3" /> Review
      </Button>
    );
  } else if (has("install")) {
    primary = (
      <Button
        size="sm"
        variant="outline"
        className="h-6 px-2 text-note"
        title={`Install ${entry.pkg} from ${entry.source}`}
        onClick={() => props.onRun(entry.pkg, "install")}
      >
        <Download className="size-3" /> Install
      </Button>
    );
  } else if (has("update")) {
    primary = (
      <Button
        size="sm"
        variant="outline"
        className="h-6 px-2 text-note"
        title={`Update ${entry.pkg} to ${installer.latestOf(entry)}`}
        onClick={() => props.onRun(entry.pkg, "update")}
      >
        <Download className="size-3" /> Update
      </Button>
    );
  } else if (has("scan")) {
    primary = (
      <Button
        size="sm"
        variant="ghost"
        className="h-6 px-2 text-note"
        title="Not scanned on this PC yet: scan to read its real state"
        onClick={() => installer.scanAll()}
      >
        <PackageSearch className="size-3" /> Scan
      </Button>
    );
  }
  return (
    <div
      data-actions-align={align}
      className={`flex items-center gap-1 ${align === "start" ? "justify-start" : "justify-end"}`}
    >
      {note ? (
        <span className="max-w-[12rem] truncate text-meta-sm text-muted-foreground" title={note}>
          {note}
        </span>
      ) : null}
      {primary}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-6 px-1.5 text-note"
            aria-label={`More actions for ${entry.pkg}`}
            title={`More actions for ${entry.pkg}`}
          >
            <MoreHorizontal className="size-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuItem
            title="Show this package's details"
            onSelect={() => props.onDetails(entry.pkg)}
          >
            <Info className="size-4" /> Details
          </DropdownMenuItem>
          {has("repair") ? (
            <DropdownMenuItem
              title="Repair installation"
              disabled={busy}
              onSelect={() => props.onRun(entry.pkg, "repair")}
            >
              <Wrench className="size-4" /> Repair
            </DropdownMenuItem>
          ) : null}
          {has("repair") ? (
            <DropdownMenuItem
              title={rollback.reason}
              disabled={busy || !rollback.available}
              onSelect={() => props.onRun(entry.pkg, "rollback")}
            >
              <RotateCcw className="size-4" />
              {rollback.target ? `Roll back to ${rollback.target}` : "Roll back"}
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem
            title="Copy install path"
            disabled={!path}
            onSelect={() => props.onCopy("Path", path)}
          >
            <Copy className="size-4" /> Copy install path
          </DropdownMenuItem>
          <DropdownMenuItem
            title={folder.title}
            disabled={!folder.enabled}
            onSelect={() => void openPackageFolder(entry.pkg)}
          >
            <FolderOpen className="size-4" /> Open folder
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <a
              href={entry.url}
              target="_blank"
              rel="noreferrer"
              title={`Official page: ${entry.source}`}
            >
              <ExternalLink className="size-4" /> Official page
            </a>
          </DropdownMenuItem>
          <DropdownMenuItem
            title="Ask FRIDAY about this package"
            onSelect={() => props.onAsk(entry.pkg)}
          >
            <MessageSquare className="size-4" /> Ask FRIDAY
          </DropdownMenuItem>
          {has("uninstall") ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                title="Uninstall"
                disabled={busy}
                className="text-destructive"
                onSelect={() =>
                  props.confirm({
                    title: `Uninstall ${entry.pkg}?`,
                    lines: [
                      `${entry.pkg} ${installer.installedVersion(entry.pkg) ?? ""} is removed from this PC the way it was installed (${METHOD_LABEL[entry.method]}).`,
                      "Your files and FRIDAY's data stay. You can install it again from this list.",
                    ],
                    confirmLabel: "Uninstall",
                    destructive: true,
                    run: () => props.onRun(entry.pkg, "uninstall"),
                  })
                }
              >
                <Trash2 className="size-4" /> Uninstall
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function PackageCell({
  entry,
  showCategory,
  onDetails,
}: {
  entry: CatalogEntry;
  showCategory: boolean;
  onDetails: (pkg: string) => void;
}) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span
        aria-hidden="true"
        className={`size-1.5 shrink-0 rounded-full ${REQUIREMENT_DOT[entry.requirement]}`}
      />
      <span className="flex min-w-0 flex-col">
        <button
          type="button"
          className="truncate text-left text-foreground hover:underline"
          title={`${entry.notes ?? entry.pkg} (${entry.requirement})`}
          onClick={() => onDetails(entry.pkg)}
        >
          {entry.pkg}
        </button>
        {showCategory ? (
          <span className="label-xs text-muted-foreground">{entry.category}</span>
        ) : null}
      </span>
    </span>
  );
}

const SourceLink = ({ entry }: { entry: CatalogEntry }) => (
  <a
    href={entry.url}
    target="_blank"
    rel="noreferrer"
    className="inline-flex items-center gap-1 font-mono text-xs text-primary hover:underline"
  >
    {entry.source}
    <ExternalLink className="size-3" />
  </a>
);

/** One list (Installed, Updates or Catalog) on the shared DataTable, with one action cluster per row. */
export function PackageTable(props: PackageTableProps) {
  const { variant, rows, statuses, ticks } = props;
  const setupNotes = useSetupNotes();
  return (
    <DataTable
      pinLast
      step={25}
      columns={ticks ? ["", ...LIST_COLUMNS[variant]] : LIST_COLUMNS[variant]}
      rowKey={(index) => rows[index]?.pkg ?? index}
      rows={rows.map((entry) => {
        const status = statuses.get(entry.pkg) ?? "Unknown";
        const job = jobOf(props.jobs, entry.pkg);
        const path = props.probe[entry.pkg]?.path ?? "";
        const installedVersion = props.installed[entry.pkg] ?? null;
        const actions = (
          <RowActions
            key="a"
            entry={entry}
            job={job}
            path={path}
            props={props}
            align={variant === "updates" ? "start" : "end"}
          />
        );
        const tick = ticks
          ? [
              <Checkbox
                key="t"
                checked={ticks.has(entry.pkg)}
                onCheckedChange={(next) => ticks.set(entry.pkg, next === true)}
                aria-label={`Select ${entry.pkg}`}
              />,
            ]
          : [];
        const name = (
          <PackageCell
            key="n"
            entry={entry}
            showCategory={variant !== "catalog"}
            onDetails={props.onDetails}
          />
        );
        if (variant === "installed") {
          const latest = installer.latestOf(entry);
          return [
            ...tick,
            name,
            <span key="v" className="font-mono text-xs text-foreground">
              {installedVersion ?? "—"}
              {status === "Update available" ? (
                <span className="text-warning"> → {latest}</span>
              ) : null}
            </span>,
            <StatusCell
              key="s"
              entry={entry}
              status={status}
              job={job}
              setupNote={setupNotes.get(entry.pkg.toLowerCase())}
            />,
            <span
              key="p"
              className="block max-w-[clamp(10rem,24vw,40rem)] truncate font-mono text-xs text-muted-foreground"
              title={path || "not probed"}
            >
              {path || "—"}
            </span>,
            actions,
          ];
        }
        if (variant === "updates") {
          const check = installer.updateCheckOf(entry.pkg);
          return [
            ...tick,
            name,
            <span key="v" className="font-mono text-xs text-foreground">
              {installedVersion ?? "—"}{" "}
              <span className="text-warning">→ {installer.latestOf(entry)}</span>
            </span>,
            <span key="src" className="text-xs text-muted-foreground" title={entry.url}>
              {check?.source ? sourceLabel(check.source) : entry.source}
              {check?.stale ? " · stale" : ""}
            </span>,
            <span key="c" className="text-xs text-muted-foreground">
              {checkedText(check?.checkedAt ?? null, props.now)}
            </span>,
            <span key="z" className="font-mono text-xs text-muted-foreground">
              {entry.size}
            </span>,
            actions,
          ];
        }
        return [
          ...tick,
          name,
          <span key="c" className="label-xs text-muted-foreground">
            {entry.category}
          </span>,
          <StatusCell
            key="s"
            entry={entry}
            status={status}
            job={job}
            setupNote={setupNotes.get(entry.pkg.toLowerCase())}
          />,
          <Badge key="m" variant="outline" className="label-xs">
            {METHOD_LABEL[entry.method]}
          </Badge>,
          <span key="z" className="font-mono text-xs text-muted-foreground">
            {entry.size}
          </span>,
          <SourceLink key="src" entry={entry} />,
          actions,
        ];
      })}
    />
  );
}
