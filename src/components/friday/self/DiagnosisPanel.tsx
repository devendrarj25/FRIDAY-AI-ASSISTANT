/** What the last look at herself found, in her own words. */
import { HudPanel } from "@/components/friday/ui";
import { relativeTime } from "@/components/friday/tools/tool-model";
import { currentDiagnosis } from "@/lib/friday/self/self-section";

export function DiagnosisPanel({ at, now }: { at: number; now: number }) {
  return (
    <HudPanel
      title="Last diagnosis"
      hint={at ? `folded ${relativeTime(at, now)}` : "run Diagnose now"}
    >
      <p className="max-h-[50vh] overflow-y-auto whitespace-pre-wrap break-words text-sm text-muted-foreground">
        {currentDiagnosis()}
      </p>
    </HudPanel>
  );
}
