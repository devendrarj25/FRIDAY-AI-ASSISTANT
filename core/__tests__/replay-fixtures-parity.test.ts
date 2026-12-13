import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  REPLAY_APPS,
  REPLAY_TAGS,
  loadReplayFixtures,
} from "../../src/lib/friday/self/eval-desktop-replay";

const replayDir = path.join(fileURLToPath(new URL("../../testing/replay", import.meta.url)));
const read = (name: string): string => readFileSync(path.join(replayDir, name), "utf8");
const fixtures = loadReplayFixtures(read);
const tasks = fixtures.flatMap((fixture) => fixture.tasks);
const baseline = JSON.parse(read("baseline.json")) as {
  v: number;
  perApp: Record<string, { passed: number; total: number }>;
  perTask: Record<string, boolean>;
  failureModes: Record<string, number>;
};

describe("replay fixtures parity", () => {
  it("has six app files plus the baseline and nothing else", () => {
    const files = readdirSync(replayDir)
      .filter((name) => name.endsWith(".json"))
      .sort();
    expect(files).toEqual([...REPLAY_APPS.map((app) => `${app}.json`), "baseline.json"].sort());
  });

  it("keeps the shape of decision P8-a: v 1, the app, exactly 3 tasks, unique ids", () => {
    for (const app of REPLAY_APPS) {
      const raw = JSON.parse(read(`${app}.json`));
      expect(Object.keys(raw).sort()).toEqual(["app", "tasks", "v"]);
      expect(raw.v).toBe(1);
      expect(raw.app).toBe(app);
      expect(raw.tasks).toHaveLength(3);
      raw.tasks.forEach((task: Record<string, unknown>, index: number) => {
        expect(task["id"]).toBe(`${app}-${index + 1}`);
        expect(Object.keys(task).sort()).toEqual(
          ["expect", "expectPass", "goal", "id", "script", "seed", "tags"].sort(),
        );
        expect(Object.keys(task["expect"] as object).sort()).toEqual([
          "clipboard",
          "files",
          "postcondition",
        ]);
        expect(typeof task["goal"]).toBe("string");
        expect(Array.isArray(task["script"])).toBe(true);
      });
    }
    expect(new Set(tasks.map((task) => task.id)).size).toBe(18);
  });

  it("uses only the four failure tags plus clean, and clean means expectPass", () => {
    const allowed = new Set<string>([...REPLAY_TAGS, "clean"]);
    for (const task of tasks) {
      expect(task.tags.length).toBeGreaterThan(0);
      for (const tag of task.tags) expect(allowed.has(tag)).toBe(true);
      expect(task.expectPass).toBe(task.tags.includes("clean"));
      if (task.tags.includes("clean")) expect(task.tags).toEqual(["clean"]);
    }
  });

  it("shows each failure tag at least 3 times and at least 6 clean tasks", () => {
    for (const tag of REPLAY_TAGS) {
      expect(tasks.filter((task) => task.tags.includes(tag)).length).toBeGreaterThanOrEqual(3);
    }
    expect(tasks.filter((task) => task.tags.includes("clean")).length).toBeGreaterThanOrEqual(6);
  });

  it("lists every task id in the baseline and no other", () => {
    expect(Object.keys(baseline.perTask).sort()).toEqual(tasks.map((task) => task.id).sort());
    for (const task of tasks) expect(baseline.perTask[task.id]).toBe(task.expectPass);
  });

  it("has a baseline with no date or clock field and the agreed keys", () => {
    expect(Object.keys(baseline).sort()).toEqual(["failureModes", "perApp", "perTask", "v"]);
    expect(baseline.v).toBe(1);
    const text = read("baseline.json");
    expect(text).not.toMatch(/"(?:date|at|time|timestamp|generated\w*|created\w*|updated\w*)"/i);
    expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    for (const app of REPLAY_APPS) expect(baseline.perApp[app]?.total).toBe(3);
  });

  it("carries no hidden answer, secret, mail, phone number or owner path", () => {
    for (const app of REPLAY_APPS) {
      const text = read(`${app}.json`);
      expect(text).not.toMatch(/[\w.+-]+@[\w-]+\.\w+/);
      expect(text).not.toMatch(/\b\d{10}\b/);
      expect(text).not.toMatch(/sk-[A-Za-z0-9]{16,}/);
      expect(text).not.toMatch(/[A-Za-z]:\\Users\\|\/home\/|\/Users\//);
      expect(text).not.toMatch(/held-?out/i);
    }
  });

  it("starts no task from a state that already meets its postcondition", async () => {
    const { createFakeDesktop } = await import("../../src/lib/friday/self/computer-use");
    const { checkPostcondition } = await import("../../src/lib/friday/self/eval-desktop-replay");
    for (const task of tasks) {
      const { state } = createFakeDesktop(task.seed);
      expect(checkPostcondition(state, task.expect).length).toBeGreaterThan(0);
    }
  });
});
