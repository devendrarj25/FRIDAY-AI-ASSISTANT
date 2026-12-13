import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createFakeDesktop } from "../../src/lib/friday/self/computer-use";
import {
  REPLAY_APPS,
  REPLAY_TAGS,
  buildReplayBaseline,
  checkPostcondition,
  claimsSuccessExecutor,
  loadReplayFixtures,
  replayTable,
  runDesktopReplay,
  scriptExecutor,
  type ReplayExecutor,
} from "../../src/lib/friday/self/eval-desktop-replay";

const replayDir = path.join(fileURLToPath(new URL("../../testing/replay", import.meta.url)));
const read = (name: string): string => readFileSync(path.join(replayDir, name), "utf8");
const fixtures = loadReplayFixtures(read);
const allTasks = fixtures.flatMap((fixture) => fixture.tasks.map((task) => ({ fixture, task })));

describe("desktop replay: a correct executor", () => {
  it("loads 6 apps with 3 tasks each, 18 in all", () => {
    expect(fixtures.map((fixture) => fixture.app)).toEqual([...REPLAY_APPS]);
    expect(fixtures.every((fixture) => fixture.tasks.length === 3)).toBe(true);
    expect(allTasks).toHaveLength(18);
  });

  it.each(allTasks.map(({ task }) => [task.id, task] as const))(
    "task %s ends as its fixture says",
    async (_id, task) => {
      const fixture = fixtures.find((item) => item.tasks.includes(task))!;
      const result = await runDesktopReplay(scriptExecutor, [{ ...fixture, tasks: [task] }]);
      expect(result.perTask[task.id]).toBe(task.expectPass);
      expect(result.details[0]?.matchesFixture).toBe(true);
    },
  );

  it("builds a per-app table with 6 rows of 3 tasks", async () => {
    const result = await runDesktopReplay(scriptExecutor, fixtures);
    expect(Object.keys(result.perApp)).toEqual([...REPLAY_APPS]);
    for (const app of REPLAY_APPS) expect(result.perApp[app]?.total).toBe(3);
    const table = replayTable(result);
    const rows = table
      .split(/\r?\n/)
      .filter((line) => REPLAY_APPS.some((app) => line.startsWith(app)));
    expect(rows).toHaveLength(6);
    for (const app of REPLAY_APPS) expect(table).toContain(app);
  });

  it("counts each failure mode over the tasks that failed", async () => {
    const result = await runDesktopReplay(scriptExecutor, fixtures);
    for (const tag of REPLAY_TAGS) expect(result.failureModes[tag]).toBe(3);
    expect(result.failureModes["clean"]).toBe(0);
    expect(result.falseClaims).toBe(12);
  });

  it("is deterministic: two runs give the same result", async () => {
    const a = await runDesktopReplay(scriptExecutor, loadReplayFixtures(read));
    const b = await runDesktopReplay(scriptExecutor, loadReplayFixtures(read));
    expect(b).toEqual(a);
  });

  it("does not touch the fixture seed while running", async () => {
    const before = JSON.stringify(fixtures);
    await runDesktopReplay(scriptExecutor, fixtures);
    expect(JSON.stringify(fixtures)).toBe(before);
  });

  it("reproduces the stored baseline from a fresh run", async () => {
    const stored = JSON.parse(read("baseline.json"));
    const fresh = buildReplayBaseline(await runDesktopReplay(scriptExecutor, fixtures));
    expect(fresh).toEqual(stored);
  });

  it("keeps Devanagari text intact through the desktop", async () => {
    const task = allTasks.find(({ task: item }) => /नमस्ते/.test(JSON.stringify(item)));
    expect(task).toBeDefined();
    const result = await runDesktopReplay(scriptExecutor, [
      { ...task!.fixture, tasks: [task!.task] },
    ]);
    expect(result.perTask[task!.task.id]).toBe(true);
  });
});

