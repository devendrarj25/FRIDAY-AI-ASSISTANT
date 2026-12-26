import { useState, type ReactNode } from "react";
import { ExternalLink, Link2, Lock, RadioTower, Search, ShieldCheck } from "lucide-react";
import { ErrorState } from "@/components/friday/PageStates";
import { EmptyState, FilterTabs, HudPanel, LoadingState, StatusPill } from "@/components/friday/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PROVIDER_KNOWLEDGE_VIEW, providerKnowledgeLine } from "@/lib/friday/knowledge-age";
import { providers, UNSUPPORTED_CLOUD, type Provider } from "@/lib/friday/model-catalog";
import { modelRegistry } from "@/lib/friday/model-registry";
import { ENGINE_IDS } from "@/lib/friday/model-sections";
import { buildProviderCard } from "@/lib/friday/models-cloud";
import { models as engine } from "@/lib/friday/models-engine";
import { connectIntent } from "../cloud/connect-intent";
import { KeyCard } from "../cloud/KeyCard";
import runnersFile from "../../../../../config/local-runners.json";
import { ProviderUse } from "../ProviderUse";
import { useModelsJump } from "../use-models-jump";
import { modelsPageClock, useModelsPage } from "../use-models-page";

/** Local servers that have their own tile in Engines and launchers. */
const TILED = new Set<string>([...ENGINE_IDS, ...runnersFile.runners.map((runner) => runner.id)]);

/** Providers drawn before "Show more"; each press adds the same number again. */
const PAGE = 8;

type Shown = "all" | "connected" | "rest";

/** What the cloud list says first: nothing leaves this PC without a key, and a key is no permission to spend. */
function CloudHead({ reading, empty }: { reading: boolean; empty: boolean }) {
  const { registry } = useModelsPage();
  const jump = useModelsJump();
  return (
    <div className="space-y-2" data-cloud-keys="">
      <p className="label-xs text-primary/80">Cloud keys</p>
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
        <ShieldCheck className="size-3.5 shrink-0" aria-hidden="true" />
        <span>A stored key never authorises spending.</span>
      </p>
      {registry.error ? (
        <ErrorState
          title="The cloud model list could not refresh"
          error={registry.error}
          onRetry={() => void modelRegistry.refresh(true)}
        />
      ) : null}
      {reading ? <LoadingState label="Reading your cloud providers..." rows={2} /> : null}
      {empty && !reading ? (
        <EmptyState
          title="No cloud provider is connected. FRIDAY works fully on this PC."
          hint="Add your own key only if you want cloud models. Nothing is sent to a cloud model until you do."
        />
      ) : null}
    </div>
  );
}

/**
 * One provider list: found by name or by state, with health checks and actions. Cloud: every provider once, the
 * connected ones first with their key, Test, Replace key and Disconnect, the others with Connect (the form above).
 * Local: only the programs that have no tile in Engines and launchers, so no engine stands twice.
 */
