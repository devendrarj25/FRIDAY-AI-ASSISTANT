/**
 * The helpers around the owner's day at the PC (FRIDAY Insight, Break and Eye Coach, Screen-Time Ledger, Focus Guard,
 * Habit Coach, Battery and Heat Guard, Folder Watch) over days and weeks of events, with a slow or missing tool, wrong
 * input, and what older plugins had left behind.
 */
import { afterEach, describe, expect, it } from "vitest";
import { pluginBench, type BenchOptions, type PluginBench } from "./helpers/plugin-bench";

type Any = any;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
let bench: PluginBench;
const open = (slug: string, start: string, options?: BenchOptions) =>
  (bench = pluginBench(slug, new Date(start), options));
afterEach(() => bench?.end());

describe("FRIDAY Insight", () => {
  it("counts a week of requests, batches included, and reviews it against the week before", async () => {
    open("friday-insight", "2026-03-02T10:00:00");
    for (let day = 0; day < 14; day += 1) {
      bench.goTo(new Date(2026, 2, 2 + day, 10, 0));
      await bench.emit("on-app-start");
      // The first week 4 requests a day, the second 6; one of the second week's fails each day.
      const n = day < 7 ? 4 : 6;
      await bench.emit("on-turn-start", {}, Array(n).fill({ intent: "chat" }));
      await bench.emit(
        "on-turn-complete",
        {},
        Array.from({ length: n }, (_, i) => ({ runId: "r", ms: 2000, ok: day < 7 || i > 0 })),
      );
      await bench.emit("on-app-quit");
    }
    const week = await bench.call("week_review");
    expect(week).toMatchObject({ turns: 42, failed: 7, changePercent: 50, from: "2026-03-09" });
    expect(week.answer).toContain("+50%");
    expect(await bench.call("week_review", { weeks_ago: 1 })).toMatchObject({
      turns: 28,
      failed: 0,
    });
    expect(await bench.call("how_am_i_doing", { period: "week" })).toMatchObject({
      turns: 42,
      successPercent: 83,
      averageSeconds: 2,
      busiestHour: "10:00",
      streakDays: 14,
    });
    expect((await bench.call("sessions", { limit: 30 })).sessions).toHaveLength(14);
    expect((await bench.call("most_asked")).asked).toEqual([{ what: "chat", times: 70 }]);
    // Sunday evening brings one review.
    bench.goTo("2026-03-15T18:00:00");
    await bench.tick();
    bench.notices.length = 0;
    bench.goTo("2026-03-15T19:10:00");
    expect(await bench.tick()).toEqual(["week"]);
    expect(bench.notices.map((note) => note.title)).toEqual(["Your week with FRIDAY"]);
  });

  it("groups a failure by its shape, says it once, and never keeps a secret", async () => {
    open("friday-insight", "2026-03-02T10:00:00");
    const key = ["gh", "p_", "Zq7".repeat(13)].join("");
    for (let i = 0; i < 6; i += 1) {
      await bench.emit("on-error", {
        error: `HTTP 401 for run ${i} at C:\\x\\${i}.js token ${key}`,
      });
      bench.wait(2 * MINUTE);
    }
    const report = await bench.call("errors");
    expect(report.errors).toHaveLength(1);
    expect(report.errors[0]).toMatchObject({ count: 6, kind: "key", keyTakenOut: true });
    expect(bench.notices).toHaveLength(1);
    expect(bench.card()).toMatchObject({ level: "warn", title: "Something needs a look" });
    expect(bench.disk()).not.toContain(key.slice(4));
    // The button of the card shows the same thing.
    expect((await bench.press("What fails")).errors).toHaveLength(1);
  });

  it("names what keeps failing with the true end of each run", async () => {
    open("friday-insight", "2026-03-02T10:00:00");
    for (const ok of [true, false, false, false])
      await bench.emit("on-skill-run", { id: "skills/custom/a", ok, ms: 100, failure: "timeout" });
    await bench.emit("on-tool-run", {
      id: "tools/time/timers",
      action: "timer",
      ok: true,
      ms: 9000,
    });
    const seen = await bench.call("run_health");
    expect(seen.failing.map((row: Any) => row.id)).toEqual(["skills/custom/a"]);
    expect(seen.answer).toContain("timeout");
    expect(bench.card().text).toContain("Keeps failing: a.");
    expect((await bench.call("run_health", { kind: "tools" })).seen).toBe(1);
  });

  it("takes over what the older counters kept, once, and the switches the owner had set", async () => {
    open("friday-insight", "2026-03-10T10:00:00", {
      files: {
        "plugins/data/daily-turn-log/days.json": {
          "2026-03-08": { turns: 5, errors: 1, ms: 5000 },
        },
        "plugins/data/weekly-review/days.json": { "2026-03-09": { turns: 3, errors: 0 } },
        "plugins/data/activity-streak/days.json": ["2026-03-07", "2026-03-08", "2026-03-09"],
        "plugins/data/session-ledger/session.json": "{ broken",
        "config/capabilities.json": {
          schema: 2,
          "plugins/installed/skill-health": false,
          prunedToggles: { "plugins/installed/weekly-review": false },
        },
      },
    });
    await bench.emit("on-turn-complete", { ms: 1000, ok: true });
    const week = await bench.call("how_am_i_doing", { period: "week" });
    expect(week).toMatchObject({ turns: 9, failed: 1, streakDays: 4 });
    expect(week.note).toContain("older counters");
    // Skill health was off: a failing skill is no warning until he shows that part again.
    for (let i = 0; i < 4; i += 1)
      await bench.emit("on-skill-run", { id: "skills/x/y", ok: false });
    expect(bench.card().level).not.toBe("warn");
    await bench.call("show_section", { section: "health" });
    await bench.emit("on-skill-run", { id: "skills/x/y", ok: false });
    expect(bench.card().level).toBe("warn");
    // The week review was off too.
    bench.goTo("2026-03-15T18:00:00");
    await bench.tick();
    bench.goTo("2026-03-15T19:10:00");
    await bench.tick();
    expect(bench.notices).toEqual([]);
    // Cleared data does not come back from the old folders.
    await bench.call("clear_data");
    await bench.emit("on-turn-complete", { ms: 1000, ok: true });
    expect(await bench.call("how_am_i_doing", { period: "week" })).toMatchObject({ turns: 1 });
  });
});

