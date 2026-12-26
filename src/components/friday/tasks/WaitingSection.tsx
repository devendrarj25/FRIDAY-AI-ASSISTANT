/** Everything that waits for the owner's yes, what he allowed for good, and what was decided before. */
import { useMemo, useState } from "react";
import { Check, History, ShieldQuestion, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { relativeTime } from "@/components/friday/tools/tool-model";
import { DataTable, EmptyState, FilterTabs, HudPanel, StatusPill } from "@/components/friday/ui";
import { askConfirm } from "@/lib/friday/ask-owner";
import { useGovernance, useLedger } from "@/lib/friday/self/use-self";
import { decisions, waitingSources, type Decision, type WaitingItem } from "@/lib/friday/waiting";
import { StandingPermissions } from "./StandingPermissions";
import { WaitingCard } from "./WaitingCard";
import { answer } from "./answer";

const OUTCOME: Record<
  Decision["outcome"],
  { label: string; tone: "accent" | "muted" | "destructive" | "warning" }
> = {
  yes: { label: "you said yes", tone: "accent" },
  no: { label: "you said no", tone: "muted" },
  "by itself": { label: "allowed by your dial", tone: "accent" },
  failed: { label: "failed", tone: "destructive" },
  undone: { label: "taken back", tone: "warning" },
};

function Decisions({ now }: { now: number }) {
  const { items } = useGovernance();
  const { tasks } = useLedger();
  const [show, setShow] = useState("all");
  const all = useMemo(() => decisions(items, tasks), [items, tasks]);
  const rows = show === "all" ? all : all.filter((row) => row.outcome === show);
  const count = (key: string) => all.filter((row) => row.outcome === key).length;
  return (
    <HudPanel
      title="Decided before"
      icon={History}
      hint={`${rows.length} shown`}
      actions={
        <FilterTabs
          label="Outcome"
          value={show}
          onChange={setShow}
          tabs={[
            { key: "all", label: `All (${all.length})` },
            { key: "yes", label: `Yes (${count("yes")})` },
            { key: "no", label: `No (${count("no")})` },
            { key: "by itself", label: `By your dial (${count("by itself")})` },
            { key: "failed", label: `Failed (${count("failed")})` },
          ]}
        />
      }
    >
      {rows.length ? (
        <DataTable
          step={15}
          rowKey={(index) => rows[index]!.id}
          columns={["When", "Who asked", "What", "Outcome"]}
          rows={rows.map((row) => [
            <span
              key="w"
              className="text-note text-muted-foreground"
              title={new Date(row.at).toLocaleString()}
            >
              {relativeTime(row.at, now)}
            </span>,
            <span key="a" className="block max-w-[14rem] truncate text-note text-muted-foreground">
              {row.who}
            </span>,
            <span key="t" className="block max-w-[30rem] truncate" title={row.title}>
              {row.title}
            </span>,
            <span key="o" className="flex items-center gap-2">
              <StatusPill {...OUTCOME[row.outcome]} />
              {row.detail && (row.outcome === "failed" || row.outcome === "undone") ? (
                <span
                  className="block max-w-[18rem] truncate text-note text-muted-foreground"
                  title={row.detail}
                >
                  {row.detail}
                </span>
              ) : null}
            </span>,
          ])}
        />
      ) : (
        <EmptyState
          icon={History}
          title={all.length ? "Nothing with this outcome." : "Nothing was decided yet."}
        />
      )}
    </HudPanel>
  );
}

export function WaitingSection({ items, now }: { items: readonly WaitingItem[]; now: number }) {
  const [source, setSource] = useState("all");
  const [busy, setBusy] = useState(false);
  const present = waitingSources().filter((one) => items.some((item) => item.source === one.key));
  const at = present.some((one) => one.key === source) ? source : "all";
  const shown = at === "all" ? items : items.filter((item) => item.source === at);
  const yes = shown.filter((item) => item.approve);
  const no = shown.filter((item) => item.deny);
  const all = async (approve: boolean) => {
    const rows = approve ? yes : no;
    const sure = await askConfirm({
      title: approve ? `Approve all ${rows.length}?` : `Deny all ${rows.length}?`,
      lines: rows.slice(0, 12).map((item) => `${item.who}: ${item.title}`),
      confirmLabel: approve ? "Approve all" : "Deny all",
      destructive: !approve || rows.some((item) => item.risk === "high"),
    });
    if (!sure) return;
    setBusy(true);
    let went = 0;
    // Exactly the ones he was shown: what came in since waits for its own answer.
    for (const item of rows) if ((await answer(approve ? item.approve : item.deny)).ok) went += 1;
    setBusy(false);
    toast.message(`${approve ? "Approved" : "Denied"} ${went} of ${rows.length}.`);
  };
  return (
    <>
      <HudPanel
        title="Waiting for your yes"
        icon={ShieldQuestion}
        hint={items.length ? `${items.length} open` : "nothing waits"}
        actions={
          shown.length > 1 ? (
            <>
              <Button
                size="sm"
                variant="outline"
                className={SMALL_BUTTON}
                disabled={busy || !yes.length}
                onClick={() => all(true)}
              >
                <Check className="size-3.5" /> Approve all
              </Button>
              <Button
                size="sm"
                variant="outline"
                className={SMALL_BUTTON}
                disabled={busy || !no.length}
                onClick={() => all(false)}
              >
                <X className="size-3.5" /> Deny all
              </Button>
            </>
          ) : null
        }
      >
        {present.length > 1 ? (
          <div className="mb-3">
            <FilterTabs
              label="Who asks"
              value={at}
              onChange={setSource}
              tabs={[
                { key: "all", label: `All (${items.length})` },
                ...present.map((one) => ({
                  key: one.key,
                  label: `${one.label} (${items.filter((item) => item.source === one.key).length})`,
                })),
              ]}
            />
          </div>
        ) : null}
        {shown.length ? (
          <ul className="space-y-2">
            {shown.map((item) => (
              <WaitingCard key={item.id} item={item} now={now} />
            ))}
          </ul>
        ) : (
          <EmptyState
            icon={ShieldQuestion}
            title="Nothing waits for your yes."
            hint="When an agent, a workflow, an install or a change needs you, it stands here with what it would do."
          />
        )}
      </HudPanel>
      <StandingPermissions />
      <Decisions now={now} />
    </>
  );
}
