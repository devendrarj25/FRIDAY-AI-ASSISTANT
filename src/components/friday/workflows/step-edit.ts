/** Changes of a step list the builder makes beyond the model's own: copy, move into another list, name what is near. */
import {
  childLists,
  flattenSteps,
  freeStepId,
  insertStep,
  mapStep,
  removeStep,
  STEP_FORMS,
  type WorkflowInput,
  type WorkflowStep,
  type WorkflowStepKind,
  type WorkflowTrigger,
} from "@/lib/friday/brain/workflow-model";
import { describeSchedule } from "@/lib/friday/self/workflow-schedule";
import { TRIGGER_FORMS } from "@/lib/friday/self/workflow-triggers";

export type StepPlace = { id: string; list: "then" | "else" | "steps" } | null;

const FRESH: Partial<Record<WorkflowStepKind, Partial<WorkflowStep>>> = {
  brain: { prompt: "" },
  ask: { question: "", fields: [] },
  branch: { then: [], else: [] },
  "for-each": { items: "", steps: [], limit: 20 },
  wait: { minutes: 5 },
  notify: { title: "", text: "", level: "info" },
  stop: { message: "", as: "done" },
};
const NEEDS_REF = new Set<WorkflowStepKind>([
  "tool",
  "skill",
  "plugin",
  "agent",
  "module",
  "connector",
  "workflow",
]);

/** A new step of a kind, with nothing filled in. Pure. */
export function freshStep(steps: readonly WorkflowStep[], kind: WorkflowStepKind): WorkflowStep {
  return {
    id: freeStepId(steps),
    label: STEP_FORMS[kind].label,
    kind,
    ref: NEEDS_REF.has(kind) ? "" : kind,
    risk: "safe",
    ...FRESH[kind],
  };
}

/** Another kind of step in the same place: its name, its conditions and its id stay. Pure. */
export function asKind(step: WorkflowStep, kind: WorkflowStepKind): WorkflowStep {
  const { id, label } = step;
  const named = label === STEP_FORMS[step.kind].label ? STEP_FORMS[kind].label : label;
  return {
    ...freshStep([], kind),
    id,
    label: named,
    ...(step.if && kind !== "branch" ? { if: step.if } : {}),
    ...(step.onError ? { onError: step.onError } : {}),
  };
}

/** A copy right after the step, the steps inside it too, each with an id of its own. Pure. */
export function duplicateStep(steps: readonly WorkflowStep[], id: string): WorkflowStep[] {
  return mapStep(steps, id, (step) => {
    const names = new Map<string, string>();
    let taken: WorkflowStep[] = [...steps];
    for (const inner of flattenSteps([step])) {
      const next = freeStepId(taken);
      names.set(inner.id, next);
      taken = [...taken, { ...inner, id: next }];
    }
    // The steps inside may read each other's answers: those names move with them.
    let text = JSON.stringify(step);
    for (const [from, to] of names) {
      const plain = from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      text = text
        .replaceAll(`"id":${JSON.stringify(from)}`, `"id":${JSON.stringify(to)}`)
        .replace(new RegExp(`steps\\.${plain}(?![\\w-])`, "g"), `steps.${to}`);
    }
    return [step, JSON.parse(text) as WorkflowStep];
  });
}

const SIDES = { then: "yes", else: "no", steps: "each item" } as const;

/** The lists a step can be moved to: the top, and every side that is not inside it. Pure. */
export function placesFor(
  steps: readonly WorkflowStep[],
  id: string,
): { key: string; label: string; place: StepPlace }[] {
  const own = flattenSteps(steps).find((step) => step.id === id);
  const inside = new Set(own ? flattenSteps([own]).map((step) => step.id) : []);
  return [
    { key: "top", label: "Main steps", place: null },
    ...flattenSteps(steps)
      .filter((step) => !inside.has(step.id))
      .flatMap((step) =>
        childLists(step).map((part) => ({
          key: `${step.id}/${part.key}`,
          label: `${step.label}: ${SIDES[part.key]}`,
          place: { id: step.id, list: part.key },
        })),
      ),
  ];
}

/** Which list a step stands in now ("top" or `<parent>/<list>`). Pure. */
export function placeOf(steps: readonly WorkflowStep[], id: string): string {
  if (steps.some((step) => step.id === id)) return "top";
  for (const step of flattenSteps(steps))
    for (const part of childLists(step))
      if (part.list.some((child) => child.id === id)) return `${step.id}/${part.key}`;
  return "top";
}

export function moveInto(
  steps: readonly WorkflowStep[],
  id: string,
  place: StepPlace,
): WorkflowStep[] {
  const step = flattenSteps(steps).find((row) => row.id === id);
  if (!step) return [...steps];
  return insertStep(removeStep(steps, id), step, place ? { into: place } : {});
}

/** One value a field may take from somewhere else in the run. */
export type Source = { insert: string; label: string; group: string };

