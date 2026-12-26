// @vitest-environment jsdom
/**
 * Self-Management, pressed: five sections and their parts from the address, an approval that asks twice when the last
 * Brain check got worse, proposals, a trial on a copy, the policy, the ledger, and FRIDAY's own source.
 */
import { act, createElement } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SelfPage } from "../../src/components/friday/self/SelfPage";
import {
  SELF_ADDRESS,
  SELF_PARTS,
  selfPartOf,
} from "../../src/lib/friday/self-management-sections";
import { autonomousCore } from "../../src/lib/friday/self/autonomous-core";
import { autonomy } from "../../src/lib/friday/self/autonomy";
import * as bank from "../../src/lib/friday/self/bank-history";
import { devPipeline, type DevRun } from "../../src/lib/friday/self/dev-pipeline";
import { governance } from "../../src/lib/friday/self/governance";
import { self, type Proposal } from "../../src/lib/friday/self/self-manager";
import { ledger } from "../../src/lib/friday/self/task-ledger";
import { click } from "./helpers/dom-mount";
import {
  button,
  dialog,
  fill,
  hearToasts,
  openPage,
  preparePage,
  textOf,
  until,
} from "./helpers/press-page";

let said: string[] = [];
beforeAll(preparePage);
beforeEach(() => {
  said = hearToasts();
  governance.resetForTests();
  autonomy.reset();
  vi.spyOn(autonomousCore, "start").mockImplementation(() => undefined);
});
afterEach(async () => {
  // A question a failed test left open must not stand over the next one.
  while (dialog() && button("Cancel", dialog()!)) await click(button("Cancel", dialog()!));
  vi.restoreAllMocks();
  document.body.innerHTML = "";
  delete (window as { friday?: unknown }).friday;
});

const open = (part?: string, section = "health") =>
  openPage(
    createElement(SelfPage),
    `/self-management?section=${section}${part ? `&part=${part}` : ""}`,
  );
const panel = () => document.getElementById("self-management-panel")!;
const field = (label: string) => document.querySelector(`[aria-label="${label}"]`);
const answer = async (words: string) => {
  await until(dialog, "the question");
  await click(button(words, dialog()!));
};
const lines = () => said.map((line) => line.replace(/^\w+: /, ""));

describe("where everything stands", () => {
  it("every part of every section opens from its address and shows its panel", async () => {
    const shows: Record<string, string> = {
      diagnosis: "Last diagnosis",
      atlas: "Self Atlas",
      source: "My own source",
      proposals: "Improvements FRIDAY proposes",
      develop: "Brain & core development",
      lifecycles: "Lifecycles",
      approvals: "This week's approvals",
      policy: "Autonomy & policy",
      core: "Background work",
      check: "Brain check",
      abilities: "What I can read and make",
      models: "Finding memories",
      mine: "My tasks",
      training: "Outside benchmarks",
      map: "Application map",
      tasks: "Durable work",
      brain: "Brain internals",
    };
    const keys: string[] = [];
    for (const [section, parts] of Object.entries(SELF_PARTS))
      for (const { key } of parts) {
        keys.push(key);
        const view = await open(key, section);
        expect(textOf(panel()), `${section}/${key}`).toContain(shows[key]);
        await view.unmount();
      }
    expect(new Set(keys).size, "a part name stands for one place").toBe(keys.length);
  });

  it("an address with an unknown part opens the section's first", () => {
    expect(selfPartOf("tests", "nope")).toBe("check");
    expect(selfPartOf("tests", "policy")).toBe("check");
    expect(SELF_ADDRESS.parse({ section: "autonomy", part: "policy" })).toMatchObject({
      section: "autonomy",
      part: "policy",
    });
  });

  it("the tabs, the parts and a health tile lead to each other", async () => {
    const view = await open();
    await click(document.getElementById("self-management-tab-tests"));
    expect(textOf(panel())).toContain("Brain check");
    await click(button("Training", panel()));
    expect(textOf(panel())).toContain("Local fine-tune");
    await click(button(/^Task health/));
    expect(textOf(panel())).toContain("Task ledger");
    await view.unmount();
  });
});

