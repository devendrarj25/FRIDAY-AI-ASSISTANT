// @vitest-environment jsdom
/**
 * The Brain page as the owner uses it: the rule book (write, place, order, switch, test, ready-made, import, the custom
 * instructions of Settings in the same list), what waits for him, what FRIDAY learned, roles and schedule, her honest
 * self-review, and the log. Every press ends in a change of the store, a notice or a disabled reason.
 */
import { act, createElement } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { BrainPage } from "../../src/components/friday/brain/BrainPage";
import { OwnerQuestionHost } from "../../src/components/friday/OwnerQuestionHost";
import { ShellPresenceContext } from "../../src/components/friday/shell-presence";
import { brain } from "../../src/lib/friday/brain-engine";
import { identity } from "../../src/lib/friday/brain/identity";
import { brainKnowledge } from "../../src/lib/friday/brain/knowledge-base";
import { orderedRules, READY_RULES } from "../../src/lib/friday/brain/rule-book";
import { memory } from "../../src/lib/friday/self/memory-engine";
import { memoryRows } from "../../src/components/friday/memory/memory-rows";
import { applyFix, reviewNow } from "../../src/lib/friday/self/self-review";
import { click, mountInRouter, settle } from "./helpers/dom-mount";

beforeAll(async () => {
  const holder = globalThis as { ResizeObserver?: unknown };
  holder.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  window.scrollTo = () => undefined;
  Element.prototype.scrollIntoView ??= () => undefined;
  await import("../../src/components/friday/OwnerQuestionDialog");
});

let said: string[] = [];
let undo: (() => void) | undefined;
beforeEach(() => {
  identity.resetForTests();
  brainKnowledge.resetForTests();
  memory.resetForTests();
  said = [];
  undo = undefined;
  for (const kind of ["success", "error", "info"] as const)
    vi.spyOn(toast, kind).mockImplementation(((message: string, options?: { action?: unknown }) => {
      said.push(`${kind}: ${message}`);
      undo = (options?.action as { onClick?: () => void } | undefined)?.onClick;
      return "";
    }) as never);
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

const text = (node: Element | null | undefined) =>
  (node?.textContent ?? "").replace(/\s+/g, " ").trim();
const button = (name: string | RegExp, root: ParentNode = document) =>
  [...root.querySelectorAll("button")].find((b) =>
    [text(b), b.getAttribute("aria-label") ?? ""].some((n) =>
      typeof name === "string" ? n === name : name.test(n),
    ),
  ) ?? null;
const field = <T extends Element>(label: string, root: ParentNode = document): T => {
  const byName = root.querySelector<T>(`[aria-label="${label}"]`);
  if (byName) return byName;
  const tag = [...root.querySelectorAll("label")].find((l) => text(l).startsWith(label));
  const inside = tag?.querySelector<T>("input,select,textarea");
  return (inside ?? document.getElementById(tag?.getAttribute("for") ?? "")) as unknown as T;
};
async function fill(node: HTMLElement, value: string) {
  const proto =
    node instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement
      : node instanceof HTMLSelectElement
        ? HTMLSelectElement
        : HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto.prototype, "value")!.set!.call(node, value);
    node.dispatchEvent(
      new Event(node instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }),
    );
  });
}
async function until(ready: () => unknown, what: string) {
  for (let i = 0; i < 150; i += 1) {
    if (ready()) return;
    await act(async () => {
      await new Promise((next) => setTimeout(next, 20));
    });
  }
  throw new Error(`${what} did not happen: ${text(document.body).slice(0, 1500)}`);
}
const open = async (at: string) => {
  const view = await mountInRouter(
    createElement(
      ShellPresenceContext.Provider,
      { value: true },
      createElement(BrainPage),
      createElement(OwnerQuestionHost),
    ),
    at,
  );
  await settle(4);
  return view;
};
const panel = () => document.getElementById("brain-panel")!;
const dialog = () => document.querySelector('[role="dialog"],[role="alertdialog"]');
const own = () => identity.getSnapshot().rules.filter((rule) => rule.source !== "seed");
const numberOf = (id: string) => orderedRules().findIndex((rule) => rule.id === id) + 1;

