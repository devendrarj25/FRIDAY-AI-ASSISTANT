/** Build & package: make an installer, a portable copy or a zip on this PC, follow it, and keep what came out. */
import {
  Archive,
  Download,
  FolderOpen,
  FolderUp,
  HardDriveDownload,
  Loader2,
  Package,
  PackageCheck,
  RefreshCw,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  EmptyState,
  FilterTabs,
  HudPanel,
  LoadingState,
  MetricBar,
  StatusPill,
} from "@/components/friday/ui";
import {
  formatBytes,
  type BuildIdentity,
  type BuildJob,
  type ImportItem,
} from "@/lib/friday/import-engine";
import { cn } from "@/lib/utils";
import { SELECT_CLASS } from "../tools/tool-args";
import { SMALL_BUTTON } from "../tools/tool-button";
import type { BuildDesk, BuildKind } from "./use-build-desk";

const FIELD = "mt-1 h-8 border-primary/25 bg-surface font-mono text-xs";

function PackageForm({ desk, items }: { desk: BuildDesk; items: readonly ImportItem[] }) {
  const friday = desk.identity === "friday";
  return (
    <HudPanel title="Package locally" hint="nothing is sent to GitHub">
      <p className="label-xs mb-2 text-muted-foreground">This artifact is</p>
      <FilterTabs
        label="This artifact is"
        value={desk.identity}
        onChange={(key) => desk.setIdentity(key as BuildIdentity)}
        tabs={[
          { key: "friday", label: "FRIDAY's own app" },
          { key: "other", label: "Other app / project" },
        ]}
      />
      <p className="label-xs mb-2 mt-3 text-muted-foreground">Kind</p>
      <FilterTabs
        label="Kind of artifact"
        value={desk.kind}
        onChange={(key) => desk.setKind(key as BuildKind)}
        tabs={[
          { key: "exe", label: "Windows EXE installer" },
          { key: "portable", label: "Portable" },
          { key: "zip", label: "ZIP archive" },
        ]}
      />
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <label className="label-xs text-muted-foreground">
          Name
          <Input
            value={desk.name}
            disabled={friday}
            onChange={(e) => desk.setName(e.target.value)}
            placeholder="App name"
            className={FIELD}
          />
        </label>
        <label className="label-xs text-muted-foreground">
          Version
          <Input
            value={desk.version}
            disabled={friday}
            onChange={(e) => desk.setVersion(e.target.value)}
            placeholder="1.0.0"
            className={FIELD}
          />
        </label>
      </div>
      {friday ? (
        <div className="mt-3 space-y-2 border-t border-border/60 pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="label-xs text-primary">FRIDAY source project</p>
            <StatusPill
              label={desk.ready ? "ready" : desk.root ? "not ready" : "checking"}
              tone={desk.ready ? "accent" : desk.root ? "destructive" : "muted"}
            />
          </div>
          <p className="break-all text-data text-muted-foreground">
            {desk.root?.root ??
              desk.root?.error ??
              "Looking for the FRIDAY source project on this PC…"}
          </p>
          {desk.root?.missing?.length ? (
            <p className="text-xs text-destructive">Missing: {desk.root.missing.join(", ")}</p>
          ) : null}
          {desk.root?.warnings?.map((warning) => (
            <p key={warning} className="text-xs text-muted-foreground">
              {warning}
            </p>
          ))}
          <Button
            size="sm"
            variant="outline"
            disabled={desk.busy !== ""}
            onClick={() => desk.chooseRoot()}
          >
            <FolderUp className="size-4" /> Choose FRIDAY source
          </Button>
          <p className="text-xs text-muted-foreground">
            It is built with scripts\build-windows.cmd and takes several minutes. Her version is
            changed by a release only, not here.
          </p>
        </div>
      ) : (
        <div className="mt-3 space-y-2 border-t border-border/60 pt-3">
          <p className="label-xs text-primary">Other project source</p>
          <select
            aria-label="Imported item"
            className={cn(SELECT_CLASS, "w-full")}
            value={desk.itemId}
            onChange={(e) => desk.pickItem(e.target.value)}
          >
            <option value="">Imported item (optional)</option>
            {items
              .filter((item) => item.scanId)
              .map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name} · {item.fileCount} files
                </option>
              ))}
          </select>
          <p className="break-all text-data text-muted-foreground">
            {desk.folder || "Pick a folder on this PC, or choose an import above."}
          </p>
          {desk.warnings.map((warning) => (
            <p key={warning} className="text-xs text-warning">
              {warning}
            </p>
          ))}
          <Button
            size="sm"
            variant="outline"
            disabled={desk.busy !== ""}
            onClick={() => desk.chooseFolder()}
          >
            <FolderUp className="size-4" /> Choose other project folder
          </Button>
          <p className="text-xs text-muted-foreground">
            An EXE needs Windows and the project&apos;s own electron-builder.yml. A zip always
            works.
          </p>
        </div>
      )}
      <Button
        className="mt-3"
        size="sm"
        disabled={desk.blocked !== ""}
        title={desk.blocked || undefined}
        onClick={desk.build}
      >
        <HardDriveDownload className="size-4" /> Build {friday ? "FRIDAY" : "other"}{" "}
        {desk.kind === "exe" ? "EXE" : desk.kind === "zip" ? "ZIP" : "portable"}
      </Button>
      {desk.blocked ? <p className="mt-1 text-xs text-warning">{desk.blocked}.</p> : null}
    </HudPanel>
  );
}

