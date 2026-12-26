// @vitest-environment jsdom
/**
 * The Skills page as the owner uses it: a test that tells a missing value from a failure, the method of a written skill,
 * pasting a SKILL.md with Replace or Keep both, and what FRIDAY learned: trying, keeping and rolling back.
 */
import { act, createElement, type ComponentType } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ShellPresenceContext } from "../../src/components/friday/shell-presence";
import { renamed, shortName, slugOf } from "../../src/components/friday/skills/kept-skill";
import {
  learnedLines,
  skillMastery,
  triesOf,
} from "../../src/components/friday/skills/skill-model";
import { scriptWords } from "../../src/components/friday/skills/skill-test";
import type { SkillRow } from "../../src/lib/friday/brain/skill-router";
import { memory } from "../../src/lib/friday/self/memory-engine";
import { allSkills, getSkill, writeSkill } from "../../src/lib/friday/self/skill-loop";
import { SKILLS_ADDRESS } from "../../src/lib/friday/skills-sections";
import { Route } from "../../src/routes/skills";
import { click, mountInRouter, settle } from "./helpers/dom-mount";

const item = (id: string, over: Record<string, unknown> = {}) => ({
  id: `skills/custom/${id}`,
  tree: "skills",
  segment: "custom",
  origin: "app",
  name: id,
  version: "1",
  summary: `What ${id} does.`,
  description: `What ${id} does.`,
  category: "home",
  path: "",
  permissions: [],
  inputs: [],
  approvalPrompt: "",
  risk: "safe",
  enabled: true,
  configured: true,
  updatedAt: 0,
  phrases: [],
  aliases: [],
  needs: [],
  ...over,
});
const ITEMS = [
  item("paint", { name: "Paint", phrases: ["paint for a 4 by 3 m room"] }),
  item("report", { name: "Report", category: "work", origin: "workspace" }),
];
const row = (id: string, over: Partial<SkillRow>): Partial<SkillRow> => ({
  id,
  capabilityId: `skills/custom/${id}`,
  name: id,
  summary: "",
  category: "home",
  capabilities: [],
  risk: "safe",
  inputs: [],
  enabled: true,
  ...over,
});
const ROWS = [
  row("paint", {
    name: "Paint",
    kind: "code",
    params: {
      type: "object",
      properties: { area: { type: "number", description: "in square metres" } },
      required: ["area"],
    },
    examples: [{ input: { prompt: "paint for 20 square metres" } }],
    phrases: ["paint for {area}"],
  }),
  row("report", { name: "Report", kind: "instructions" }),
];

let calls: Record<string, ReturnType<typeof vi.fn>>;
let run: (id: string, input: Record<string, unknown>) => unknown;

function bridge() {
  run = () => ({ ok: true, value: { answer: "4 litres", litres: 4 }, ms: 12 });
  calls = {
    invokeToolPack: vi.fn(async (id: string, input: Record<string, unknown>) => run(id, input)),
    writeSkill: vi.fn(async (_skill: Record<string, unknown>, _how?: { replace?: boolean }) => ({
      ok: true,
      id: "skills/custom/weekly-report",
      name: "Weekly report",
      verification: { ok: true, waiting: true, reason: "Read it, then turn it on." },
    })),
  };
  const known: Record<string, unknown> = {
    isDesktop: true,
    // The memory of a test lives in this window only.
    memoryVault: undefined,
    listCapabilities: async () => ({ items: ITEMS, counts: {}, scannedAt: 1 }),
    listSkills: async () => ({ ok: true, skills: ROWS }),
    toolRuns: async () => [],
    toolUsage: async () => ({
      ok: true,
      total: 5,
      today: 0,
      toolkits: {
        "skills/custom/paint": { runs: 5, ok: 5, okPct: 100, lastAt: 1, avgMs: 3, actions: {} },
      },
      actions: {},
    }),
    ...calls,
  };
  (window as unknown as { friday?: unknown }).friday = new Proxy(known, {
    get: (target, key) => {
      if (typeof key !== "string") return undefined;
      if (key in target) return target[key];
      return /^on[A-Z]/.test(key) ? () => () => undefined : async () => null;
    },
    has: () => true,
  });
}

const Page = Route.options.component as ComponentType & { preload?: () => Promise<void> };

beforeAll(async () => {
  await Page.preload?.();
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  window.scrollTo = () => undefined;
});
afterEach(() => {
  document.body.innerHTML = "";
  delete (window as unknown as { friday?: unknown }).friday;
  for (const skill of allSkills()) memory.forget(skill.id);
});

const words = (node: Element | null = document.body) =>
  (node?.textContent ?? "").replace(/\s+/g, " ");
const button = (text: string, root: ParentNode = document.body) =>
  [...root.querySelectorAll("button")].find((b) => words(b).trim() === text) ?? null;
const named = (label: string, root: ParentNode = document) =>
  root.querySelector<HTMLElement>(`[aria-label="${label}"]`);
