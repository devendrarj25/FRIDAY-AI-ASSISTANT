/** The sign of a check's state; its chip says the same in words. */
import { AlertTriangle, CheckCircle2, CircleDashed, Info, Loader2, XCircle } from "lucide-react";
import { toneText } from "@/components/friday/tones";
import { needOf, type DoctorCheck } from "@/lib/friday/doctor-engine";
import { statusTone } from "./doctor-model";

const ICONS = {
  problem: XCircle,
  decision: AlertTriangle,
  note: Info,
  addon: CircleDashed,
  none: CheckCircle2,
};

export function CheckIcon({ check }: { check: DoctorCheck }) {
  const need = needOf(check);
  const working = check.status === "Repairing" || check.status === "Starting";
  const Icon = working ? Loader2 : ICONS[need];
  const tone = need === "addon" || need === "note" ? "muted" : statusTone(check.status);
  return (
    <Icon
      className={`size-4 shrink-0 ${toneText(tone)} ${working ? "animate-spin" : ""}`}
      aria-hidden="true"
    />
  );
}
