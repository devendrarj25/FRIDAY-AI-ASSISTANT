/** How much FRIDAY may do on her own, in four groups. Every change is saved at once and a restart keeps it. */
import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { Cpu, GraduationCap, RotateCcw, ShieldCheck, SlidersHorizontal } from "lucide-react";
import { toast } from "sonner";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { HudPanel, StatusPill, ToggleRow } from "@/components/friday/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { askConfirm } from "@/lib/friday/ask-owner";
import { AUTONOMY_RANGES, autonomy, type AutonomySettings } from "@/lib/friday/self/autonomy";
import { useAutonomy } from "@/lib/friday/self/use-self";

const ROW =
  "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 border-b border-border/60 py-2 last:border-0";

function Words({ label, hint }: { label: string; hint: string }) {
  return (
    <div className="min-w-0">
      <p className="text-sm text-foreground">{label}</p>
      <p className="text-meta-sm text-muted-foreground">{hint}</p>
    </div>
  );
}

function Choice<T extends string>({
  label,
  hint,
  value,
  options,
  onChange,
}: {
  label: string;
  hint: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <div className={ROW}>
      <Words label={label} hint={hint} />
      <Select value={value} onValueChange={(next) => onChange(next as T)}>
        <SelectTrigger className="h-8 w-56 text-xs" aria-label={label}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value} className="text-xs">
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

/** The number is kept when the field is left or Enter is pressed: a half-typed "3" of "30" is not a value yet. */
function NumberField({
  label,
  hint,
  value,
  min,
  max,
  onChange,
}: {
  label: string;
  hint: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const keep = () => {
    if (draft === null) return;
    const next = draft.trim() === "" ? Number.NaN : Math.round(Number(draft));
    setDraft(null);
    if (!Number.isFinite(next)) return;
    const kept = Math.min(max, Math.max(min, next));
    if (kept !== next) toast.message(`${label}: ${min} to ${max}, so ${kept} was kept.`);
    if (kept !== value) onChange(kept);
  };
  return (
    <div className={ROW}>
      <Words label={label} hint={`${hint} ${min} to ${max}.`} />
      <Input
        type="number"
        className="h-8 w-24 text-xs"
        aria-label={label}
        value={draft ?? String(value)}
        min={min}
        max={max}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={keep}
        onKeyDown={(event) => {
          if (event.key === "Enter") keep();
        }}
      />
    </div>
  );
}

/** The switches of the policy, by their key in the store. */
const FLAGS = {
  autonomyEnabled: {
    label: "Autonomous work",
    hint: "Master switch for the idle improvement worker.",
  },
  sandboxRequired: {
    label: "Sandbox required",
    hint: "Every code change is dry-run in the sandbox first.",
  },
  backupsEnabled: {
    label: "Backups before changes",
    hint: "Write a restorable checkpoint before applying anything.",
  },
  autoRollback: {
    label: "Automatic rollback",
    hint: "Undo instantly when an apply or verification fails.",
  },
  securityScopeLocalOnly: {
    label: "Local-only security scope",
    hint: "Never probe anything beyond this PC and its own workspace.",
  },
  researchEnabled: {
    label: "Research",
    hint: "Read from the approved source list while improving herself.",
  },
  learningEnabled: {
    label: "Learning",
    hint: "Promote outcomes into long-term knowledge.",
  },
  learnVerifiedOnly: {
    label: "Verified learning only",
    hint: "Only remember outcomes that passed verification.",
  },
  parallelSpecialists: {
    label: "Parallel specialists",
    hint: "Let several models work on one turn when it helps.",
  },
} as const satisfies Partial<Record<keyof AutonomySettings, { label: string; hint: string }>>;

export function PolicyPanel() {
  const settings = useAutonomy();
  const patch = (next: Partial<AutonomySettings>) => void autonomy.update(next);
  const toggle = (key: keyof typeof FLAGS) => (
    <ToggleRow
      label={FLAGS[key].label}
      hint={FLAGS[key].hint}
      on={settings[key]}
      onToggle={() => patch({ [key]: !settings[key] })}
    />
  );
  const reset = async () => {
    const yes = await askConfirm({
      title: "Reset the policy to FRIDAY's defaults?",
      lines: ["Every choice on this tab goes back, also the approval level."],
      confirmLabel: "Reset",
      destructive: true,
    });
    if (!yes) return;
    autonomy.reset({ keepStop: true });
    toast.success("Autonomy policy reset to FRIDAY's defaults");
  };

  return (
    <div className="grid items-start gap-4 xl:grid-cols-2">
      <HudPanel
        title="Autonomy & policy"
        icon={SlidersHorizontal}
        hint="saved to disk, a restart keeps it"
        actions={
          <>
            <StatusPill
              label={settings.autonomyEnabled ? settings.approvalLevel : "paused"}
              tone={settings.autonomyEnabled ? "accent" : "muted"}
            />
            <Button size="sm" variant="ghost" onClick={() => reset()}>
              <RotateCcw className="size-3.5" /> Defaults
            </Button>
          </>
        }
      >
        {toggle("autonomyEnabled")}
        <Choice
          label="Approval level"
          hint="Strict asks for everything. Balanced runs safe work. Trusted also runs reviewed work. Full autonomy runs all of it."
          value={settings.approvalLevel}
          onChange={(approvalLevel) => patch({ approvalLevel })}
          options={[
            { value: "strict", label: "Strict — ask every time" },
            { value: "balanced", label: "Balanced — safe work runs" },
            { value: "trusted", label: "Trusted — safe + reviewed run" },
            { value: "full", label: "Full autonomy — never asks" },
          ]}
        />
        <Choice
          label="Update policy"
          hint="How new FRIDAY builds are handled once verified."
          value={settings.updatePolicy}
          onChange={(updatePolicy) => patch({ updatePolicy })}
          options={[
            { value: "manual", label: "Manual — never install on its own" },
            { value: "stage", label: "Stage — prepare, then ask" },
            { value: "auto-safe", label: "Auto-safe — install verified builds" },
          ]}
        />
        <NumberField
          label="Max concurrent tasks"
          hint="Autonomous work stops above this many running tasks."
          value={settings.maxConcurrentTasks}
          {...AUTONOMY_RANGES.maxConcurrentTasks}
          onChange={(maxConcurrentTasks) => patch({ maxConcurrentTasks })}
        />
        <NumberField
          label="Idle cycle (minutes)"
          hint="How often the improvement pass runs."
          value={settings.idleCycleMinutes}
          {...AUTONOMY_RANGES.idleCycleMinutes}
          onChange={(idleCycleMinutes) => patch({ idleCycleMinutes })}
        />
      </HudPanel>

      <HudPanel title="Before a change" icon={ShieldCheck}>
        {toggle("sandboxRequired")}
        {toggle("backupsEnabled")}
        {toggle("autoRollback")}
        {toggle("securityScopeLocalOnly")}
      </HudPanel>

      <HudPanel
        title="Research and learning"
        icon={GraduationCap}
        actions={
          <Button size="sm" variant="outline" className={SMALL_BUTTON} asChild>
            <Link to="/settings" search={{ section: "autonomy" } as never}>
              Edit the sources
            </Link>
          </Button>
        }
      >
        {toggle("researchEnabled")}
        <NumberField
          label="Research depth"
          hint="Passes per idle cycle."
          value={settings.researchDepth}
          {...AUTONOMY_RANGES.researchDepth}
          onChange={(researchDepth) => patch({ researchDepth })}
        />
        {toggle("learningEnabled")}
        {toggle("learnVerifiedOnly")}
        <NumberField
          label="Memory retention (days)"
          hint="How long non-permanent memories are kept."
          value={settings.memoryRetentionDays}
          {...AUTONOMY_RANGES.memoryRetentionDays}
          onChange={(memoryRetentionDays) => patch({ memoryRetentionDays })}
        />
        <p className="mt-3 break-words text-note text-muted-foreground">
          Approved research sources ·{" "}
          {settings.researchSources.join(", ") || "none named, so every host is allowed"}
        </p>
      </HudPanel>

      <HudPanel title="Models" icon={Cpu}>
        <Choice
          label="Model preference"
          hint="Which engines FRIDAY reaches for first."
          value={settings.modelPreference}
          onChange={(modelPreference) => patch({ modelPreference })}
          options={[
            { value: "local-first", label: "Local first" },
            { value: "balanced", label: "Balanced" },
            { value: "cloud-first", label: "Cloud first" },
          ]}
        />
        {toggle("parallelSpecialists")}
        <NumberField
          label="Max parallel models"
          hint="Upper bound for one multi-model turn."
          value={settings.maxParallelModels}
          {...AUTONOMY_RANGES.maxParallelModels}
          onChange={(maxParallelModels) => patch({ maxParallelModels })}
        />
      </HudPanel>
    </div>
  );
}
