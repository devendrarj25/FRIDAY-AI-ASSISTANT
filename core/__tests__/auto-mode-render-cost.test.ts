// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ComponentType } from "react";
import { mount, mountInRouter, type Mounted } from "./helpers/dom-mount";

/*
 * The Auto Mode screen draws a lot of voice state. A caption, an interim line or a pipeline row must re-render
 * only the part that shows it. The icon of the circuit's Intent box, of the hands-free button on the control
 * bar and of the clear button on the caption tools each stand for one part, so counting their renders counts
 * how often that part drew.
 */
const counts = vi.hoisted(() => ({ Target: 0, Ear: 0, Eraser: 0 }));
// The window's room is not measured in jsdom; the voice screen is loaded before the window asks for it.
vi.mock("lucide-react", async (importOriginal) => {
  const real = await importOriginal<typeof import("lucide-react")>();
  const react = await import("react");
  const counted = (name: keyof typeof counts) => {
    const Real = real[name] as unknown as ComponentType<Record<string, unknown>>;
    return (props: Record<string, unknown>) => {
      counts[name] += 1;
      return react.createElement(Real, props);
    };
  };
  return { ...real, Target: counted("Target"), Ear: counted("Ear"), Eraser: counted("Eraser") };
});

import "../../src/components/friday/AutoMode";
import { MainWindow } from "../../src/components/friday/MainWindow";
import { assistantMode } from "../../src/lib/friday/assistant-mode";
import { brain } from "../../src/lib/friday/brain-engine";
import { voiceLevel } from "../../src/lib/friday/chat-level";
import {
  deriveHud,
  useFridayHud,
  useFridayLive,
  voiceCueKey,
  type FridayHud,
  type FridayLive,
} from "../../src/lib/friday/use-friday-live";
import { shallowEqual, useAssistantSlice } from "../../src/lib/friday/use-assistant-mode";
import type { LedgerState } from "../../src/lib/friday/self/task-ledger";
import { ledger } from "../../src/lib/friday/self/task-ledger";

type Store = { state: Record<string, unknown>; emit: (persist?: boolean) => void };
const voice = assistantMode as unknown as Store;
const brainStore = brain as unknown as Store;
const ledgerStore = ledger as unknown as { tasks: unknown[]; emit: (persist?: boolean) => void };

const run = (over: Record<string, unknown> = {}) =>
  ({
    id: "run-1",
    prompt: "open the report",
    intent: "files",
    intentLabel: "Open file",
    confidence: 0.9,
    matched: ["open"],
    stages: [
      { id: "intent", label: "Understanding", state: "done", ms: 300 },
      { id: "execute", label: "Doing the work", state: "running", ms: 900 },
      { id: "respond", label: "Replying", state: "pending", ms: 0 },
    ],
    agents: [{ id: "a", name: "Files Agent", state: "running", tokens: 40, modelLabel: "local" }],
    recalled: [],
    state: "running",
    answer: "",
    startedAt: 10,
    ms: 0,
    ...over,
  }) as never;

const KEYS = [
  "captions",
  "interim",
  "status",
  "error",
  "listening",
  "voiceState",
  "mode",
  "speaking",
  "handsFree",
  "muted",
  "paused",
  "pending",
  "display",
] as const;

let saved: Partial<Record<(typeof KEYS)[number], unknown>> = {};
let savedBrain: Record<string, unknown> = {};

beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((key) => [key, voice.state[key]]));
  savedBrain = {
    runs: brainStore.state["runs"],
    activeRunId: brainStore.state["activeRunId"],
    approval: brainStore.state["approval"],
    log: brainStore.state["log"],
  };
  voiceLevel.set(2);
  counts.Target = 0;
  counts.Ear = 0;
  counts.Eraser = 0;
});

afterEach(() => {
  Object.assign(voice.state, saved);
  Object.assign(brainStore.state, savedBrain);
  ledgerStore.tasks = [];
  voice.emit();
  brainStore.emit(false);
  ledgerStore.emit(false);
});

const change = async (store: Store, patch: Record<string, unknown>) => {
  await act(async () => {
    Object.assign(store.state, patch);
    store.emit(false);
  });
};

describe("a voice event re-renders only the part that shows it", () => {
  let mounted: Mounted;
  beforeEach(async () => {
    voice.state["mode"] = "auto";
    mounted = await mountInRouter(createElement(MainWindow));
    await act(async () => {
      await new Promise((done) => setTimeout(done, 50));
    });
  });
  afterEach(async () => {
    await mounted.unmount();
  });

  it("a caption and a partial line leave the circuit boxes, the bar and the caption tools alone", async () => {
    const before = { ...counts };
    expect(before.Target).toBeGreaterThan(0);
    expect(before.Ear).toBeGreaterThan(0);
    expect(before.Eraser).toBeGreaterThan(0);
    await change(voice, {
      captions: [{ id: "c1", who: "user", text: "open the report", at: 1, partial: false }],
      interim: "and then",
    });
    expect(mounted.container.textContent).toContain("open the report");
    expect(mounted.container.textContent).toContain("and then");
    await change(voice, {
      captions: [
        { id: "c1", who: "user", text: "open the report", at: 1, partial: false },
        { id: "c2", who: "friday", text: "Opening it now", at: 2, partial: false },
      ],
      interim: "",
    });
    expect(mounted.container.textContent).toContain("Opening it now");
    expect(counts).toEqual(before);
  });

  it("a status change draws the bar and the status line, not the circuit boxes or the caption tools", async () => {
    const before = { ...counts };
    await change(voice, { status: "Hearing you" });
    expect(counts.Ear).toBeGreaterThan(before.Ear);
    expect(counts.Target).toBe(before.Target);
    expect(counts.Eraser).toBe(before.Eraser);
  });

  it("a brain run changes the HUD strip but never re-renders the control bar", async () => {
    expect(mounted.container.textContent).toContain("IDLE");
    const before = { ...counts };
    await change(brainStore, { runs: [run()], activeRunId: "run-1" });
    expect(mounted.container.textContent).toContain("WORKING");
    expect(mounted.container.textContent).toContain("Doing the work");
    expect(counts.Ear).toBe(before.Ear);
    await change(brainStore, { runs: [], activeRunId: null });
    expect(mounted.container.textContent).toContain("IDLE");
    expect(mounted.container.textContent).not.toContain("Doing the work");
  });
});