const panel = () => document.getElementById("skills-panel")!;
const until = async (ready: () => boolean) => {
  for (let i = 0; i < 40 && !ready(); i += 1) {
    await act(async () => {
      await new Promise((next) => setTimeout(next, 10));
    });
  }
  expect(ready()).toBe(true);
};
const type = async (field: HTMLElement | null, value: string) => {
  const proto =
    field instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(field, value);
    field!.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

async function open(search: Record<string, string> = {}) {
  bridge();
  const view = await mountInRouter(
    createElement(ShellPresenceContext.Provider, { value: true }, createElement(Page)),
    "/skills",
  );
  if (Object.keys(search).length) await view.go("/skills", search);
  await until(() => words(named("Skills at a glance")).includes("On2"));
  await settle(4);
  return view;
}

const teach = (goal: string, over: Partial<Parameters<typeof writeSkill>[0]> = {}) =>
  writeSkill({
    goal,
    steps: [
      { title: "Open", instruction: "Open the notes of the week." },
      { title: "Write", instruction: "Write one paragraph for each group." },
    ],
    origin: "owner-correction",
    verified: true,
    ...over,
  }).id!;

describe("the Skills page", () => {
  it("has its four sections, and says the kind and the level of a skill from its runs", async () => {
    const view = await open();
    expect(
      [...document.querySelectorAll('[id^="skills-tab-"]')].map((tab) => tab.id.slice(11)),
    ).toEqual(SKILLS_ADDRESS.sections.map((section) => section.key));
    await until(() => words(panel()).includes("Works it out"));
    expect(words(panel())).toMatch(/Method/);
    const { level, mastery } = skillMastery(
      { today: 0, toolkits: { x: { runs: 5, ok: 5, lastAt: 1, avgMs: 1, actions: {} } } },
      "x",
    );
    expect(words(panel())).toContain(`${level} · ${mastery}%`);
    // Parts of FRIDAY's own desk are named, and opened in chat.
    expect(words(panel())).toContain("more are part of FRIDAY's own desk");
    await view.unmount();
  });

  it("tells a missing value from a failure, and runs an example as it stands", async () => {
    const view = await open({ item: "skills/custom/paint" });
    await click(document.getElementById("skill-details-tab-test"));
    await settle(4);
    const sheet = () => named("Details of Paint")!;
    await until(() => Boolean(button("paint for 20 square metres", sheet())));
    // The sentence with a blank is no example: it would ask for the value again.
    expect(button("paint for {area}", sheet())).toBeNull();
    await click(button("paint for 20 square metres", sheet()));
    await settle(8);
    expect(calls["invokeToolPack"]).toHaveBeenLastCalledWith(
      "skills/custom/paint",
      { prompt: "paint for 20 square metres" },
      { allowDisabled: true, test: true, trigger: "page" },
    );
    expect(words(named("Test output"))).toMatch(/^ok.*4 litres/);

    run = () => ({ ok: false, refused: true, needsInput: ["area"], error: "How big is it?" });
    await click(button("Test selected", sheet()));
    await settle(8);
    expect(words(named("Test output"))).toMatch(
      /needs input.*How big is it\?.*It still needs: area/,
    );
    expect(words(named("Test output"))).not.toContain("failed");
    run = () => ({ ok: false, error: "it broke" });
    await click(button("Test selected", sheet()));
    await settle(8);
    expect(words(named("Test output"))).toMatch(/failed.*it broke/);
    await view.unmount();
  });

  it("opens a method part by part and runs a script of it with its words", async () => {
    bridge();
    const view = await open({ item: "skills/custom/report" });
    run = (_id, input) => {
      if (input["section"]) return { ok: true, value: { kind: "section", text: "The long part." } };
      if (input["script"]) return { ok: false, error: "it ended with code 2" };
      return {
        ok: true,
        value: {
          kind: "instructions",
          instructions: "# Report\n1. Read the notes.",
          left: ["Examples"],
          references: [],
          scripts: [{ path: "scripts/count.py", language: "python", risk: "safe", runnable: true }],
        },
      };
    };
    await until(() => Boolean(document.getElementById("skill-details-tab-method")));
    await click(document.getElementById("skill-details-tab-method"));
    await until(() => words(named("The method")).includes("Read the notes."));
    await click(button("Examples"));
    await settle(6);
    expect(words(named("Examples"))).toContain("The long part.");
    await type(named("Words after scripts/count.py"), 'a "two words"');
    await click(named("Run scripts/count.py"));
    await settle(6);
    expect(calls["invokeToolPack"]).toHaveBeenLastCalledWith(
      "skills/custom/report",
      { script: "scripts/count.py", args: ["a", "two words"] },
      { allowDisabled: true, test: true, trigger: "page" },
    );
    expect(words(named("scripts/count.py"))).toContain("it ended with code 2");
    await view.unmount();
  });

  it("takes a pasted SKILL.md, and asks Replace or Keep both when the name is taken", async () => {
    const view = await open({ section: "create" });
    await click(button("Paste a SKILL.md"));
    await settle(4);
    const text = "---\nname: weekly-report\ndescription: Weekly. Use on Friday.\n---\n1. Read.\n";
    await type(named("SKILL.md"), text);
    calls["writeSkill"]!.mockResolvedValueOnce({
      ok: false,
      exists: true,
      id: "skills/custom/weekly-report",
      name: "Weekly report",
      suggestedId: "skills/custom/weekly-report-2",
    } as never);
    await click(button("Check and add"));
    await settle(6);
    expect(words(document.querySelector('[role="dialog"]'))).toContain(
      "You already have a skill named Weekly report",
    );
    await click(button("Keep both"));
    await settle(8);
    const [first, second] = calls["writeSkill"]!.mock.calls;
    expect(first).toEqual([
      { kind: "instructions", skillMd: text, pasted: true },
      { replace: false },
    ]);
    expect((second![0] as { skillMd: string }).skillMd).toContain("name: weekly-report-2\n");
    expect(second![1]).toEqual({ replace: false });
    await view.unmount();
  });

  it("tries a candidate until it is in use, keeps it as a skill, and rolls a version back", async () => {
    const first = teach("write the weekly report from notes");
    const second = teach("write the weekly report from notes", {
      parentId: first,
      origin: "verified-run",
    });
    expect(getSkill(second)?.meta.status).toBe("candidate");
    const view = await open({ section: "learning" });
    const list = () => named("Learned skills")!;
    await until(() => words(list()).includes("Being tried"));
    const goal = "write the weekly report from notes";
    // It is no skill to keep before it worked.
    expect((named(`Keep ${goal}`) as HTMLButtonElement).disabled).toBe(true);
    for (const request of ["a report of the shop", "the monthly summary for me"]) {
      await type(named(`What you tried “${goal}” on`), request);
      await click(button("It worked", list()));
      await settle(4);
    }
    expect(getSkill(second)?.meta.status).toBe("active");
    expect(words(list())).toContain("In use now: passed held-out cases");
    await click(named(`Keep ${goal}`));
    await settle(8);
    const [kept] = calls["writeSkill"]!.mock.calls[0]!;
    expect((kept as { skillMd: string }).skillMd).toMatch(
      /name: write-the-weekly-report[\s\S]*1\. Open the notes of the week\./,
    );
    await click(named(`Roll back ${goal}`));
    await settle(4);
    expect(getSkill(first)?.meta.status).toBe("active");
    expect(getSkill(second)?.meta.status).toBe("quarantined");
    await view.unmount();
  });

  it("opens the skills of one level from Mastery", async () => {
    const view = await open({ section: "learning" });
    await until(() => Boolean(named("Skills by level")));
    const untrained = [...named("Skills by level")!.querySelectorAll("button")].find((b) =>
      words(b).startsWith("Untrained"),
    );
    expect(words(untrained!)).toContain("1");
    await click(untrained);
    await until(() => document.querySelectorAll("#skills-panel tbody tr").length === 1);
    expect(words(panel())).toContain("Report");
    await view.unmount();
  });
});

describe("what the page reads out of a skill", () => {
  it("offers examples and whole sentences once each, never one with a blank", () => {
    expect(triesOf(ROWS[0] as SkillRow).map((one) => one.label)).toEqual([
      "paint for 20 square metres",
    ]);
    expect(
      triesOf({
        examples: [{ input: { area: 20 } }],
        phrases: ["again", "again"],
      } as unknown as SkillRow),
    ).toEqual([
      { label: "area: 20", prompt: "", fields: { area: 20 } },
      { label: "again", prompt: "again", fields: {} },
    ]);
  });

  it("puts the versions of one lesson together, the one being tried in front", () => {
    const first = teach("clean the downloads folder every week");
    const second = teach("clean the downloads folder every week", {
      parentId: first,
      origin: "verified-run",
    });
    teach("prepare the invoice for a client");
    const lines = learnedLines(allSkills());
    expect(lines).toHaveLength(2);
    const line = lines.find((one) => one.versions.length === 2)!;
    expect(line.head.id).toBe(second);
    expect(line.versions.map((skill) => skill.meta.version)).toEqual([2, 1]);
  });

  it("names a second copy and splits the words after a script", () => {
    expect(slugOf("skills/custom/a-2")).toBe("a-2");
    expect(shortName("weekly stock count: Count the stock. Use on Friday.")).toBe(
      "weekly stock count",
    );
    expect(shortName("write the weekly report from notes")).toBe("");
    expect(renamed("---\nname: a\ndescription: b\n---\n", "a-2")).toBe(
      "---\nname: a-2\ndescription: b\n---\n",
    );
    expect(scriptWords(' one "two three" four')).toEqual(["one", "two three", "four"]);
  });
});
