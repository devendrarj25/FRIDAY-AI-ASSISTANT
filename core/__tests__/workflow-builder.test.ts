// @vitest-environment jsdom
/**
 * What the Builder and the schedule stand on: undo and redo of a draft, steps copied and moved with their references,
 * values typed by their kind, the templates, the week ahead, and a trigger switched off without touching the workflow.
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  asKind,
  checkTriggers,
  duplicateStep,
  freshStep,
  freshTrigger,
  inputName,
  moveInto,
  placeOf,
  placesFor,
  sourcesFor,
} from "../../src/components/friday/workflows/step-edit";
import { readValue, shownValue } from "../../src/components/friday/workflows/values";
import {
  draftFromPack,
  draftOf,
  packOf,
  triggersOf,
} from "../../src/components/friday/workflows/pack-of";
import { lengthOf, stepLine } from "../../src/components/friday/workflows/run-model";
import {
  STEP_KINDS,
  TRIGGER_KINDS,
  checkSteps,
  flattenSteps,
  normalizeWorkflowSteps,
} from "../../src/lib/friday/brain/workflow-model";
import type { WorkflowPackManifest } from "../../src/lib/friday/brain/workflow-forge";
import { schedulesOf } from "../../src/lib/friday/self/workflow-schedule";
import { agendaOf, dayName, whenOf } from "../../src/lib/friday/workflow-agenda";
import { workflowBuilder } from "../../src/lib/friday/workflow-builder-store";
import { WORKFLOW_TEMPLATES } from "../../src/lib/friday/workflow-templates";
import {
  clearTriggerSwitches,
  setTriggerSwitch,
  triggerKey,
  withTriggerSwitches,
} from "../../src/lib/friday/workflow-trigger-switches";
import { conditionText } from "../../src/lib/friday/workflow-words";
import { parseWorkflowsSearch } from "../../src/lib/friday/workflows-sections";

const draft = (name: string) => ({
  name,
  description: "",
  category: "saved",
  schedule: "on demand",
  steps: normalizeWorkflowSteps([{ id: "a", kind: "notify", title: "Hi" }]),
});
const nested = normalizeWorkflowSteps([
  { id: "a", label: "Find", kind: "tool", ref: "tools/x/kit", action: "find" },
  {
    id: "b",
    label: "Any?",
    kind: "branch",
    if: { value: "{{steps.a.count}}", op: "greater", than: 0 },
    then: [
      { id: "c", label: "Think", kind: "brain", prompt: "Sum up", data: "{{steps.a}}" },
      { id: "d", label: "Say", kind: "notify", title: "{{steps.c.text}}", text: "{{steps.a}}" },
    ],
    else: [],
  },
]);
/** Wednesday 6 January 2027, 10:00 on this PC. */
const NOW = new Date(2027, 0, 6, 10, 0).getTime();
const pack = (over: Partial<WorkflowPackManifest>): WorkflowPackManifest => ({
  id: "workflows/saved/x",
  name: "X",
  description: "",
  category: "saved",
  schedule: "on demand",
  steps: nested,
  risk: "safe",
  enabled: true,
  ...over,
});

afterEach(() => workflowBuilder.close());

describe("the draft in the Builder", () => {
  it("undoes and redoes, takes the letters of one field as one step, and knows what is saved", () => {
    workflowBuilder.open(draft("One"));
    expect(workflowBuilder.dirty()).toBe(false);
    for (const name of ["T", "Tw", "Two"]) workflowBuilder.change({ name }, "name");
    workflowBuilder.change({ category: "home" });
    expect(workflowBuilder.dirty()).toBe(true);
    workflowBuilder.undo();
    expect(workflowBuilder.get().draft).toMatchObject({ name: "Two", category: "saved" });
    workflowBuilder.undo();
    expect(workflowBuilder.get()).toMatchObject({ draft: { name: "One" }, canUndo: false });
    workflowBuilder.redo();
    workflowBuilder.redo();
    expect(workflowBuilder.get()).toMatchObject({ draft: { category: "home" }, canRedo: false });
    workflowBuilder.savedAs("workflows/saved/two");
    expect(workflowBuilder.dirty()).toBe(false);
    // A change that changes nothing is no step back.
    workflowBuilder.undo();
    workflowBuilder.redo();
    const steps = workflowBuilder.get();
    workflowBuilder.change({ name: "Two" });
    expect(workflowBuilder.get()).toBe(steps);
  });

  it("counts a new one as unsaved from the start", () => {
    workflowBuilder.open(draft("New"), { unsaved: true, note: "from a drawing" });
    expect(workflowBuilder.dirty()).toBe(true);
    expect(workflowBuilder.get().note).toBe("from a drawing");
  });
});

