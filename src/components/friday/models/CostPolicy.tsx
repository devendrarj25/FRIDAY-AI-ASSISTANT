import { useState } from "react";
import { FilterTabs } from "@/components/friday/ui";
import { modelRegistry, type UsagePolicy } from "@/lib/friday/model-registry";
import {
  COST_POLICY_CHOICES,
  POLICY_ALIAS_NOTE,
  policyEffectNote,
} from "@/lib/friday/models-limits";
import { useBilling } from "@/lib/friday/use-billing";
import { useModelRegistry } from "@/lib/friday/use-model-registry";
import { SameSetting } from "./chat/chat-bits";
import { ModelPanel } from "./ModelPanel";

/**
 * Limits > Manage > Cost policy: how the router weighs free against paid. It is the same stored setting as Settings > AI
 * (one value, two doors), and the router still applies the privacy and billing rules first: a paid policy does nothing
 * while Paid AI access is off. A write that fails is reported under the tabs and the stored value is read back.
 */
export function CostPolicy() {
  const registry = useModelRegistry();
  const { policy: effective, bridge } = useBilling();
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const active =
    COST_POLICY_CHOICES.find((choice) => choice.key === registry.policy) ?? COST_POLICY_CHOICES[1]!;
  const effect = policyEffectNote(registry.policy, effective);

  const choose = (key: string) => {
    if (key === registry.policy || saving) return;
    setError(null);
    setSaving(true);
    modelRegistry
      .setPolicy(key as UsagePolicy)
      .catch((cause: unknown) => {
        setError(
          `The cost policy was not saved: ${cause instanceof Error ? cause.message : String(cause)}`,
        );
        void modelRegistry.refresh(true);
      })
      .finally(() => setSaving(false));
  };

  return (
    <ModelPanel title="Cost policy" hint="how free and paid models are weighed">
      <div className="space-y-3" data-cost-policy="">
        <div aria-label="Cost policy">
          <FilterTabs
            tabs={COST_POLICY_CHOICES.map((choice) => ({ key: choice.key, label: choice.label }))}
            value={active.key}
            onChange={choose}
          />
        </div>
        <p className="text-meta text-muted-foreground" data-policy-hint="">
          {active.hint}
        </p>
        {effect ? (
          <p role="status" className="text-meta text-warning" data-policy-effect="">
            {effect}
          </p>
        ) : null}
        {bridge === "preview" ? (
          <p role="status" className="text-meta-sm text-muted-foreground">
            Preview mode: the FRIDAY desktop app stores this setting.
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="text-meta text-destructive">
            {error}
          </p>
        ) : null}
        <p className="text-meta-sm text-muted-foreground">{POLICY_ALIAS_NOTE}</p>
        <SameSetting where="Settings > AI" />
      </div>
    </ModelPanel>
  );
}
