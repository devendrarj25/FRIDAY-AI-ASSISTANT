import { useState } from "react";
import { KeyRound, ShieldAlert, X } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { HudPanel, StatusPill } from "@/components/friday/ui";
import { billing } from "@/lib/friday/billing";
import { budgetView, paidView, policyLabel, voicePaidView } from "@/lib/friday/models-limits";
import { useBilling } from "@/lib/friday/use-billing";
import { usePreferences } from "@/lib/friday/use-preferences";
import { sanitizeCloudPrefs } from "@/lib/friday/voice-engine/voice-cloud-settings";
import { SpendingCap } from "./limits/SpendingCap";
import { useBudget } from "./limits/use-budget";
import { useClock } from "./limits/use-clock";
import { useOpenVoiceSettings } from "./voice/use-open-voice-settings";

type Ask = "paid-access" | "grant" | null;
type Note = { tone: "ok" | "error"; text: string };

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Limits > Billing safety. FRIDAY must never spend money on her own: paid inference is locked here and in the
 * main process, and a stored API key does not unlock it. Turning paid access on (or granting an hour of it) asks first;
 * every change is read back from the main process, and a change that did not stick says so in a sentence under the
 * controls. The page writes only through the billing handlers and never sets a paid flag of its own.
 */
export function BillingPanel() {
  const state = useBilling();
  const { budget, phase, error: budgetError, reload } = useBudget();
  const prefs = usePreferences();
  const openVoice = useOpenVoiceSettings("cloud");
  const [ask, setAsk] = useState<Ask>(null);
  const [note, setNote] = useState<Note | null>(null);
  const desktop = state.bridge === "desktop";
  const now = useClock(state.billing.grantUntil);
  const view = paidView(state.billing, now);
  const budgetText = budgetView(phase === "ready" ? budget : null, desktop);
  const voice = voicePaidView(sanitizeCloudPrefs(prefs.voice.cloudVoice));

  /** Run one write, then read the record back: a write the main process did not keep is reported, never hidden. */
  const apply = async (
    write: () => Promise<void>,
    check: () => boolean,
    ok: string,
    failed: string,
  ) => {
    try {
      await write();
      if (check()) setNote({ tone: "ok", text: ok });
      else setNote({ tone: "error", text: failed });
    } catch (error) {
      setNote({ tone: "error", text: `${failed} ${messageOf(error)}` });
    }
  };
  const current = () => billing.getSnapshot().billing;

  const setPaid = (on: boolean) =>
    apply(
      () => billing.setPaidAccess(on),
      () => current().paidAccess === on,
      on
        ? "Paid AI access is on. Models may now bill."
        : "Paid AI access is off. Only free and local models answer.",
      "Paid AI access did not change.",
    );

  return (
    <HudPanel title="Billing safety" hint={state.summary}>
      <div className="space-y-3" data-billing-panel="">
        {view.open ? (
          <div
            data-paid-warning=""
            className="flex flex-wrap items-center gap-2 rounded-surface border border-warning/40 bg-warning/10 px-3 py-2 text-meta"
          >
            <ShieldAlert className="size-4 shrink-0 text-warning" aria-hidden="true" />
            <span className="min-w-0 flex-1">
              Paid models can answer now and can bill your account. The emergency kill switch still
              applies{budget?.configured ? ", and so does your spending cap" : ""}.
            </span>
          </div>
        ) : null}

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
                setNote(null);
                if (on) setAsk("paid-access");
                else void setPaid(false);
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
              onCheckedChange={(on) => {
                setNote(null);
                void apply(
                  () => billing.setAutoPaidUsage(on),
                  () => current().autoPaidUsage === on,
                  on
                    ? "Auto mode may now pick a paid model."
                    : "Auto mode no longer picks paid models.",
                  "Automatic paid routing did not change.",
                );
              }}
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
                setNote(null);
                void apply(
                  () => billing.setKillSwitch(on),
                  () => current().killSwitch === on,
                  on ? "Kill switch engaged. Paid models are blocked." : "Kill switch released.",
                  "The kill switch did not change.",
                );
              }}
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
          <StatusPill
            label={`Effective policy: ${policyLabel(state.policy)}`}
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
              setNote(null);
              setAsk("grant");
            }}
          >
            <KeyRound className="size-4" />
            Allow paid for 1 hour
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={state.billing.grantScope === "off"}
            title={state.billing.grantScope === "off" ? "No paid grant is active" : undefined}
            onClick={() => {
              setNote(null);
              void apply(
                () => billing.grant("off"),
                () => current().grantScope === "off",
                "The grant is revoked.",
                "The grant is still active.",
              );
            }}
          >
            <X className="size-4" />
            Revoke grant
          </Button>
        </div>

        <SpendingCap budget={phase === "ready" ? budget : null} desktop={desktop} />

        <dl
          className="grid gap-x-4 gap-y-1.5 text-meta @2xl:grid-cols-[8rem_minmax(0,1fr)]"
          data-billing-facts=""
        >
          <dt className="label-xs text-primary/80">Grant</dt>
          <dd className="text-muted-foreground">{view.grantLine}</dd>
          <dt className="label-xs text-primary/80">Budget</dt>
          <dd
            className="flex flex-wrap items-center gap-2 text-muted-foreground"
            data-budget-line=""
          >
            <StatusPill label={budgetText.value} tone={budgetText.tone} />
            <span>
              {phase === "error" ? `The budget could not be read: ${budgetError}` : budgetText.line}
            </span>
            {phase === "error" ? (
              <Button size="sm" variant="link" className="h-auto p-0 text-meta" onClick={reload}>
                Retry
              </Button>
            ) : null}
          </dd>
          <dt className="label-xs text-primary/80">Voice paid use</dt>
          <dd
            className="flex flex-wrap items-center gap-2 text-muted-foreground"
            data-voice-paid=""
          >
            <StatusPill label={voice.value} tone={voice.on ? "warning" : "muted"} />
            <span>{voice.line}</span>
            <Button size="sm" variant="link" className="h-auto p-0 text-meta" onClick={openVoice}>
              Open Settings &gt; Voice
            </Button>
          </dd>
        </dl>

        <div aria-live="polite" className="min-h-4 text-meta" data-billing-status="">
          {note ? (
            <p
              role={note.tone === "error" ? "alert" : "status"}
              className={note.tone === "error" ? "text-destructive" : "text-muted-foreground"}
            >
              {note.text}
            </p>
          ) : null}
        </div>

        <p className="text-note text-muted-foreground">
          A stored key is not permission to spend.
          {!desktop ? " Preview mode: paid access can only be changed in the desktop app." : ""}
          {state.billing.killSwitch ? " The kill switch is on, so paid access stays locked." : ""}
          {state.error ? ` The billing record could not be read: ${state.error}` : ""}
        </p>
      </div>

      <AlertDialog open={ask !== null} onOpenChange={(open) => (open ? undefined : setAsk(null))}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {ask === "grant" ? "Allow paid models for 1 hour?" : "Turn paid AI access on?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              Paid models can answer and can bill your account. The emergency kill switch still
              applies, and you can turn this off at any time.{" "}
              {budget?.configured
                ? "Your spending cap still applies."
                : "No spending cap is set; you can set one on this page."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it off</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (ask === "grant") {
                  void apply(
                    () => billing.grant("session"),
                    () => current().grantScope === "session",
                    "Paid models are unlocked for 1 hour.",
                    "The grant was not created.",
                  );
                } else {
                  void setPaid(true);
                }
              }}
            >
              {ask === "grant" ? "Allow for 1 hour" : "Turn paid access on"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </HudPanel>
  );
}