describe("Break and Eye Coach", () => {
  it("knows the real time at the PC with the Idle sense and nudges once a stretch, twice at most", async () => {
    open("break-coach", "2026-03-02T09:00:00");
    await bench.emit("on-return", { awayMs: 8 * HOUR });
    await bench.run(3 * HOUR, 5 * MINUTE);
    expect(bench.notices.map((note) => note.title)).toEqual([
      "Time for a short break",
      "Still no break",
    ]);
    await bench.emit("on-away");
    await bench.run(20 * MINUTE, 5 * MINUTE);
    await bench.emit("on-return", { awayMs: 20 * MINUTE });
    bench.notices.length = 0;
    await bench.run(40 * MINUTE, 5 * MINUTE);
    expect(bench.notices).toEqual([]);
    const seen = await bench.call("break_status");
    expect(seen).toMatchObject({ stretchMinutes: 40, activeMinutesToday: 220, breaksToday: 1 });
  });

  it("counts a week, a sleeping PC and nights without inventing hours", async () => {
    open("break-coach", "2026-03-02T08:00:00", { settings: { breaks: false } });
    for (let day = 0; day < 7; day += 1) {
      bench.goTo(new Date(2026, 2, 2 + day, 9, 0));
      await bench.emit("on-unlock");
      await bench.run(2 * HOUR, 5 * MINUTE);
      // The PC sleeps: no event, no tick, and in the evening it goes on.
      bench.wait(8 * HOUR);
      await bench.run(HOUR, 5 * MINUTE);
      await bench.emit("on-lock");
    }
    const report = await bench.call("break_report");
    expect(report.days).toHaveLength(7);
    for (const day of report.days) {
      expect(day.activeMinutes).toBeGreaterThanOrEqual(170);
      expect(day.activeMinutes).toBeLessThanOrEqual(180);
      expect(day.longestMinutes).toBe(120);
    }
    expect(bench.notices).toEqual([]);
  });

  it("is silent in a call and after “not now”, and calls back after a break he asked for", async () => {
    open("break-coach", "2026-03-02T09:00:00");
    await bench.emit("on-return", { awayMs: HOUR });
    await bench.emit("on-meeting-start", { app: "Zoom" });
    await bench.run(90 * MINUTE, 5 * MINUTE);
    expect(bench.notices).toEqual([]);
    await bench.press("Not now");
    await bench.emit("on-meeting-end", { app: "Zoom", ms: 90 * MINUTE });
    expect(bench.notices).toEqual([]);
    const until = await bench.call("take_break", { minutes: 10 });
    expect(until.ok).toBe(true);
    await bench.run(12 * MINUTE, MINUTE);
    expect(bench.notices.map((note) => note.title)).toEqual(["Break over"]);
  });

  it("without the sense it sees only requests, says so, and takes the old blocks and nights over", async () => {
    open("break-coach", "2026-03-03T02:00:00", {
      files: {
        "plugins/data/focus-blocks/focus.json": { day: "2026-03-02", best: 95 },
        "plugins/data/late-night-watch/nights.json": { "2026-03-01": 4 },
        "config/capabilities.json": { "plugins/installed/late-night-watch": false },
      },
    });
    for (let i = 0; i < 10; i += 1) {
      await bench.emit("on-turn-start", { intent: "chat" });
      bench.wait(6 * MINUTE);
    }
    // The late reminder was switched off as the old plugin; the break reminder was not.
    expect(bench.notices.map((note) => note.title)).toEqual(["Time for a short break"]);
    const report = await bench.call("break_report");
    expect(report.answer).toContain("Idle sense");
    expect(report.days.find((row: Any) => row.day === "2026-03-02").longestMinutes).toBe(95);
    expect(report.lateNights).toBe(2);
  });
});

