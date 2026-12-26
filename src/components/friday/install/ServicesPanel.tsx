import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DataTable, EmptyState, HudPanel, LoadingState, StatusPill } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { installer } from "@/lib/friday/installer-engine";
import { listedServices } from "@/lib/friday/installer-sections";
import { useInstaller } from "@/lib/friday/use-installer";
import { ServiceButtons } from "./ServiceButtons";
import { statusTone } from "./status-tone";

const IDLE_CHOICES = [
  { minutes: 0, label: "Never stop them" },
  { minutes: 10, label: "After 10 idle minutes" },
  { minutes: 20, label: "After 20 idle minutes" },
  { minutes: 60, label: "After 1 idle hour" },
  { minutes: 180, label: "After 3 idle hours" },
];

export function ServicesPanel() {
  const state = useInstaller();
  const desktop = state.bridge === "desktop";
  // Model runners (Ollama, LM Studio, the Hugging Face runner) are the Models page's: they start and stop in
  // Models › Local, so this list leaves them out. Every other service keeps its row and its buttons.
  const services = listedServices(
    state.services,
    installer.modelEntries().map((entry) => entry.pkg),
  );
  return (
    <HudPanel
      title="Background services"
      hint={`${services.filter((x) => x.running).length} running · checked every 15 s`}
      actions={
        <Button
          size="sm"
          variant="ghost"
          className="h-6 px-2 text-note"
          onClick={() => installer.refreshServices()}
        >
          <RefreshCw className="size-3" /> Refresh
        </Button>
      }
    >
      {!desktop ? (
        <EmptyState title="Services need the desktop app." />
      ) : services.length === 0 && state.servicesError ? (
        <ErrorState
          title="The services could not be read"
          error={state.servicesError}
          onRetry={() => void installer.refreshServices()}
        />
      ) : services.length === 0 && state.servicesAt === null ? (
        <LoadingState label="Reading the services on this PC…" rows={3} />
      ) : services.length === 0 ? (
        <EmptyState title="No background services were found on this PC." />
      ) : (
        <div className="space-y-3">
          <p className="text-note text-muted-foreground">
            FRIDAY starts a service when work needs it and stops the ones she started when they sit
            unused, and when she quits. A service that was already running is never stopped unless
            you press Stop. Windows services (databases) ask for administrator approval.
          </p>
          <DataTable
            columns={["Service", "What it is", "State", "Who started it", "Control"]}
            rows={services.map((row) => [
              <span key="n" className="text-foreground">
                {row.id}
              </span>,
              <span key="k" className="text-xs text-muted-foreground">
                {row.note}
                {row.needsAdmin ? " · Windows service" : ""}
              </span>,
              <StatusPill
                key="s"
                label={
                  state.serviceBusy[row.id]
                    ? "working…"
                    : row.running
                      ? "running"
                      : row.installed
                        ? "stopped"
                        : "not installed"
                }
                tone={
                  row.running ? "accent" : row.installed ? "muted" : statusTone("not installed")
                }
              />,
              <span key="o" className="text-xs text-muted-foreground">
                {row.running
                  ? row.ownedByFriday
                    ? `FRIDAY · idle ${row.idleMinutes ?? 0} min`
                    : "already running; left alone"
                  : "—"}
              </span>,
              <ServiceButtons key="c" row={row} busy={state.serviceBusy[row.id]} />,
            ])}
          />
          <label className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-muted-foreground">Stop the ones FRIDAY started:</span>
            <select
              aria-label="When to stop services FRIDAY started"
              value={state.serviceIdleMinutes}
              onChange={(event) => void installer.setServiceIdle(Number(event.target.value))}
              className="h-8 rounded-ctl border border-border bg-surface px-2 text-meta text-foreground outline-none focus:border-primary/50"
            >
              {IDLE_CHOICES.map((choice) => (
                <option key={choice.minutes} value={choice.minutes}>
                  {choice.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
    </HudPanel>
  );
}
