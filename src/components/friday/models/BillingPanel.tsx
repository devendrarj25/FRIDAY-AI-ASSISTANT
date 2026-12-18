import { toast } from "sonner";
import { KeyRound, X } from "lucide-react";
import { StatusPill } from "@/components/friday/ui";
import { ModelPanel } from "./ModelPanel";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { billing } from "@/lib/friday/billing";
import { useBilling } from "@/lib/friday/use-billing";

/**
 * Billing safety. FRIDAY must never spend money on her own: paid inference is
 * locked here, in the main process, and a stored API key does not unlock it.
 */
export function BillingPanel() {
  const state = useBilling();
  const desktop = state.bridge === "desktop";

  return (
    <ModelPanel title="Billing safety" hint={state.summary}>
      <div className="grid gap-3 md:grid-cols-3">
        <label className="hud-tile flex items-start justify-between gap-3 rounded-surface px-3 py-2.5">
          <span className="min-w-0">
            <span className="block text-sm font-medium">Paid AI access</span>
            <span className="block text-note text-muted-foreground">
              Off by default. While off, only free and local models can answer.
            </span>
          </span>
          <Switch
            checked={state.billing.paidAccess}
            disabled={!desktop || state.billing.killSwitch}
            onCheckedChange={(on) => {
              void billing.setPaidAccess(on);
              toast[on ? "warning" : "success"](
                on ? "Paid AI access enabled — models may now bill" : "Paid AI access disabled",
              );
            }}
          />
        </label>

        <label className="hud-tile flex items-start justify-between gap-3 rounded-surface px-3 py-2.5">
          <span className="min-w-0">
            <span className="block text-sm font-medium">Automatic paid routing</span>
            <span className="block text-note text-muted-foreground">
              Let Auto mode pick a paid model. Off = only models you pick explicitly may bill.
            </span>
          </span>
          <Switch
            checked={state.billing.autoPaidUsage}
            disabled={!desktop || !state.billing.paidAccess || state.billing.killSwitch}
            onCheckedChange={(on) => void billing.setAutoPaidUsage(on)}
          />
        </label>

        <label className="hud-tile flex items-start justify-between gap-3 rounded-surface px-3 py-2.5">
          <span className="min-w-0">
            <span className="block text-sm font-medium">Emergency kill switch</span>
            <span className="block text-note text-muted-foreground">
              Blocks every paid model instantly, whatever else is set.
            </span>
          </span>
          <Switch
            checked={state.billing.killSwitch}
            disabled={!desktop}
            onCheckedChange={(on) => {
              void billing.setKillSwitch(on);
              toast[on ? "warning" : "success"](
                on ? "Kill switch engaged — paid models blocked" : "Kill switch released",
              );
            }}
          />
        </label>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border pt-3">
        <StatusPill
          label={`Effective policy: ${state.policy}`}
          tone={
            state.policy === "allow-paid" || state.policy === "paid-only" ? "magenta" : "accent"
          }
        />
        {state.billing.grantScope !== "off" ? (
          <StatusPill label={`Grant: ${state.billing.grantScope}`} tone="magenta" />
        ) : null}
        <Button
          size="sm"
          variant="outline"
          disabled={!desktop || state.billing.killSwitch}
          onClick={() => {
            void billing.grant("session");
            toast.warning("Paid models unlocked for this session (1 hour)");
          }}
        >
          <KeyRound className="size-4" />
          Allow paid for 1 hour
        </Button>
        {state.billing.grantScope !== "off" ? (
          <Button size="sm" variant="ghost" onClick={() => billing.grant("off")}>
            <X className="size-4" />
            Revoke grant
          </Button>
        ) : null}
        {!desktop ? (
          <span className="text-note text-muted-foreground">
            Preview mode — paid access can only be changed in the desktop app.
          </span>
        ) : null}
        {state.billing.killSwitch ? (
          <span className="text-note text-muted-foreground">
            Kill switch is on, so paid access stays locked.
          </span>
        ) : null}
      </div>
    </ModelPanel>
  );
}
