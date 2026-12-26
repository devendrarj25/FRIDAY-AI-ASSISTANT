/** Everything of FRIDAY's own work that needs a yes, what the gate decided before, and the week in numbers. */
import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { CalendarCheck, Check, Copy, ShieldQuestion, X } from "lucide-react";
import { toast } from "sonner";
import { WaitingCard } from "@/components/friday/tasks/WaitingCard";
import { useWaiting } from "@/components/friday/tasks/use-waiting";
import { toneText } from "@/components/friday/tones";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { relativeTime } from "@/components/friday/tools/tool-model";
import { EmptyState, HudPanel, StatusPill } from "@/components/friday/ui";
import { Button } from "@/components/ui/button";
import { askConfirm } from "@/lib/friday/ask-owner";
import { copyText } from "@/lib/friday/clipboard";
import { auditApprovals, describeAudit } from "@/lib/friday/self/approvals-audit";
import { allowGateItem } from "@/lib/friday/self/gate-allow";
import { governance, type GovItem } from "@/lib/friday/self/governance";
import { approvalFirst } from "@/lib/friday/self/self-section";
import { useGovernance } from "@/lib/friday/self/use-self";
import { TASKS_ADDRESS } from "@/lib/friday/tasks-sections";
import { TILE } from "./self-tones";

const RISK = { safe: "accent", review: "warning", risky: "destructive" } as const;
const STEP = 8;
const SETTLED = new Set(["applied", "verified", "completed", "rejected", "rolled-back", "failed"]);

