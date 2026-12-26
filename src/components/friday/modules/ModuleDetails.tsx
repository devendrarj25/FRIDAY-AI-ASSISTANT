/** The tabs of an open module that only modules have: what it can do, its check, and the records it keeps. */
import { AppWindow } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LoadingState, StatusPill } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import type { CapabilityView } from "@/components/friday/capability/capability-model";
import { CheckPanel } from "@/components/friday/capability/CheckPanel";
import { OverviewPanel } from "@/components/friday/capability/OverviewPanel";
import { moduleLabel, type ModuleParam } from "@/lib/friday/module-views";
import { TIER_TONE } from "../tools/tool-model";
import { SavedData } from "./SavedData";
import type { ModulesPage } from "./use-module-apps";
import { useModuleApp } from "./use-module-app";

type Part = { row: CapabilityView; page: ModulesPage };

export function ModuleOverview({ row, page }: Part) {
  const listed = page.extra.listing.get(row.id);
  const actions = listed?.actions ?? [];
  const kept = Object.values(listed?.data ?? {})
    .map((one) => one.title)
    .filter(Boolean);
  return (
    <div className="space-y-4 text-meta">
      {actions.length ? (
        <section className="space-y-1.5">
          <h3 className="label-xs text-primary">What it can do</h3>
          <ul className="divide-y divide-border/60">
            {actions.map((act) => {
              const takes = Object.entries(act.params?.properties ?? {}).map(([name, param]) =>
                moduleLabel(name, param as ModuleParam).toLowerCase(),
              );
              return (
                <li key={act.name} className="space-y-0.5 py-1.5">
                  <p className="flex flex-wrap items-center gap-2 text-foreground">
                    {act.title}
                    <StatusPill
                      label={act.risk === "safe" ? "only reads" : `${act.risk}: asks first`}
                      tone={TIER_TONE[act.risk]}
                    />
                  </p>
                  {act.summary ? <p className="text-muted-foreground">{act.summary}</p> : null}
                  {takes.length ? (
                    <p className="text-note text-muted-foreground">Takes {takes.join(", ")}</p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
      <OverviewPanel
        // What it may do is what its actions may do, the ones that ask first too.
        row={{
          ...row,
          actions: actions.length
            ? actions.map((act) => ({ ...row.actions[0]!, name: act.title, risk: act.risk }))
            : row.actions,
        }}
        onAsk={page.askWords}
      />
      {kept.length ? (
        <section className="space-y-1">
          <h3 className="label-xs text-primary">What it keeps for you</h3>
          <p className="text-foreground">{kept.join(", ")}</p>
        </section>
      ) : null}
    </div>
  );
}

export const ModuleCheckTab = ({ row, page }: Part) => (
  <CheckPanel key={row.id} id={row.id} kind="modules" supported={page.supported}>
    <p className="flex flex-wrap items-center gap-2 text-note text-muted-foreground">
      To run it on your own files, open it.
      <Button
        size="sm"
        variant="outline"
        className="h-7 px-2 text-note"
        onClick={() => page.extra.openApp(row.id)}
      >
        <AppWindow className="size-3" />
        Open {page.extra.nameOf(row.id)}
      </Button>
    </p>
  </CheckPanel>
);

export function ModuleDataTab({ row, page }: Part) {
  const open = useModuleApp(row.id, page.runsVersion, page.runsChanged);
  if (open.error && !open.app)
    return (
      <ErrorState
        title="What it saved could not be read"
        error={open.error}
        onRetry={() => void open.load()}
      />
    );
  if (!open.app) return <LoadingState label="Reading what it saved…" />;
  return <SavedData app={open.app} title={page.extra.nameOf(row.id)} open={open} ask={page.ask} />;
}