export function ProviderGroup({
  group,
  toolbar,
}: {
  group: "local" | "cloud";
  /** What works on the whole list (Sync now, Heal). */
  toolbar?: ReactNode;
}) {
  const { state, registry } = useModelsPage();
  const jump = useModelsJump();
  const connect = (id: string) => {
    connectIntent.ask(id);
    jump({ section: "cloud", open: "connect" });
  };
  const [noConnector, setNoConnector] = useState(false);
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState<Shown>("all");
  const [limit, setLimit] = useState(PAGE);
  const everyone = providers.filter((p) => p.kind === group);
  const all = everyone.filter((p) =>
    group === "cloud" ? !UNSUPPORTED_CLOUD.has(p.id) : !TILED.has(p.id),
  );
  const unsupported = group === "cloud" ? everyone.filter((p) => UNSUPPORTED_CLOUD.has(p.id)) : [];
  const connected = (id: string) => {
    const ps = state.providerState[id as keyof typeof state.providerState];
    return Boolean(ps?.apiKey) || (group === "local" && Boolean(ps?.online));
  };
  const on = all.filter((p) => connected(p.id)).length;
  const word = query.trim().toLowerCase();
  const rows = all
    .filter((p) => shown === "all" || connected(p.id) === (shown === "connected"))
    .filter((p) => !word || `${p.name} ${p.notes}`.toLowerCase().includes(word))
    // What is connected comes first; the rest keep their order.
    .sort((a, b) => Number(connected(b.id)) - Number(connected(a.id)));
  const onWord = group === "local" ? "Running" : "Connected";
  return (
    <HudPanel
      title={group === "local" ? "Local providers" : "All cloud providers"}
      hint={
        group === "local"
          ? "programs without a tile of their own"
          : `${rows.length} of ${all.length} shown - your own keys, kept on this PC`
      }
      bodyClassName="space-y-3"
    >
      {group === "cloud" ? (
        <CloudHead
          reading={state.bridge === "desktop" && registry.at === 0 && !registry.error}
          empty={on === 0}
        />
      ) : null}
      <div className="flex flex-wrap items-start gap-2" data-provider-toolbar="">
        <div className="relative min-w-[14rem] max-w-sm flex-1">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setLimit(PAGE);
            }}
            placeholder="Search providers..."
            aria-label={group === "local" ? "Search local providers" : "Search cloud providers"}
            className="h-8 pl-8 text-sm"
          />
        </div>
        <FilterTabs
          label="Which providers"
          value={shown}
          onChange={(key) => {
            setShown(key as Shown);
            setLimit(PAGE);
          }}
          tabs={[
            { key: "all", label: `All (${all.length})` },
            { key: "connected", label: `${onWord} (${on})` },
            { key: "rest", label: `Not ${onWord.toLowerCase()} (${all.length - on})` },
          ]}
        />
        {toolbar}
      </div>
      {rows.length === 0 ? (
        <EmptyState
          title={
            word
              ? "No provider matches."
              : shown === "connected"
                ? `Nothing is ${onWord.toLowerCase()} yet.`
                : "Every provider is connected."
          }
          action={
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setQuery("");
                setShown("all");
              }}
            >
              Show all providers
            </Button>
          }
        />
      ) : null}
      <ul className="grid gap-2.5 lg:grid-cols-2">
        {rows.slice(0, limit).map((p) => {
          const ps = state.providerState[p.id]!;
          const use = (
            <ProviderUse
              providerId={p.id}
              name={p.name}
              checking={Boolean(ps.checking)}
              connected={connected(p.id)}
              found={ps.models}
              models={registry.models}
              cloud={group === "cloud"}
            />
          );
          if (group === "cloud" && ps.apiKey) {
            return (
              <KeyCard
                key={p.id}
                card={buildProviderCard(p, ps, registry.models)}
                onTest={() => engine.testProvider(p.id)}
                onDisconnect={() => {
                  engine.disconnectProvider(p.id);
                  void modelRegistry.refresh(true);
                }}
                onReplace={() => connect(p.id)}
              >
                <p className="truncate text-note-sm text-muted-foreground">
                  {providerKnowledgeLine(PROVIDER_KNOWLEDGE_VIEW[p.id], modelsPageClock)}
                </p>
                <p className="text-note text-muted-foreground">{p.notes}</p>
                {use}
              </KeyCard>
            );
          }
          return (
            <li key={p.id} className="hud-tile min-w-0 rounded-surface px-3 py-2.5">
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
              {group === "cloud" ? (
                <Button
                  size="sm"
                  variant="outline"
                  className="mt-1.5"
                  aria-label={`Connect ${p.name}`}
                  onClick={() => connect(p.id)}
                >
                  <Link2 className="size-3.5" aria-hidden="true" />
                  Connect
                </Button>
              ) : null}
              {use}
            </li>
          );
        })}
      </ul>
      {rows.length > limit ? (
        <Button size="sm" variant="ghost" onClick={() => setLimit((count) => count + PAGE)}>
          Show {Math.min(PAGE, rows.length - limit)} more ({rows.length - limit} left)
        </Button>
      ) : null}
      {unsupported.length ? (
        <div className="space-y-2" data-no-connector="">
          <Button
            size="sm"
            variant="ghost"
            aria-expanded={noConnector}
            onClick={() => setNoConnector((shownNow) => !shownNow)}
          >
            {noConnector ? "Hide" : "Show"} no connector yet ({unsupported.length})
          </Button>
          {noConnector ? (
            <ul className="grid gap-2.5 lg:grid-cols-2">
              {unsupported.map((p) => (
                <NoConnector key={p.id} provider={p} />
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </HudPanel>
  );
}

/** A provider FRIDAY cannot be connected to yet: what it is and its official page, and no button that would fail. */
function NoConnector({ provider }: { provider: Provider }) {
  return (
    <li className="hud-tile min-w-0 space-y-1 rounded-surface px-3 py-2.5">
      <div className="flex items-center gap-1.5">
        <span className="truncate text-sm font-medium">{provider.name}</span>
        <StatusPill label="Not wired yet" tone="muted" />
      </div>
      <p className="text-note text-muted-foreground">{provider.notes}</p>
      {provider.docs ? (
        <a
          href={provider.docs}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 text-meta text-primary hover:underline"
        >
          Documentation
          <ExternalLink className="size-3.5" aria-hidden="true" />
        </a>
      ) : null}
    </li>
  );
}