describe("Screen-Time Ledger", () => {
  const seen = (title: string, app: string) => bench.emit("on-window", { title, app });
  it("writes a week of names and minutes, over midnight and without the time away, and no title", async () => {
    open("screen-time-ledger", "2026-03-02T08:00:00");
    await bench.call("screen_project", { name: "Thesis", words: "thesis" });
    await bench.call("screen_limit", { name: "youtube", minutes: 30 });
    for (let day = 0; day < 7; day += 1) {
      bench.goTo(new Date(2026, 2, 2 + day, 9, 0));
      await bench.emit("on-return", { awayMs: HOUR });
      await seen("thesis chapter private.docx - Word", "Word");
      bench.wait(HOUR);
      await seen("My secret song - YouTube - Google Chrome", "Google Chrome");
      bench.wait(45 * MINUTE);
      await bench.tick();
      await bench.emit("on-away");
      bench.wait(3 * HOUR);
    }
    const day = await bench.call("screen_time", { day: "yesterday" });
    expect(day.programs).toEqual([
      { name: "Word", minutes: 60 },
      { name: "YouTube", minutes: 45 },
    ]);
    const week = await bench.call("screen_week");
    expect(week).toMatchObject({ averageMinutes: 105, leisurePercent: 43 });
    expect(week.projects).toEqual([{ name: "Thesis", minutes: 420 }]);
    expect(await bench.call("time_on", { name: "Thesis" })).toMatchObject({ minutes: 420 });
    // The limit he set is one notice a day.
    expect(bench.notices).toHaveLength(7);
    expect(bench.disk()).not.toMatch(/secret|private\.docx/);
    // Midnight cuts one long window into two days.
    bench.goTo("2026-03-10T23:30:00");
    await bench.emit("on-return", { awayMs: HOUR });
    await seen("a - Code", "Code");
    bench.goTo("2026-03-11T00:30:00");
    await bench.emit("on-lock");
    expect(await bench.call("screen_time", { day: "2026-03-10" })).toMatchObject({ minutes: 30 });
    expect(await bench.call("screen_time", { day: "today" })).toMatchObject({ minutes: 30 });
  });

  it("a window left open for a night is no night of work, and nonsense is refused in words", async () => {
    open("screen-time-ledger", "2026-03-02T22:00:00");
    await seen("x - Code", "Code");
    bench.goTo("2026-03-03T09:00:00");
    await bench.tick();
    await seen("y - Word", "Word");
    const total =
      (await bench.call("screen_time", { day: "2026-03-02" })).minutes +
      (await bench.call("screen_time", { day: "2026-03-03" })).minutes;
    expect(total).toBeLessThanOrEqual(120);
    expect((await bench.call("screen_time", { day: "blue" })).ok).toBe(false);
    expect((await bench.call("screen_limit", { name: "Code" })).invalid).toBe(true);
    expect((await bench.call("screen_project", { name: "X" })).ok).toBe(false);
  });
});

