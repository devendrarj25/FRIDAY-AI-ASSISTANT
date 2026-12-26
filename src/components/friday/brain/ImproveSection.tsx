/** What FRIDAY could do better: her own findings, how her tasks went, a skill to teach, and what has an update. */
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import {
  Activity,
  CheckCircle2,
  Download,
  Gauge,
  Lightbulb,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Sparkles,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DataTable,
  EmptyState,
  HudPanel,
  StatTile,
  StatusPill,
  toneForStatus,
} from "@/components/friday/ui";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { brain, type Suggestion } from "@/lib/friday/brain-engine";
import { useLedger } from "@/lib/friday/self/use-self";
import { useBrain } from "@/lib/friday/use-brain";
import { cn } from "@/lib/utils";
import { SkillForgePanel } from "./SkillForgePanel";

function Suggestions() {
  const navigate = useNavigate();
  const { suggestions } = useBrain();
  const [busy, setBusy] = useState<string | null>(null);
  const answer = async (row: Suggestion, yes: boolean) => {
    setBusy(row.id);
    const out = await brain.resolveSuggestion(row.id, yes);
    setBusy(null);
    toast[out.ok ? "success" : "error"](out.text);
  };
  return (
    <HudPanel
      title="Self-improvement"
      icon={Lightbulb}
      hint="nothing applies without your confirmation"
      actions={
        <Button size="sm" variant="outline" asChild>
          <Link to="/self-management">Open Self-Management</Link>
        </Button>
      }
    >
      {suggestions.length ? (
        <ul className="space-y-2">
          {suggestions.map((row) => (
            <li
              key={row.id}
              className="flex flex-wrap items-start justify-between gap-3 border-b border-border/60 py-2 last:border-0"
            >
              <div className="min-w-0 flex-1 basis-80">
                <div className="flex flex-wrap items-center gap-2">
                  <StatusPill label={row.kind} tone="primary" />
                  <StatusPill
                    label={`${row.impact} impact`}
                    tone={row.impact === "high" ? "warning" : "muted"}
                  />
                  <p className="text-sm text-foreground">{row.title}</p>
                </div>
                <p className="mt-1 break-words text-xs text-muted-foreground">{row.rationale}</p>
              </div>
              {row.state === "pending" ? (
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy !== null}
                    aria-label={`Dismiss: ${row.title}`}
                    onClick={() => answer(row, false)}
                  >
                    Dismiss
                  </Button>
                  {row.fix ? (
                    <Button
                      size="sm"
                      disabled={busy !== null}
                      aria-label={`Apply: ${row.title}`}
                      onClick={() => answer(row, true)}
                    >
                      {busy === row.id ? <Loader2 className="size-4 animate-spin" /> : null}
                      Apply
                    </Button>
                  ) : row.route ? (
                    <Button size="sm" onClick={() => navigate({ href: row.route!.to })}>
                      {row.route.label}
                    </Button>
                  ) : null}
                </div>
              ) : (
                <StatusPill label={row.state} tone={row.state === "applied" ? "accent" : "muted"} />
              )}
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState
          icon={Lightbulb}
          title="Nothing to improve was found"
          hint="Self-review at the top looks at memory, the index, what she learned, failed tasks and paused tools, and lists what it finds with its numbers."
        />
      )}
    </HudPanel>
  );
}

function LearningSignal() {
  const { tasks } = useLedger();
  const learning = useMemo(() => {
    const of = (status: string) => tasks.filter((task) => task.status === status).length;
    const done = of("done");
    const failed = of("failed");
    const finished = done + failed;
    return {
      done,
      failed,
      running: of("running"),
      rate: finished ? `${Math.round((done / finished) * 100)}%` : "—",
      recent: tasks.slice(0, 8),
    };
  }, [tasks]);
  return (
    <HudPanel
      title="Learning signal"
      hint={`${tasks.length} ledger tasks`}
      actions={
        <Button size="sm" variant="outline" asChild>
          <Link to="/tasks">Open Tasks</Link>
        </Button>
      }
    >
      <div className="grid gap-2 sm:grid-cols-4">
        <StatTile
          icon={<CheckCircle2 className="size-4" />}
          label="Completed"
          value={learning.done}
          state="verified runs"
          tone="accent"
        />
        <StatTile
          icon={<ShieldAlert className="size-4" />}
          label="Failed"
          value={learning.failed}
          state="repair candidates"
          tone={learning.failed ? "warning" : "muted"}
        />
        <StatTile
          icon={<Activity className="size-4" />}
          label="Running"
          value={learning.running}
          state="in flight"
        />
        <StatTile
          icon={<Gauge className="size-4" />}
          label="Success"
          value={learning.rate}
          state={learning.rate === "—" ? "no finished task" : "derived, not estimated"}
          tone="magenta"
        />
      </div>
      <ul className="mt-3 space-y-1.5">
        {learning.recent.map((task) => (
          <li key={task.id} className="flex items-center justify-between gap-2 text-xs">
            <span className="min-w-0 truncate text-foreground" title={task.title}>
              {task.title}
            </span>
            <StatusPill label={task.status} tone={toneForStatus(task.status)} />
          </li>
        ))}
        {learning.recent.length ? null : (
          <li className="text-meta text-muted-foreground">No tasks recorded yet.</li>
        )}
      </ul>
    </HudPanel>
  );
}

/** Where an update of each kind is installed: the page that owns it. The app itself has its button here. */
const OWNER: Record<string, { to: string; label: string }> = {
  plugins: { to: "/plugins?status=attention", label: "Open Plugins" },
  modules: { to: "/modules", label: "Open Modules" },
  agents: { to: "/agents", label: "Open Agents" },
  providers: { to: "/models?section=cloud", label: "Open Models" },
  tools: { to: "/install-manager", label: "Open Install Manager" },
  workflows: { to: "/workflows", label: "Open Workflows" },
};

function Updates() {
  const navigate = useNavigate();
  const { updates, checkingUpdates } = useBrain();
  // Shown versions are read again when the last look is old.
  useEffect(() => brain.refreshUpdatesIfStale(), []);
  return (
    <HudPanel
      title="Startup update flow"
      hint={checkingUpdates ? "checking…" : "confirm before install"}
      actions={
        <>
          <Button
            size="sm"
            variant="outline"
            disabled={checkingUpdates}
            title={checkingUpdates ? "The check is running" : undefined}
            onClick={() => brain.checkUpdates()}
          >
            <RefreshCw className={cn("size-4", checkingUpdates && "animate-spin")} /> Check now
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => navigate({ to: "/settings", search: { section: "updates" } as never })}
          >
            Open Updates settings
          </Button>
        </>
      }
    >
      <DataTable
        pinLast
        columns={["Target", "Channel", "Installed", "Latest", "Notes", "Do"]}
        rowKey={(index) => updates[index]!.id}
        rows={updates.map((row) => [
          <span key="t" className="text-foreground">
            {row.label}
          </span>,
          <span key="c" className="text-meta-sm text-muted-foreground">
            {row.channel}
          </span>,
          <span key="i" className="text-meta text-muted-foreground">
            {row.installed}
          </span>,
          <span key="l" className="text-meta text-primary">
            {row.latest}
          </span>,
          <span
            key="n"
            title={row.notes}
            className="block max-w-[22rem] truncate text-xs text-muted-foreground"
          >
            {row.notes}
          </span>,
          row.state !== "available" ? (
            <StatusPill
              key="a"
              label={row.state}
              tone={row.state === "installed" || row.state === "up-to-date" ? "accent" : "warning"}
            />
          ) : OWNER[row.id] ? (
            <Button
              key="a"
              size="sm"
              variant="outline"
              className={SMALL_BUTTON}
              onClick={() => navigate({ href: OWNER[row.id]!.to })}
            >
              {OWNER[row.id]!.label}
            </Button>
          ) : (
            <Button
              key="a"
              size="sm"
              className={SMALL_BUTTON}
              onClick={() => brain.applyUpdate(row.id)}
            >
              <Download className="size-3" /> Install
            </Button>
          ),
        ])}
      />
    </HudPanel>
  );
}

export function ImproveSection() {
  return (
    <>
      <Suggestions />
      <div className="grid gap-4 xl:grid-cols-2">
        <LearningSignal />
        <SkillForgePanel />
      </div>
      <Updates />
    </>
  );
}

/** The header's button: one honest look at her own stores, with its result said. */
export function SelfReviewButton({ onFound }: { onFound: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          const { added, open } = await brain.propose();
          if (open) onFound();
          toast[added ? "success" : "info"](
            added
              ? `${added} new suggestion${added === 1 ? "" : "s"}`
              : open
                ? `Nothing new. ${open} still open.`
                : "Looked at memory, index, knowledge, tasks and tools: nothing to improve.",
          );
        } catch (error) {
          toast.error(
            `Self-review failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        } finally {
          setBusy(false);
        }
      }}
    >
      {busy ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}
      Self-review
    </Button>
  );
}
