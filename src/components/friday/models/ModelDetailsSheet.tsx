import { createElement } from "react";
import { Clock, Gauge, Info, ShieldCheck, Sparkles, type LucideIcon } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { MetricBar, StatusPill } from "@/components/friday/ui";
import {
  capabilitySourceLabel,
  type ModelDetail,
  type MoreActionId,
} from "@/lib/friday/model-row-data";
import { ModelChipPill } from "./ModelChipPill";

/** One button of the drawer: the same actions as the row's More menu, already resolved by the row. */
export type DetailAction = {
  id: MoreActionId;
  label: string;
  icon: LucideIcon;
  /** Runs the action (the row handles a confirm before a delete). Absent for a link. */
  run?: () => void;
  /** The official page, for a link action. */
  href?: string;
  disabled?: boolean;
  /** Why it is disabled: shown as the button's tooltip. */
  reason?: string;
  /** A toggle that is on (Keep loaded). */
  pressed?: boolean;
  destructive?: boolean;
};

const lastUsedText = (at: number | null) =>
  at
    ? new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false })
    : "";

function Section({
  title,
  icon,
  children,
}: {
  title: string;
  icon: LucideIcon;
  children: React.ReactNode;
}) {
  return (
    <section className="hud-tile rounded-surface p-3">
      <h3 className="label-xs mb-2 flex items-center gap-1.5 text-primary">
        {createElement(icon, { className: "size-3.5", "aria-hidden": true })}
        {title}
      </h3>
      {children}
    </section>
  );
}

/**
 * The Details drawer of one model (Sheet, glass-dialog skin): facts, fit on this PC, what it can do with where each
 * capability came from, the two firewalls' verdict, the benchmark, and the same actions as the More menu. Controlled:
 * a row owns its open state, and any other list can mount it the same way. Reads nothing and decides nothing; the
 * rules check only repeats what the router already enforces.
 */
export function ModelDetailsSheet({
  detail,
  open,
  onOpenChange,
  actions,
  note,
}: {
  detail: ModelDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  actions: readonly DetailAction[];
  /** The last result line of an action (a Test result). */
  note?: string;
}) {
  const fit = detail.fit;
  const fitTone =
    fit?.kind === "wont-fit" ? "destructive" : fit?.kind === "slow" ? "warning" : "accent";
  const primaryAction = actions.find((a) => a.id === "load" || a.id === "unload");
  const used = lastUsedText(detail.lastUsedAt);
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        aria-describedby={undefined}
        className="w-full space-y-3 overflow-y-auto p-4 sm:max-w-xl"
      >
        <SheetHeader className="space-y-2 pr-8 text-left">
          <SheetTitle className="font-display text-primary glow-text">{detail.name}</SheetTitle>
          <SheetDescription className="sr-only">
            Details, fit, capabilities and rules for {detail.name}
          </SheetDescription>
          <div className="flex flex-wrap items-center gap-1.5">
            {detail.words.map((word) => (
              <StatusPill key={word} label={word} tone="muted" />
            ))}
            <ModelChipPill chip={detail.chips.place} />
            <ModelChipPill chip={detail.chips.cost} />
            {detail.chips.fit ? <ModelChipPill chip={detail.chips.fit} /> : null}
            <ModelChipPill chip={detail.chips.state} />
          </div>
        </SheetHeader>

        {detail.facts.length > 0 ? (
          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {detail.facts.map((fact) => (
              <div key={fact.label} className="hud-tile rounded-surface px-3 py-2">
                <dt className="text-meta text-muted-foreground">{fact.label}</dt>
                <dd className="font-display text-sm font-bold text-foreground">{fact.value}</dd>
              </div>
            ))}
          </dl>
        ) : null}

        {fit ? (
          <Section title="Fit on this PC" icon={Gauge}>
            {fit.percent !== null ? (
              <MetricBar
                label="Memory needed"
                value={fit.percent}
                tone={fitTone}
                {...(fit.needGb !== null && fit.haveGb !== null
                  ? { detail: `about ${fit.needGb} of ${fit.haveGb} GB` }
                  : {})}
              />
            ) : null}
            <p className="mt-2 flex items-start gap-1.5 text-note text-muted-foreground">
              <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              {fit.reason}
            </p>
          </Section>
        ) : null}

        <Section title="What it can do" icon={Sparkles}>
          {detail.capabilities.length === 0 ? (
            <p className="text-note text-muted-foreground">
              No capability is declared for this model yet.
            </p>
          ) : (
            <ul className="divide-y divide-border">
              {detail.capabilities.map((cap) => (
                <li key={cap.key} className="flex flex-wrap items-center gap-2 py-1.5">
                  <StatusPill label={cap.label} tone="muted" />
                  <span className="min-w-0 flex-1 text-sm">{cap.text}</span>
                  <span
                    className="rounded-ctl border border-border px-1.5 py-0.5 text-meta-sm text-muted-foreground"
                    data-capability-source={cap.source}
                  >
                    {capabilitySourceLabel(cap.source, detail.place)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section title="Rules check" icon={ShieldCheck}>
          <ul className="space-y-2">
            {detail.rules.map((rule) => (
              <li key={rule.rule} className="flex flex-wrap items-start gap-2">
                <span className="w-36 shrink-0 text-sm">{rule.rule}</span>
                <StatusPill
                  label={rule.allowed ? "Allowed" : "Blocked"}
                  tone={rule.allowed ? "accent" : "destructive"}
                />
                <span className="min-w-0 flex-1 text-note text-muted-foreground">
                  {rule.reason}
                </span>
              </li>
            ))}
          </ul>
        </Section>

        <Section title="Benchmark" icon={Gauge}>
          {detail.benchmark ? (
            <p className="text-sm">
              {detail.benchmark.tokensPerSec.toFixed(1)} tokens a second,{" "}
              {Math.round(detail.benchmark.firstTokenMs)} ms to the first token.
            </p>
          ) : (
            <p className="text-note text-muted-foreground">
              No benchmark yet. Benchmark runs a short test on this PC.
            </p>
          )}
        </Section>

        <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-note text-muted-foreground">
          {detail.usedByJob ? (
            <span>
              Used by job <StatusPill label={detail.usedByJob} tone="primary" />
            </span>
          ) : null}
          {used ? (
            <span className="inline-flex items-center gap-1">
              <Clock className="size-3.5" aria-hidden="true" />
              Last used {used}
            </span>
          ) : null}
          <span>{detail.staysOnPc ? "Stays on this PC" : "Runs on the provider's servers"}</span>
        </p>

        {note ? (
          <p role="status" className="text-note text-primary">
            {note}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center gap-2 border-t border-primary/15 pt-3">
          {actions.map((action) =>
            action.href ? (
              <a
                key={action.id}
                href={action.href}
                target="_blank"
                rel="noreferrer"
                className={buttonVariants({ size: "sm", variant: "outline" })}
              >
                {createElement(action.icon, { "aria-hidden": true })}
                {action.label}
              </a>
            ) : (
              <Button
                key={action.id}
                size="sm"
                data-no-icon=""
                variant={
                  action.destructive
                    ? "outline"
                    : action === primaryAction && !action.disabled
                      ? "default"
                      : "outline"
                }
                className={action.destructive ? "text-destructive" : undefined}
                disabled={action.disabled}
                title={action.reason}
                aria-pressed={action.pressed}
                onClick={action.run}
              >
                {createElement(action.icon, { "aria-hidden": true })}
                {action.label}
              </Button>
            ),
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
