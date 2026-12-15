/**
 * FRIDAY · Doctor and Voice diagnostics rows for the listening plan (pure).
 *
 * One row for the plan itself (what FRIDAY chose for this PC, with the owner's picks marked), one for the echo path
 * and its fallback gate, one for the noise path and one for the measured latency. A measured, healthy or owner-set
 * row is Ready; a problem, or a measurement nobody has made, is a Warning that says which, so "not measured" is
 * never shown as a pass.
 */
import { CLEANUP_LABEL, planLine, type AudioPlan } from "./audio-plan";
import type { AudioTuning } from "./latency-tuner";

export type PlanRowView = {
  plan: AudioPlan;
  /** "idle" before the first read, "reading", "ready", or "partial" with the problems named. */
  probe: "idle" | "reading" | "ready" | "partial";
  problems: readonly string[];
  tuning: AudioTuning;
  /** The live echo counters, or null when the subtractor has not run. */
  echo: { cancelledFrames: number; reductionDb: number | null; fellBack: boolean } | null;
};

export type PlanRow = {
  id: string;
  label: string;
  state: "ok" | "warn";
  value: string;
  steps?: string[];
};

const tag = (source: "owner" | "auto"): string => (source === "owner" ? "your pick" : "auto");

export function audioPlanRows(view: PlanRowView): PlanRow[] {
  const { plan, probe, problems, tuning, echo } = view;
  const rows: PlanRow[] = [];

  rows.push({
    id: "audio-plan",
    label: "Listening plan for this PC",
    state: probe === "ready" ? "ok" : "warn",
    value:
      probe === "ready"
        ? `${planLine(plan)}. ${plan.pc.reason}`
        : probe === "partial"
          ? `${planLine(plan)}. Part of this PC could not be read: ${problems.join("; ")}.`
          : "This PC has not been read yet, so the listening settings are the ones you saved. Open Auto mode or press Re-read this PC.",
  });

  const echoWhy = `${plan.echo.value} (${tag(plan.echo.source)}): ${plan.echo.reason}${plan.echo.note ? ` ${plan.echo.note}` : ""}`;
  const counters = echo
    ? echo.fellBack
      ? " The subtractor stopped itself and passes the sound through."
      : echo.cancelledFrames > 0
        ? ` The subtractor cleaned ${echo.cancelledFrames} frames${echo.reductionDb !== null ? ` (last measured reduction ${echo.reductionDb.toFixed(1)} dB)` : ""}; a real room is not measured.`
        : " The subtractor has not cleaned a frame yet."
    : "";
  rows.push({
    id: "audio-echo",
    label: "Echo handling and the gate while she speaks",
    state: plan.posture.level === "normal" && !plan.echo.note ? "ok" : "warn",
    value: `${echoWhy} Gate: ${plan.posture.level}. ${plan.posture.reason}${counters}`,
    ...(plan.posture.advice ? { steps: [plan.posture.advice] } : {}),
  });

  const missing = plan.suggest
    ? ` Download ${CLEANUP_LABEL[plan.suggest]} from the Models page to use it.`
    : "";
  rows.push({
    id: "audio-noise",
    label: "Noise suppression",
    state: plan.noise.note || plan.suggest ? "warn" : "ok",
    value: `${plan.noise.value} (${tag(plan.noise.source)}): ${plan.noise.reason}${plan.noise.note ? ` ${plan.noise.note}` : ""}${missing}`,
  });

  const m = tuning.measured;
  const steps = [
    tuning.sizeStep !== 0 ? `ear size ${tuning.sizeStep > 0 ? "+" : ""}${tuning.sizeStep}` : "",
    tuning.waitStep !== 0 ? `wait ${tuning.waitStep > 0 ? "+" : ""}${tuning.waitStep}` : "",
  ].filter(Boolean);
  rows.push({
    id: "audio-tuning",
    label: "Measured latency and tuning",
    state: m && (m.decodes > 0 || m.turns > 0) ? "ok" : "warn",
    value:
      m && (m.decodes > 0 || m.turns > 0)
        ? [
            m.decodeMsP50 !== null ? `final decode ${Math.round(m.decodeMsP50)} ms typical` : "",
            m.rtfP50 !== null ? `${m.rtfP50}x the length of the speech` : "",
            m.firstPartialMsP50 !== null
              ? `first words ${Math.round(m.firstPartialMsP50)} ms`
              : "first words not measured",
            m.endWaitMsP50 !== null
              ? `end-of-speech wait ${Math.round(m.endWaitMsP50)} ms`
              : "wait not measured",
            m.falseCutRate !== null ? `${Math.round(m.falseCutRate * 100)}% closed too early` : "",
            steps.length ? `steps: ${steps.join(", ")}` : "no step taken",
          ]
            .filter(Boolean)
            .join(" · ")
        : "No turn has been measured yet on this PC, so nothing is tuned. Talk to her in Auto mode for a few turns.",
  });
  return rows;
}
