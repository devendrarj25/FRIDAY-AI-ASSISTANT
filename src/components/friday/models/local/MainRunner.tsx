import { StatusPill, ToggleRow } from "@/components/friday/ui";
import { Button } from "@/components/ui/button";
import { modelByTag } from "@/lib/friday/model-catalog";
import { preferences } from "@/lib/friday/preferences";
import { mainRunnerView, modelStateOf, placeOf } from "@/lib/friday/runners-view";
import { usePreferences } from "@/lib/friday/use-preferences";
import { useRunners } from "@/lib/friday/use-runners";

const sizeText = (gb: number | null | undefined) =>
  gb ? `${gb >= 10 ? Math.round(gb) : Math.round(gb * 10) / 10} GB` : "";

/**
 * The part of the llama.cpp tile only the main runner has: its version and build, what it holds in memory and where each
 * model sits, and the one switch that puts it first. Install, Update, Start and Stop are the tile's own buttons.
 */
export function MainRunner() {
  const { phase, state, error, refresh } = useRunners();
  const on = usePreferences().toggles["llamaRunnerEnabled"] !== false;
  const view = state ? mainRunnerView(state) : null;
  return (
    <div data-main-runner="" className="mt-1 space-y-1">
      {view ? (
        <>
          <p role="status" data-main-state={view.label} className="text-note text-foreground/80">
            {view.label}
            {view.build ? ` · ${view.build}` : ""}. {view.line}
          </p>
          {view.loaded.length ? (
            <ul aria-label="Models in the main runner" className="space-y-1">
              {view.loaded.map((row) => {
                const name = modelByTag(row.tag)?.name ?? row.tag;
                const place = placeOf(row.placement);
                return (
                  <li key={row.tag} className="flex min-w-0 items-center gap-2 text-note">
                    <span className="min-w-0 truncate" title={name}>
                      {name}
                    </span>
                    <span className="shrink-0 text-muted-foreground">
                      {modelStateOf(row) === "loading" ? "loading" : sizeText(row.sizeGb)}
                    </span>
                    {place ? <StatusPill label={place} tone="primary" /> : null}
                  </li>
                );
              })}
            </ul>
          ) : null}
        </>
      ) : phase === "loading" ? (
        <p role="status" className="text-note text-muted-foreground">
          Reading the main runner…
        </p>
      ) : phase === "error" ? null : (
        <p role="status" className="text-note text-muted-foreground">
          What it holds is read in the desktop app.
        </p>
      )}
      {phase === "error" ? (
        <p role="alert" className="flex flex-wrap items-center gap-2 text-note text-destructive">
          The main runner could not be read: {error}
          <Button size="sm" variant="outline" onClick={() => refresh()}>
            Retry
          </Button>
        </p>
      ) : null}
      <ToggleRow
        label="Use llama.cpp first"
        hint={on ? "On by default" : "Off: Ollama goes first"}
        on={on}
        onToggle={() => preferences.setToggle("llamaRunnerEnabled", !on)}
      />
    </div>
  );
}
