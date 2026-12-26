/** What FRIDAY may do with n8n. Every switch here is stored and read where it counts. */
import { useSyncExternalStore } from "react";
import { Settings2, ShieldCheck } from "lucide-react";
import { AutonomyDial } from "@/components/friday/AutonomyDial";
import { HudPanel, ToggleRow } from "@/components/friday/ui";
import { N8N_SETTINGS } from "@/lib/friday/n8n-settings";
import { autonomy } from "@/lib/friday/self/autonomy";
import type { N8nState } from "./use-n8n";

export function SettingsPanel({ n8n }: { n8n: N8nState }) {
  const { approvalLevel } = useSyncExternalStore(
    autonomy.subscribe,
    autonomy.getSnapshot,
    autonomy.getSnapshot,
  );
  const free = approvalLevel === "full";
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <HudPanel title="Settings" icon={Settings2}>
        {N8N_SETTINGS.map(({ key, label, help }) => (
          <ToggleRow
            key={key}
            label={label}
            hint={help}
            on={n8n.settings[key]}
            onToggle={() => n8n.set(key, !n8n.settings[key])}
          />
        ))}
      </HudPanel>
      <HudPanel title="Does a run ask me first?" icon={ShieldCheck}>
        <div className="space-y-3">
          <p className="text-meta text-foreground">
            {free
              ? "No. FRIDAY is on full autonomy, so she may run, switch and add workflows in n8n by herself."
              : "Yes. Running, switching or adding a workflow in n8n waits for your yes. Reading does not."}
          </p>
          <p className="text-note text-muted-foreground">
            This is the one dial for everything FRIDAY does, not a setting of n8n alone.
          </p>
          <AutonomyDial />
        </div>
      </HudPanel>
    </div>
  );
}
