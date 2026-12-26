import { describe, expect, it } from "vitest";
import {
  checkPlaybook,
  normalizeWorkflowSteps,
  playbookMayRun,
} from "../../src/lib/friday/brain/workflow-forge";

/** Seven steps of a desk day: a move with its way back, drafts, and one send that waits for a yes. */
const PLAYBOOK = [
  {
    id: "s1",
    label: "Move Downloads and Desktop files into a dated folder",
    kind: "note",
    ref: "move-dated-folder",
    risk: "write",
    postcondition: "Each file is in the dated folder and still exists.",
    undo: "Move the files back to the folder they came from.",
  },
  {
    id: "s2",
    label: "Summarise the folder and propose renames",
    kind: "note",
    ref: "summarise-folder",
    risk: "safe",
    postcondition: "A list of names is written and no file is removed.",
  },
  {
    id: "s3",
    label: "Prepare meeting notes from the next event",
    kind: "note",
    ref: "meeting-notes",
    risk: "safe",
    postcondition: "The note names the next event and stays local.",
  },
  {
    id: "s4",
    label: "Draft the message and do not send it",
    kind: "note",
    ref: "draft-message",
    risk: "write",
    postcondition: "A draft exists and was not sent.",
  },
  {
    id: "s5",
    label: "Send the draft after approval",
    kind: "note",
    ref: "send-after-approval",
    risk: "write",
    postcondition: "The draft was sent only after the owner approved it.",
  },
  {
    id: "s6",
    label: "Write reminders and the day plan",
    kind: "note",
    ref: "day-plan",
    risk: "safe",
    postcondition: "The plan lists the open tasks for the day.",
  },
  {
    id: "s7",
    label: "Add one hisab line from the receipt",
    kind: "note",
    ref: "hisab-line",
    risk: "write",
    postcondition: "One ledger line was added and the receipt text stays data.",
  },
];

describe("daily desk playbooks", () => {
  it("moves with an undo, never deletes, and sends only after approval", () => {
    const steps = normalizeWorkflowSteps(PLAYBOOK);
    expect(steps.map((step) => step.id)).toEqual(["s1", "s2", "s3", "s4", "s5", "s6", "s7"]);
    expect(checkPlaybook(steps)).toEqual({ ok: true, reasons: [] });
    expect(steps[0]?.undo).toMatch(/Move the files back/);
    expect(steps[4]?.risk).toBe("write");
    expect(steps[4]?.approvesSelf).toBeUndefined();
    const broken = checkPlaybook([
      {
        id: "bad",
        label: "Delete the downloads",
        kind: "note",
        ref: "delete",
        risk: "write",
        postcondition: "The files are gone.",
      },
    ]);
    expect(broken.ok).toBe(false);
    expect(broken.reasons).toContain("bad:delete");
  });

  it("checks every step, refuses a delete at Full, and still waits before a send", () => {
    const steps = normalizeWorkflowSteps(PLAYBOOK);
    expect(steps.every((step) => step.postcondition && step.postcondition.length > 0)).toBe(true);
    expect(steps[0]?.postcondition).toMatch(/still exists/);
    expect(steps[1]?.postcondition).toMatch(/no file is removed/);
    expect(steps[3]?.postcondition).toMatch(/not sent/);
    expect(steps[4]?.postcondition).toMatch(/approved/);
    expect(steps[0]?.undo).toMatch(/back/);
    expect(playbookMayRun(steps[0]!, "full", false)).toBe("run");
    expect(playbookMayRun(steps[0]!, "balanced", false)).toBe("ask");
    expect(playbookMayRun(steps[1]!, "balanced", false)).toBe("run");
    expect(playbookMayRun(steps[1]!, "strict", false)).toBe("ask");
    expect(playbookMayRun(steps[3]!, "full", false)).toBe("run");
    expect(playbookMayRun(steps[4]!, "full", false)).toBe("ask");
    expect(playbookMayRun(steps[4]!, "full", true)).toBe("refuse");
    const remove = {
      id: "rm",
      label: "Remove the file",
      kind: "note" as const,
      ref: "rm",
      risk: "write" as const,
      postcondition: "The file is gone.",
    };
    expect(checkPlaybook([remove]).reasons).toContain("rm:delete");
    expect(playbookMayRun(remove, "full", false)).toBe("refuse");
    const send = {
      id: "go",
      label: "Send the draft",
      kind: "note" as const,
      ref: "send",
      risk: "write" as const,
      approvesSelf: true,
      postcondition: "It went out.",
    };
    expect(checkPlaybook([send]).reasons).toContain("go:approval");
  });
});
