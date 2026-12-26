// @vitest-environment jsdom
/**
 * The to-do list from chat, end to end: what the owner types in English, Hinglish and Hindi, what he reads back, what
 * main asks him first, and that the page's own list says the same afterwards. No model can be reached, so every answer
 * is one FRIDAY gives by herself. The real preload, main's handlers and gate, the shipped toolkits and the brain run.
 */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { DeskTask, personalDesk } from "../../src/lib/friday/personal-desk";
import { openDesktop, type Dialog, type OwnerDesktop } from "./helpers/owner-desktop";
import { removeReleased } from "./helpers/released";
import { makeTemp } from "./helpers/temp-dir";

type Brain = {
  send: (line: string, options: { promptOrigin: "typed" }) => { accepted: boolean };
  subscribe: (fn: () => void) => () => void;
  stop: (what: "all") => unknown;
  state: { messages: { role: string; text: string }[]; activeRunId: string | null };
};
const WAIT = { timeout: 30_000, interval: 10 };
const DAY = 86_400_000;
let workspace = "";
let desk: OwnerDesktop;
let brain: Brain;
let list: typeof personalDesk;
const open = () => list.list();
const find = (title: string | RegExp): DeskTask | undefined =>
  list
    .getSnapshot()
    .tasks.find((task) =>
      typeof title === "string" ? task.title === title : title.test(task.title),
    );

async function say(line: string, yes = true) {
  const questions = desk.dialogs.length;
  desk.answer = () => (yes ? 0 : 1);
  expect(brain.send(line, { promptOrigin: "typed" }).accepted, line).toBe(true);
  await vi.waitFor(() => expect(brain.state.activeRunId, line).toBeNull(), WAIT);
  return {
    text: brain.state.messages.at(-1)!.text,
    asked: desk.dialogs.slice(questions).map((question: Dialog) => question.message),
  };
}

beforeAll(async () => {
  workspace = makeTemp("friday-tasks-walk-");
  desk = openDesktop(workspace);
  (window as unknown as { friday: unknown }).friday = desk.friday;
  brain = (await import("../../src/lib/friday/brain-engine")).brain as unknown as Brain;
  const { modelRegistry } = await import("../../src/lib/friday/model-registry");
  vi.spyOn(modelRegistry, "getSnapshot").mockImplementation(
    () =>
      ({
        models: [],
        routeMode: "auto",
        selected: [],
        policy: "free-only",
        loading: false,
      }) as never,
  );
  (await import("../../src/lib/friday/desk-bridge")).attachDeskServices(desk.friday);
  list = (await import("../../src/lib/friday/personal-desk")).personalDesk;
  brain.subscribe(() => undefined);
  await vi.waitFor(() => expect(brain.state.messages.length).toBeGreaterThan(0), WAIT);
}, 90_000);
afterAll(async () => {
  brain?.stop("all");
  await desk?.close();
  await removeReleased(workspace);
});

it("his own order writes at once, in three languages, with its time and repeat", async () => {
  expect((await say("kal 5 baje bill bharna yaad dilana")).text).toMatch(/bill bharna/);
  expect((await say("कल 6 बजे दवाई लाना याद दिलाना")).text).toMatch(/दवाई लाना/);
  expect((await say("remind me to send the report every monday at 9 am #Office")).text).toMatch(
    /every Monday/,
  );
  expect(find("bill bharna")!.dueAt! - Date.now()).toBeLessThan(2 * DAY);
  expect(find("दवाई लाना")).toBeTruthy();
  expect(find("send the report")).toMatchObject({
    list: "Office",
    repeat: { every: "week", weekdays: [1], hour: 9 },
  });
}, 120_000);

it("she lists it, and changes it only after a yes", async () => {
  const listed = await say("mere tasks dikhao");
  expect(listed.text).toMatch(/bill bharna[\s\S]*every Monday|every Monday[\s\S]*bill bharna/);
  expect(listed.asked).toEqual([]);
  const refused = await say("postpone the task bill bharna to 5 january 2031 11 am", false);
  expect(refused.asked.join()).toMatch(/MOVE “bill bharna”/);
  expect(find("bill bharna")!.dueAt).not.toBe(new Date(2031, 0, 5, 11, 0).getTime());
  await say("postpone the task bill bharna to 5 january 2031 11 am");
  expect(find("bill bharna")!.dueAt).toBe(new Date(2031, 0, 5, 11, 0).getTime());
  await say("add the step check the amount to the task bill bharna");
  expect(find("bill bharna")!.steps.map((step) => step.title)).toEqual(["check the amount"]);
}, 120_000);

it("finishing a repeating one brings the next, and overdue ones move together", async () => {
  const done = await say("mark the task send the report done");
  expect(done.text).toMatch(/Done: send the report/);
  expect(open().filter((task) => task.title === "send the report")).toHaveLength(1);
  expect(list.getSnapshot().tasks.filter((task) => task.title === "send the report")).toHaveLength(
    2,
  );
  list.add("old one", Date.now() - DAY);
  list.add("old two", Date.now() - 2 * DAY);
  const moved = await say("saare overdue task kal pe daal do");
  expect(moved.text).toMatch(/Moved 2 tasks/);
  expect(open().every((task) => task.dueAt === null || task.dueAt > Date.now())).toBe(true);
}, 120_000);

it("she knows the ready lists and starts one, and says what waits for a yes", async () => {
  expect((await say("taiyar task list dikhao")).text).toMatch(/GST and tax/);
  const started = await say("use the tender checklist for my tasks");
  expect(started.text).toMatch(/Added 9 to-dos/);
  expect(open().filter((task) => task.list === "Tender")).toHaveLength(9);
  expect((await say("kya mera koi approval pending hai")).text).toBe("Nothing waits for your yes.");
}, 120_000);
