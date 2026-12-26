/**
 * Shapes to start a workflow from. Each one is made only of FRIDAY's own steps (ask, think, wait, tell), so it works on
 * any PC, with nothing to install and no service to connect; the installed workflows are the other starting points.
 */
import type { WorkflowDraft } from "./brain/workflow-forge";
import type { WorkflowStep, WorkflowStepKind } from "./brain/workflow-model";

export type WorkflowTemplate = { id: string; name: string; summary: string; draft: WorkflowDraft };

const step = (
  id: string,
  kind: WorkflowStepKind,
  label: string,
  more: Partial<WorkflowStep> = {},
): WorkflowStep => ({ id, kind, label, ref: kind, risk: "safe", ...more });

const template = (
  id: string,
  name: string,
  summary: string,
  draft: Partial<WorkflowDraft> & Pick<WorkflowDraft, "steps">,
): WorkflowTemplate => ({
  id,
  name,
  summary,
  draft: {
    name,
    description: summary,
    category: "saved",
    schedule: "on demand",
    risk: "safe",
    ...draft,
  },
});

export const WORKFLOW_TEMPLATES: readonly WorkflowTemplate[] = [
  template("empty", "Empty", "One step that tells you it ran. Add your own.", {
    name: "New workflow",
    description: "",
    steps: [step("s1", "notify", "Tell me", { title: "It ran", text: "Started {{now.time}}." })],
  }),
  template(
    "daily-reminder",
    "Daily reminder",
    "Says it at the time you set, and asks if it is done. A no reminds you once more after half an hour.",
    {
      inputs: [
        {
          name: "what",
          label: "What to remind",
          type: "text",
          required: true,
          default: "Your daily task",
        },
      ],
      triggers: [{ kind: "schedule", when: "daily 9am" }],
      steps: [
        step("s1", "ask", "Done?", {
          question: "{{input.what}}: is it done?",
          fields: [],
          expiresMinutes: 120,
        }),
        step("s2", "branch", "Not yet", {
          if: { value: "{{steps.s1.answer}}", op: "no" },
          then: [
            step("s3", "wait", "Leave some time", { minutes: 30 }),
            step("s4", "notify", "Remind once more", {
              title: "{{input.what}}",
              text: "You said not yet. This is the second reminder.",
              level: "action",
            }),
          ],
          else: [],
        }),
      ],
    },
  ),
  template(
    "read-and-sum-up",
    "Read and sum up",
    "Paste any text. It gives back the main points, what to do, and a deadline when there is one.",
    {
      inputs: [{ name: "text", label: "Text to read", type: "text", required: true }],
      steps: [
        step("s1", "brain", "Find the points", {
          prompt:
            "List the main points, every task with who does it, and any date. Say so when there is none.",
          data: "{{input.text}}",
          output: { points: "list", tasks: "list", deadline: "text" },
        }),
        step("s2", "notify", "Show it", { title: "Summed up", text: "{{steps.s1}}" }),
      ],
    },
  ),
  template(
    "every-item",
    "Same thing for every item",
    "Give a list, one per line. FRIDAY works on each one and tells you when all are done.",
    {
      inputs: [
        { name: "items", label: "Items", type: "list", required: true, help: "One per line." },
        { name: "job", label: "What to do with each", type: "text", required: true },
      ],
      steps: [
        step("s1", "for-each", "Each item", {
          items: "{{input.items}}",
          limit: 20,
          steps: [
            step("s2", "brain", "Work on it", {
              prompt: "{{input.job}}",
              data: "{{item}}",
              output: { result: "text" },
            }),
          ],
        }),
        step("s3", "notify", "Tell me", {
          title: "{{steps.s1.count}} done",
          text: "{{steps.s1.results}}",
        }),
      ],
    },
  ),
  template(
    "ask-then-act",
    "Ask me, then act",
    "Asks one question, does one thing on yes and another on no. Put your own steps on each side.",
    {
      steps: [
        step("s1", "ask", "Go on?", { question: "Shall I go on?", fields: [] }),
        step("s2", "branch", "Yes or no", {
          if: { value: "{{steps.s1.answer}}", op: "yes" },
          then: [step("s3", "notify", "On yes", { title: "Going on", text: "" })],
          else: [step("s4", "stop", "On no", { message: "Left as it is.", as: "done" })],
        }),
      ],
    },
  ),
  template(
    "new-file",
    "When a file arrives",
    "Starts on a new file in a folder you shared, and tells you its name. Put the real work between.",
    {
      triggers: [{ kind: "file", folder: "downloads", pattern: "*.pdf", quietSeconds: 30 }],
      steps: [
        step("s1", "notify", "Name it", {
          title: "New file: {{trigger.name}}",
          text: "{{trigger.file}}",
        }),
      ],
    },
  ),
];
