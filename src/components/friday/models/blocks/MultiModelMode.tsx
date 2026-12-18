import { ModelPanel } from "../ModelPanel";
import { Switch } from "@/components/ui/switch";
import { modelCatalog, providerById } from "@/lib/friday/model-catalog";
import { normaliseLocalAnswer } from "@/lib/friday/model-sections";
import { models as engine } from "@/lib/friday/models-engine";
import { useModelsPage } from "../use-models-page";

/** Multi-model mode: parallel switch, local answer strategy and the per-model switches. */
export function MultiModelMode() {
  const { state } = useModelsPage();
  return (
    <ModelPanel
      title="Multi-model mode"
      hint={`${state.multiModel.length} selected`}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <span className="label-xs text-muted-foreground">parallel</span>
          <Switch
            checked={state.parallel}
            onCheckedChange={(v) => engine.setParallel(v)}
            aria-label="Parallel execution"
          />
          <select
            aria-label="Local answer strategy"
            value={state.localAnswer}
            onChange={(event) => engine.setLocalAnswer(normaliseLocalAnswer(event.target.value))}
            className="h-8 rounded-ctl border border-border bg-surface px-2 text-meta text-foreground outline-none focus:border-primary/50"
          >
            <option value="show-all">Show all</option>
            <option value="first-good">First good</option>
            <option value="majority">Majority</option>
            <option value="judged">Judged</option>
          </select>
        </div>
      }
    >
      <p className="mb-2 text-note text-muted-foreground">
        Selected models answer the same prompt together in the chat panel —{" "}
        {state.parallel ? "fanned out in parallel" : "run one after another"}.
      </p>
      <ul className="max-h-80 space-y-1.5 overflow-y-auto pr-1">
        {modelCatalog
          .filter(
            (m) =>
              ["Chat", "Reasoning", "Coding", "Multimodal"].includes(m.category) &&
              engine.statusOf(m.id) !== "Not installed" &&
              engine.statusOf(m.id) !== "Available",
          )
          .map((m) => (
            <li key={m.id} className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="truncate text-sm">{m.name}</p>
                <p className="truncate text-meta-sm text-muted-foreground">
                  {providerById.get(m.provider)?.name} · {m.category}
                </p>
              </div>
              <Switch
                checked={state.multiModel.includes(m.id)}
                onCheckedChange={() => engine.toggleMulti(m.id)}
                aria-label={`Use ${m.name} in multi-model mode`}
              />
            </li>
          ))}
      </ul>
    </ModelPanel>
  );
}
