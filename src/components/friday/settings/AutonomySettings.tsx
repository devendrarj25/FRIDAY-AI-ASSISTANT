import { askConfirm } from "@/lib/friday/ask-owner";
import { APPROVAL_WORDS } from "@/components/friday/settings/approval-words";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { Bot, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Slider } from "@/components/ui/slider";
import { HudPanel, SegmentedControl, StatusPill, ToggleRow } from "@/components/friday/ui";
import {
  AUTONOMY_RANGES,
  autonomy,
  type ApprovalLevel,
  type UpdatePolicy,
} from "@/lib/friday/self/autonomy";
import { backgroundTasks } from "@/lib/friday/self/background-tasks";
import { doctor } from "@/lib/friday/doctor-engine";
import { useAutonomy, useGovernance } from "@/lib/friday/self/use-self";

/**
 * Real autonomy controls. Every switch here writes straight into the autonomy
 * store the background worker, governance gate and model router read on every
 * cycle — there is no display-only value on this panel.
 */
export function AutonomySettings() {
  const settings = useAutonomy();
  const gov = useGovernance();
  const navigate = useNavigate();
  const [source, setSource] = useState("");

  const patch = (next: Parameters<typeof autonomy.update>[0]) => autonomy.update(next);

  const removeSource = (host: string) =>
    patch({ researchSources: settings.researchSources.filter((s) => s !== host) });

  const addSource = () => {
    const host = source
      .trim()
      .replace(/^https?:\/\//, "")
      .replace(/\/.*$/, "");
    if (!host) return;
    if (settings.researchSources.includes(host)) {
      toast.info(`${host} is already allowed`);
      setSource("");
      return;
    }
    patch({ researchSources: [...settings.researchSources, host] });
    setSource("");
    toast.success(`${host} added to allowed research sources`);
  };

  return (
    <div className="space-y-4">
      <HudPanel
        title="Autonomy"
        icon={Bot}
        hint={`${gov.items.filter((item) => item.stage === "waiting-approval").length} action(s) waiting for approval`}
        actions={
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                void Promise.all([backgroundTasks.runNow("health"), doctor.scan()])
                  .then(([run]) => toast.success(run?.note ?? "Health scan finished"))
                  .catch((error: unknown) =>
                    toast.error(
                      `The health scan did not finish: ${String((error as Error)?.message ?? error)}`,
                    ),
                  );
              }}
            >
              Run health now
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                navigate({
                  to: "/self-management",
                  search: { section: "autonomy", part: "approvals" } as never,
                })
              }
            >
              Approvals →
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={async () => {
                const yes = await askConfirm({
                  title: "Reset the autonomy settings?",
                  lines: ["Approval, research, learning and safety go back to what FRIDAY ships."],
                  confirmLabel: "Reset",
                  destructive: true,
                });
                if (!yes) return;
                autonomy.reset({ keepStop: true });
                toast.success("Autonomy settings restored to defaults");
              }}
            >
              <RotateCcw className="size-4" /> Reset
            </Button>
          </div>
        }
      >
        <ToggleRow
          label="Background self-improvement worker"
          on={settings.autonomyEnabled}
          onToggle={() => patch({ autonomyEnabled: !settings.autonomyEnabled })}
        />
        <Choice
          label="Approval level"
          value={settings.approvalLevel}
          options={(["strict", "balanced", "trusted", "full"] as const).map(
            (level): [ApprovalLevel, string] => [level, APPROVAL_WORDS[level]],
          )}
          onPick={(approvalLevel) => patch({ approvalLevel })}
          note="The same dial as in Auto mode and Flow Studio. Strict asks for everything. Balanced auto-runs safe, reversible actions. Trusted also auto-runs reviewed ones; risky actions always ask. Full autonomy runs without asking; Stop everything still halts her."
        />
        <NumberRow
          label="Max concurrent tasks"
          value={settings.maxConcurrentTasks}
          {...AUTONOMY_RANGES.maxConcurrentTasks}
          onChange={(maxConcurrentTasks) => patch({ maxConcurrentTasks })}
        />
        <NumberRow
          label="Idle cycle"
          value={settings.idleCycleMinutes}
          {...AUTONOMY_RANGES.idleCycleMinutes}
          step={5}
          suffix=" min"
          onChange={(idleCycleMinutes) => patch({ idleCycleMinutes })}
        />
      </HudPanel>

      <HudPanel title="Research">
        <ToggleRow
          label="Allow FRIDAY to research online while idle"
          on={settings.researchEnabled}
          onToggle={() => patch({ researchEnabled: !settings.researchEnabled })}
        />
        <NumberRow
          label="Research depth per cycle"
          value={settings.researchDepth}
          {...AUTONOMY_RANGES.researchDepth}
          onChange={(researchDepth) => patch({ researchDepth })}
        />
        <p className="label-xs mt-4 text-muted-foreground">Allowed sources</p>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {settings.researchSources.length ? (
            settings.researchSources.map((host) => (
              <button
                key={host}
                type="button"
                onClick={() => removeSource(host)}
                title="Remove"
                className="rounded-ctl border border-primary/25 bg-primary/10 px-2 py-0.5 text-meta text-primary hover:border-destructive/60 hover:text-destructive"
              >
                {host} ×
              </button>
            ))
          ) : (
            <span className="text-note text-muted-foreground">
              no restriction — every host is allowed
            </span>
          )}
        </div>
        <div className="mt-3 flex gap-2">
          <Input
            value={source}
            aria-label="Allowed source to add"
            placeholder="add host, e.g. arxiv.org"
            onChange={(e) => setSource(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") addSource();
            }}
            className="h-8 border-primary/25 bg-surface font-mono text-xs"
          />
          <Button
            size="sm"
            variant="outline"
            disabled={!source.trim()}
            title={!source.trim() ? "Type a site or source first" : undefined}
            onClick={addSource}
          >
            Add
          </Button>
        </div>
      </HudPanel>

      <HudPanel title="Models & Learning">
        <Choice
          label="Model preference"
          value={settings.modelPreference}
          options={[
            ["local-first", "Local first"],
            ["balanced", "Balanced"],
            ["cloud-first", "Cloud first"],
          ]}
          onPick={(modelPreference) => patch({ modelPreference })}
        />
        <ToggleRow
          label="Run parallel specialist models and reconcile"
          on={settings.parallelSpecialists}
          onToggle={() => patch({ parallelSpecialists: !settings.parallelSpecialists })}
        />
        <NumberRow
          label="Max parallel models"
          value={settings.maxParallelModels}
          {...AUTONOMY_RANGES.maxParallelModels}
          onChange={(maxParallelModels) => patch({ maxParallelModels })}
        />
        <ToggleRow
          label="Learn from finished work"
          on={settings.learningEnabled}
          onToggle={() => patch({ learningEnabled: !settings.learningEnabled })}
        />
        <ToggleRow
          label="Promote only verified outcomes to long-term knowledge"
          on={settings.learnVerifiedOnly}
          onToggle={() => patch({ learnVerifiedOnly: !settings.learnVerifiedOnly })}
        />
        <NumberRow
          label="Memory retention"
          value={settings.memoryRetentionDays}
          {...AUTONOMY_RANGES.memoryRetentionDays}
          step={1}
          suffix=" days"
          onChange={(memoryRetentionDays) => patch({ memoryRetentionDays })}
        />
        <NumberRow
          label="Memory recall budget"
          value={settings.memoryRecallTokens}
          min={256}
          max={8192}
          step={256}
          suffix=" tokens"
          onChange={(memoryRecallTokens) => patch({ memoryRecallTokens })}
        />
      </HudPanel>

      <HudPanel title="Execution Safety & Updates">
        <ToggleRow
          label="Require the sandbox for generated code"
          on={settings.sandboxRequired}
          onToggle={() => patch({ sandboxRequired: !settings.sandboxRequired })}
        />
        <ToggleRow
          label="Limit security work to local / owned targets"
          on={settings.securityScopeLocalOnly}
          onToggle={() => patch({ securityScopeLocalOnly: !settings.securityScopeLocalOnly })}
        />
        <Choice
          label="Update policy"
          value={settings.updatePolicy}
          options={
            [
              ["manual", "Manual"],
              ["stage", "Stage & ask"],
              ["auto-safe", "Auto (safe only)"],
            ] as [UpdatePolicy, string][]
          }
          onPick={(updatePolicy) => patch({ updatePolicy })}
        />
        <ToggleRow
          label="Back up before applying an update"
          on={settings.backupsEnabled}
          onToggle={() => patch({ backupsEnabled: !settings.backupsEnabled })}
        />
        <ToggleRow
          label="Roll back automatically when verification fails"
          on={settings.autoRollback}
          onToggle={() => patch({ autoRollback: !settings.autoRollback })}
        />
        <div className="mt-4 flex items-center gap-2">
          <Bot className="size-4 text-primary" />
          <StatusPill
            label={settings.autonomyEnabled ? "autonomy active" : "autonomy paused"}
            tone={settings.autonomyEnabled ? "accent" : "warning"}
          />
          <span className="text-meta text-muted-foreground">
            {gov.items.length} governed item(s) tracked
          </span>
        </div>
      </HudPanel>
    </div>
  );
}

function Choice<T extends string>({
  label,
  value,
  options,
  onPick,
  note,
}: {
  label: string;
  value: T;
  options: [T, string][];
  onPick: (value: T) => void;
  note?: string;
}) {
  return (
    <div className="mt-4">
      <p className="label-xs text-muted-foreground">{label}</p>
      <SegmentedControl
        label={label}
        value={value}
        options={options.map(([id, text]) => ({ id, label: text }))}
        onChange={onPick}
        className="friday-seg-wrap mt-2 w-fit max-w-full flex-wrap"
      />
      {note ? <p className="mt-2 text-note text-muted-foreground">{note}</p> : null}
    </div>
  );
}

function NumberRow({
  label,
  value,
  min,
  max,
  step = 1,
  suffix = "",
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  suffix?: string;
  onChange: (value: number) => void;
}) {
  return (
    <div className="mt-4 space-y-1">
      <div className="flex items-center justify-between">
        <p className="label-xs text-muted-foreground">{label}</p>
        <span className="text-meta text-primary">
          {value}
          {suffix}
        </span>
      </div>
      <Slider
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={[value]}
        onValueChange={(next) => onChange(Number(next[0] ?? value))}
      />
    </div>
  );
}