describe("Focus Guard", () => {
  it("names what pulled him away once, counts it, and ends with a score", async () => {
    open("focus-guard", "2026-03-02T10:00:00");
    expect(await bench.call("start_focus", { minutes: 30, goal: "thesis" })).toMatchObject({
      ok: true,
    });
    await bench.emit("on-window", { title: "thesis.docx - Word", app: "Word" });
    bench.wait(10 * MINUTE);
    for (let i = 0; i < 3; i += 1)
      await bench.emit("on-window", {
        title: `Song ${i} - YouTube - Google Chrome`,
        app: "Google Chrome",
      });
    expect(bench.notices.map((note) => note.title)).toEqual(["YouTube pulled you away"]);
    bench.wait(5 * MINUTE);
    await bench.emit("on-window", { title: "thesis.docx - Word", app: "Word" });
    bench.wait(5 * MINUTE);
    await bench.emit("on-window", {
      title: "Song - YouTube - Google Chrome",
      app: "Google Chrome",
    });
    await bench.emit("on-window", { title: "thesis.docx - Word", app: "Word" });
    expect(await bench.call("focus_status")).toMatchObject({
      running: true,
      minutesLeft: 10,
      score: 75,
    });
    expect((await bench.call("start_focus", { minutes: 10 })).busy).toBe(true);
    await bench.run(12 * MINUTE, MINUTE);
    expect(bench.notices.at(-1)).toMatchObject({ title: "30 minutes done" });
    expect(bench.notices.at(-1)!.body).toContain("YouTube 2×");
    const report = await bench.call("focus_report");
    expect(report).toMatchObject({ focusMinutes: 25, averageScore: 83 });
    expect(bench.disk()).not.toContain("thesis.docx");
  });

  it("allows what he needs, rests on request, grows, and closes a session FRIDAY slept through", async () => {
    open("focus-guard", "2026-03-02T10:00:00", { settings: { distractions: "chess" } });
    await bench.call("start_focus", { minutes: 25, allow: ["lecture"] });
    await bench.emit("on-window", { title: "Physics lecture - YouTube", app: "YouTube" });
    expect(bench.notices).toEqual([]);
    await bench.press("5 minutes off");
    await bench.emit("on-window", { title: "Chess.com", app: "Chess.com" });
    expect(bench.notices).toEqual([]);
    await bench.press("10 more");
    expect(await bench.call("focus_status")).toMatchObject({ minutesLeft: 35 });
    bench.goTo("2026-03-03T09:00:00");
    await bench.emit("on-app-start");
    expect(await bench.call("focus_status")).toMatchObject({ running: false });
    const [one] = (await bench.call("focus_report")).sessions;
    expect(one.minutes).toBeLessThanOrEqual(35);
    expect(await bench.call("stop_focus")).toMatchObject({
      ok: true,
      answer: "No focus session is running.",
    });
  });

  it("says that a setup was not opened and starts the session all the same", async () => {
    open("focus-guard", "2026-03-02T10:00:00");
    const started = await bench.call("start_focus", { minutes: 25, setup: "study" });
    expect(started.ok).toBe(true);
    expect(started.answer).toContain("The setup was not opened");
    expect((await bench.call("start_focus", { minutes: 1 })).invalid).toBe(true);
  });
});

