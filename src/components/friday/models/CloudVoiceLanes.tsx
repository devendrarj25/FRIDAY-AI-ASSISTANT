import { Button } from "@/components/ui/button";
import { DataTable, LoadingState, StatusPill } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { GATE_LABELS, gateSummary, laneRows, type GateState } from "@/lib/friday/models-voice";
import { ModelChipPill } from "./ModelChipPill";
import { ModelPanel } from "./ModelPanel";
import { useOpenVoiceSettings } from "./voice/use-open-voice-settings";
import { useVoiceFacts } from "./voice/use-voice-facts";

const GATE_PILL: Record<
  GateState,
  { label: string; tone: "accent" | "destructive" | "primary" | "warning" | "muted" }
> = {
  pass: { label: "Pass", tone: "accent" },
  blocked: { label: "Blocked", tone: "destructive" },
  "per-turn": { label: "Per turn", tone: "primary" },
  "not-proven": { label: "Not proven", tone: "warning" },
  "not-needed": { label: "Not needed", tone: "muted" },
  unknown: { label: "Not read yet", tone: "muted" },
};

/**
 * Voice > Manage > Cloud voice lanes: the seven checks every online ear or voice must pass, in the order the router asks
 * them, and what each hosted lane would answer today. Read-only: the switches, allowlist, keys and quotas are set in
 * Settings > Voice, and a key alone never enables a paid lane. The lanes come from the voice registry, so a lane added
 * there is a row here.
 */
export function CloudVoiceLanes() {
  const { lane, phase, error, refresh, reading } = useVoiceFacts();
  const openSettings = useOpenVoiceSettings();
  const rows = laneRows(lane);

  return (
    <ModelPanel
      title="Cloud voice lanes"
      hint="The seven checks, in order. Nothing leaves this PC unless every one passes"
    >
      <div className="space-y-3" data-voice-lanes="" data-voice-phase={phase}>
        {phase === "error" ? (
          <ErrorState
            title="The live lane state could not be read"
            error={error}
            onRetry={refresh}
          />
        ) : null}
        {phase === "offline" ? (
          <p role="status" className="text-meta-sm text-muted-foreground">
            Saved keys and live lane health are read by the FRIDAY desktop app. The checks below
            show the rules.
          </p>
        ) : null}
        {reading ? <LoadingState label="Reading the saved keys..." rows={1} /> : null}

        <ol aria-label="The seven checks" className="space-y-1" data-voice-gates="">
          {GATE_LABELS.map((gate, index) => {
            const sum = gateSummary(index, rows);
            const pill = GATE_PILL[sum.state];
            return (
              <li
                key={gate.id}
                data-voice-gate={gate.id}
                className="flex flex-wrap items-start justify-between gap-2 rounded-ctl border border-border bg-surface px-2.5 py-1.5"
              >
                <span className="min-w-0">
                  <span className="text-sm text-foreground">
                    {index + 1}. {gate.label}
                  </span>
                  <span className="block text-meta-sm text-muted-foreground">
                    {sum.note} Set in: {gate.where}.
                  </span>
                </span>
                <StatusPill label={pill.label} tone={pill.tone} />
              </li>
            );
          })}
        </ol>

        <DataTable
          columns={["Lane", "Place", "Cost", "Notes", "State"]}
          rowKey={(i) => rows[i]?.id ?? i}
          rows={rows.map((row) => [
            <span key="n" className="font-medium">
              {row.label}
              <span className="ml-1 text-meta-sm text-muted-foreground">
                ({row.stage === "ear" ? "ear" : "voice"})
              </span>
            </span>,
            <ModelChipPill key="p" chip={row.place} />,
            row.cost ? <ModelChipPill key="c" chip={row.cost} /> : <span key="c">-</span>,
            <span key="t" className="text-meta-sm text-muted-foreground">
              {row.notes.join(" ")}
              {row.firstFailing
                ? ` Stops at check ${row.firstFailing.n}: ${row.firstFailing.note}.`
                : ""}
            </span>,
            <ModelChipPill key="s" chip={row.state} />,
          ])}
        />
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-meta-sm text-muted-foreground">
            Keys are never shown here. A key alone does not enable a paid lane.
          </p>
          <Button size="sm" variant="ghost" onClick={openSettings}>
            Open Settings &gt; Voice
          </Button>
        </div>
      </div>
    </ModelPanel>
  );
}
