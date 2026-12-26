/** The one button of a check: its repair, or the page where the owner settles it. */
import { useNavigate } from "@tanstack/react-router";
import { ArrowRight, Loader2, RefreshCw, Wrench } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import type { DoctorCheck } from "@/lib/friday/doctor-engine";
import { nextStep } from "./doctor-model";

export type StepGate = {
  /** A scan or a repair runs. */
  busy: boolean;
  /** Why no repair may start now, or "". */
  held: string;
  repairing: readonly string[];
  onRepair: (check: DoctorCheck) => void;
  onRecheck: () => void;
  onPermissions: () => void;
};

export function NextStepButton({ check, gate }: { check: DoctorCheck; gate: StepGate }) {
  const navigate = useNavigate();
  const step = nextStep(check);
  const name = `${step.label}: ${check.label}`;
  if (step.kind === "repair") {
    const mine = gate.repairing.includes(check.id);
    return (
      <Button
        size="sm"
        variant="outline"
        className={SMALL_BUTTON}
        disabled={gate.busy || Boolean(gate.held)}
        title={gate.held || "Runs the safe repair and checks again"}
        aria-label={name}
        onClick={() => gate.onRepair(check)}
      >
        {mine ? <Loader2 className="size-3.5 animate-spin" /> : <Wrench className="size-3.5" />}
        {mine ? "Repairing…" : step.label}
      </Button>
    );
  }
  if (step.kind === "recheck")
    return (
      <Button
        size="sm"
        variant="outline"
        className={SMALL_BUTTON}
        disabled={gate.busy}
        title="Runs a quick scan"
        aria-label={name}
        onClick={gate.onRecheck}
      >
        <RefreshCw className="size-3.5" /> {step.label}
      </Button>
    );
  return (
    <Button
      size="sm"
      variant="outline"
      className={SMALL_BUTTON}
      aria-label={name}
      onClick={() => {
        if (step.kind === "permissions") gate.onPermissions();
        else void navigate({ to: step.to, search: (step.search ?? {}) as never });
      }}
    >
      {step.label} <ArrowRight className="size-3.5" />
    </Button>
  );
}
