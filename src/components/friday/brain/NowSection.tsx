/** What the brain does now: the last turn in plain terms, its steps, the roles it used and what it recalled. */
import { Link } from "@tanstack/react-router";
import { BrainNowPanel } from "@/components/friday/BrainNowPanel";
import { Button } from "@/components/ui/button";
import { DataTable, EmptyState, HudPanel, StatusPill, toneForStatus } from "@/components/friday/ui";
import { identity as ruleBook } from "@/lib/friday/brain/identity";
import { BRAIN_ADDRESS } from "@/lib/friday/brain-sections";
import { useBrain } from "@/lib/friday/use-brain";
import { cn } from "@/lib/utils";
import { useIdentity } from "./use-rules";

const STAGE_TONE = {
  pending: "muted",
  running: "warning",
  done: "accent",
  blocked: "destructive",
  skipped: "muted",
} as const;

function RulesUsed() {
  // Read again when the book or a turn changes.
  useIdentity();
  useBrain();
  const last = ruleBook.lastTurnRules();
  const own = last?.rules.filter((rule) => rule.source !== "seed" || rule.scope) ?? [];
  return (
    <HudPanel
      title="Rules of the last answer"
      hint={last ? `${last.rules.length} read` : "no answer yet"}
      actions={
        <Button size="sm" variant="outline" asChild>
          <Link {...(BRAIN_ADDRESS.link({ section: "rules" }) as object)} to="/brain">
            Open Rules
          </Link>
        </Button>
      }
    >
      {own.length ? (
        <ul className="space-y-1.5">
          {own.map((rule) => (
            <li key={rule.id} className="break-words text-xs text-foreground">
              {ruleBook.ruleLine(rule)}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">
          {last
            ? "Only built-in rules held for it. Yours show here when they apply."
            : "Ask FRIDAY something and your rules that held for it are listed here."}
        </p>
      )}
    </HudPanel>
  );
}

export function NowSection() {
  const state = useBrain();
  const run = state.runs[0];
  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <div className="space-y-4">
        <BrainNowPanel />
        <RulesUsed />
        <HudPanel
          title="Memory recalled"
          hint={run ? `${run.recalled.length} for the last request` : "no request yet"}
        >
          {run?.recalled.length ? (
            <ul className="space-y-1.5">
              {run.recalled.map((r) => (
                <li key={r.id} className="text-xs">
                  <span className="text-meta-sm text-primary">[{r.layer}]</span>{" "}
                  <span className="text-foreground">{r.title}</span>
                  <p className="line-clamp-2 text-meta-sm text-muted-foreground">{r.snippet}</p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">Nothing recalled for the last request.</p>
          )}
        </HudPanel>
      </div>

      <div className="space-y-4">
        <HudPanel
          title="Request flow"
          hint={run ? `${run.intentLabel} · ${Math.round(run.confidence * 100)}%` : "no run yet"}
        >
          {run ? (
            <ol className="space-y-1.5">
              {run.stages.map((s) => (
                <li
                  key={s.id}
                  className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-2"
                >
                  <span
                    className={cn(
                      "mt-1.5 size-2 rounded-full",
                      s.state === "done" && "bg-accent shadow-[0_0_8px_var(--color-accent)]",
                      s.state === "running" && "bg-warning pulse-dot",
                      s.state === "pending" && "bg-muted-foreground/50",
                      s.state === "skipped" && "bg-muted-foreground/50",
                      s.state === "blocked" && "bg-destructive",
                    )}
                  />
                  <div className="min-w-0">
                    <p className="text-xs text-foreground">{s.label}</p>
                    <p className="truncate text-meta-sm text-muted-foreground" title={s.detail}>
                      {s.detail}
                    </p>
                  </div>
                  <StatusPill label={s.state} tone={STAGE_TONE[s.state]} />
                </li>
              ))}
            </ol>
          ) : (
            <EmptyState
              title="No request yet"
              hint="Ask FRIDAY something, here below or in the chat, and its steps show up while they run."
            />
          )}
        </HudPanel>

        <HudPanel title="Roles on this request">
          {run?.agents.length ? (
            <DataTable
              columns={["Role", "Task", "Model", "State", "Tokens"]}
              rows={run.agents.map((a) => [
                <span key="n" className="text-foreground">
                  {a.name}
                </span>,
                <span key="t" className="text-meta text-muted-foreground">
                  {a.task}
                </span>,
                <span key="m" className="text-meta text-primary">
                  {a.modelLabel}
                </span>,
                <StatusPill key="s" label={a.state} tone={toneForStatus(a.state)} />,
                <span key="k" className="text-meta text-muted-foreground">
                  {a.tokens || "—"}
                </span>,
              ])}
            />
          ) : (
            <p className="text-sm text-muted-foreground">
              Roles are chosen per request from what you mean.
            </p>
          )}
        </HudPanel>
      </div>
    </div>
  );
}