describe("a yes at the gate", () => {
  const file = (kind: "code-change" | "repair") => {
    const apply = vi.fn(async () => ({ ok: true, detail: "done" }));
    const done = governance.submit({
      kind,
      title: "Change the router",
      rationale: "It is slow",
      risk: "risky",
      apply,
    });
    return { apply, done };
  };
  const waits = () =>
    until(() => governance.getSnapshot().items[0]?.stage === "waiting-approval", "the gate");

  it("is named on top of every tab and runs the work once allowed", async () => {
    const { apply, done } = file("repair");
    await waits();
    const view = await open("policy", "autonomy");
    await click(button("Answer"));
    expect(textOf(panel())).toContain("Change the router");
    await click(button("Allow: Change the router"));
    await act(async () => void (await done));
    expect(apply).toHaveBeenCalledTimes(1);
    expect(lines()).toContain("Allowed: Change the router");
    await view.unmount();
  });

  it("asks again before a change of FRIDAY herself when her last check got worse", async () => {
    vi.spyOn(bank, "latestRegressions").mockReturnValue(["memory-recall"]);
    const { apply, done } = file("code-change");
    await waits();
    const view = await open("approvals", "autonomy");
    await click(button("Allow: Change the router"));
    await until(dialog, "the second question");
    expect(textOf(dialog())).toContain("memory-recall");
    await click(button("Cancel", dialog()!));
    expect(governance.getSnapshot().items[0]!.stage).toBe("waiting-approval");
    expect(apply).not.toHaveBeenCalled();
    await click(button("Reject: Change the router"));
    await act(async () => void (await done));
    expect(governance.getSnapshot().items[0]!.stage).toBe("rejected");
    await until(() => button("Clear settled"), "the record");
    await click(button("Clear settled"));
    await answer("Clear settled");
    await until(() => governance.getSnapshot().items.length === 0, "the clearing");
    await view.unmount();
  });
});

describe("improvements", () => {
  const proposal: Proposal = {
    id: "growth:failure-pattern",
    kind: "growth",
    title: "Learn from failures",
    rationale: "Two failed",
    risk: "safe",
    evidence: "2 failed tasks",
    state: "open",
  };

  it("Start begins the work and shows it, Dismiss takes it away", async () => {
    const real = self.getSnapshot();
    vi.spyOn(self, "getSnapshot").mockReturnValue({ ...real, proposals: [proposal] });
    const grow = vi.spyOn(self, "grow").mockReturnValue("t" as never);
    const dismiss = vi.spyOn(self, "dismiss").mockImplementation(() => undefined);
    const view = await open("proposals", "improvements");
    await click(button("Dismiss: Learn from failures"));
    expect(dismiss).toHaveBeenCalledWith(proposal.id);
    await click(button("Start: Learn from failures"));
    expect(grow).toHaveBeenCalledWith(proposal);
    expect(textOf(panel())).toContain("Lifecycles");
    await view.unmount();
  });

  it("a diff is tried through FRIDAY's own box, never the browser's, and the result is said", async () => {
    const run: DevRun = {
      id: "dev-1",
      request: "make voice faster",
      createdAt: 1,
      updatedAt: 1,
      state: "blocked",
      areas: [],
      evidence: [],
      plan: ["read", "change"],
      summary: "Needs a diff",
      stages: [],
    };
    vi.spyOn(devPipeline, "getSnapshot").mockReturnValue({ runs: [run], busy: false });
    const tried = vi
      .spyOn(devPipeline, "tryOnCopy")
      .mockResolvedValue({ ok: false, detail: "Two tests fail with it" });
    const view = await open("develop", "improvements");
    await click(button("Try on a copy"));
    await until(dialog, "the box");
    const box = dialog()!.querySelector("textarea");
    await fill(box, "hello");
    await click(button("Try it", dialog()!));
    expect(textOf(dialog())).toContain("Paste a unified diff.");
    expect(tried).not.toHaveBeenCalled();
    await fill(box, "--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-a\n+b");
    await click(button("Try it", dialog()!));
    await until(() => said.length, "the result");
    expect(tried).toHaveBeenCalledWith("dev-1", expect.stringContaining("+++ b/x.ts"));
    expect(said).toEqual(["error: Two tests fail with it"]);
    await view.unmount();
  });
});

