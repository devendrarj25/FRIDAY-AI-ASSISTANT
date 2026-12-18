import { useState } from "react";
import { toast } from "sonner";
import { Link2, RadioTower, Trash2 } from "lucide-react";
import { StatusPill } from "@/components/friday/ui";
import { ModelPanel } from "./ModelPanel";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { billing, type AccessTier } from "@/lib/friday/billing";
import {
  providerById,
  providers,
  UNSUPPORTED_CLOUD,
  type ProviderId,
} from "@/lib/friday/model-catalog";
import { models as engine } from "@/lib/friday/models-engine";
import { useBilling } from "@/lib/friday/use-billing";
import type { useModels } from "@/lib/friday/use-models";

export function ConnectPanel({ state }: { state: ReturnType<typeof useModels> }) {
  const cloud = providers.filter((p) => p.kind === "cloud");
  const [provider, setProvider] = useState<ProviderId>(cloud[0]!.id);
  const [key, setKey] = useState("");
  const [endpoint, setEndpoint] = useState("");

  const selected = providerById.get(provider)!;
  const ps = state.providerState[provider]!;
  const tier = useBilling().tiers[provider] || "auto";
  const unsupported = UNSUPPORTED_CLOUD.has(provider);

  return (
    <ModelPanel title="Connect a cloud provider" hint="your key, stored locally">
      <div className="space-y-3">
        <div>
          <p className="label-xs mb-1 text-muted-foreground">Provider</p>
          <select
            value={provider}
            onChange={(e) => {
              const id = e.target.value as ProviderId;
              setProvider(id);
              setEndpoint("");
              setKey("");
            }}
            className="h-9 w-full rounded-ctl border border-border bg-surface px-2 font-mono text-xs outline-none focus:border-primary/50"
          >
            {cloud.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
                {UNSUPPORTED_CLOUD.has(p.id) ? " (no connector yet)" : ""}
              </option>
            ))}
          </select>
        </div>
        <div>
          <p className="label-xs mb-1 text-muted-foreground">API base URL</p>
          <Input
            value={endpoint}
            onChange={(e) => setEndpoint(e.target.value)}
            placeholder={selected.endpoint}
            className="h-9 font-mono text-xs"
          />
        </div>
        <div>
          <p className="label-xs mb-1 text-muted-foreground">
            {selected.auth === "cloud-iam" ? "Access credentials" : "API key"}
          </p>
          <Input
            value={key}
            onChange={(e) => setKey(e.target.value)}
            type="password"
            placeholder="sk-…"
            className="h-9 font-mono text-xs"
          />
        </div>
        <div>
          <p className="label-xs mb-1 text-muted-foreground">Models to use from this provider</p>
          <select
            value={tier}
            onChange={(e) => {
              const next = e.target.value as AccessTier;
              void billing.setProviderTier(provider, next);
              toast.success(
                next === "free"
                  ? `${selected.name} — free models only`
                  : next === "paid"
                    ? `${selected.name} — paid models only (still needs paid access on)`
                    : `${selected.name} — automatic free/paid detection`,
              );
            }}
            className="h-9 w-full rounded-ctl border border-border bg-surface px-2 font-mono text-xs outline-none focus:border-primary/50"
          >
            <option value="auto">Auto — detect free and paid models</option>
            <option value="free">Free models only</option>
            <option value="paid">Paid models only</option>
          </select>
          <p className="mt-1 text-note text-muted-foreground">
            A stored key never authorises spending on its own — paid models stay blocked until paid
            AI access is turned on below.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            disabled={unsupported || ps.checking}
            title={unsupported ? `${selected.name} has no connector in FRIDAY yet` : undefined}
            onClick={() => {
              if (!key.trim()) {
                toast.error("Enter a key first");
                return;
              }
              const name = selected.name;
              setKey("");
              void engine.connectProvider(provider, key, endpoint).then((result) => {
                if (result.ok) toast.success(`${name} connected — ${result.models} model(s) ready`);
                else toast.error(`${name} did not connect`, { description: result.error ?? "" });
              });
            }}
          >
            <Link2 className="size-4" />
            {ps.checking ? "Checking…" : "Connect"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={unsupported}
            onClick={() => engine.testProvider(provider)}
          >
            <RadioTower className="size-4" />
            Test
          </Button>
          {ps.apiKey ? (
            <Button size="sm" variant="ghost" onClick={() => engine.disconnectProvider(provider)}>
              <Trash2 className="size-4 text-destructive" />
              Disconnect
            </Button>
          ) : null}
        </div>
        <p className="text-note text-muted-foreground">
          {selected.notes} Auth: {selected.auth}. Health check:{" "}
          <span className="font-mono">{selected.detect}</span>.
        </p>

        <div className="border-t border-border pt-3">
          <p className="label-xs mb-2 text-muted-foreground">Connected</p>
          <div className="flex flex-wrap gap-1.5">
            {cloud
              .filter((p) => state.providerState[p.id]?.apiKey)
              .map((p) => {
                const live = state.providerState[p.id]!;
                return (
                  <span
                    key={p.id}
                    title={
                      live.checking
                        ? "checking the key…"
                        : live.online
                          ? "key accepted"
                          : (live.error ?? "not accepted")
                    }
                  >
                    <StatusPill
                      label={
                        live.checking
                          ? `${p.name} · checking…`
                          : live.online
                            ? p.name
                            : `${p.name} · not accepted`
                      }
                      tone={live.checking ? "muted" : live.online ? "magenta" : "warning"}
                    />
                  </span>
                );
              })}
            {cloud.every((p) => !state.providerState[p.id]?.apiKey) ? (
              <span className="text-note text-muted-foreground">
                No cloud provider connected yet.
              </span>
            ) : null}
          </div>
        </div>
      </div>
    </ModelPanel>
  );
}
