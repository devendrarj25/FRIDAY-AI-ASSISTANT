import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { StatusPill } from "@/components/friday/ui";
import type { ModeResolution } from "@/lib/friday/model-modes";
import { models as engine } from "@/lib/friday/models-engine";
import { useModelsPage } from "../use-models-page";

/**
 * "Show fallback order": the models the router would try for a plain chat turn, best first, with why each is in the
 * list and which were left out. It reads the router's own preview (`resolveSelection`), which calls no model. Its
 * second button asks the main-process router for its dry run of the same turn; that call builds a plan and sends nothing.
 */
export function FallbackOrder({ resolution }: { resolution: ModeResolution | null }) {
  const { state } = useModelsPage();
  const [open, setOpen] = useState(false);
  const [plan, setPlan] = useState("");
  const [asking, setAsking] = useState(false);
  const regionId = useId();
  const desktop = state.bridge === "desktop";

  const ask = async () => {
    setAsking(true);
    try {
      setPlan(await engine.previewPrompt("Hello"));
    } finally {
      setAsking(false);
    }
  };

  return (
    <div className="space-y-2">
      <Button
        variant="link"
        size="sm"
        aria-expanded={open}
        aria-controls={regionId}
        onClick={() => setOpen((v) => !v)}
        className="h-auto p-0"
      >
        Show fallback order
      </Button>
      {open ? (
        <div
          id={regionId}
          role="region"
          aria-label="Fallback order"
          className="hud-tile space-y-2 rounded-surface p-3"
        >
          {resolution && resolution.order.length > 0 ? (
            <ol className="space-y-1">
              {resolution.order.map((step, index) => (
                <li
                  key={step.id}
                  data-fallback-step={step.id}
                  className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm"
                >
                  <span className="w-5 text-meta text-muted-foreground">{index + 1}.</span>
                  <span className="font-medium">{step.label}</span>
                  <StatusPill
                    label={step.place}
                    tone={step.place === "Cloud" ? "magenta" : "primary"}
                  />
                  <span className="text-meta text-muted-foreground">
                    {step.role} - {step.why}
                  </span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="text-meta text-muted-foreground">
              {resolution?.problems[0] ?? "No model is ready to answer, so there is no order yet."}
            </p>
          )}
          {resolution && resolution.skipped.length > 0 ? (
            <p className="text-meta text-muted-foreground">
              Left out: {resolution.skipped.map((s) => `${s.label} (${s.reason})`).join("; ")}.
            </p>
          ) : null}
          <p className="text-meta-sm text-muted-foreground">
            A preview from the registry. Health and both firewalls decide when a turn is sent. No
            model is called.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={!desktop || asking}
              title={desktop ? undefined : "Needs the desktop app"}
              onClick={() => void ask()}
            >
              Ask the router (dry run)
            </Button>
            {!desktop ? (
              <span className="text-meta-sm text-muted-foreground">
                The router runs in the desktop app.
              </span>
            ) : null}
            {plan ? (
              <span role="status" className="text-meta text-primary">
                {plan}
              </span>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
