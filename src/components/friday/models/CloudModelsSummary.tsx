import { useMemo } from "react";
import { Lock, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, LoadingState, MetricBar, StatusPill } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { allowSummary } from "@/lib/friday/models-cloud";
import { allowlistStore, useAllowlist } from "./cloud/allowlist-store";
import { ModelPanel } from "./ModelPanel";
import { useModelsJump } from "./use-models-jump";
import { useModelsPage } from "./use-models-page";

/**
 * Cloud > Daily > Cloud models you allow: a read-only summary of the saved allowlist (how many are allowed, how many
 * can answer now, how many wait for paid access). The list itself is edited in Manage > Cloud models allowlist; this
 * block only counts and links there. Counts come from the saved list and the router's own rows, never a guess.
 */
export function CloudModelsSummary() {
  const { registry } = useModelsPage();
  const jump = useModelsJump();
  const allow = useAllowlist();
  const summary = useMemo(
    () => allowSummary(registry.models, allow.saved),
    [registry.models, allow.saved],
  );
  const percent = summary.allowed > 0 ? Math.round((summary.usable / summary.allowed) * 100) : 0;

  return (
    <ModelPanel
      title="Cloud models you allow"
      hint="the models the router may use"
      actions={
        <Button
          size="sm"
          variant="outline"
          onClick={() => jump({ section: "cloud", open: "allowlist" })}
        >
          <Pencil className="size-4" />
          Edit allowlist
        </Button>
      }
    >
      <div className="space-y-3" data-cloud-allowed="">
        {allow.phase === "loading" ? (
          <LoadingState label="Reading your allowlist..." rows={1} />
        ) : null}
        {allow.phase === "error" ? (
          <ErrorState
            title="The allowlist could not be read"
            error={allow.error ?? "Unknown error"}
            onRetry={() => void allowlistStore.load()}
          />
        ) : null}
        {allow.phase === "offline" ? (
          <p role="status" className="text-meta text-muted-foreground">
            Preview mode: the FRIDAY desktop app stores the allowlist and reports which cloud models
            the router can see.
          </p>
        ) : null}

        {allow.phase === "loading" || allow.phase === "error" ? null : summary.total === 0 ? (
          <EmptyState
            title={
              allow.phase === "offline"
                ? "The desktop app has not reported any cloud models."
                : "No cloud models are known yet."
            }
            hint={
              allow.phase === "offline"
                ? "Every hosted model FRIDAY knows is listed in Browse cloud catalogue."
                : "Connect a provider, then its models appear here and in the allowlist."
            }
          />
        ) : (
          <>
            <p className="text-sm font-medium" data-allow-line="">
              {summary.line}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <StatusPill label={`${summary.usable} usable now`} tone="accent" />
              {summary.waiting > 0 ? (
                <StatusPill
                  label={`${summary.waiting} wait for paid access`}
                  tone="warning"
                  icon={Lock}
                />
              ) : null}
              <StatusPill
                label={summary.restricted ? "A list is saved" : "No list saved"}
                tone="muted"
              />
            </div>
            <MetricBar
              label="Allowed models that can answer now"
              value={percent}
              detail={`${summary.usable} of ${summary.allowed}`}
              tone="primary"
            />
            <p className="text-meta text-muted-foreground">
              {summary.restricted
                ? "Only the models in the list are ever used. A paid model in the list still waits for paid access."
                : "No list is saved, so every connected model your cost policy allows can be used."}
            </p>
          </>
        )}

        <p className="flex flex-wrap items-center gap-x-1.5 text-meta text-muted-foreground">
          <Lock className="size-3.5 shrink-0" aria-hidden="true" />
          <span>SENSITIVE content never goes to a cloud model, whatever is allowed here.</span>
          <Button
            size="sm"
            variant="link"
            className="h-auto p-0 text-meta"
            onClick={() => jump({ section: "limits", open: "privacy" })}
          >
            See the Privacy firewall.
          </Button>
        </p>
      </div>
    </ModelPanel>
  );
}
