// @vitest-environment jsdom
/**
 * The Automations page with real presses over the real handlers of main and the shipped catalogue on a throwaway
 * workspace: every tab, the switch where it lives, a plan and its yes, the details, the work setups and her upkeep.
 */
import { act, createElement } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { byLabel, click, mountInRouter, type Mounted } from "./helpers/dom-mount";
import { openDesktop, type OwnerDesktop } from "./helpers/owner-desktop";
import { makeTemp, removeTemp } from "./helpers/temp-dir";

const said: string[] = [];
vi.mock("sonner", () => {
  const say = (text: string) => void said.push(String(text));
  return {
    toast: Object.assign(say, { success: say, error: say, message: say, info: say, warning: say }),
    Toaster: () => null,
  };
});

const WAIT = { timeout: 60_000, interval: 30 };
let desk: OwnerDesktop;
let workspace: string;
let view: Mounted & {
  path: () => string;
  go: (to: string, search?: Record<string, string>) => Promise<void>;
};
let host: typeof import("../../src/lib/friday/automations-host");
let answers: typeof import("../../src/lib/friday/ask-owner");

const page = () => document.body;
const text = () => page().textContent ?? "";
/** Lets the page work until the check holds, one look after the other. */
const until = async (check: () => void): Promise<void> => {
  const end = Date.now() + 60_000;
  for (;;) {
    await act(async () => {
      await new Promise((done) => setTimeout(done, 20));
    });
    try {
      check();
      return;
    } catch (error) {
      if (Date.now() > end) throw error;
    }
  }
};
const button = (name: string | RegExp) =>
  [...page().querySelectorAll<HTMLElement>("button")].find((node) => {
    const label = node.getAttribute("aria-label") ?? node.textContent?.trim() ?? "";
    return typeof name === "string" ? label === name : name.test(label);
  });