describe("the rule book on the page", () => {
  it("writes a rule for one kind of work and shows it with its place", async () => {
    const view = await open("/brain?section=rules");
    await click(button("New rule"));
    await until(() => field("What FRIDAY should do"), "the form");
    expect(button("Add rule")).toHaveProperty("disabled", true);
    await fill(field("What FRIDAY should do"), "Write the test first");
    await fill(field("Applies to", dialog()!), "work");
    await fill(field("Kind of work"), "coding");
    expect(text(dialog())).toContain("Only for coding: Write the test first");
    await click(button("Add rule"));
    await until(() => own().length === 1, "the rule");
    expect(own()[0]).toMatchObject({ scope: { kind: "work", work: "coding" }, enabled: true });
    await until(() => !dialog(), "the sheet closed");
    expect(text(panel())).toContain("Write the test first");
    expect(said.at(-1)).toContain("Rule added");
    await act(async () => undo?.());
    expect(own()).toHaveLength(0);
    await view.unmount();
  });

  it("refuses a secret and an app without a name, and says why in the form", async () => {
    const view = await open("/brain?section=rules");
    await click(button("New rule"));
    await fill(field("What FRIDAY should do"), "my password is hunter2secret");
    await click(button("Add rule"));
    expect(text(document.querySelector('[role="alert"]'))).toMatch(/private/);
    await fill(field("What FRIDAY should do"), "Give the formula");
    await fill(field("Applies to", dialog()!), "app");
    await click(button("Add rule"));
    expect(text(document.querySelector('[role="alert"]'))).toMatch(/Name the app/);
    expect(own()).toHaveLength(0);
    await view.unmount();
  });

  it("switches, moves, filters and removes with a question and a way back", async () => {
    const rule = identity.addRule("Emoji only in chat.");
    const view = await open("/brain?section=rules");
    await click(button(`Turn off rule ${numberOf(rule.id)}`));
    expect(own()[0]!.enabled).toBe(false);
    const at = numberOf(rule.id);
    await click(button(`Move rule ${at} up`));
    expect(numberOf(rule.id)).toBe(at - 1);
    await fill(field("Search rules"), "emoji");
    await until(
      () => text(panel()).includes("No.") && !text(panel()).includes("highest authority"),
      "the filter",
    );
    expect(button(`Move rule ${at - 1} up`)).toHaveProperty("disabled", true);
    await click(button(`Remove rule ${at - 1}`));
    await until(() => dialog(), "the question");
    await click(button("Cancel", dialog()!));
    expect(own()).toHaveLength(1);
    await click(button(`Remove rule ${at - 1}`));
    await until(() => dialog(), "the question again");
    await click(button("Remove", dialog()!));
    await until(() => own().length === 0, "the removal");
    await act(async () => undo?.());
    expect(own()[0]).toMatchObject({ id: rule.id, enabled: false });
    await view.unmount();
  });

  it("opens a rule from its address, saves a change, and says when the rule is gone", async () => {
    const rule = identity.addRule("Keep mails short.");
    const view = await open(`/brain?section=rules&item=${rule.id}`);
    expect(text(dialog())).toContain(`Rule ${numberOf(rule.id)}`);
    await fill(field("What FRIDAY should do"), "Keep mails under six lines.");
    await click(button("Save", dialog()!));
    expect(own()[0]!.text).toBe("Keep mails under six lines.");
    await until(() => !dialog(), "the sheet closed");
    await view.go("/brain", { section: "rules", item: "rule-gone" });
    await until(() => text(panel()).includes("not in the book any more"), "the notice");
    await view.unmount();
  });

  it("a built-in rule opens without a text field and offers a copy of one's own", async () => {
    const seed = orderedRules()[0]!;
    const view = await open(`/brain?section=rules&item=${seed.id}`);
    expect(dialog()!.querySelector("textarea")).toBeNull();
    expect(button("Remove", dialog()!)).toBeNull();
    await click(button("Make my own copy"));
    await until(() => dialog()?.querySelector("textarea"), "the form with its words");
    const box = dialog()!.querySelector("textarea")!;
    expect(box.value).toBe(seed.text);
    await fill(box, "Do what he asks, and warn him once.");
    await click(button("Add rule"));
    expect(own()).toHaveLength(1);
    expect(identity.getSnapshot().rules.find((r) => r.id === seed.id)!.enabled).toBe(false);
    await view.unmount();
  });

  it("shows the custom instructions of Settings as one store and makes rules of their lines", async () => {
    identity.updateProfile({ customInstructions: "Always answer in Hinglish.\nNever use tables." });
    const view = await open("/brain?section=rules");
    expect(text(panel())).toContain("Always answer in Hinglish.");
    await click(button("Edit Custom instructions"));
    await until(() => dialog(), "the sheet");
    await fill(field("Custom instructions"), "Always answer in Hinglish.\nNever use tables here.");
    expect(button("Make rules of the lines")).toHaveProperty("disabled", true);
    await click(button("Save", dialog()!));
    expect(identity.getSnapshot().profile.customInstructions).toContain("tables here");
    await until(() => !dialog(), "the sheet closed");
    await click(button("Edit Custom instructions"));
    await until(() => dialog(), "the sheet again");
    await click(button("Make rules of the lines"));
    await until(() => button("Make rules"), "the question");
    await click(button("Make rules"));
    await until(() => own().length === 2, "the rules");
    expect(identity.getSnapshot().profile.customInstructions).toBe("");
    await act(async () => undo?.());
    expect(own()).toHaveLength(0);
    expect(identity.getSnapshot().profile.customInstructions).toContain("tables here");
    await view.unmount();
  });

  it("tests a sentence and answers yes or no with the reason for every rule", async () => {
    identity.addRule("Write the test first.", { scope: { kind: "work", work: "coding" } });
    const view = await open("/brain?section=rules&status=try");
    await fill(field("Sentence to test"), "is code ka bug theek karo");
    await until(() => text(panel()).includes("Write the test first."), "the verdicts");
    expect(text(panel())).toContain("The sentence is about coding.");
    await fill(field("Sentence to test"), "tell me a joke");
    await click(
      button(/^Do not hold/) ??
        [...document.querySelectorAll('[role="tab"]')].find((t) => /^Do not hold/.test(text(t)))!,
    );
    await until(() => text(panel()).includes("The sentence is not about coding."), "the no");
    await view.unmount();
  });

  it("takes a ready-made rule and shows it as taken", async () => {
    const ready = READY_RULES[0]!;
    const view = await open("/brain?section=rules&status=ready");
    expect(text(panel())).toContain(ready.text);
    await click(button(`Take ${ready.name}`));
    expect(own()[0]).toMatchObject({ text: ready.text, from: ready.id });
    await until(() => button(`Open ${ready.name}`), "the taken mark");
    await view.unmount();
  });

  it("reads rules out of a file after a yes; they arrive switched off and ticked", async () => {
    const view = await open("/brain?section=rules");
    const input = document.querySelector<HTMLInputElement>('input[aria-label="Rules file"]')!;
    const file = new File(["# Rules\n- Keep replies short.\n- Use metric units."], "rules.md");
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await until(() => button("Take them"), "the question");
    expect(text(dialog())).toContain("Keep replies short.");
    await click(button("Take them"));
    await until(() => own().length === 2, "the rules");
    expect(own().every((rule) => !rule.enabled)).toBe(true);
    await until(() => text(panel()).includes("2 selected"), "the ticks");
    await click(button("Turn on", panel()));
    expect(own().every((rule) => rule.enabled)).toBe(true);
    await view.unmount();
  });
});