/** What can be done with a built file, the same in the queue and among the kept ones. */
function FileActions({ desk, file, keep }: { desk: BuildDesk; file: string; keep?: boolean }) {
  const off = desk.busy !== "";
  const button = { size: "sm" as const, variant: "outline" as const, className: SMALL_BUTTON };
  return (
    <div className="flex flex-wrap gap-1.5">
      {keep ? (
        <Button {...button} disabled={off} onClick={() => desk.keep(file)}>
          <Archive className="size-3.5" /> Keep
        </Button>
      ) : null}
      <Button {...button} disabled={off} onClick={() => desk.save(file)}>
        <Download className="size-3.5" /> Download
      </Button>
      {/\.exe$/i.test(file) ? (
        <Button {...button} disabled={off} onClick={() => desk.installExe(file)}>
          <PackageCheck className="size-3.5" /> Install EXE
        </Button>
      ) : (
        <Button {...button} disabled={off} onClick={() => desk.stage(file)}>
          <PackageCheck className="size-3.5" /> Install into FRIDAY
        </Button>
      )}
      <Button {...button} onClick={() => desk.reveal(file)}>
        <FolderOpen className="size-3.5" /> Reveal
      </Button>
    </div>
  );
}

const JOB_TONE = {
  queued: "muted",
  running: "primary",
  done: "accent",
  error: "destructive",
} as const;

function Job({ job, desk }: { job: BuildJob; desk: BuildDesk }) {
  const going = job.status === "running" || job.status === "queued";
  return (
    <li className="space-y-1.5 rounded-ctl border border-border bg-surface px-2.5 py-2">
      <div className="flex items-center justify-between gap-2">
        <p className="min-w-0 truncate text-xs text-foreground" title={job.label}>
          {job.label}
        </p>
        <span className="flex items-center gap-1.5">
          <StatusPill
            label={job.status === "error" ? "failed" : job.status}
            tone={JOB_TONE[job.status]}
          />
          {going ? (
            <Button
              size="sm"
              variant="ghost"
              className={SMALL_BUTTON}
              aria-label="Cancel build"
              title="Cancel build"
              onClick={() => desk.cancel(job.id)}
            >
              <X className="size-3.5" />
            </Button>
          ) : null}
        </span>
      </div>
      {going ? (
        <MetricBar label={job.step} value={job.progress} />
      ) : (
        <p
          className={cn(
            "break-words text-xs",
            job.status === "error" ? "text-destructive" : "text-muted-foreground",
          )}
        >
          {job.artifact ?? job.step}
        </p>
      )}
      {job.artifact ? <FileActions desk={desk} file={job.artifact} keep /> : null}
      {job.log.length > 1 ? (
        <details>
          <summary className="cursor-pointer text-xs text-muted-foreground">
            Build log ({job.log.length} lines)
          </summary>
          <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-ctl bg-background p-2 text-data-sm text-muted-foreground">
            {job.log.join("\n")}
          </pre>
        </details>
      ) : null}
    </li>
  );
}

export function BuildSection({
  desk,
  items,
  builds,
}: {
  desk: BuildDesk;
  items: readonly ImportItem[];
  builds: readonly BuildJob[];
}) {
  return (
    <>
      <div className="grid gap-4 lg:grid-cols-2">
        <PackageForm desk={desk} items={items} />
        <HudPanel title="Build queue" hint={`${builds.length} jobs`}>
          {builds.length ? (
            <ul className="max-h-[32rem] space-y-2 overflow-auto">
              {builds.map((job) => (
                <Job key={job.id} job={job} desk={desk} />
              ))}
            </ul>
          ) : (
            <EmptyState
              icon={Package}
              title="No builds yet"
              hint="Choose what to make on the left and press Build."
            />
          )}
        </HudPanel>
      </div>
      <HudPanel
        title="Kept artifacts"
        icon={Archive}
        hint={kept(desk)}
        actions={
          <Button
            size="sm"
            variant="ghost"
            className={SMALL_BUTTON}
            disabled={desk.busy !== ""}
            onClick={() => desk.readKept()}
          >
            {desk.busy === "kept" ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <RefreshCw className="size-3.5" />
            )}
            Read again
          </Button>
        }
      >
        {desk.kept === null ? (
          <LoadingState label="Reading the kept builds…" rows={2} />
        ) : desk.kept.length ? (
          <ul className="max-h-80 space-y-2 overflow-auto">
            {desk.kept.map((file) => (
              <li
                key={file.path}
                className="flex flex-wrap items-center justify-between gap-2 rounded-ctl border border-border bg-surface px-2.5 py-2"
              >
                <div className="min-w-0">
                  <p className="truncate text-xs text-foreground">{file.name}</p>
                  <p className="truncate text-meta-sm text-muted-foreground" title={file.path}>
                    {formatBytes(file.bytes)} · {file.path}
                  </p>
                </div>
                <FileActions desk={desk} file={file.path} />
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState
            icon={Archive}
            title="Nothing kept yet"
            hint="Keep copies a finished build into downloads/kept-builds, where a new build does not replace it."
          />
        )}
      </HudPanel>
    </>
  );
}

const kept = (desk: BuildDesk) => `${desk.kept?.length ?? 0} in downloads/kept-builds`;
