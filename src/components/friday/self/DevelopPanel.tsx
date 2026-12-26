/** A change of FRIDAY herself, from one sentence to a plan, a trial on a copy, the owner's yes, and the way back. */
import { useState } from "react";
import { FlaskConical, GitPullRequestArrow, Loader2, RotateCcw, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { toneChip, type Tone } from "@/components/friday/tones";
import { relativeTime } from "@/components/friday/tools/tool-model";
import { EmptyState, HudPanel, StatusPill } from "@/components/friday/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { askConfirm, askText } from "@/lib/friday/ask-owner";
import { devPipeline, type DevRun, type DevRunState } from "@/lib/friday/self/dev-pipeline";
import { allowGateItem } from "@/lib/friday/self/gate-allow";
import { useDevPipeline } from "@/lib/friday/use-system-map";
import { TILE } from "./self-tones";

const STEP = 6;

const runTone: Record<DevRunState, Tone> = {
  running: "warning",
  "waiting-approval": "warning",
  applied: "accent",
  blocked: "muted",
  failed: "destructive",
  rejected: "muted",
  "rolled-back": "warning",
};

const stageTone: Record<string, Tone> = {
  done: "accent",
  running: "warning",
  failed: "destructive",
};

function RunRow({ run, now }: { run: DevRun; now: number }) {
  const [busy, setBusy] = useState<"try" | "back" | null>(null);
  const approve = async () => {
    if (run.governanceId && (await allowGateItem(run.governanceId)))
      toast.success(`Approved: ${run.request}`);
  };
  const reject = () => {
    devPipeline.reject(run.id);
    toast.message(`Rejected: ${run.request}`);
  };
  const tryOnCopy = async () => {
    const diff = await askText({
      title: "Try a change on a copy",
      label: "The diff to try",
      lines: [
        "FRIDAY tries it on a throwaway copy of the last commit and runs the tests before and after. Your files stay as they are.",
      ],
      placeholder: "--- a/src/file.ts\n+++ b/src/file.ts\n@@ …",
      confirmLabel: "Try it",
      multiline: true,
      check: (text) => (/^(?:diff |--- |@@ )/m.test(text) ? "" : "Paste a unified diff."),
    });
    if (diff === null) return;
    setBusy("try");
    const done = await devPipeline.tryOnCopy(run.id, diff);
    setBusy(null);
    toast[done.ok ? "success" : "error"](done.detail);
  };
  const rollback = async () => {
    const yes = await askConfirm({
      title: "Put the files back?",
      lines: [run.request, "The files go back to how they were before this change."],
      confirmLabel: "Roll back",
      destructive: true,
    });
    if (!yes) return;
    setBusy("back");
    const undone = await devPipeline.rollback(run.id);
    setBusy(null);
    toast[undone.ok ? "success" : "error"](
      undone.ok ? "Previous files restored" : (undone.error ?? "Rollback failed"),
    );
  };
  return (
    <li className={TILE}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 basis-80">
          <p className="break-words text-sm text-foreground">{run.request}</p>
          <p className="mt-1 break-words text-xs text-muted-foreground">{run.summary}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <StatusPill label={run.state} tone={runTone[run.state] ?? "muted"} />
          {run.state === "waiting-approval" ? (
            <>
              <Button size="sm" onClick={() => approve()}>
                Approve
              </Button>
              <Button size="sm" variant="outline" onClick={reject}>
                Reject
              </Button>
            </>
          ) : null}
          {run.state === "waiting-approval" || run.state === "blocked" ? (
            <Button
              size="sm"
              variant="outline"
              disabled={busy !== null}
              title="Paste a unified diff: it is tried on a throwaway copy, and the tests run before and after. You approve the run."
              onClick={() => tryOnCopy()}
            >
              {busy === "try" ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <FlaskConical className="size-3.5" />
              )}
              Try on a copy
            </Button>
          ) : null}
          {run.state === "applied" && run.backup ? (
            <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => rollback()}>
              {busy === "back" ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <RotateCcw className="size-3.5" />
              )}
              Rollback
            </Button>
          ) : null}
        </div>
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {run.stages.map((stage) => (
          <span
            key={stage.id}
            title={stage.detail || stage.state}
            className={`rounded border px-1.5 py-0.5 text-meta-sm ${toneChip(stageTone[stage.state] ?? "muted")}`}
          >
            {stage.label}
          </span>
        ))}
      </div>
      {run.plan.length ? (
        <details className="mt-2 text-note text-muted-foreground" open={run.state !== "applied"}>
          <summary className="cursor-pointer">The plan, {run.plan.length} steps</summary>
          <ul className="mt-1 grid gap-0.5">
            {run.plan.map((step, index) => (
              <li key={index}>· {step}</li>
            ))}
          </ul>
        </details>
      ) : null}
      <p className="mt-1 text-meta text-muted-foreground/70">
        {run.id} · {relativeTime(run.createdAt, now)}
        {run.areas.length ? ` · ${run.areas.join(", ")}` : ""}
      </p>
    </li>
  );
}

