import { useState, type ReactNode } from "react";
import { ExternalLink, RadioTower, Search } from "lucide-react";
import { EmptyState, FilterTabs, HudPanel, StatusPill } from "@/components/friday/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PROVIDER_KNOWLEDGE_VIEW, providerKnowledgeLine } from "@/lib/friday/knowledge-age";
import { providers } from "@/lib/friday/model-catalog";
import { models as engine } from "@/lib/friday/models-engine";
import { ProviderUse } from "../ProviderUse";
import { modelsPageClock, useModelsPage } from "../use-models-page";

/** Providers drawn before "Show more"; each press adds the same number again. */
const PAGE = 8;

type Shown = "all" | "connected" | "rest";

/** One provider list (local engines or cloud providers): found by name or by state, with health checks and actions. */
export function ProviderGroup({
  group,
  toolbar,
}: {
  group: "local" | "cloud";
  /** What works on the whole list (Sync now, Heal). */
  toolbar?: ReactNode;
}) {
  const { state, registry } = useModelsPage();
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState<Shown>("all");
  const [limit, setLimit] = useState(PAGE);
  const all = providers.filter((p) => p.kind === group);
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
      hint={`${rows.length} of ${all.length} shown`}
      bodyClassName="space-y-3"
    >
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
              <ProviderUse
                providerId={p.id}
                name={p.name}
                checking={Boolean(ps.checking)}
                connected={connected(p.id)}
                found={ps.models}
                models={registry.models}
                cloud={group === "cloud"}
              />
            </li>
          );
        })}
      </ul>
      {rows.length > limit ? (
        <Button size="sm" variant="ghost" onClick={() => setLimit((count) => count + PAGE)}>
          Show {Math.min(PAGE, rows.length - limit)} more ({rows.length - limit} left)
        </Button>
      ) : null}
    </HudPanel>
  );
}
