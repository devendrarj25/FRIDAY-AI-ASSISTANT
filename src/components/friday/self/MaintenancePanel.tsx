/**
 * FRIDAY's own source: the index of it, what changed on disk, a safe apply with a backup, and the way back. The desktop
 * app does the work; in the browser preview the buttons are off and say so.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Activity, Cpu, Loader2, RefreshCw, RotateCcw, ShieldCheck, Wrench } from "lucide-react";
import { toast } from "sonner";
import { ErrorState } from "@/components/friday/PageStates";
import { SummaryTiles } from "@/components/friday/capability/SummaryTiles";
import { relativeTime } from "@/components/friday/tools/tool-model";
import { EmptyState, HudPanel, LoadingState, StatusPill } from "@/components/friday/ui";
import { Button } from "@/components/ui/button";
import { askConfirm } from "@/lib/friday/ask-owner";
import { livePoller } from "@/lib/friday/live-poll";
import {
  explainVerdict,
  isIndexReady,
  onSelfProgress,
  selfApply,
  selfBridgeAvailable,
  selfHealth,
  selfIndex,
  selfScan,
  selfState,
  selfVerify,
  type ImpactEntry,
  type IndexSummary,
} from "@/lib/friday/self/maintenance-bridge";
import { self } from "@/lib/friday/self/self-manager";
import { useSelf } from "@/lib/friday/self/use-self";
import { TILE } from "./self-tones";

type Job = "index" | "scan" | "health" | "verify" | "rollback" | "apply";
const FIRST_FILES = 4;
type Check = { id: string; label: string; ok: boolean; detail: string };

/** What the last check looked at, the failed ones first: "it failed" alone helps nobody. */
function Checks({ title, rows }: { title: string; rows: readonly Check[] }) {
  return (
    <div className="mt-3" role="group" aria-label={title}>
      <p className="label-xs mb-1 text-primary">{title}</p>
      <ul className="grid gap-1 text-xs">
        {[...rows]
          .sort((a, b) => Number(a.ok) - Number(b.ok))
          .map((row) => (
            <li key={row.id} className="flex items-start gap-2">
              <StatusPill
                label={row.ok ? "ok" : "failed"}
                tone={row.ok ? "accent" : "destructive"}
              />
              <span className="min-w-0 break-words">
                {row.label}
                {row.detail ? <span className="text-muted-foreground"> · {row.detail}</span> : null}
              </span>
            </li>
          ))}
      </ul>
    </div>
  );
}

