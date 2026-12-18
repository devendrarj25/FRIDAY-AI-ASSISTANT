import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { billing } from "@/lib/friday/billing";
import type { ProviderId } from "@/lib/friday/model-catalog";
import { modelRegistry } from "@/lib/friday/model-registry";
import { models as engine } from "@/lib/friday/models-engine";
import type { useModelRegistry } from "@/lib/friday/use-model-registry";

export function ProviderUse({
  providerId,
  name,
  connected,
  checking = false,
  found,
  models,
  cloud,
}: {
  providerId: string;
  name: string;
  connected: boolean;
  checking?: boolean;
  found: number;
  models: ReturnType<typeof useModelRegistry>["models"];
  cloud: boolean;
}) {
  const rows = models.filter((model) => model.providerId === providerId);
  const usable = rows.filter(
    (model) => model.visibility === "show" || (model.visibility == null && model.eligible),
  );
  const cooling = rows.filter((model) => model.visibility === "disabled");
  const hidden = rows.filter((model) => model.visibility === "hide");
  const reasons = new Map<string, number>();
  for (const row of [...hidden, ...cooling]) {
    const reason = row.disabledReason || row.reason || "hidden";
    reasons.set(reason, (reasons.get(reason) || 0) + 1);
  }
  const localWhy = !cloud && !connected ? "engine not running" : "";
  const reasonLine = [...reasons.entries()]
    .map(([reason, count]) => `${reason} ×${count}`)
    .join(", ");
  const pick = usable[0];
  return (
    <div className="mt-2 space-y-1.5">
      <p className="text-meta-sm text-muted-foreground">
        {checking ? "checking the connection…" : connected ? "connected" : "not connected"} ·{" "}
        {found} found · USABLE NOW {usable.length} · HIDDEN {hidden.length}
        {cooling.length ? ` · limited ${cooling.length}` : ""}
        {reasonLine ? ` · ${reasonLine}` : ""}
        {localWhy ? ` · ${localWhy}` : ""}
      </p>
      {providerId === "groq" ? (
        <p className="text-meta-sm text-muted-foreground">
          Groq publishes Developer prices, not a free-model list. If this account is on the Free
          plan (no payment method added), press Treat key as free tier: FRIDAY then uses every Groq
          model inside its free limits, and a model that hits a limit rests only for the wait Groq
          names before another one answers. Do not press it on a paid account.
        </p>
      ) : null}
      {cloud ? (
        <div className="flex flex-wrap gap-1">
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              void billing.setOwnerDeclaration(providerId, { ownerFreeTier: true }).then(() => {
                void modelRegistry.refresh(true);
                toast.success(`${name} — this key is treated as the free tier`);
              });
            }}
          >
            Treat key as free tier
          </Button>
          {rows.some((model) => model.reason === "pricing-stale") ? (
            <p className="text-meta-sm text-muted-foreground">pricing info is stale, refresh now</p>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            disabled={!(rows.find((model) => model.access !== "free") || pick)}
            onClick={() => {
              const target = rows.find((model) => model.access !== "free") || pick;
              if (!target) return;
              const modelId = target.id.includes(":")
                ? target.id.split(":").slice(1).join(":")
                : target.id;
              void billing.setOwnerDeclaration(providerId, { modelId, mark: "free" }).then(() => {
                void modelRegistry.refresh(true);
                toast.success(`${name} — ${modelId} is marked free for this account`);
              });
            }}
          >
            Mark this model free
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              void billing.setPaidAccess(true);
              toast.success("Paid access is on. Paid and cost-unknown models can appear.");
            }}
          >
            Allow paid
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!pick}
            onClick={() => {
              if (!pick) return;
              void modelRegistry.setRouteMode("manual").then(() => {
                modelRegistry.clearSelection();
                modelRegistry.toggle(pick.id);
                toast.success(`${pick.choiceLabel || pick.label} is the manual pick`);
              });
            }}
          >
            Pick model
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => engine.testProviderChat(providerId as ProviderId)}
          >
            Test chat
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              const selected = modelRegistry
                .selectedIds()
                .filter((id) => id.startsWith(`${providerId}:`));
              if (!selected.length) {
                toast("Select models in the allowlist, then test them.");
                return;
              }
              engine.testSelectedModels(selected);
            }}
          >
            Test selected models
          </Button>
        </div>
      ) : null}
    </div>
  );
}
