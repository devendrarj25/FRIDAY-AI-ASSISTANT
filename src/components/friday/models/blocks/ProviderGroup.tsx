import { ExternalLink, RadioTower } from "lucide-react";
import { StatusPill } from "@/components/friday/ui";
import { ModelPanel } from "../ModelPanel";
import { Button } from "@/components/ui/button";
import { PROVIDER_KNOWLEDGE_VIEW, providerKnowledgeLine } from "@/lib/friday/knowledge-age";
import { providers } from "@/lib/friday/model-catalog";
import { models as engine } from "@/lib/friday/models-engine";
import { ProviderUse } from "../ProviderUse";
import { modelsPageClock, useModelsPage } from "../use-models-page";

/** One provider list (local engines or cloud providers) with health checks and per-provider actions. */
export function ProviderGroup({ group }: { group: "local" | "cloud" }) {
  const { state, registry } = useModelsPage();
  return (
    <ModelPanel
      keepTitle={group === "local"}
      title={group === "local" ? "Local providers" : "All cloud providers"}
      hint={`${providers.filter((p) => p.kind === group).length} supported`}
    >
      <ul className="space-y-2.5">
        {providers
          .filter((p) => p.kind === group)
          .map((p) => {
            const ps = state.providerState[p.id]!;
            return (
              <li key={p.id} className="hud-tile rounded-surface px-3 py-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-sm font-medium">{p.name}</span>
                      <StatusPill
                        label={ps.checking ? "Checking…" : ps.online ? "Online" : "Offline"}
                        tone={ps.checking ? "warning" : ps.online ? "accent" : "muted"}
                      />
                      {ps.apiKey ? <StatusPill label="key set" tone="magenta" /> : null}
                    </div>
                    <p className="truncate text-meta-sm text-muted-foreground">{ps.endpoint}</p>
                    <p className="truncate text-meta-sm text-muted-foreground">
                      {p.detect} · {ps.models} model(s) ·{" "}
                      {ps.latencyMs != null ? `${ps.latencyMs} ms` : ps.error}
                    </p>
                    <p className="truncate text-note-sm text-muted-foreground">
                      {providerKnowledgeLine(PROVIDER_KNOWLEDGE_VIEW[p.id], modelsPageClock)}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => engine.testProvider(p.id)}
                      title="Health check"
                      aria-label={`Health check ${p.name}`}
                      disabled={Boolean(ps.checking)}
                    >
                      <RadioTower className="size-3.5" />
                    </Button>
                    {p.docs ? (
                      <a
                        href={p.docs}
                        target="_blank"
                        rel="noreferrer"
                        aria-label={`${p.name} documentation`}
                        title="Documentation"
                        className="grid size-8 place-items-center rounded-ctl text-muted-foreground hover:text-primary"
                      >
                        <ExternalLink className="size-3.5" />
                      </a>
                    ) : null}
                  </div>
                </div>
                <p className="mt-1 text-note text-muted-foreground">{p.notes}</p>
                <ProviderUse
                  providerId={p.id}
                  name={p.name}
                  checking={Boolean(ps.checking)}
                  connected={Boolean(ps.apiKey) || (group === "local" && ps.online)}
                  found={ps.models}
                  models={registry.models}
                  cloud={group === "cloud"}
                />
              </li>
            );
          })}
      </ul>
    </ModelPanel>
  );
}