export function DevelopPanel({ now }: { now: number }) {
  const { runs, busy } = useDevPipeline();
  const [request, setRequest] = useState("");
  const [limit, setLimit] = useState(STEP);
  const settled = runs.filter(
    (run) => run.state !== "running" && run.state !== "waiting-approval",
  ).length;
  const start = () => {
    const text = request.trim();
    if (!text || busy) return;
    devPipeline.start(text);
    setRequest("");
    toast.message("FRIDAY reads her own source and writes a plan. Nothing is applied without you.");
  };
  const clear = async () => {
    const yes = await askConfirm({
      title: "Clear the finished runs?",
      lines: [
        `${settled} finished ${settled === 1 ? "run goes" : "runs go"} from this list. What still waits for you stays.`,
      ],
      confirmLabel: "Clear history",
      destructive: true,
    });
    if (!yes) return;
    devPipeline.clearHistory();
    toast.success("Finished runs cleared.");
  };
  return (
    <HudPanel
      title="Brain & core development"
      icon={GitPullRequestArrow}
      actions={
        <StatusPill
          label={busy ? "working" : `${runs.length} run(s)`}
          tone={busy ? "warning" : "muted"}
        />
      }
    >
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          start();
        }}
      >
        <Input
          value={request}
          onChange={(event) => setRequest(event.target.value)}
          placeholder="Describe an improvement — e.g. make voice replies faster"
          aria-label="An improvement of FRIDAY"
          className="h-9 min-w-[240px] flex-1"
        />
        <Button
          size="sm"
          type="submit"
          disabled={busy || !request.trim()}
          title={!request.trim() ? "Say what should change first" : undefined}
        >
          {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />}
          Analyze & plan
        </Button>
        <Button
          size="sm"
          type="button"
          variant="ghost"
          disabled={!settled}
          title={!settled ? "Nothing finished to clear" : undefined}
          onClick={() => clear()}
        >
          Clear history
        </Button>
      </form>
      <p className="mt-2 text-xs text-muted-foreground">
        FRIDAY analyses the request against her own source map, plans the change, scans the
        workspace with a restorable backup and stops for your approval before anything is applied.
      </p>
      {runs.length ? (
        <>
          <ul className="mt-3 grid gap-2">
            {runs.slice(0, limit).map((run) => (
              <RunRow key={run.id} run={run} now={now} />
            ))}
          </ul>
          {runs.length > limit ? (
            <Button
              size="sm"
              variant="outline"
              className="mt-2"
              onClick={() => setLimit((shown) => shown + STEP)}
            >
              Show more ({runs.length - limit})
            </Button>
          ) : null}
        </>
      ) : (
        <EmptyState
          className="mt-3"
          icon={GitPullRequestArrow}
          title="No development runs yet"
          hint="Describe an improvement above and FRIDAY will inspect her own code before proposing anything."
        />
      )}
    </HudPanel>
  );
}