describe("Habit Coach", () => {
  it("keeps a streak over weeks, forgives one day in seven, learns the hour and reminds after it", async () => {
    open("habit-coach", "2026-03-02T07:00:00");
    expect((await bench.call("add_habit", { name: "Walk 20 minutes" })).ok).toBe(true);
    // 14 days at 07:00, the fifth day missed.
    for (let day = 0; day < 14; day += 1) {
      bench.goTo(new Date(2026, 2, 2 + day, 7, 0));
      if (day !== 4) await bench.call("tick_habit", { name: "walk" });
    }
    const [row] = (await bench.call("habit_report")).habits;
    expect(row).toMatchObject({
      done: 13,
      planned: 14,
      percent: 93,
      streak: 13,
      best: 13,
      usualTime: "07:00",
    });
    bench.notices.length = 0;
    bench.goTo("2026-03-16T06:50:00");
    await bench.tick();
    await bench.run(16 * HOUR, 30 * MINUTE);
    expect(bench.notices).toHaveLength(1);
    expect(new Date(bench.notices[0]!.at).getHours()).toBe(7);
    // Two days in a row are not forgiven.
    bench.goTo("2026-03-18T07:00:00");
    expect((await bench.call("habits_today")).habits[0].streak).toBe(0);
  });

  it("planned days, a pause, a tick for yesterday and an undo are counted right", async () => {
    open("habit-coach", "2026-03-02T07:00:00");
    await bench.call("add_habit", { name: "Gym", days: ["mon", "wed", "fri"], time: "7 pm" });
    for (const day of [2, 4, 6, 9]) {
      bench.goTo(new Date(2026, 2, day, 20, 0));
      await bench.call("tick_habit", { name: "gym" });
    }
    expect((await bench.call("habit_report", { name: "gym" })).habits[0]).toMatchObject({
      streak: 4,
      planned: 4,
      done: 4,
    });
    await bench.call("pause_habit", { name: "gym" });
    bench.goTo("2026-03-23T20:00:00");
    await bench.call("pause_habit", { name: "gym", resume: true });
    await bench.call("tick_habit", { name: "gym" });
    expect((await bench.call("habits_today")).habits[0].streak).toBe(5);
    await bench.call("tick_habit", { name: "gym", undo: true });
    expect((await bench.call("habits_today")).habits[0].streak).toBe(4);
    expect((await bench.call("tick_habit", { name: "gym", day: "tomorrow" })).ok).toBe(true);
    expect((await bench.call("tick_habit", { name: "gym", day: "someday" })).ok).toBe(false);
    expect((await bench.call("tick_habit", { name: "yoga" })).error).toContain("Gym");
    for (const name of ["a one", "b two", "c three", "d four"])
      await bench.call("add_habit", { name });
    expect(await bench.call("add_habit", { name: "e five" })).toMatchObject({
      ok: false,
      full: true,
    });
  });
});

