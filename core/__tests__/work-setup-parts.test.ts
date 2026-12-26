/**
 * A work setup that also keeps FRIDAY quiet, sets the sound and picks a model: kept by the toolkit in its one file, set
 * when the setup opens, and put back when it is closed. And an agent or a reminder whose time the owner holds.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDeskServices } from "../../src/lib/friday/desk-services";
import { modelRegistry } from "../../src/lib/friday/model-registry";
import { deadlineStage, nextRing, personalDesk } from "../../src/lib/friday/personal-desk";
import { preferences } from "../../src/lib/friday/preferences";
import { agentMemory } from "../../src/lib/friday/self/agent-memory";
import { runDueAgents } from "../../src/lib/friday/self/agent-scheduler";
import { makeTemp, removeTemp } from "./helpers/temp-dir";

const require_ = createRequire(import.meta.url);
const kit = require_("../../tools/applications/work-setups/index.cjs") as {
  run: (input: object, ctx: object) => Promise<Record<string, unknown>>;
};
type Row = Record<string, unknown>;

let root: string;
beforeEach(() => {
  root = makeTemp("friday-setup-parts-");
  const store = new Map<string, string>();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    },
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  preferences.setToggle("doNotDisturb", false);
  removeTemp(root);
});

/** Windows without Windows: no window is open, and what the toolkit asks of FRIDAY goes to her real desk service. */
function windows(volume: (level: unknown) => Row = () => ({ ok: true })) {
  const desk = createDeskServices();
  const opened: string[] = [];
  const answers: Record<string, Row> = {
    list: { ok: true, windows: [] },
    monitors: { ok: true, monitors: [] },
  };
  const ctx = {
    root,
    services: {
      invoke: async (id: string, input: Row) =>
        id === "tools/system/windows-settings#set_volume" ? volume(input["level"]) : { ok: false },
      setup: {
        apply: (input: Row) => desk.handle("setup", "apply", [input]),
        restore: (input: Row) => desk.handle("setup", "restore", [input]),
      },
    },
    deps: {
      platform: "win32",
      electron: null,
      sleep: async () => undefined,
      runtime: {
        runPowerShell: async (_script: string, params: Row) =>
          answers[String(params["op"])] ?? { ok: true },
        writeOutput: (file: string, body: string) => {
          fs.mkdirSync(path.dirname(file), { recursive: true });
          fs.writeFileSync(file, body);
        },
      },
      opener: { link: async (url: string) => (opened.push(url), "") },
    },
  };
  return { opened, run: (input: Row) => kit.run({ root, ...input }, ctx) };
}

