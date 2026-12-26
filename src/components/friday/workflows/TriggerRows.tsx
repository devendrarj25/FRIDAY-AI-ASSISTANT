/** What starts a workflow without the owner, one line each: in plain words, with its own switch and what it needs. */
import { ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { StatusPill, ToggleRow } from "@/components/friday/ui";
import type { WorkflowPackManifest } from "@/lib/friday/brain/workflow-forge";
import type { WorkflowTrigger } from "@/lib/friday/brain/workflow-model";
import { preferences } from "@/lib/friday/preferences";
import { nextRunOf } from "@/lib/friday/self/workflow-schedule";
import {
  TRIGGER_FORMS,
  describeTrigger,
  resumeTriggers,
  triggerNeeds,
  workflowPause,
} from "@/lib/friday/self/workflow-triggers";
import { senseSwitch } from "@/lib/friday/senses";
import { whenOf } from "@/lib/friday/workflow-agenda";
import { usePreferences } from "@/lib/friday/use-preferences";
import { setTriggerSwitch, triggerKey } from "@/lib/friday/workflow-trigger-switches";
import { SMALL_BUTTON } from "../tools/tool-button";
import { triggersOf } from "./pack-of";

const capital = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

/** Under a time, when it comes next; under an event, what it listens to. */
function hintOf(trigger: WorkflowTrigger, enabled: boolean): string {
  if (trigger.kind !== "schedule") return TRIGGER_FORMS[trigger.kind].summary;
  const now = Date.now();
  const next =
    enabled && trigger.enabled !== false
      ? nextRunOf({ triggers: [trigger], schedule: "" }, now)
      : null;
  return next ? `Next ${whenOf(next, now)}` : `Written as “${trigger.when}”`;
}

/** A watch FRIDAY has that is off: the trigger cannot fire until it is on. */
export function TriggerNeed({ trigger }: { trigger: WorkflowTrigger }) {
  const { toggles } = usePreferences();
  const need = triggerNeeds(trigger);
  const sense = need ? senseSwitch(need) : null;
  if (!need || toggles[need] === true) return null;
  const label = sense?.label ?? need;
  return (
    <p className="flex flex-wrap items-center gap-2 pb-2 text-note text-warning">
      <ShieldAlert className="size-3.5" aria-hidden="true" />
      It needs FRIDAY to watch “{label}”, which is off.{sense?.hint ? ` ${sense.hint}.` : ""}
      <Button
        size="sm"
        variant="outline"
        className={SMALL_BUTTON}
        onClick={() => {
          preferences.setToggle(need, true);
          toast.success(`FRIDAY watches “${label}” now. Settings › System has the same switch.`);
        }}
      >
        Turn on {label}
      </Button>
    </p>
  );
}

export function TriggerRows({
  pack,
  supported,
  onChanged,
  sayOff = true,
}: {
  pack: WorkflowPackManifest;
  supported: boolean;
  /** False where the workflow's own state already stands beside the rows. */
  sayOff?: boolean;
  /** The list is read again, so the page, the schedule and chat agree. */
  onChanged: () => unknown;
}) {
  const triggers = triggersOf(pack);
  const paused = workflowPause(pack.id);
  if (!triggers.length)
    return (
      <p className="text-meta text-muted-foreground">
        Only when you run it, or ask for it. Add a time or an event in the Builder.
      </p>
    );
  return (
    <div>
      {paused ? (
        <p
          role="status"
          className="mb-2 flex flex-wrap items-center gap-2 rounded-ctl border border-warning/40 bg-warning/10 px-3 py-1.5 text-meta text-warning"
        >
          It failed three times in a row, so it no longer starts by itself.
          <Button
            size="sm"
            variant="outline"
            className={SMALL_BUTTON}
            onClick={() => {
              resumeTriggers(pack.id);
              toast.success(`${pack.name} may start by itself again.`);
              onChanged();
            }}
          >
            Let it start again
          </Button>
        </p>
      ) : null}
      {triggers.map((trigger) => (
        <div key={triggerKey(trigger)} className="border-b border-border/60 last:border-0">
          <ToggleRow
            label={capital(describeTrigger(trigger))}
            hint={hintOf(trigger, pack.enabled)}
            on={trigger.enabled !== false}
            disabled={!supported}
            onToggle={() => {
              setTriggerSwitch(pack.id, trigger, trigger.enabled === false);
              onChanged();
            }}
          />
          {trigger.enabled === false ? null : <TriggerNeed trigger={trigger} />}
        </div>
      ))}
      {sayOff && !pack.enabled ? (
        <p className="flex flex-wrap items-center gap-2 pt-2 text-note text-muted-foreground">
          <StatusPill label="off" tone="muted" />
          Nothing starts it while the workflow is off.
        </p>
      ) : null}
    </div>
  );
}