describe("what waits for the owner", () => {
  it("a proposed rule and a memory question stand on top, and the press settles them", async () => {
    identity.addRule("Always add the total.", { source: "self" });
    brainKnowledge.remember({
      kind: "preference",
      title: "Tea in the evening",
      body: "I like tea at six in the evening.",
      source: "test",
      requestPermanent: true,
      reason: "it is personal",
    });
    const view = await open("/brain");
    const strip = document.querySelector('[aria-label="Needs attention"]')!;
    expect(text(strip)).toContain("New rule? Always add the total.");
    expect(text(strip)).toContain("Remember for good: Tea in the evening");
    await click(button("Approve", strip));
    expect(own()[0]!.approved).toBe(true);
    await click(button("Look", document.querySelector('[aria-label="Needs attention"]')!));
    await until(() => text(panel()).includes("Awaiting your consent"), "Knowledge");
    await click(button("Remember it: Tea in the evening"));
    expect(brainKnowledge.getSnapshot().consent).toHaveLength(0);
    expect(brainKnowledge.getSnapshot().entries[0]!.permanent).toBe(true);
    await view.unmount();
  });
});

describe("the other tabs", () => {
  it("lists all that was learned, past sixty, and forgets after a yes", async () => {
    for (let n = 0; n < 70; n += 1)
      brainKnowledge.remember({
        kind: "knowledge",
        title: `Fact number ${n} zebra`,
        body: `Body of ${n} with its own words ${n * 7}`,
        source: "test",
      });
    const total = brainKnowledge.getSnapshot().entries.length;
    expect(total).toBeGreaterThan(60);
    const view = await open("/brain?section=knowledge");
    await click(button(`Show all ${total}`));
    expect(panel().querySelectorAll("tbody tr")).toHaveLength(total);
    await click(button("Forget Fact number 3 zebra"));
    await until(() => dialog(), "the question");
    await click(button("Forget", dialog()!));
    await until(() => brainKnowledge.getSnapshot().entries.length === total - 1, "forgetting");
    await view.unmount();
  });

  it("pauses a role, flips a job, and keeps every brain switch", async () => {
    const view = await open("/brain?section=roles");
    const before = { ...brain.getSnapshot().agentsEnabled };
    const pause = button(/^(?:Pause|Activate) /)!;
    await click(pause);
    expect(brain.getSnapshot().agentsEnabled).not.toEqual(before);
    await click(button(/^(?:Pause|Activate) /));
    expect(brain.getSnapshot().agentsEnabled).toEqual(before);
    const job = brain.getSnapshot().schedule[3]!;
    await click(panel().querySelector(`[role="switch"][aria-label="${job.title}"]`));
    expect(brain.getSnapshot().schedule[3]!.enabled).toBe(!job.enabled);
    await click(panel().querySelector(`[role="switch"][aria-label="${job.title}"]`));

    await view.go("/brain", { section: "personality" });
    for (const label of [
      "Confirm important changes",
      "Learn from conversations",
      "Multi-model answers",
      "Use knowledge base",
      "Use project memory",
      "Spoken replies",
      "Propose improvements",
      "Check updates on startup",
    ])
      expect(panel().querySelector(`[role="switch"][aria-label="${label}"]`), label).not.toBeNull();
    const was = brain.getSnapshot().settings.multiModel;
    const toggle = () => panel().querySelector('[role="switch"][aria-label="Multi-model answers"]');
    await click(toggle());
    expect(brain.getSnapshot().settings.multiModel).toBe(!was);
    await click(toggle());
    await view.unmount();
  });

  it("counts the same memories as the Memory page", async () => {
    const view = await open("/brain");
    const rows = memoryRows(memory.getSnapshot().items, brain.getSnapshot().memory);
    const tile = [...document.querySelectorAll("button")].find((b) =>
      b.getAttribute("aria-label")?.startsWith("Memories:"),
    );
    expect(rows.length).toBeGreaterThan(memory.getSnapshot().items.length);
    expect(tile?.getAttribute("aria-label")).toMatch(
      new RegExp(`^Memories: ${rows.length}, ${rows.filter((row) => row.pinned).length} pinned`),
    );
    expect(text(panel())).toContain(`Memory records: ${rows.length}`);
    await view.unmount();
  });

  it("Back returns to the tab before", async () => {
    const view = await open("/brain");
    await click(document.getElementById("brain-tab-log"));
    await until(() => text(panel()).includes("Brain log"), "the log");
    await click(document.getElementById("brain-tab-improve"));
    await until(() => text(panel()).includes("Self-improvement"), "Improve");
    for (const part of [
      "Learning signal",
      "Skill forge",
      "Also push to GitHub",
      "Startup update flow",
    ])
      expect(text(panel())).toContain(part);
    await view.go("/brain", { section: "log" });
    expect(text(panel())).toContain("Brain log");
    await view.unmount();
  });
});