describe("editing steps", () => {
  it("makes a step of every kind, and turns one into another without losing its name and id", () => {
    for (const kind of STEP_KINDS) {
      const step = freshStep(nested, kind);
      expect(flattenSteps(nested).map((s) => s.id)).not.toContain(step.id);
      expect(normalizeWorkflowSteps([step])[0]!.kind).toBe(kind);
    }
    expect(asKind(nested[0]!, "wait")).toMatchObject({ id: "a", label: "Find", kind: "wait" });
  });

  it("copies a branch with ids of its own, and what its steps read of each other follows", () => {
    const next = duplicateStep(nested, "b");
    const ids = flattenSteps(next).map((step) => step.id);
    expect(new Set(ids).size).toBe(ids.length);
    const [think, say] = next[2]!.then!;
    expect(say!.title).toBe(`{{steps.${think!.id}.text}}`);
    // What stands outside the copy is still read where it is.
    expect(say!.text).toBe("{{steps.a}}");
    expect(checkSteps(next)).toEqual([]);
  });

  it("moves a step into another list, never into itself, and the problem of the new order is said", () => {
    expect(placesFor(nested, "b").map((place) => place.key)).toEqual(["top"]);
    expect(placesFor(nested, "a").map((place) => place.key)).toEqual(["top", "b/then", "b/else"]);
    const moved = moveInto(nested, "c", { id: "b", list: "else" });
    expect(placeOf(moved, "c")).toBe("b/else");
    expect(checkSteps(moved).length).toBeGreaterThan(0);
    expect(placeOf(moveInto(moved, "c", null), "c")).toBe("top");
  });

  it("offers a step only what is there before it", () => {
    const inputs = [{ name: "who", label: "Who", type: "text" as const, required: true }];
    const at = (id: string) => sourcesFor(nested, id, inputs).map((source) => source.insert);
    expect(at("a")).toContain("{{input.who}}");
    expect(at("a").some((insert) => insert.startsWith("{{steps."))).toBe(false);
    expect(at("d")).toEqual(expect.arrayContaining(["{{steps.a}}", "{{steps.c}}"]));
    expect(at("d")).not.toContain("{{item}}");
  });

  it("reads what is typed by the type the action wants, and keeps a template as it is", () => {
    expect(readValue("12", { type: "integer" })).toEqual({ value: 12 });
    expect(readValue("1.5", { type: "integer" }).error).toBeTruthy();
    expect(readValue("{{steps.a.count}}", { type: "integer" }).value).toBe("{{steps.a.count}}");
    expect(readValue("a\r\nb\n", { type: "array" }).value).toEqual(["a", "b"]);
    expect(readValue('{"a":', { type: "object" }).error).toBeTruthy();
    expect(readValue("{{steps.a}}", undefined).value).toBe("{{steps.a}}");
    expect(readValue(" ", { type: "string" })).toEqual({});
    expect(shownValue(["a", "b"])).toBe("a\nb");
  });

  it("names an input so a template can use it", () => {
    expect(inputName("Kitna paisa?", [])).toBe("kitna_paisa");
    expect(inputName("पैसा", ["value"])).toBe("value_2");
  });

  it("finds nothing wrong with any template, and says a condition in words", () => {
    for (const { draft: shape, name } of WORKFLOW_TEMPLATES) {
      expect(checkSteps(shape.steps, { inputs: shape.inputs ?? [] }), name).toEqual([]);
      expect(checkTriggers(shape.triggers ?? []), name).toEqual([]);
      expect(normalizeWorkflowSteps(shape.steps).length).toBe(shape.steps.length);
    }
    expect(conditionText(nested[1]!.if)).toBe("steps.a.count is more than 0");
  });

  it("says what each trigger still lacks", () => {
    for (const kind of TRIGGER_KINDS) expect(freshTrigger(kind).kind).toBe(kind);
    expect(checkTriggers([{ kind: "schedule", when: "whenever" }])[0]?.problem).toContain(
      "whenever",
    );
    expect(checkTriggers([{ kind: "file" }, { kind: "app-start" }]).map((p) => p.index)).toEqual([
      0,
    ]);
  });
});