function ChangeRow({
  entry,
  busy,
  onApply,
}: {
  entry: ImpactEntry;
  busy: boolean;
  onApply: () => void;
}) {
  const [all, setAll] = useState(false);
  const files = all ? entry.files : entry.files.slice(0, FIRST_FILES);
  return (
    <li className={TILE}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className="text-sm text-foreground">{entry.summary}</p>
          <p className="text-xs text-muted-foreground">{explainVerdict(entry.verdict)}</p>
          <ul className="mt-1 text-meta text-muted-foreground">
            {files.map((file) => (
              <li key={file.path} className="break-all">
                {file.state} {file.path}
              </li>
            ))}
          </ul>
          {entry.files.length > FIRST_FILES ? (
            <Button
              size="sm"
              variant="ghost"
              className="h-6 px-1.5 text-note"
              aria-expanded={all}
              onClick={() => setAll((open) => !open)}
            >
              {all ? "Show fewer files" : `Show all ${entry.files.length} files`}
            </Button>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          <StatusPill
            label={entry.verdict}
            tone={entry.verdict === "blocked" ? "destructive" : "warning"}
          />
          <Button
            size="sm"
            disabled={busy || entry.verdict === "blocked"}
            title={
              entry.verdict === "blocked"
                ? "Blocked: the reasons are below"
                : "Backs up the files, checks the change and applies it"
            }
            onClick={onApply}
          >
            Apply safely
          </Button>
        </div>
      </div>
      {entry.blockers.length ? (
        <p className="mt-1 break-words text-note text-destructive">
          {entry.blockers.map((b) => `${b.file}: ${b.reason}`).join(" · ")}
        </p>
      ) : null}
    </li>
  );
}

export function MaintenancePanel({ now }: { now: number }) {
  const available = selfBridgeAvailable();
  const { lastApplyBackup } = useSelf();
  const [index, setIndex] = useState<IndexSummary | null>(null);
  const [pending, setPending] = useState<ImpactEntry[]>([]);
  const [read, setRead] = useState(false);
  const [progress, setProgress] = useState("");
  const [busy, setBusy] = useState<Job | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [checks, setChecks] = useState<{ title: string; rows: readonly Check[] } | null>(null);
  const mounted = useRef(true);

  const refresh = useCallback(async () => {
    const state = await selfState();
    if (!mounted.current) return;
    setRead(true);
    if (!state) return;
    // A summary that is still building has empty totals: keep the last real one until the result arrives.
    setIndex((current) => (isIndexReady(state.index) ? state.index : current));
    setPending(state.pending ?? []);
  }, []);

  useEffect(() => {
    mounted.current = true;
    const poll = livePoller().subscribe("self.autonomy-panel", () => refresh(), 8_000);
    const off = onSelfProgress((step) => {
      if (!mounted.current) return;
      setProgress(`${step.stage} — ${step.detail}`);
      if (step.status === "done" || step.status === "failed") void refresh();
    });
    return () => {
      mounted.current = false;
      poll();
      off?.();
    };
  }, [refresh]);

  const guard = async (job: Job, work: () => Promise<void>) => {
    setBusy(job);
    setFailure(null);
    try {
      await work();
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      setFailure(why);
      toast.error(why);
    } finally {
      setBusy(null);
      void refresh();
    }
  };

  const rebuild = () =>
    guard("index", async () => {
      const summary = await selfIndex(true);
      if (isIndexReady(summary)) {
        setIndex(summary);
        toast.success(`${summary.totals.files} files indexed`);
      } else toast.message("The index is being built. Its numbers show here when it is done.");
    });
  const scan = () =>
    guard("scan", async () => {
      const result = await selfScan();
      toast.message(
        !result
          ? "Nothing to scan"
          : result.changes
            ? `${result.changes} change(s) detected`
            : "No change since the last look",
      );
    });
  const health = () =>
    guard("health", async () => {
      const said = await selfHealth();
      toast[said?.ok ? "success" : "error"](said?.detail ?? "Health check unavailable");
    });
  const verify = () =>
    guard("verify", async () => {
      const verified = await selfVerify([]);
      const passed = verified.checks.filter((check) => check.ok).length;
      setChecks(
        verified.checks.length ? { title: "The last verification", rows: verified.checks } : null,
      );
      toast[verified.ok ? "success" : "error"](
        verified.error ?? `${passed}/${verified.checks.length} check(s) passed`,
      );
    });
  const rollback = async () => {
    const files = lastApplyBackup?.entries.length ?? 0;
    const yes = await askConfirm({
      title: "Put the files of the last apply back?",
      lines: [
        `${files} ${files === 1 ? "file goes" : "files go"} back to how ${files === 1 ? "it was" : "they were"} before it.`,
      ],
      confirmLabel: "Roll back",
      destructive: true,
    });
    if (!yes) return;
    await guard("rollback", async () => {
      const undone = await self.undoLastApply();
      toast[undone.ok ? "success" : "error"](
        undone.ok ? "Previous files restored" : (undone.error ?? "Rollback failed"),
      );
    });
  };
  const apply = (entry: ImpactEntry) =>
    guard("apply", async () => {
      const result = await selfApply(entry.id, "manual");
      if (result.backup) self.rememberApplyBackup(result.backup);
      const tried = result.verification?.checks ?? [];
      setChecks(tried.length ? { title: `Checked before: ${entry.summary}`, rows: tried } : null);
      toast[result.ok ? "success" : "error"](
        result.ok
          ? `Applied${result.restartRequired ? " — restart required" : ""}`
          : (result.error ?? "Apply failed"),
      );
    });

  const off = !available || busy !== null;
  const spin = (job: Job, Icon: typeof Cpu) =>
    busy === job ? <Loader2 className="size-3.5 animate-spin" /> : <Icon className="size-3.5" />;

  return (
    <HudPanel
      title="Self-maintenance"
      icon={Wrench}
      hint={available ? "her own source, with a backup before every change" : "desktop app only"}
      actions={
        <StatusPill
          label={available ? "desktop" : "preview"}
          tone={available ? "accent" : "muted"}
        />
      }
    >
      <div className="mb-3 flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={off} onClick={() => rebuild()}>
          {spin("index", Cpu)} Rebuild index
        </Button>
        <Button size="sm" variant="outline" disabled={off} onClick={() => scan()}>
          {spin("scan", RefreshCw)} Scan changes
        </Button>
        <Button size="sm" variant="outline" disabled={off} onClick={() => health()}>
          {spin("health", ShieldCheck)} Health check
        </Button>
        <Button size="sm" variant="outline" disabled={off} onClick={() => verify()}>
          {spin("verify", ShieldCheck)} Verify workspace
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={off || !lastApplyBackup}
          title={
            lastApplyBackup ? "Puts the files of the last apply back" : "Nothing was applied yet"
          }
          onClick={() => rollback()}
        >
          {spin("rollback", RotateCcw)} Rollback last
        </Button>
      </div>
      {failure ? (
        <p role="alert" className="mb-3 break-words text-xs text-destructive">
          {failure}
        </p>
      ) : null}
      {index ? (
        <SummaryTiles
          label="The index of her source"
          tiles={[
            {
              key: "files",
              label: "Indexed files",
              value: index.totals.files,
              state: relativeTime(index.at, now),
              tone: "primary",
            },
            {
              key: "edges",
              label: "Dependency edges",
              value: index.totals.edges,
              state: `${index.externals} external`,
              tone: "accent",
            },
            {
              key: "broken",
              label: "Unresolved",
              value: index.totals.broken,
              state: index.totals.broken ? "needs attention" : "all imports resolve",
              tone: index.totals.broken ? "destructive" : "accent",
            },
            {
              key: "entries",
              label: "Entry points",
              value: index.entryPoints.length,
              state: index.root,
              tone: "magenta",
            },
          ]}
        />
      ) : !available ? (
        <EmptyState
          icon={Wrench}
          title="Self-maintenance needs the desktop app"
          hint="It reads FRIDAY's installed files, so it reports live data inside the desktop app."
        />
      ) : !read ? (
        <LoadingState label="Reading the index…" rows={2} />
      ) : failure ? (
        <ErrorState
          title="The index could not be built"
          error={failure}
          onRetry={() => void rebuild()}
        />
      ) : (
        <EmptyState
          icon={Cpu}
          title="No index yet"
          hint="Rebuild index maps every file of FRIDAY's own source and what it needs."
        />
      )}
      {checks ? <Checks {...checks} /> : null}
      {index?.broken.length ? (
        <details className="mt-3 text-xs">
          <summary className="cursor-pointer text-warning">
            Show the {index.broken.length} imports that do not resolve
          </summary>
          <ul className="mt-1 max-h-60 space-y-0.5 overflow-y-auto font-mono text-muted-foreground">
            {index.broken.map((row) => (
              <li key={`${row.file}:${row.specifier}`} className="break-all">
                {row.file} → {row.specifier}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {progress ? (
        <p className="mt-3 flex items-center gap-1.5 text-meta text-muted-foreground">
          <Activity className="size-3.5" /> {progress}
        </p>
      ) : null}
      {pending.length ? (
        <ul className="mt-3 grid gap-2" aria-label="Changes on disk">
          {pending.map((entry) => (
            <ChangeRow
              key={entry.id}
              entry={entry}
              busy={busy !== null}
              onApply={() => void apply(entry)}
            />
          ))}
        </ul>
      ) : available && read ? (
        <p className="mt-3 text-xs text-muted-foreground">No change on disk waits for you.</p>
      ) : null}
    </HudPanel>
  );
}
