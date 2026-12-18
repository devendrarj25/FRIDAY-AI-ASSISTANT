import { Lock, Plus, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, LoadingState } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { modelRegistry } from "@/lib/friday/model-registry";
import { providers, type ProviderId } from "@/lib/friday/model-catalog";
import { connectedCards, moreProvidersLine } from "@/lib/friday/models-cloud";
import { models as engine } from "@/lib/friday/models-engine";
import { connectIntent } from "./cloud/connect-intent";
import { KeyCard } from "./cloud/KeyCard";
import { ModelPanel } from "./ModelPanel";
import { useModelsJump } from "./use-models-jump";
import { useModelsPage } from "./use-models-page";

const cloudProviders = providers.filter((p) => p.kind === "cloud");

/**
 * Cloud > Daily > Cloud keys: one card per connected provider, with Connected and Verified as two separate chips, how
 * many of its models were found and how many can answer now, and Test and Disconnect. The key is write-only (the card
 * says one is stored, never what it is), and a stored key never authorises spending. Connecting is the form in
 * Manage > Connect a cloud provider; this block only opens it.
 */
export function CloudKeys() {
  const { state, registry } = useModelsPage();
  const jump = useModelsJump();
  const cards = connectedCards(cloudProviders, state.providerState, registry.models);
  const more = moreProvidersLine(cloudProviders.length, cards.length);
  const desktop = state.bridge === "desktop";
  const reading = desktop && registry.at === 0 && !registry.error;

  return (
    <ModelPanel
      title="Cloud keys"
      hint="your own keys, kept on this PC"
      actions={
        <Button size="sm" onClick={() => jump({ section: "cloud", open: "connect" })}>
          <Plus className="size-4" />
          Connect a cloud provider
        </Button>
      }
    >
      <div className="space-y-3" data-cloud-keys="">
        <p className="flex flex-wrap items-center gap-x-1.5 text-meta text-muted-foreground">
          <Lock className="size-3.5 shrink-0" aria-hidden="true" />
          <span>SENSITIVE content never goes to a cloud model.</span>
          <Button
            size="sm"
            variant="link"
            className="h-auto p-0 text-meta"
            onClick={() => jump({ section: "limits", open: "privacy" })}
          >
            Privacy status is on the Limits tab.
          </Button>
        </p>

        {registry.error ? (
          <ErrorState
            title="The cloud model list could not refresh"
            error={registry.error}
            onRetry={() => void modelRegistry.refresh(true)}
          />
        ) : null}
        {reading ? <LoadingState label="Reading your cloud providers..." rows={2} /> : null}
        {!desktop ? (
          <p role="status" className="text-meta-sm text-muted-foreground">
            Preview mode: keys are stored and checked by the FRIDAY desktop app. The cards show what
            this window knows.
          </p>
        ) : null}

        {cards.length === 0 && !reading ? (
          <EmptyState
            title="No cloud provider is connected. FRIDAY works fully on this PC."
            hint="Add your own key only if you want cloud models. Nothing is sent to a cloud model until you do."
          />
        ) : (
          <ul
            aria-label="Connected cloud providers"
            className="grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(min(100%,16.5rem),1fr))]"
          >
            {cards.map((card) => (
              <KeyCard
                key={card.id}
                card={card}
                onTest={() => engine.testProvider(card.id as ProviderId)}
                onDisconnect={() => {
                  engine.disconnectProvider(card.id as ProviderId);
                  void modelRegistry.refresh(true);
                }}
                onReplace={() => {
                  connectIntent.ask(card.id);
                  jump({ section: "cloud", open: "connect" });
                }}
              />
            ))}
          </ul>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2">
          {more ? (
            <Button
              size="sm"
              variant="link"
              className="h-auto p-0 text-meta"
              onClick={() => jump({ section: "cloud", open: "providers" })}
            >
              {more}
            </Button>
          ) : (
            <span />
          )}
          <p className="flex items-center gap-1.5 text-meta text-muted-foreground">
            <ShieldCheck className="size-3.5 shrink-0" aria-hidden="true" />A stored key never
            authorises spending.
          </p>
        </div>
      </div>
    </ModelPanel>
  );
}