describe("the optional parts of a setup", () => {
  it("are kept, shown, taken out again, and never invented", async () => {
    const { run } = windows();
    const base = { action: "save_setup", name: "Study", open: ["https://example.com"] };
    expect(await run(base)).not.toHaveProperty("with");
    expect(
      await run({ action: "save_setup", name: "Study", quiet: true, volume: 250 }),
    ).toMatchObject({ ok: true, count: 1, with: { quiet: true, volume: 100 } });
    expect((await run({ action: "list_setups" }))["setups"]).toMatchObject([
      { name: "Study", with: { quiet: true, volume: 100 } },
    ]);
    expect((await run({ action: "save_setup", name: "Study", leave: ["volume"] }))["with"]).toEqual(
      { quiet: true },
    );
    expect(await run({ action: "show_setup", name: "Study" })).toMatchObject({
      with: { quiet: true },
    });
    // A part alone makes no setup out of nothing.
    expect(await run({ action: "save_setup", name: "New", quiet: true })).toMatchObject({
      ok: false,
    });
  });

  it("are set when it opens and put back when it is closed", async () => {
    vi.spyOn(modelRegistry, "getSnapshot").mockReturnValue({
      routeMode: "auto",
      selected: [],
      models: [{ id: "local/x", label: "X" }],
    } as never);
    const mode = vi.spyOn(modelRegistry, "setRouteMode").mockResolvedValue(undefined as never);
    const picked = vi.spyOn(modelRegistry, "setSelection").mockReturnValue(undefined as never);
    const levels: unknown[] = [];
    const { run, opened } = windows((level) => (levels.push(level), { ok: true }));
    await run({
      action: "save_setup",
      name: "Study",
      open: ["https://example.com"],
      quiet: true,
      volume: 30,
      model: "local/x",
    });
    const out = await run({ action: "launch_setup", name: "Study" });
    expect(out).toMatchObject({
      ok: true,
      opened: 1,
      set: ["sound 30%", "quiet on", "model local/x"],
    });
    expect(opened).toEqual(["https://example.com/"]);
    expect(levels).toEqual([30]);
    expect(preferences.getSnapshot().toggles["doNotDisturb"]).toBe(true);
    expect(picked).toHaveBeenLastCalledWith(["local/x"]);
    expect(mode).toHaveBeenLastCalledWith("manual");

    expect(await run({ action: "close_setup", name: "Study" })).toMatchObject({
      restored: ["quiet", "model"],
    });
    expect(preferences.getSnapshot().toggles["doNotDisturb"]).toBe(false);
    expect(mode).toHaveBeenLastCalledWith("auto");
    // Closing it a second time has nothing left to put back.
    expect(await run({ action: "close_setup", name: "Study" })).not.toHaveProperty("restored");
  });

  it("says what could not be set, and what opened stays opened", async () => {
    vi.spyOn(modelRegistry, "getSnapshot").mockReturnValue({
      routeMode: "auto",
      selected: [],
      models: [],
    } as never);
    const { run } = windows(() => ({ ok: false, error: "You denied it." }));
    await run({
      action: "save_setup",
      name: "Study",
      open: ["https://example.com"],
      volume: 30,
      model: "gone/model",
    });
    const out = await run({ action: "launch_setup", name: "Study" });
    expect(out).toMatchObject({ ok: true, opened: 1 });
    expect(String(out["notSet"])).toMatch(/sound 30%: You denied it[\s\S]*not on this PC now/);
  });
});

describe("a time the owner holds", () => {
  const nine = new Date(2027, 0, 5, 9, 0).getTime();
  const DAY = 86_400_000;
  it("an agent does not start while it is held, and catches nothing up afterwards", async () => {
    const marks: Record<string, number> = {};
    const started: string[] = [];
    const due = {
      agents: async () =>
        [
          {
            id: "agents/x/held",
            name: "H",
            enabled: true,
            risk: "safe",
            spec: { schedule: "daily 9am" },
          },
        ] as never,
      start: async (agent: { id: string }) => (started.push(agent.id), {}) as never,
      submit: async () => undefined,
      read: () => marks,
      write: (next: Record<string, number>) => {
        for (const key of Object.keys(marks)) delete marks[key];
        Object.assign(marks, next);
      },
      halted: () => false,
    };
    await runDueAgents(nine, due);
    agentMemory.choose("agents/x/held", { held: true });
    await runDueAgents(nine + DAY, due);
    agentMemory.choose("agents/x/held", { held: false });
    await runDueAgents(nine + DAY + 3_600_000, due);
    expect(started).toEqual([]);
    await runDueAgents(nine + 2 * DAY, due);
    expect(started).toEqual(["agents/x/held"]);
  });

  it("a held reminder is silent; a daily one nobody ticked rings again the next day", () => {
    const daily = { every: "day" as const, hour: 9, minute: 0 };
    const task = personalDesk.add("Medicine", nine, { repeat: daily });
    expect(deadlineStage(task, nine)).toBe("due");
    const held = personalDesk.setPaused(task.id, true)!;
    expect(deadlineStage(held, nine + DAY)).toBe("none");
    // Let go two days later: the missed ones stay missed, the next one rings.
    expect(personalDesk.setPaused(task.id, false, nine + 2 * DAY + 1)).toMatchObject({
      dueAt: nine + 3 * DAY,
    });

    const rang = { ...task, remindedAt: nine };
    expect(nextRing(rang, nine + 60_000)).toEqual(rang);
    expect(deadlineStage(nextRing(rang, nine + DAY), nine + DAY)).toBe("due");
    expect(nextRing(rang, nine + 5 * DAY + 60_000).dueAt).toBe(nine + 5 * DAY);
  });
});
