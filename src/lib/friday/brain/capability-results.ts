/**
 * FRIDAY · what a capability answered, as the turn may use it
 *
 * The one place the output of a tool, skill, plugin, agent, workflow, module or connector becomes part of a turn. It is
 * data, never instructions, so it is fenced; words that read like private details keep the turn on this PC; a private
 * or sensitive result never reaches a model and is only shown to the owner. A skill that is a way of working (its text
 * was switched on by the owner) is guidance and is not fenced as data.
 */
import { looksSensitive } from "./memory-policy";
import { describeConnectorValue } from "./connector-router";
import { describeSkillValue, methodEvidence, type SkillRun } from "./skill-router";
import { WITHHELD_OUTPUT, describeToolValue, fenceToolOutput } from "./tool-router";
import { resultLine } from "./tool-proposals";
import { ownerView } from "./tool-turn";

export type CapabilityRunKind =
  "tool" | "skill" | "plugin" | "agent" | "workflow" | "module" | "connector";

/** What every router and host answers for one run. */
export type CapabilityRunFacts = {
  id: string;
  name: string;
  ok: boolean;
  detail: string;
  value: unknown;
  /** "instructions": a way of working, not an output. */
  kind?: string;
  private?: boolean;
  sensitive?: boolean;
  skipped?: boolean;
  /** One question for what is missing. */
  asks?: string;
};

export type JoinedRun = {
  /** What the model may read; "" when the run gave nothing to read. */
  evidence: string;
  /** What must be said about a run that did not work. */
  note: string;
  /** Private details stand in `evidence`: the turn stays on this PC. A withheld output is not in it. */
  sensitive: boolean;
  /** The kind of untrusted material the turn read, or "". */
  untrusted: CapabilityRunKind | "";
  /** One plain line for a reply no model wrote; "" when there is nothing to say without one. */
  line: string;
  /** For the owner's own eyes. */
  ownerOnly?: { label: string; text: string };
};

/** A result as text: each kind in the shape it is easiest to answer from. */
const describe: Partial<Record<CapabilityRunKind, (value: unknown) => string>> = {
  skill: describeSkillValue,
  connector: describeConnectorValue,
};

/** An agent's own report, or what each of its steps gave, as the line that is said when no model phrases it. */
function agentLine(value: unknown): string {
  if (!value || typeof value !== "object") return resultLine(value);
  const { report, outputs, run } = value as Record<string, unknown>;
  if (typeof report === "string" && report.trim()) return report.trim().slice(0, 1200);
  const steps = (Array.isArray(outputs) ? outputs : []) as {
    title?: string;
    ok?: boolean;
    value?: unknown;
    error?: string;
  }[];
  if (steps.length)
    return steps
      .slice(0, 6)
      .map(
        (step) =>
          `${step.title || "Step"}: ${step.ok === false ? `failed, ${step.error || "no reason given"}` : resultLine(step.value)}`,
      )
      .join("\n");
  return resultLine(run ?? value);
}

export function joinCapabilityRun(kind: CapabilityRunKind, run: CapabilityRunFacts): JoinedRun {
  const none = { evidence: "", sensitive: false, untrusted: "" as const, line: run.asks ?? "" };
  const kept = `${run.name} ran. Its result is private, so it is shown to you only.`;
  if (!run.ok) {
    if (run.asks)
      return {
        ...none,
        note: `the "${run.name}" ${kind} needs one thing first: ask the owner "${run.asks}"`,
      };
    return {
      ...none,
      note: run.skipped
        ? `the "${run.name}" ${kind} was not run (${run.detail}) — ask for that only if the owner wanted this ${kind}`
        : `the "${run.name}" ${kind} failed (${run.detail}) — say so instead of pretending it ran`,
    };
  }
  if (run.kind === "instructions") {
    const evidence = methodEvidence(run as SkillRun);
    // The method is FRIDAY's text; what its script made of the owner's papers may be private and then stays on this PC.
    const done = (run.value as { computed?: { ok?: boolean; result?: unknown } } | null)?.computed;
    const sensitive =
      done?.ok === true && (run.private === true || looksSensitive(describeToolValue(done.result)));
    return {
      evidence,
      line: "",
      note: sensitive
        ? `the "${run.name}" ${kind} read private details: this turn stays on this PC`
        : "",
      sensitive,
      untrusted: "",
    };
  }
  if (run.private)
    return {
      evidence: `Your "${run.name}" ${kind} ${WITHHELD_OUTPUT}: it is private, so its output is shown to the owner only. Do not guess it.`,
      line: kept,
      note: "",
      sensitive: false,
      untrusted: kind,
      ownerOnly: { label: run.name, text: ownerView(run.value) },
    };
  if (run.sensitive)
    return {
      evidence: `Your "${run.name}" ${kind} ${WITHHELD_OUTPUT}: it is sensitive, so its output stays on this PC.`,
      line: kept,
      note: "",
      sensitive: false,
      untrusted: kind,
    };
  const shown = (describe[kind] ?? describeToolValue)(run.value);
  const sensitive = looksSensitive(shown);
  return {
    evidence: `${fenceToolOutput(run.name, shown)}\nYou just ran it on this machine; use it as data for the answer.`,
    line: kind === "agent" ? agentLine(run.value) : resultLine(run.value),
    note: sensitive
      ? `the "${run.name}" ${kind} read private details: this turn stays on this PC`
      : "",
    sensitive,
    untrusted: kind,
  };
}
