import { StatusPill } from "@/components/friday/ui";
import { ModelPanel } from "../ModelPanel";
import {
  modelCatalog,
  providerById,
  routingTasks,
  type RoutingTask,
} from "@/lib/friday/model-catalog";
import { models as engine } from "@/lib/friday/models-engine";
import { useModelsPage } from "../use-models-page";

/** One model per job: the task routing selects. */
export function TaskRouting() {
  const { state } = useModelsPage();
  return (
    <ModelPanel title="Task routing" hint="one model per job">
      <div className="space-y-2">
        {routingTasks.map((task) => {
          const options = modelCatalog.filter(
            (m) =>
              task.accepts.includes(m.category) &&
              (!task.only || task.only.includes(m.id)) &&
              engine.statusOf(m.id) !== "Not installed" &&
              engine.statusOf(m.id) !== "Available",
          );
          const current = state.routing[task.key];
          return (
            <div
              key={task.key}
              className="hud-tile grid grid-cols-[minmax(0,1fr)_minmax(0,14rem)] items-center gap-3 rounded-surface px-3 py-2"
            >
              <div className="min-w-0">
                <p className="flex items-center gap-2 truncate text-sm">
                  {task.label}
                  <StatusPill
                    label={
                      task.effect === "turns"
                        ? "chat + voice turns"
                        : task.effect === "voice"
                          ? "voice mode"
                          : "not used yet"
                    }
                    tone={task.effect === "none" ? "muted" : "primary"}
                  />
                </p>
                <p className="text-meta-sm text-muted-foreground">{task.hint}</p>
              </div>
              <select
                value={current ?? ""}
                onChange={(e) => engine.assign(task.key as RoutingTask, e.target.value || null)}
                className="h-8 w-full rounded-ctl border border-border bg-surface px-2 text-meta text-foreground outline-none focus:border-primary/50"
              >
                <option value="">{task.key === "speech" ? "— Auto —" : "— unassigned —"}</option>
                {options.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} ({providerById.get(m.provider)?.name})
                  </option>
                ))}
              </select>
            </div>
          );
        })}
      </div>
    </ModelPanel>
  );
}