function GateRow({ item, now }: { item: GovItem; now: number }) {
  const waiting = item.stage === "waiting-approval";
  const allow = async () => {
    if (!(await allowGateItem(item.id))) return;
    toast.success(
      governance.get(item.id)?.ownerApprovedAt
        ? "Your yes is kept. FRIDAY was closed since she asked, so it is done when she files it again."
        : `Allowed: ${item.title}`,
    );
  };
  return (
    <li className={TILE}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 basis-80">
          <p className="break-words text-sm font-medium text-foreground">{item.title}</p>
          <p className="break-words text-xs text-muted-foreground">{item.rationale}</p>
          {item.evidence.length ? (
            <p className="mt-1 break-words text-meta text-muted-foreground/70">
              {item.evidence.join(" · ")}
            </p>
          ) : null}
          {item.dryRun ? (
            <p className={`mt-1 text-note ${toneText(item.dryRun.ok ? "accent" : "destructive")}`}>
              dry-run · {item.dryRun.detail}
            </p>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          <StatusPill label={item.risk} tone={RISK[item.risk]} />
          <StatusPill label={item.stage} tone="muted" />
        </div>
      </div>
      {waiting ? (
        <div className="mt-2 flex gap-2">
          <Button size="sm" aria-label={`Allow: ${item.title}`} onClick={() => allow()}>
            <Check className="size-3.5" /> Allow
          </Button>
          <Button
            size="sm"
            variant="outline"
            aria-label={`Reject: ${item.title}`}
            onClick={() => {
              governance.reject(item.id);
              toast.message(`Rejected: ${item.title}`);
            }}
          >
            <X className="size-3.5" /> Reject
          </Button>
        </div>
      ) : null}
      {item.stage === "discovered" ? (
        <p className="mt-1 text-meta text-muted-foreground">
          Only noted, nothing waits for you.{" "}
          <Link
            to="/self-management"
            search={{ section: "improvements", part: "proposals" } as never}
            className="text-primary hover:underline"
          >
            Start it under Proposals
          </Link>
        </p>
      ) : null}
      {item.error ? <p className="mt-1 text-note text-destructive">{item.error}</p> : null}
      <p className="mt-1 text-meta text-muted-foreground/70">
        {item.kind} · {relativeTime(item.updatedAt, now)}
        {item.autoApproved ? " · auto-approved" : ""}
        {item.checkpoint ? ` · checkpoint ${item.checkpoint}` : ""}
      </p>
    </li>
  );
}

function GatePanel({ now }: { now: number }) {
  const { items } = useGovernance();
  const [limit, setLimit] = useState(STEP);
  const waiting = items.filter((item) => item.stage === "waiting-approval");
  const settled = items.filter((item) => SETTLED.has(item.stage)).length;
  const listed = approvalFirst([...items]).slice(0, Math.max(limit, waiting.length));
  const clear = async () => {
    const yes = await askConfirm({
      title: "Clear the settled ones?",
      lines: ["The record of what was allowed, refused or undone goes. What still waits stays."],
      confirmLabel: "Clear settled",
      destructive: true,
    });
    if (!yes) return;
    governance.clearSettled();
    toast.success(`${settled} settled ${settled === 1 ? "one" : "ones"} cleared.`);
  };
  return (
    <HudPanel
      title="Approval gate"
      icon={ShieldQuestion}
      hint="nothing risky is applied before you allow it"
      actions={
        <>
          <StatusPill
            label={waiting.length ? `${waiting.length} waiting` : "clear"}
            tone={waiting.length ? "warning" : "accent"}
          />
          <Button
            size="sm"
            variant="ghost"
            disabled={!settled}
            title={!settled ? "Nothing settled to clear" : undefined}
            onClick={() => clear()}
          >
            Clear settled
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!waiting.length}
            title={!waiting.length ? "Nothing waits for you" : undefined}
            onClick={async () =>
              (await copyText(JSON.stringify(waiting, null, 2)))
                ? toast.success("Waiting approvals copied")
                : toast.error("Copying was blocked")
            }
          >
            <Copy className="size-3.5" /> Copy waiting
          </Button>
        </>
      }
    >
      {listed.length ? (
        <>
          <ul className="grid gap-2">
            {listed.map((item) => (
              <GateRow key={item.id} item={item} now={now} />
            ))}
          </ul>
          {items.length > listed.length ? (
            <Button
              size="sm"
              variant="outline"
              className="mt-2"
              onClick={() => setLimit(listed.length + STEP * 2)}
            >
              Show more ({items.length - listed.length})
            </Button>
          ) : null}
        </>
      ) : (
        <EmptyState
          icon={ShieldQuestion}
          title="Nothing has been proposed yet"
          hint="Findings appear here the moment FRIDAY discovers one."
        />
      )}
    </HudPanel>
  );
}

function AuditPanel({ now }: { now: number }) {
  const { items } = useGovernance();
  const summary = auditApprovals(items, now);
  return (
    <HudPanel
      title="This week's approvals"
      icon={CalendarCheck}
      hint="what she asked, what was allowed, what was undone"
    >
      <div className="grid gap-2">
        {describeAudit(summary).map((line) => (
          <p key={line} className="text-data text-foreground">
            {line}
          </p>
        ))}
        {summary.recent.length ? (
          <ul className="grid gap-1">
            {summary.recent.map((row) => (
              <li key={`${row.at}-${row.title}`} className="text-data text-muted-foreground">
                {new Date(row.at).toLocaleDateString(undefined, { day: "numeric", month: "short" })}{" "}
                · {row.title} — {row.outcome}
              </li>
            ))}
          </ul>
        ) : null}
        <p className="text-meta-sm text-muted-foreground">
          Counts come from the approval record only. A change that was applied can be undone from
          its row in Development, or with Rollback last under Self-maintenance, while its backup is
          kept.
        </p>
      </div>
    </HudPanel>
  );
}

export function ApprovalsPart({ now }: { now: number }) {
  const waiting = useWaiting();
  // The gate's own questions stand in the gate below, with their dry run and evidence.
  const asked = waiting.filter((item) => item.source === "task");
  const elsewhere = waiting.filter((item) => item.source !== "task" && item.source !== "gate");
  return (
    <>
      {asked.length || elsewhere.length ? (
        <HudPanel
          title="Waiting for your approval"
          icon={ShieldQuestion}
          hint={asked.length ? `${asked.length} from the task ledger` : "from other places"}
          actions={
            <Button size="sm" variant="outline" className={SMALL_BUTTON} asChild>
              <Link
                to={TASKS_ADDRESS.path}
                search={TASKS_ADDRESS.link({ section: "waiting" }).search as never}
              >
                {elsewhere.length ? `${elsewhere.length} more in Tasks` : "All in Tasks"}
              </Link>
            </Button>
          }
        >
          {asked.length ? (
            <ul className="space-y-2">
              {asked.map((item) => (
                <WaitingCard key={item.id} item={item} now={now} />
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">
              Agents, installs or outside servers ask too. They are answered in Tasks, under Waiting
              for your yes.
            </p>
          )}
        </HudPanel>
      ) : null}
      <GatePanel now={now} />
      <AuditPanel now={now} />
    </>
  );
}