describe("Battery and Heat Guard", () => {
  const T = {
    battery: "tools/system/windows-settings#battery",
    sensors: "tools/system/system-monitor#sensors",
    top: "tools/system/task-manager#top",
  };
  it("reads a day of draining and charging, warns low and full, and knows the pace", async () => {
    let p = 100;
    let ac = false;
    let heat = 55;
    open("battery-heat-guard", "2026-03-02T09:00:00", {
      tools: {
        [T.battery]: () => ({
          ok: true,
          present: true,
          chargePercent: Math.round(p),
          status: ac ? "charging" : "discharging",
          report: { healthPercent: 88 },
        }),
        [T.sensors]: () => ({
          ok: true,
          sensors: { temperature: { available: true, value: `${heat}°C` } },
        }),
        [T.top]: { ok: true, processes: [{ name: "chrome.exe", cpuPercent: 42, memoryMB: 900 }] },
      },
    });
    await bench.emit("on-power", { state: "battery" });
    for (let i = 0; i < 33; i += 1) {
      p -= 2.5;
      bench.wait(10 * MINUTE);
      await bench.tick();
    }
    const now = await bench.call("battery_now");
    expect(now).toMatchObject({ present: true, percent: 18, pluggedIn: false, temperature: 55 });
    expect(now.minutesLeft).toBeGreaterThan(60);
    const low = bench.notices.filter((note) => note.title === "Battery at 20%");
    expect(low).toHaveLength(1);
    expect(low[0]!.body).toContain("chrome");
    expect((await bench.call("battery_report")).usesPerHour).toBeCloseTo(15, 0);
    ac = true;
    await bench.emit("on-power", { state: "ac" });
    for (let i = 0; i < 8; i += 1) {
      p += 9;
      bench.wait(30 * MINUTE);
      await bench.tick();
    }
    expect(bench.notices.some((note) => note.body.includes("unplug"))).toBe(true);
    heat = 96;
    bench.wait(HOUR);
    await bench.tick();
    expect(bench.notices.at(-1)!.title).toBe("The PC is hot: 96°C");
    expect(bench.card().text).toContain("88%");
  });

  it("a PC without a battery is asked once a day, a tool that fails or hangs is named", async () => {
    let asked = 0;
    open("battery-heat-guard", "2026-03-02T09:00:00", {
      tools: { [T.battery]: () => ((asked += 1), { ok: true, present: false }) },
    });
    await bench.tick();
    await bench.run(23 * HOUR);
    expect(asked).toBe(1);
    expect(bench.card().title).toBe("No battery in this PC");
    expect((await bench.call("battery_now")).answer).toContain("no battery");
    bench.end();
    open("battery-heat-guard", "2026-03-02T09:00:00");
    const got = await bench.call("battery_now");
    expect(got).toMatchObject({ ok: false, offline: true });
    expect(got.error).toContain("This tool is not here");
    expect(bench.notices).toEqual([]);
  });
});

describe("Folder Watch", () => {
  it("counts changes, warns of a burst once, and finds what clutters without touching it", async () => {
    const files = {
      "a.txt": "same",
      "notes/a.txt": "same",
      "notes/Thumbs.db": "x",
      "notes/Screenshot 2026.png": "x",
      ".env": "KEY=1",
    };
    open("folder-watch", "2026-03-02T09:00:00", {
      files: { ...files, "plugins/data/file-change-hotspots/areas.json": { skills: 9 } },
    });
    await bench.emit(
      "on-file-change",
      {},
      Array.from({ length: 35 }, (_, i) => ({ component: "notes", relative: `notes/${i}.md` })),
    );
    expect(bench.notices).toHaveLength(1);
    expect(bench.card()).toMatchObject({ level: "warn", metrics: { "Changes today": 35 } });
    bench.wait(2 * HOUR);
    await bench.emit("on-file-change", { component: "notes", relative: "notes/z.md" });
    expect(bench.card().level).toBe("good");
    expect((await bench.call("folder_changes", { hours: 1 })).files).toHaveLength(1);
    const look = await bench.press("Look through it");
    expect(look.twins).toEqual([["a.txt", "notes/a.txt"]]);
    expect(look.junk).toEqual(["notes/Thumbs.db"]);
    expect(look.screenshots).toEqual(["notes/Screenshot 2026.png"]);
    expect(await bench.emit("on-idle", { discovered: 0 })).toMatchObject({ off: true });
  });
});