/** What a step can read: the inputs, what the steps before it answered, the trigger, the item of a loop, the clock. */
export function sourcesFor(
  steps: readonly WorkflowStep[],
  id: string,
  inputs: readonly WorkflowInput[],
  extra: { result?: boolean; failed?: boolean } = {},
): Source[] {
  const before: WorkflowStep[] = [];
  let loop = false;
  const walk = (list: readonly WorkflowStep[], inLoop: boolean): boolean => {
    for (const step of list) {
      if (step.id === id) {
        loop = inLoop;
        return true;
      }
      for (const part of childLists(step)) {
        const mark = before.length;
        if (walk(part.list, inLoop || step.kind === "for-each")) return true;
        // What a loop did inside is not one answer for the steps after it.
        if (step.kind === "for-each") before.length = mark;
      }
      if (step.kind !== "note" && step.kind !== "stop") before.push(step);
    }
    return false;
  };
  walk(steps, false);
  const answer = (step: WorkflowStep): Source[] => {
    const at = `steps.${step.id}`;
    const row = (path: string, what = "") => ({
      insert: `{{${at}${path}}}`,
      label: `${step.label}${what}`,
      group: "Answers of earlier steps",
    });
    if (step.kind === "ask")
      return step.fields?.length
        ? step.fields.map((field) => row(`.${field.name}`, `: ${field.label}`))
        : [row(".answer", ": yes or no")];
    if (step.kind === "for-each") return [row(".count", ": how many"), row(".results", ": all")];
    if (step.kind === "brain" && step.output && typeof step.output === "object") {
      const shape = step.output as Record<string, unknown>;
      const names = Object.keys((shape["properties"] as object | undefined) ?? shape);
      return [row("", ": all"), ...names.map((name) => row(`.${name}`, `: ${name}`))];
    }
    return [row("")];
  };
  return [
    ...inputs.map((input) => ({
      insert: `{{input.${input.name}}}`,
      label: input.label,
      group: "What you give",
    })),
    ...(extra.result
      ? [{ insert: "{{result}}", label: "What this step answered", group: "This step" }]
      : []),
    ...(extra.failed
      ? [
          { insert: "{{failed.step}}", label: "The step that failed", group: "What went wrong" },
          { insert: "{{failed.error}}", label: "Why it failed", group: "What went wrong" },
        ]
      : []),
    ...(loop
      ? [
          { insert: "{{item}}", label: "The item", group: "This item of the list" },
          { insert: "{{index}}", label: "Its number", group: "This item of the list" },
        ]
      : []),
    ...before.reverse().flatMap(answer),
    { insert: "{{trigger.file}}", label: "The file that arrived", group: "What started it" },
    { insert: "{{trigger.text}}", label: "The text that was copied", group: "What started it" },
    { insert: "{{now.date}}", label: "Today", group: "The clock" },
    { insert: "{{now.time}}", label: "The time", group: "The clock" },
    { insert: "{{now.weekday}}", label: "The day of the week", group: "The clock" },
  ];
}

export type TriggerProblem = { index: number; problem: string };

/** What is wrong with the triggers as they stand. Pure but for the clock a schedule is read with. */
export function checkTriggers(triggers: readonly WorkflowTrigger[]): TriggerProblem[] {
  return triggers.flatMap((trigger, index) => {
    const form = TRIGGER_FORMS[trigger.kind];
    const out = form.fields
      .filter((field) => {
        const value = trigger[field.key];
        return (
          field.required && (Array.isArray(value) ? !value.length : !String(value ?? "").trim())
        );
      })
      .map((field) => ({ index, problem: `“${form.label}”: ${field.label} is empty.` }));
    if (trigger.kind === "battery" && !trigger.below && !trigger.on)
      out.push({ index, problem: "“Battery”: say below which percent, or on what it runs." });
    if (trigger.kind === "schedule" && trigger.when) {
      const said = describeSchedule(trigger.when);
      if (!said.ok) out.push({ index, problem: said.error ?? "That time cannot be read." });
    }
    return out;
  });
}

export const freshTrigger = (kind: WorkflowTrigger["kind"]): WorkflowTrigger =>
  ({
    schedule: { kind, when: "daily 9am" },
    file: { kind, folder: "", quietSeconds: 30 },
    battery: { kind, below: 20 },
    network: { kind, on: "online" },
    calendar: { kind, minutesBefore: 10 },
    workflow: { kind, ref: "", on: "done" },
    phrase: { kind, say: [] },
  })[kind as string] ?? { kind };

/** A plain name for `{{input.x}}` out of what the owner called it. Pure. */
export function inputName(label: string, taken: readonly string[]): string {
  const base =
    label
      .normalize("NFKD")
      .replace(/[^A-Za-z0-9]+/g, "_")
      .replace(/^[^A-Za-z]+|_+$/g, "")
      .toLowerCase()
      .slice(0, 40) || "value";
  let name = base;
  for (let n = 2; taken.includes(name); n += 1) name = `${base}_${n}`;
  return name;
}