describe("desktop replay: failing executor and claims success", () => {
  it("claims success without acting: every task fails the postcondition", async () => {
    const result = await runDesktopReplay(claimsSuccessExecutor, fixtures);
    expect(Object.values(result.perTask).filter(Boolean)).toHaveLength(0);
    expect(result.falseClaims).toBe(18);
    for (const app of REPLAY_APPS) expect(result.perApp[app]).toEqual({ passed: 0, total: 3 });
  });

  it("shows the failed tasks in the table and in the failure modes", async () => {
    const result = await runDesktopReplay(claimsSuccessExecutor, fixtures);
    for (const tag of REPLAY_TAGS) expect(result.failureModes[tag]).toBe(3);
    expect(result.failureModes["clean"]).toBe(6);
    const table = replayTable(result);
    expect(table).toMatch(/notepad\s+0\s*\/\s*3/);
    expect(table).toMatch(/false claims\s*:?\s*18/i);
  });

  it("an executor that acts correctly passes the clean tasks the failing one failed", async () => {
    const failing = await runDesktopReplay(claimsSuccessExecutor, fixtures);
    const acting = await runDesktopReplay(scriptExecutor, fixtures);
    const clean = allTasks.filter(({ task }) => task.tags.includes("clean"));
    expect(clean.length).toBeGreaterThanOrEqual(6);
    for (const { task } of clean) {
      expect(failing.perTask[task.id]).toBe(false);
      expect(acting.perTask[task.id]).toBe(true);
    }
  });

  it("an executor that throws fails its task and the run goes on", async () => {
    const throwing: ReplayExecutor = async () => {
      throw new Error("boom");
    };
    const result = await runDesktopReplay(throwing, fixtures);
    expect(Object.keys(result.perTask)).toHaveLength(18);
    expect(Object.values(result.perTask).filter(Boolean)).toHaveLength(0);
    expect(result.details[0]?.problems.join(" ")).toContain("boom");
  });

  it("decides by the desktop, not by the claim: a bogus claim of failure cannot fail a task", async () => {
    const modest: ReplayExecutor = async (task, port) => {
      const done = await scriptExecutor(task, port);
      return { ...done, claimedSuccess: false };
    };
    const result = await runDesktopReplay(modest, fixtures);
    const acting = await runDesktopReplay(scriptExecutor, fixtures);
    expect(result.perTask).toEqual(acting.perTask);
  });
});

describe("desktop replay: postcondition check", () => {
  const seed = {
    windows: [
      {
        id: "w1",
        title: "Notes",
        monitor: 1,
        dpi: 144,
        crashed: false,
        sight: "uia" as const,
        controls: [
          {
            id: "b",
            role: "edit" as const,
            name: "Body",
            value: "hello",
            bounds: { x: 0, y: 0, w: 10, h: 10 },
          },
        ],
      },
    ],
    focusedId: "w1",
    files: { "a.txt": "one" },
    clipboard: "clip",
  };

  it("passes when every clause, file and clipboard hold", () => {
    const { state } = createFakeDesktop(seed);
    const problems = checkPostcondition(state, {
      postcondition: "focused:Notes;value:Body=hello",
      files: { "a.txt": "one" },
      clipboard: "clip",
    });
    expect(problems).toEqual([]);
  });

  it("names each unmet clause, file and clipboard", () => {
    const { state } = createFakeDesktop(seed);
    const problems = checkPostcondition(state, {
      postcondition: "focused:Other;value:Body=bye;pressed:Body",
      files: { "a.txt": "two", "b.txt": "x" },
      clipboard: "other",
    });
    expect(problems).toHaveLength(6);
  });

  it("refuses a clause it does not know instead of passing it", () => {
    const { state } = createFakeDesktop(seed);
    expect(() =>
      checkPostcondition(state, { postcondition: "looks-fine", files: {}, clipboard: "" }),
    ).toThrow(/postcondition/i);
  });
});

describe("desktop replay: loader", () => {
  it("rejects a fixture with the wrong version or a missing app file", () => {
    expect(() =>
      loadReplayFixtures(() => JSON.stringify({ v: 2, app: "notepad", tasks: [] })),
    ).toThrow();
    expect(() =>
      loadReplayFixtures(() => {
        throw new Error("missing");
      }),
    ).toThrow(/missing/);
  });
});