const press = async (name: string | RegExp) => {
  await until(() => expect(button(name), String(name)).toBeTruthy());
  await until(() => expect((button(name) as HTMLButtonElement).disabled, String(name)).toBe(false));
  await click(button(name));
};
const tab = async (name: RegExp) => {
  await until(() =>
    expect(
      [...page().querySelectorAll('[role="tab"]')].some((node) =>
        name.test(node.textContent ?? ""),
      ),
    ).toBe(true),
  );
  await click(
    [...page().querySelectorAll('[role="tab"]')].find((node) => name.test(node.textContent ?? "")),
  );
};
const type = async (label: string, value: string) => {
  const field = byLabel(page(), label) as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const open = async (section: string) => {
  await view.go("/automations", { section });
};
const heard = (what: RegExp) => until(() => expect(said.join("\n")).toMatch(what));

beforeAll(async () => {
  Element.prototype.scrollIntoView = () => undefined;
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as never;
  workspace = makeTemp("friday-automations-page-");
  vi.resetModules();
  desk = openDesktop(workspace);
  desk.answer = () => 0;
  (window as unknown as { friday: unknown }).friday = desk.friday;
  host = await import("../../src/lib/friday/automations-host");
  answers = await import("../../src/lib/friday/ask-owner");
  const { AutomationsPage } =
    await import("../../src/components/friday/automations/AutomationsPage");
  const { ShellPresenceContext } = await import("../../src/components/friday/shell-presence");
  const { OwnerQuestionHost } = await import("../../src/components/friday/OwnerQuestionHost");
  view = await mountInRouter(
    createElement(
      ShellPresenceContext.Provider,
      { value: true },
      createElement(AutomationsPage),
      createElement(OwnerQuestionHost),
    ),
    "/automations",
  );
}, 180_000);
afterEach(() => void (said.length = 0));
afterAll(async () => {
  await view?.unmount();
  desk?.close();
  removeTemp(workspace);
});

describe("the Automations page", () => {
  it("lists what ships ready, turns one on, pauses it, and the tiles count what they open", async () => {
    await until(() => expect(text()).toMatch(/Ready to turn on \([1-9]/));
    await press(/^Ready: \d+/);
    await until(() => expect(byLabel(page(), "Search automations")).toBeTruthy());
    await type("Search automations", "weekly pc health");
    await until(() => expect(byLabel(page(), "Weekly PC health: off")).toBeTruthy());
    await click(byLabel(page(), "Weekly PC health: off"));
    await heard(/Weekly PC health is on/);
    await press(/^Active: \d+/);
    await until(() => expect(byLabel(page(), "Weekly PC health: on")).toBeTruthy());
    await click(byLabel(page(), "Weekly PC health: on"));
    await heard(/no longer starts by itself/);
    await press(/^Paused: 1/);
    await until(() => expect(byLabel(page(), "Weekly PC health: off")).toBeTruthy());
    const row = (await host.loadAutomations()).rows.find(
      (item) => item.name === "Weekly PC health",
    );
    expect(row).toMatchObject({ on: false, state: "paused" });
    expect(
      (await desk.friday.listCapabilities()).items.find(
        (item: { id: string }) => item.id === row!.ref,
      ).enabled,
    ).toBe(true);
  }, 240_000);

  it("a sentence becomes a plan, and only the yes makes it", async () => {
    await open("new");
    await type("Your automation in one sentence", "har somvar 9 baje GST ka kaam yaad dilana");
    await press("Show the plan");
    await until(() =>
      expect(byLabel(page(), "The plan")?.textContent).toMatch(
        /Every Monday at 09:00[\s\S]*GST ka kaam/,
      ),
    );
    expect((await host.loadAutomations()).rows.some((row) => /GST ka kaam/.test(row.name))).toBe(
      false,
    );
    await press("Set it up");
    await heard(/remind you of “GST ka kaam”/);
    // Its details open over the list, with its own time field.
    await until(() =>
      expect(page().querySelector('[role="dialog"]')?.textContent).toMatch(/GST ka kaam/),
    );
    const field = page().querySelector<HTMLInputElement>("#automation-time")!;
    expect(field.value).toBe("every monday 09:00");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        field,
        "blah",
      );
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await press("Save the time");
    await heard(/cannot read “blah”/);
    await press("Remove");
    await until(() => expect(answers.ownerQuestions.get()).toBeTruthy());
    await act(async () =>
      (answers.ownerQuestions.get() as { answer: (yes: boolean) => void }).answer(true),
    );
    await heard(/is gone/);
    await until(() => expect(page().querySelector('[role="dialog"]')).toBeNull());
  }, 240_000);

  it("asks for what a sentence lacks, and a ready-made one shows its plan first", async () => {
    await open("new");
    await type("Your automation in one sentence", "backup my notes");
    await press("Show the plan");
    await until(() => expect(text()).toMatch(/When should it start\?/));
    await press("Use Internet is back");
    await until(() =>
      expect(byLabel(page(), "The plan")?.textContent).toMatch(/When the internet is back/),
    );
    await press("Set it up");
    await heard(/Tell me: The internet is back is set up and on/);
    await press("Close");
  }, 240_000);

  it("the week, the events and what ran", async () => {
    await open("week");
    await until(() => expect(text()).toMatch(/Tomorrow/));
    await open("events");
    await until(() => expect(text()).toMatch(/The internet comes or goes/));
    await tab(/^All \(/);
    // Ten events at a time, so the tab is not a long scroll.
    await until(() => expect(text()).toMatch(/Showing 10 of \d+/));
    await press("Show 10 more");
    await until(() => expect(text()).toMatch(/Showing 20 of \d+/));
    await click(
      [...page().querySelectorAll<HTMLElement>('[role="switch"]')].find((node) =>
        /Lock and unlock/.test(
          node.getAttribute("aria-label") ?? node.closest("div")?.textContent ?? "",
        ),
      ),
    );
    await heard(/FRIDAY watches “Lock and unlock”/);
    await press("New automation: You unlock the PC");
    await until(() => expect(text()).toMatch(/The short form[\s\S]*When I unlock the PC/));
    await open("activity");
    await until(() => expect(text()).toMatch(/What ran/));
  }, 240_000);

  it("her upkeep: a pause, a job run now, and a question before the reminders go silent", async () => {
    const { backgroundTasks } = await import("../../src/lib/friday/self/background-tasks");
    await act(async () => backgroundTasks.begin());
    await open("upkeep");
    await press("Pause upkeep");
    await until(() =>
      expect(text()).toMatch(/own upkeep is paused\. Your reminders and times go on/),
    );
    await press("Resume upkeep");
    await press("Run Due reminders now");
    await heard(/Due reminders: /);
    await click(byLabel(page(), "Due reminders: on"));
    await until(() =>
      expect(answers.ownerQuestions.get()?.ask.title).toMatch(/Switch off “Due reminders”/),
    );
    await act(async () =>
      (answers.ownerQuestions.get() as { answer: (yes: boolean) => void }).answer(true),
    );
    await until(() => expect(text()).toMatch(/no reminder rings/));
    await press("Switch it on");
    await until(() => expect(byLabel(page(), "Due reminders: on")).toBeTruthy());
  }, 240_000);

  it("work setups: a ready one, its parts, one more page, and removal", async () => {
    await open("setups");
    await press("Add the setup Code");
    await heard(/Code is saved/);
    await until(() =>
      expect(page().querySelector('[role="dialog"]')?.textContent).toMatch(/3 to open/i),
    );
    await tab(/Also sets/);
    const sound = [...page().querySelectorAll<HTMLSelectElement>('[role="dialog"] select')][1]!;
    await act(async () => {
      sound.value = "40";
      sound.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const { listSetups } = await import("../../src/lib/friday/work-setups");
    await vi.waitFor(
      async () =>
        expect(await listSetups()).toMatchObject([
          { name: "Code", with: { quiet: true, volume: 40 } },
        ]),
      WAIT,
    );
    await tab(/What it opens/);
    await type("Add an app, a folder, a file or a web address", "https://example.com/work");
    await press("Add");
    await until(() =>
      expect(page().querySelector('[role="dialog"]')?.textContent).toMatch(/4 to open/i),
    );
    await press("Open it");
    // Windows opens the programs; on another PC the answer says so instead of claiming it.
    await heard(process.platform === "win32" ? /Code/ : /Windows only/);
    await press("Remove");
    await until(() => expect(answers.ownerQuestions.get()).toBeTruthy());
    await act(async () =>
      (answers.ownerQuestions.get() as { answer: (yes: boolean) => void }).answer(true),
    );
    await vi.waitFor(async () => expect(await listSetups()).toEqual([]), WAIT);
  }, 240_000);
});