describe("autonomy", () => {
  it("every switch has a name and writes the store; a number is kept whole", async () => {
    const view = await open("policy", "autonomy");
    const switches = [...panel().querySelectorAll('[role="switch"]')];
    expect(switches).toHaveLength(9);
    for (const one of switches) expect(one.getAttribute("aria-label")).toBeTruthy();
    const before = autonomy.getSnapshot().sandboxRequired;
    await click(field("Sandbox required"));
    expect(autonomy.getSnapshot().sandboxRequired).toBe(!before);
    const idle = field("Idle cycle (minutes)") as HTMLInputElement;
    // "3" on the way to "30" is under the smallest value: it must not turn into 5, then 50.
    await fill(idle, "3");
    expect(idle.value).toBe("3");
    await fill(idle, "30");
    await act(async () => idle.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    expect(autonomy.getSnapshot().idleCycleMinutes).toBe(30);
    await fill(idle, "9999");
    await act(async () => idle.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    expect(autonomy.getSnapshot().idleCycleMinutes).toBe(240);
    await click(button("Defaults"));
    await answer("Reset");
    await until(() => autonomy.getSnapshot().sandboxRequired === before, "the reset");
    expect(autonomy.getSnapshot().idleCycleMinutes).not.toBe(240);
    await view.unmount();
  });

  it("Stop everything is said on top with the way back", async () => {
    autonomy.update({ halted: true });
    const view = await open();
    await click(button("Resume FRIDAY"));
    expect(autonomy.getSnapshot().halted).toBe(false);
    await view.unmount();
  });
});

describe("the ledger", () => {
  it("narrows, cancels one, and clears the finished only after a yes", async () => {
    ledger.clearHistory();
    await ledger.run({ kind: "repair", title: "Fix the ear" }, async () => "ok").promise;
    await ledger
      .run({ kind: "repair", title: "Fix the eye" }, async () => {
        throw new Error("no lens");
      })
      .promise.catch(() => undefined);
    const held = ledger.run(
      { kind: "upgrade", title: "Long job" },
      (ctx) =>
        new Promise((_, stop) =>
          ctx.signal.addEventListener("abort", () => stop(new Error("cancelled by user"))),
        ),
    );
    held.promise.catch(() => undefined);
    const view = await open("tasks", "ledger");
    const rows = () => [...panel().querySelectorAll("tbody tr")].map(textOf);
    await click(button("Failed (1)"));
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toContain("no lens");
    await click(button(/^All \(/));
    await click(button("Cancel: Long job"));
    await until(() => ledger.get(held.id)?.status === "cancelled", "the cancel");
    await click(button("Clear history", panel()));
    await answer("Clear history");
    await until(() => ledger.list().length === 0, "the clearing");
    await view.unmount();
  });
});

describe("her own source", () => {
  it("a check that fails names what failed, not only that it did", async () => {
    (window as { friday?: unknown }).friday = {
      selfApply: async () => ({ ok: true }),
      selfState: async () => ({ pending: [], index: null, busy: false }),
      selfVerify: async () => ({
        ok: false,
        checks: [
          { id: "sandbox", label: "Sandbox", ok: true, detail: "3 files" },
          { id: "syntax", label: "Syntax", ok: false, detail: "a.cjs line 3" },
        ],
      }),
    };
    const view = await open("source");
    await click(button("Verify workspace"));
    await until(() => said.length, "the result");
    expect(said).toEqual(["error: 1/2 check(s) passed"]);
    const list = field("The last verification")!;
    expect([...list.querySelectorAll("li")].map(textOf)).toEqual([
      "failedSyntax · a.cjs line 3",
      "okSandbox · 3 files",
    ]);
    await view.unmount();
  });

  it("browses, searches and reads a file; the maintenance buttons are off without the desktop", async () => {
    const plain = await open("source");
    expect(button("Rebuild index")?.hasAttribute("disabled")).toBe(true);
    expect(textOf(panel())).toContain("Self-maintenance needs the desktop app");
    await plain.unmount();

    (window as { friday?: unknown }).friday = {
      selfListSource: async (path: string) => ({
        ok: true,
        path,
        entries: [
          { name: "src", path: "src", kind: "dir", readable: true },
          { name: "logo.png", path: "logo.png", kind: "file", readable: false },
        ],
      }),
      selfSearchSource: async (query: string) => ({
        ok: true,
        query,
        scanned: 9,
        truncated: false,
        matches: [{ path: "src/a.ts", line: 3, text: "const ear = 1;" }],
      }),
      selfReadSource: async (path: string) =>
        path === "src/a.ts"
          ? { ok: true, path, size: 1, modifiedAt: 1, lines: 1, text: "const ear = 1;" }
          : { ok: false, error: "not found" },
    };
    const view = await open("source");
    await click(button("Browse"));
    await until(() => button("logo.png"), "the folder");
    expect(button("logo.png")!.hasAttribute("disabled")).toBe(true);
    await fill(field("Search her own source"), "ear");
    await click(button("Search", panel()));
    await until(() => button(/^src\/a\.ts:3/), "the hit");
    await click(button(/^src\/a\.ts:3/));
    await until(() => panel().querySelector("pre"), "the file");
    expect(textOf(panel().querySelector("pre"))).toBe("const ear = 1;");
    await view.unmount();
  });
});
