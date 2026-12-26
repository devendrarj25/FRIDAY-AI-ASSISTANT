/** What runs right now: the kinds of things FRIDAY has, every component with its state, her services and her last work. */
import { Link, useNavigate } from "@tanstack/react-router";
import { Activity, ArrowRight, Gauge, ListChecks, Server, Sparkles } from "lucide-react";
import { SummaryTiles, type SummaryTile } from "@/components/friday/capability/SummaryTiles";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { toneText, type Tone } from "@/components/friday/tones";
import {
  DataTable,
  EmptyState,
  HudPanel,
  LoadingState,
  MetricBar,
  StatusPill,
  toneForStatus,
} from "@/components/friday/ui";
import { Button } from "@/components/ui/button";
import { routeTarget } from "@/lib/friday/notifications";
import { SKILLS_ADDRESS } from "@/lib/friday/skills-sections";
import { TASKS_ADDRESS } from "@/lib/friday/tasks-sections";
import type { TaskRecord } from "@/lib/friday/self/task-ledger";
import type { ServiceHealth } from "@/lib/friday/use-service-health";
import { isCoreService, serviceView } from "./service-view";
import type { StatusRow } from "./status-rows";

export type KindCount = { key: string; label: string; count: number; state: string; to: string };

const DOT: Record<string, string> = {
  Active: "bg-accent shadow-[0_0_8px_var(--color-accent)]",
  Degraded: "bg-warning",
  Failed: "bg-warning",
  Offline: "bg-warning",
};

const FEED_TONE: Record<string, Tone> = {
  failed: "warning",
  timeout: "warning",
  running: "accent",
  done: "primary",
};

const kindTone = (kind: KindCount): Tone =>
  kind.state === "Offline" || !kind.count
    ? "muted"
    : kind.state === "Active"
      ? "accent"
      : "primary";

export function OverviewSection({
  kinds,
  rows,
  tasks,
  services,
  skills,
}: {
  kinds: readonly KindCount[];
  rows: readonly StatusRow[];
  tasks: readonly TaskRecord[];
  services: { supported: boolean; health: ServiceHealth | null };
  skills: { total: number; learning: number; ready: number; mastery: number };
}) {
  const navigate = useNavigate();
  const open = (route: string) => void navigate(routeTarget(route) as never);
  const feed = [...tasks]
    .sort((a, b) => (b.endedAt ?? b.startedAt) - (a.endedAt ?? a.startedAt))
    .slice(0, 12);
  const tiles: SummaryTile[] = kinds.map((kind) => ({
    key: kind.key,
    label: kind.label,
    value: kind.count,
    state: kind.state,
    tone: kindTone(kind),
    does: `Open ${kind.label}`,
    onPress: () => open(kind.to),
  }));
  const health = services.health;
  return (
    <>
      <HudPanel title="System Overview" icon={Gauge} hint="what is switched on, by kind">
        <SummaryTiles label="What FRIDAY has" tiles={tiles} />
      </HudPanel>

      <div className="grid gap-4 xl:grid-cols-[1.6fr_1fr]">
        <HudPanel title="Detailed Status" icon={ListChecks} hint={`${rows.length} components`}>
          <DataTable
            pinLast
            rowKey={(index) => rows[index]?.name ?? index}
            columns={["Component", "Status", "Details", "Last checked", "Do"]}
            rows={rows.map((row) => [
              <span key="n" className="flex items-center gap-2 text-foreground">
                <span
                  className={`size-1.5 shrink-0 rounded-full ${DOT[row.status] ?? "bg-muted-foreground/50"}`}
                />
                {row.name}
              </span>,
              <StatusPill key="s" label={row.status} tone={toneForStatus(row.status)} />,
              <span
                key="d"
                title={row.details}
                className="block max-w-[11rem] truncate text-muted-foreground 2xl:max-w-[22rem]"
              >
                {row.details}
              </span>,
              <span key="u" className="font-mono text-xs text-muted-foreground">
                {row.checked}
              </span>,
              <Button
                key="o"
                size="sm"
                variant="outline"
                className={SMALL_BUTTON}
                aria-label={`Open the page of ${row.name}`}
                onClick={() => open(row.route)}
              >
                Open <ArrowRight className="size-3.5" />
              </Button>,
            ])}
          />
        </HudPanel>

        <div className="space-y-4">
          <HudPanel
            title="Live Services"
            icon={Server}
            hint={
              health
                ? `${health.online}/${health.total} online`
                : services.supported
                  ? "asking…"
                  : "desktop app only"
            }
          >
            {health ? (
              <ul className="space-y-2">
                {[...health.services]
                  .sort((x, y) => Number(isCoreService(y)) - Number(isCoreService(x)))
                  .map((service) => {
                    const view = serviceView(service);
                    return (
                      <li
                        key={service.id}
                        className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 text-xs"
                      >
                        <span className="min-w-0">
                          <span className="text-foreground">{service.name}</span>
                          <span
                            className="block truncate text-note text-muted-foreground"
                            title={service.detail}
                          >
                            {view.detail}
                          </span>
                        </span>
                        <span className="flex items-center gap-2">
                          {service.latencyMs !== null ? (
                            <span className="text-meta text-muted-foreground">
                              {service.latencyMs}ms
                            </span>
                          ) : null}
                          <StatusPill label={view.label} tone={view.tone} />
                        </span>
                      </li>
                    );
                  })}
              </ul>
            ) : services.supported ? (
              <LoadingState label="Asking each service…" rows={3} />
            ) : (
              <EmptyState title="Service probes run in the FRIDAY desktop app." />
            )}
          </HudPanel>

          <HudPanel
            title="Live Feed"
            icon={Activity}
            hint={feed.length ? "the newest work first" : "idle"}
            actions={
              <Button size="sm" variant="outline" className={SMALL_BUTTON} asChild>
                <Link
                  to={TASKS_ADDRESS.path}
                  search={TASKS_ADDRESS.link({ section: "activity" }).search as never}
                >
                  All activity
                </Link>
              </Button>
            }
          >
            {feed.length ? (
              <ul className="space-y-2">
                {feed.map((task) => (
                  <li
                    key={task.id}
                    className="grid grid-cols-[auto_minmax(0,1fr)_minmax(0,2fr)] items-baseline gap-2 text-xs"
                  >
                    <span className="text-meta text-muted-foreground">
                      {new Date(task.endedAt ?? task.startedAt).toLocaleTimeString([], {
                        hour12: false,
                      })}
                    </span>
                    <span className={`truncate ${toneText(FEED_TONE[task.status] ?? "muted")}`}>
                      {task.kind}
                    </span>
                    <span
                      className="truncate text-muted-foreground"
                      title={task.error ?? task.title}
                    >
                      {task.error ?? task.title}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState title="No activity recorded yet." />
            )}
          </HudPanel>

          <HudPanel
            title="Skill Learning Progress"
            icon={Sparkles}
            actions={
              <Button size="sm" variant="outline" className={SMALL_BUTTON} asChild>
                <Link
                  to={SKILLS_ADDRESS.path}
                  search={SKILLS_ADDRESS.link({ section: "learning" }).search as never}
                >
                  Open Learning
                </Link>
              </Button>
            }
          >
            <MetricBar
              label="Learning"
              value={skills.mastery}
              detail={
                skills.total
                  ? `${skills.learning} in progress · ${skills.ready} ready to use · ${skills.total} skills`
                  : "no skills installed"
              }
              tone="accent"
            />
          </HudPanel>
        </div>
      </div>
    </>
  );
}
