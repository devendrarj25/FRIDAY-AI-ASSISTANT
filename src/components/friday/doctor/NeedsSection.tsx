/** What a scan left to do: the safe repairs first, then what only the owner can settle, then notes and optional parts. */
import {
  ChevronDown,
  ChevronRight,
  CheckCircle2,
  ShieldCheck,
  UserRound,
  Wrench,
} from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { EmptyState, HudPanel, StatusPill } from "@/components/friday/ui";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import type { DoctorCheck } from "@/lib/friday/doctor-engine";
import { CheckIcon } from "./CheckIcon";
import { checkPill, type DoctorTodo } from "./doctor-model";
import { NextStepButton, type StepGate } from "./NextStepButton";

function NeedRow({
  check,
  gate,
  quiet = false,
  onOpen,
}: {
  check: DoctorCheck;
  gate: StepGate;
  /** Nothing to do about it: the details are the only button. */
  quiet?: boolean;
  onOpen: (check: DoctorCheck) => void;
}) {
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-ctl border border-border bg-surface px-3 py-2">
      <div className="flex min-w-0 flex-1 basis-72 items-start gap-2">
        <span className="mt-0.5">
          <CheckIcon check={check} />
        </span>
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2 text-sm text-foreground">
            <span className="break-words">{check.label}</span>
            <StatusPill {...checkPill(check)} />
          </p>
          <p
            className="line-clamp-2 break-words text-xs text-muted-foreground"
            title={check.cause || check.detail}
          >
            {check.cause || check.detail}
          </p>
        </div>
      </div>
      <div className="flex shrink-0 gap-2">
        {quiet ? null : <NextStepButton check={check} gate={gate} />}
        <Button
          size="sm"
          variant="ghost"
          className={SMALL_BUTTON}
          data-check={check.id}
          aria-label={`Details of ${check.label}`}
          onClick={() => onOpen(check)}
        >
          Details
        </Button>
      </div>
    </li>
  );
}

export function NeedsSection({
  todo,
  gate,
  onFixAll,
  onOpen,
  onOptional,
}: {
  todo: DoctorTodo;
  gate: StepGate;
  onFixAll: () => void;
  onOpen: (check: DoctorCheck) => void;
  onOptional: () => void;
}) {
  const [notes, setNotes] = useState(false);
  const { repairs, yours, addons } = todo;
  return (
    <>
      {!repairs.length && !yours.length ? (
        <EmptyState
          icon={CheckCircle2}
          title="Nothing needs you"
          hint="Every check that matters is healthy. Run a deep scan now and then to be sure."
        />
      ) : null}
      {repairs.length ? (
        <HudPanel
          title="FRIDAY can repair these"
          icon={Wrench}
          hint={`${repairs.length} safe ${repairs.length === 1 ? "repair" : "repairs"}`}
          actions={
            <Button
              size="sm"
              disabled={gate.busy || Boolean(gate.held)}
              {...(gate.held ? { title: gate.held } : {})}
              onClick={onFixAll}
            >
              <ShieldCheck className="size-4" /> Fix All Safe Issues
            </Button>
          }
        >
          <ul className="space-y-2">
            {repairs.map((check) => (
              <NeedRow key={check.id} check={check} gate={gate} onOpen={onOpen} />
            ))}
          </ul>
        </HudPanel>
      ) : null}
      {yours.length ? (
        <HudPanel
          title="Yours to settle"
          icon={UserRound}
          hint="problems first, each with its step"
        >
          <ul className="space-y-2">
            {yours.map((check) => (
              <NeedRow key={check.id} check={check} gate={gate} onOpen={onOpen} />
            ))}
          </ul>
        </HudPanel>
      ) : null}
      {todo.notes.length || addons.length ? (
        <div className="flex flex-wrap items-center gap-2">
          {todo.notes.length ? (
            <Button
              size="sm"
              variant="ghost"
              aria-expanded={notes}
              onClick={() => setNotes(!notes)}
            >
              {notes ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
              {todo.notes.length} {todo.notes.length === 1 ? "note" : "notes"}, nothing to do
            </Button>
          ) : null}
          {addons.length ? (
            <Button size="sm" variant="ghost" onClick={onOptional}>
              {addons.length} optional {addons.length === 1 ? "part is" : "parts are"} not installed
            </Button>
          ) : null}
        </div>
      ) : null}
      {notes ? (
        <ul className="space-y-2" aria-label="Notes">
          {todo.notes.map((check) => (
            <NeedRow key={check.id} check={check} gate={gate} quiet onOpen={onOpen} />
          ))}
        </ul>
      ) : null}
    </>
  );
}