describe("self-review", () => {
  const usage = async () => ({ reliability: { "tools/a/b#read": { state: "cooling" } } });

  it("finds only what is there, with its numbers, and names a paused tool", async () => {
    expect(await reviewNow({ usage: async () => null })).toEqual([]);
    const found = await reviewNow({ usage });
    expect(found.map((row) => row.key)).toEqual(["tools-failing"]);
    expect(found[0]!.rationale).toContain("b › read");
  });

  it("a yes backs memory up for real, and the finding is gone afterwards", async () => {
    for (let n = 0; n < 12; n += 1)
      memory.remember({
        tier: "semantic",
        title: `Item ${n} about topic ${n * 13}`,
        text: `Separate words number ${n * 17} for this record alone`,
        source: "user",
      });
    const keys = async () => (await reviewNow({ usage: async () => null })).map((row) => row.key);
    expect(await keys()).toContain("memory-backup");
    const out = await applyFix("back-up-memory");
    expect(out).toMatchObject({ ok: true });
    expect(memory.lastBackupAt()).not.toBeNull();
    expect(await keys()).not.toContain("memory-backup");
  });

  it("the button says when nothing is wrong, and never invents a suggestion", async () => {
    const view = await open("/brain");
    await click(button("Self-review"));
    await until(() => said.length > 0, "the answer");
    expect(brain.getSnapshot().suggestions.filter((row) => !row.key)).toEqual([]);
    await view.unmount();
  });

  it("a dismissed finding stays away while nothing changes", async () => {
    identity.updateProfile({ customInstructions: "Always be brief. ".repeat(40) });
    await brain.propose();
    const row = () => brain.getSnapshot().suggestions.find((s) => s.key === "instructions-long");
    expect(row()?.state).toBe("pending");
    await brain.resolveSuggestion(row()!.id, false);
    await brain.propose();
    expect(row()?.state).toBe("dismissed");
    identity.updateProfile({ customInstructions: "" });
    await brain.propose();
    expect(row()).toBeUndefined();
  });
});
