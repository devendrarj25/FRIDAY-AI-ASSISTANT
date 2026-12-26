/**
 * The one timer behind reminders, workflow and agent times and FRIDAY's own upkeep: it starts with the app on any page,
 * what the owner switched off or paused is still so after a restart, and a pause never holds his reminders.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("sonner", () => ({ toast: Object.assign(() => undefined, { error: () => undefined }) }));

const KEY = "friday.background-jobs.v1";
const store = new Map<string, string>();
const disk = new Map<string, unknown>();

async function freshApp() {
  vi.resetModules();
  return (await import("../../src/lib/friday/self/background-tasks")).backgroundTasks;
}
type Tasks = Awaited<ReturnType<typeof freshApp>>;
const jobOf = (tasks: Tasks, id: string) => tasks.getSnapshot().jobs.find((job) => job.id === id);
const only = (tasks: Tasks, ...ids: string[]) => {
  for (const job of tasks.getSnapshot().jobs)
    if (!ids.includes(job.id)) tasks.setEnabled(job.id, false);
};

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(2027, 0, 4, 9, 0, 0) });
  store.clear();
  disk.clear();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  });
  vi.stubGlobal("window", {
    localStorage: globalThis.localStorage,
    addEventListener: () => undefined,
    friday: {
      getState: async (name: string) => disk.get(name) ?? null,
      setState: async (name: string, value: unknown) => void disk.set(name, value),
    },
  });
  vi.stubGlobal("document", {
    hidden: false,
    visibilityState: "visible",
    hasFocus: () => true,
    fullscreenElement: null,
    addEventListener: () => undefined,
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the timer behind everything that starts by itself", () => {
  it("is started by the app shell and by no page", () => {
    const read = (file: string) => readFileSync(path.join(process.cwd(), file), "utf8");
    expect(read("src/lib/friday/shell-services.ts")).toContain("backgroundTasks.begin()");
    expect(read("src/routes/index.tsx")).not.toContain("backgroundTasks");
  });

  it("keeps a job the owner switched off, and the pause, over a restart", async () => {
    const before = await freshApp();
    before.begin();
    before.setEnabled("folders", false);
    before.stop();
    expect(before.getSnapshot()).toMatchObject({ running: false, started: true });
    await vi.advanceTimersByTimeAsync(1_000);

    const after = await freshApp();
    after.begin();
    expect(jobOf(after, "folders")?.enabled).toBe(false);
    expect(after.getSnapshot()).toMatchObject({ running: false, started: true });
    after.start();
    after.setEnabled("folders", true);
    await vi.advanceTimersByTimeAsync(1_000);

    const again = await freshApp();
    again.begin();
    expect(jobOf(again, "folders")?.enabled).toBe(true);
    expect(again.getSnapshot().running).toBe(true);
  });

  it("takes the choice from the saved folder when the window's own copy is empty (restore, new profile)", async () => {
    disk.set(KEY, { off: ["connectors"], paused: true, lastAt: {} });
    const tasks = await freshApp();
    await vi.advanceTimersByTimeAsync(10);
    tasks.begin();
    expect(jobOf(tasks, "connectors")?.enabled).toBe(false);
    expect(tasks.getSnapshot().running).toBe(false);
  });

  it("a pause holds her upkeep and never the reminders", async () => {
    const tasks = await freshApp();
    const ran: string[] = [];
    tasks.register({
      id: "t-upkeep",
      label: "Upkeep",
      everyMinutes: 1,
      run: async () => (ran.push("upkeep"), ""),
    });
    tasks.register({
      id: "t-reminder",
      label: "Reminder",
      everyMinutes: 1,
      always: true,
      run: async () => (ran.push("reminder"), ""),
    });
    only(tasks, "t-upkeep", "t-reminder");
    tasks.stop();
    tasks.begin();
    await vi.advanceTimersByTimeAsync(3 * 60_000 + 25_000);
    expect(ran).not.toContain("upkeep");
    expect(ran.filter((row) => row === "reminder").length).toBeGreaterThanOrEqual(3);
    tasks.start();
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(ran).toContain("upkeep");
  });

  it("looks at the reminders every minute, also when a look takes time", async () => {
    const tasks = await freshApp();
    let looks = 0;
    tasks.register({
      id: "t-minute",
      label: "Minute job",
      everyMinutes: 1,
      always: true,
      run: async () => {
        looks += 1;
        await new Promise((done) => setTimeout(done, 400));
        return "";
      },
    });
    only(tasks, "t-minute");
    tasks.begin();
    await vi.advanceTimersByTimeAsync(10 * 60_000 + 1_000);
    expect(looks).toBeGreaterThanOrEqual(10);
    // One row of a minute job is kept, so the runs of the other jobs stay readable.
    expect(tasks.getSnapshot().runs.filter((run) => run.jobId === "t-minute")).toHaveLength(1);
  });

  it("does not run a daily job again at every start", async () => {
    let runs = 0;
    const daily = {
      id: "t-daily",
      label: "Daily",
      everyMinutes: 24 * 60,
      run: async () => `${(runs += 1)}`,
    };
    for (let start = 0; start < 3; start += 1) {
      const tasks = await freshApp();
      tasks.register(daily);
      only(tasks, "t-daily");
      tasks.begin();
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      tasks.getSnapshot();
    }
    expect(runs).toBe(1);
  });

  it("Run now works while another job is busy when it is a job the owner counts on", async () => {
    const tasks = await freshApp();
    let release = () => undefined as void;
    tasks.register({
      id: "t-long",
      label: "Long",
      everyMinutes: 1,
      run: () => new Promise((done) => (release = () => done("done"))),
    });
    tasks.register({
      id: "t-count",
      label: "Counted",
      everyMinutes: 1,
      always: true,
      run: async () => "looked",
    });
    const long = tasks.runNow("t-long");
    expect(jobOf(tasks, "t-long")?.running).toBe(true);
    expect(await tasks.runNow("t-count")).toMatchObject({ ok: true, note: "looked" });
    release();
    await long;
    expect(jobOf(tasks, "t-long")?.last).toMatchObject({ ok: true, note: "done" });
  });

  it("goes into the backup file and comes back on another PC", async () => {
    const tasks = await freshApp();
    tasks.begin();
    tasks.setEnabled("folders", false);
    tasks.stop();
    const { agentMemory } = await import("../../src/lib/friday/self/agent-memory");
    agentMemory.choose("agents/system/x", { schedule: "daily 9am", held: true });
    const switches = await import("../../src/lib/friday/workflow-trigger-switches");
    switches.setTriggerSwitch("workflows/saved/a", { kind: "app-start" }, false);
    const { savedAutomations } = await import("../../src/lib/friday/automations-backup");
    const file = JSON.parse(JSON.stringify(savedAutomations()));

    store.clear();
    disk.clear();
    const other = await freshApp();
    other.begin();
    const { restoreAutomations } = await import("../../src/lib/friday/automations-backup");
    expect(restoreAutomations(file)).toBe(4);
    expect(jobOf(other, "folders")?.enabled).toBe(false);
    expect(other.getSnapshot().running).toBe(false);
    expect(
      (await import("../../src/lib/friday/self/agent-memory")).agentMemory.choice(
        "agents/system/x",
      ),
    ).toEqual({ schedule: "daily 9am", held: true });
    expect(
      (await import("../../src/lib/friday/workflow-trigger-switches")).triggerSwitches(),
    ).toEqual({ "workflows/saved/a": { "app-start": false } });
    // A strange file changes nothing.
    expect(
      restoreAutomations({
        off: [1, "nope"],
        triggers: "x",
        agents: { "../x": { held: true }, "agents/a/b": { schedule: "when it rains" } },
      }),
    ).toBe(0);
    expect(restoreAutomations(null)).toBe(0);
  });
});