describe("a listed workflow as a draft", () => {
  it("keeps everything of an edit, and gives a copy a name of its own", () => {
    const listed = packOf({
      id: "workflows/saved/x",
      tree: "workflows",
      name: "X",
      steps: nested,
      schedule: "daily 9am",
      inputSpecs: [{ name: "who", type: "text" }],
      onFail: [{ id: "f", kind: "notify", title: "Bad" }],
      phrases: ["x chalao"],
    } as never);
    const edit = draftOf(listed);
    expect(edit).toMatchObject({ id: listed.id, schedule: "on demand", phrases: ["x chalao"] });
    expect(edit.triggers).toEqual([{ kind: "schedule", when: "daily 9am" }]);
    expect(edit.onFail).toHaveLength(1);
    const copy = draftOf(listed, true);
    expect(copy.id).toBeUndefined();
    expect(copy).toMatchObject({ name: "X copy", phrases: [] });
    expect(
      draftFromPack({ name: "From n8n", steps: [{ kind: "note", label: "a" }] }),
    ).toMatchObject({
      name: "From n8n",
      steps: [{ kind: "note" }],
    });
  });
});

describe("the week ahead", () => {
  it("lists each day in order, shortens a busy schedule, and leaves out what is off or paused", () => {
    const days = agendaOf(
      [
        pack({ id: "workflows/a/daily", name: "Daily", schedule: "daily 9am" }),
        pack({ id: "workflows/a/often", name: "Often", schedule: "every 15 minutes" }),
        pack({ id: "workflows/a/off", name: "Off", schedule: "daily 9am", enabled: false }),
        pack({ id: "workflows/a/paused", name: "Paused", schedule: "daily 9am" }),
      ],
      NOW,
      { paused: (id) => id.endsWith("/paused") },
    );
    expect(days).toHaveLength(7);
    // 9 is over today.
    expect(days[0]!.rows.map((row) => row.name)).toEqual(["Often"]);
    expect(days[0]!.rows[0]).toMatchObject({ more: true });
    expect(days[0]!.rows[0]!.times).toHaveLength(3);
    expect(days[1]!.rows.map((row) => row.name).sort()).toEqual(["Daily", "Often"]);
    expect(dayName(days[0]!.start, NOW)).toBe("Today");
    expect(dayName(days[1]!.start, NOW)).toBe("Tomorrow");
    expect(whenOf(new Date(2027, 0, 7, 9, 0).getTime(), NOW)).toBe("tomorrow 09:00");
  });
});

describe("the switch of one trigger", () => {
  const item = {
    id: "workflows/saved/shipped",
    tree: "workflows",
    schedule: "daily 9am",
    triggers: [{ kind: "file", folder: "Bills", pattern: "*.pdf" }],
  };
  afterEach(() => clearTriggerSwitches(item.id));

  it("stops one schedule everywhere without a copy of the workflow, and lets it start again", () => {
    expect(withTriggerSwitches([item])[0]).toBe(item);
    setTriggerSwitch(item.id, { kind: "schedule", when: "daily 9am" }, false);
    const [off] = withTriggerSwitches([item]) as [typeof item & Partial<WorkflowPackManifest>];
    expect(schedulesOf(off as never)).toEqual([]);
    expect(triggersOf(off as never).map((t) => [t.kind, t.enabled])).toEqual([
      ["schedule", false],
      ["file", undefined],
    ]);
    expect(item.triggers).toHaveLength(1);
    setTriggerSwitch(item.id, { kind: "schedule", when: "daily 9am" }, true);
    expect(schedulesOf(withTriggerSwitches([item])[0] as never)).toHaveLength(1);
  });

  it("knows a trigger by what it listens to, not by its switch", () => {
    expect(triggerKey({ kind: "file", folder: "Bills", enabled: false })).toBe(
      triggerKey({ kind: "file", folder: "bills " }),
    );
    expect(triggerKey({ kind: "file" })).not.toBe(triggerKey({ kind: "download" }));
  });
});

describe("addresses and words", () => {
  it("opens Activity for the link of a run, and drops one that is none", () => {
    expect(parseWorkflowsSearch({ section: "list", run: "wf-abc1-2" })).toMatchObject({
      section: "activity",
      run: "wf-abc1-2",
    });
    expect(parseWorkflowsSearch({ section: "builder", run: "../x" })).toMatchObject({
      section: "builder",
      run: undefined,
    });
  });

  it("says a JSON answer by its first values", () => {
    const value = { ok: true, count: 3, files: [], names: ["a", "b"] };
    expect(stepLine({ detail: JSON.stringify(value), value })).toBe(
      "count: 3 · files: none · names: a, b",
    );
    expect(stepLine({ detail: "Waited.", value: undefined })).toBe("Waited.");
    expect(lengthOf(400)).toBe("0.4 s");
    expect(lengthOf(3_840_000)).toBe("1 h 4 min");
  });
});
