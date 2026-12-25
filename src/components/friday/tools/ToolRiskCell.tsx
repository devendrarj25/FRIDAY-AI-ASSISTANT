/** The Actions column of the Tools list: how many actions of each risk a toolkit has, and how many are on. */
import { StatusPill } from "@/components/friday/ui";
import { TIER_TONE, type ToolkitView } from "./tool-model";

export function ToolRiskCell({ tool: t }: { tool: ToolkitView }) {
  // An action whose kernel tier is still being read is counted apart, never as exec.
  const tiers = (["safe", "write", "exec"] as const).map(
    (tier) => [tier, t.actions.filter((a) => a.risk === tier && !a.tierPending).length] as const,
  );
  const reading = t.actions.some((a) => a.tierPending);
  const onCount = t.actions.filter((a) => a.enabled).length;
  return (
    <span className="flex max-w-[11rem] flex-wrap 2xl:max-w-[18rem] items-center gap-1">
      {tiers
        .filter(([, n]) => n > 0)
        .map(([tier, n]) => (
          <StatusPill key={tier} label={`${n} ${tier}`} tone={TIER_TONE[tier]} />
        ))}
      {reading ? (
        <span title="The kernel has not reported these tools' tiers yet; they count as exec until then">
          <StatusPill label="Reading kernel tiers…" tone="muted" />
        </span>
      ) : null}
      <span className="text-note text-muted-foreground">
        {onCount} of {t.actions.length} on
      </span>
    </span>
  );
}