describe("the HUD summary is the full live graphic's own answer", () => {
  const read = async (): Promise<{ live: FridayLive; hud: FridayHud }> => {
    const seen: { live?: FridayLive; hud?: FridayHud } = {};
    const Probe = () => {
      seen.live = useFridayLive();
      seen.hud = useFridayHud((hud) => hud);
      return null;
    };
    const probe = await mount(createElement(Probe));
    await probe.unmount();
    return { live: seen.live as FridayLive, hud: seen.hud as FridayHud };
  };

  const scenarios: [string, () => Promise<void>][] = [
    ["idle in manual", async () => change(voice, { mode: "manual", voiceState: "OFF" })],
    [
      "auto and listening for the wake word",
      async () => change(voice, { mode: "auto", voiceState: "LISTENING" }),
    ],
    [
      "auto, with a run in flight",
      async () => {
        await change(voice, { mode: "auto", voiceState: "LISTENING" });
        await change(brainStore, { runs: [run()], activeRunId: "run-1" });
      },
    ],
    [
      "a run that waits for approval",
      async () => {
        await change(voice, { mode: "manual", voiceState: "OFF" });
        await change(brainStore, {
          runs: [run({ state: "awaiting-approval" })],
          activeRunId: "run-1",
          approval: { tool: "files.delete", risk: "high" },
        });
      },
    ],
    [
      "a run without a running stage, and a task on the ledger",
      async () => {
        await change(voice, { mode: "manual", voiceState: "OFF" });
        await change(brainStore, {
          runs: [
            run({
              stages: [{ id: "intent", label: "Understanding", state: "pending", ms: 0 }],
            }),
          ],
          activeRunId: "run-1",
          log: [{ id: "l1", at: 1, level: "error", line: "boom" }],
        });
        ledgerStore.tasks = [
          { id: "t-1", key: "k", kind: "k", title: "Sync", status: "running", progress: 3 },
        ];
        await act(async () => ledgerStore.emit(false));
      },
    ],
  ];

  for (const [name, set] of scenarios) {
    it(name, async () => {
      await set();
      const { live, hud } = await read();
      expect(hud.working).toBe(live.components.some((component) => component.active));
      expect(hud.session).toEqual(live.session);
      const active = brainStore.state["runs"] as { stages: { state: string; label: string }[] }[];
      const stage = active[0]?.stages.find((s) => s.state === "running");
      const expected = active.length ? (stage?.label ?? "Open file") : null;
      // A run that waits for his yes says the same on the row as under the mark.
      expect(hud.runLabel).toBe(brainStore.state["approval"] ? live.action : expected);
      if (brainStore.state["approval"]) expect(hud.runLabel).toBe("Waiting for your approval");
    });
  }

  it("derives the same numbers from plain inputs", () => {
    const brainState = {
      ...brain.getSnapshot(),
      runs: [run()],
      activeRunId: "run-1",
      approval: null,
      log: [],
    } as never;
    const none: LedgerState = { tasks: [], approvals: [] };
    const cue = voiceCueKey({ mode: "manual", voiceState: "OFF", paused: false });
    const hud = deriveHud(brainState, none, cue);
    expect(hud.working).toBe(true);
    expect(hud.runLabel).toBe("Doing the work");
    expect(hud.session.tokens).toBe(40);
    expect(
      deriveHud({ ...(brainState as object), runs: [], activeRunId: null } as never, none, cue),
    ).toMatchObject({ working: false, runLabel: null });
  });
});

describe("the selector hooks keep what did not change", () => {
  it("shallowEqual compares the first level by Object.is", () => {
    const inner = { a: 1 };
    expect(shallowEqual({ a: inner, b: 2 }, { a: inner, b: 2 })).toBe(true);
    expect(shallowEqual({ a: { a: 1 } }, { a: { a: 1 } })).toBe(false);
    expect(shallowEqual({ a: 1 }, { a: 1, b: undefined })).toBe(false);
    expect(shallowEqual(null, null)).toBe(true);
    expect(shallowEqual(null, { a: 1 })).toBe(false);
  });

  it("an object slice re-renders on a changed field only", async () => {
    let renders = 0;
    const select = (state: { status: string; muted: boolean }) => ({
      status: state.status,
      muted: state.muted,
    });
    const Probe = () => {
      renders += 1;
      const slice = useAssistantSlice(select, shallowEqual);
      return createElement("span", null, `${slice.status}|${slice.muted}`);
    };
    const probe = await mount(createElement(Probe));
    const first = renders;
    await change(voice, { interim: "a partial line", captions: [] });
    expect(renders).toBe(first);
    await change(voice, { status: "Hearing you" });
    expect(renders).toBe(first + 1);
    expect(probe.container.textContent).toContain("Hearing you|");
    await probe.unmount();
  });
});
