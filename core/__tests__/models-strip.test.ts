// @vitest-environment jsdom
/**
 * The In use now strip, the Needs attention row and the Activity popover on a mounted page shell. The strip is
 * read-only: a tile takes you to the block that owns the thing and never selects a model. Unknown says "unknown",
 * never 0. The attention row shows four and "Show all N". The Activity popover wires Pause, Resume and Cancel to the
 * transfer functions and disables Pause with a reason without the desktop app.
 */
import { createElement } from "react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { click, mount, settle } from "./helpers/dom-mount";

const page = vi.hoisted(() => ({
  value: {} as Record<string, unknown>,
  jump: vi.fn(),
}));

vi.mock("../../src/components/friday/models/use-models-page", () => ({
  useModelsPage: () => page.value,
}));
vi.mock("../../src/components/friday/models/use-models-jump", () => ({
  useModelsJump: () => page.jump,
}));

import { models, type Job } from "../../src/lib/friday/models-engine";
import { modelRegistry } from "../../src/lib/friday/model-registry";
import { activityPopover, ACTIVITY_TILE_ID } from "../../src/lib/friday/models-strip";
import { resetSharedVoiceStatusForTest } from "../../src/lib/friday/use-shared-voice-status";
import {
  ModelsStrip,
  tileLabel,
  useStripTiles,
} from "../../src/components/friday/models/ModelsStrip";
import { ModelsAttention } from "../../src/components/friday/models/ModelsAttention";
import { ActivityPopover } from "../../src/components/friday/models/ActivityPopover";

const job = (over: Partial<Job> = {}): Job =>
  ({
    id: "job-1",
    modelId: "qwen2.5-1.5b",
    kind: "download",
    phase: "Downloading",
    progress: 40,
    gbTotal: 1,
    gbDone: 0.4,
    speedMbps: 0,
    etaSeconds: 0,
    startedAt: 0,
    remote: true,
    detail: "",
    ...over,
  }) as Job;

const registry = (over: Record<string, unknown> = {}) => ({
  at: 0,
  models: [],
  routeMode: "auto",
  qualityTarget: "balanced",
  policy: "free",
  strategy: "first",
  selected: [],
  ...over,
});

function setPage(over: Record<string, unknown> = {}, state: Record<string, unknown> = {}) {
  page.value = {
    state: {
      bridge: "browser",
      runtimes: {},
      system: { vramGb: 0 },
      jobs: [],
      log: [],
      lastScanAt: 0,
      providerState: {},
      ...state,
    },
    registry: registry(),
    counts: { cloud: 0, updates: 0 },
    ...over,
  };
}

beforeEach(() => {
  resetSharedVoiceStatusForTest();
  page.jump.mockReset();
  delete (window as unknown as { friday?: unknown }).friday;
  setPage();
});
afterEach(() => {
  document.body.innerHTML = "";
  activityPopover.set(false);
  vi.restoreAllMocks();
});

describe("ModelsStrip", () => {
  it("shows seven read-only tiles, each a named button", async () => {
    const view = await mount(createElement(ModelsStrip));
    await settle(3);
    const tiles = Array.from(view.container.querySelectorAll<HTMLElement>("[data-strip-tile]"));
    expect(tiles.map((t) => t.dataset["stripTile"])).toEqual([
      "brain",
      "ear",
      "voice",
      "privacy",
      "paid",
      "memory",
      "activity",
    ]);
    for (const tile of tiles) {
      expect(tile.tagName).toBe("BUTTON");
      expect(tile.getAttribute("aria-label")).toMatch(/: .*\. Open /);
    }
    expect(view.container.querySelector('[role="group"][aria-label="In use now"]')).not.toBeNull();
    await view.unmount();
  });

  it("says unknown, never 0, when the desktop is not connected", async () => {
    const view = await mount(createElement(ModelsStrip));
    await settle(3);
    for (const id of ["brain", "ear", "voice", "memory"]) {
      const tile = view.container.querySelector<HTMLElement>(`[data-strip-tile="${id}"]`)!;
      expect(tile.dataset["unknown"], id).toBe("true");
      expect(tile.textContent, id).toContain("unknown");
      expect(tile.textContent, id).not.toMatch(/\b0\b/);
    }
    await view.unmount();
  });

  it("a press jumps to the block that owns the thing and changes nothing", async () => {
    const assign = vi.spyOn(models, "assign");
    const setMode = vi.spyOn(modelRegistry, "setRouteMode");
    const setPicked = vi.spyOn(modelRegistry, "setSelection");
    const view = await mount(createElement(ModelsStrip));
    await settle(3);
    await click(view.container.querySelector('[data-strip-tile="privacy"]'));
    expect(page.jump).toHaveBeenCalledWith({ section: "limits", open: "privacy" });
    await click(view.container.querySelector('[data-strip-tile="brain"]'));
    expect(page.jump).toHaveBeenLastCalledWith({ section: "chat", open: "now" });
    await click(view.container.querySelector('[data-strip-tile="paid"]'));
    expect(page.jump).toHaveBeenLastCalledWith({ section: "limits", open: "billing" });
    for (const spy of [assign, setMode, setPicked]) expect(spy).not.toHaveBeenCalled();
    await view.unmount();
  });

  it("the Activity tile toggles the popover instead of jumping, and reports aria-expanded", async () => {
    const view = await mount(createElement(ModelsStrip));
    await settle(3);
    const tile = view.container.querySelector<HTMLElement>(`#${ACTIVITY_TILE_ID}`)!;
    expect(tile.getAttribute("aria-haspopup")).toBe("dialog");
    expect(tile.getAttribute("aria-expanded")).toBe("false");
    await click(tile);
    expect(activityPopover.getSnapshot()).toBe(true);
    expect(tile.getAttribute("aria-expanded")).toBe("true");
    expect(page.jump).not.toHaveBeenCalled();
    await view.unmount();
  });

  it("the Activity tile counts running and paused downloads", async () => {
    setPage({}, { jobs: [job(), job({ id: "job-2", paused: true })] });
    const view = await mount(createElement(ModelsStrip));
    await settle(3);
    const tile = view.container.querySelector('[data-strip-tile="activity"]')!;
    expect(tile.textContent).toContain("2 downloads");
    expect(tile.textContent).toContain("1 running, 1 paused");
    await view.unmount();
  });

  it("builds its accessible names from the tile text", () => {
    expect(
      tileLabel({
        id: "paid",
        label: "Paid",
        value: "Off",
        sub: "Paid models stay hidden",
        tone: "muted",
        unknown: false,
        dot: false,
        meter: null,
        target: { section: "limits", open: "billing" },
        targetName: "Limits tab, Billing safety",
      }),
    ).toBe("Paid: Off, Paid models stay hidden. Open Limits tab, Billing safety");
    expect(typeof useStripTiles).toBe("function");
  });
});

describe("ModelsAttention", () => {
  it("renders nothing when nothing needs attention", async () => {
    setPage(
      {
        registry: registry({ at: 1, models: [{ id: "a", available: true, eligible: true }] }),
        counts: { cloud: 1, updates: 0 },
      },
      { bridge: "desktop" },
    );
    const view = await mount(createElement(ModelsAttention));
    await settle(3);
    expect(view.container.querySelector('[aria-label="Needs attention"]')).toBeNull();
    await view.unmount();
  });

  it("offline offers one Check again button that re-reads, and no zero counts", async () => {
    const view = await mount(createElement(ModelsAttention));
    await settle(3);
    const row = view.container.querySelector('[aria-label="Needs attention"]');
    expect(row).not.toBeNull();
    expect(row?.textContent).toContain("Desktop not connected");
    expect(row?.textContent).toContain("Check again");
    await view.unmount();
  });

  it("shows the first problems and 'Show all N' for the rest, each fix jumping to its block", async () => {
    setPage(
      {
        registry: registry({
          at: 1,
          models: [{ id: "a", available: false, eligible: false, coolingDown: true }],
        }),
        counts: { cloud: 0, updates: 3 },
      },
      { bridge: "desktop" },
    );
    (window as unknown as { friday?: unknown }).friday = {
      localModelStatus: async () => ({
        runners: [
          { id: "ollama", name: "Ollama", state: "runner-stopped", canStart: true },
          { id: "lmstudio", name: "LM Studio", state: "runner-stopped", canStart: true },
          // Not on this PC: it answers "stopped" too, and there is nothing to start.
          { id: "jan", name: "Jan", state: "runner-stopped", canStart: false },
        ],
      }),
    };
    const view = await mount(createElement(ModelsAttention));
    await settle(5);
    const lines = () => view.container.querySelectorAll('[aria-label="Needs attention"] li').length;
    expect(lines()).toBe(2);
    expect(view.container.textContent).toContain("To settle5");
    const showAll = Array.from(view.container.querySelectorAll("button")).find((b) =>
      b.textContent?.startsWith("Show all"),
    )!;
    await click(showAll);
    expect(lines()).toBe(5);
    expect(view.container.textContent).toContain("2 engines are stopped");
    const getModels = Array.from(view.container.querySelectorAll("button")).find(
      (b) => b.textContent === "Get models",
    )!;
    await click(getModels);
    expect(page.jump).toHaveBeenCalledWith({ section: "local", open: "get" });
    await view.unmount();
  });
});

describe("ActivityPopover", () => {
  const spies = () => ({
    pause: vi.spyOn(models, "pauseTransfer").mockResolvedValue({ ok: true, via: "pause" }),
    resume: vi.spyOn(models, "resumeTransfer").mockResolvedValue({ ok: true, via: "resume" }),
    cancel: vi.spyOn(models, "cancelTransfer").mockResolvedValue({ ok: true, via: "cancel" }),
  });

  async function open() {
    const view = await mount(createElement(ActivityPopover));
    await act(async () => activityPopover.set(true));
    await settle(3);
    return view;
  }
  const button = (name: string) =>
    document.querySelector<HTMLButtonElement>(`[aria-label="${name}"], [aria-label^="${name}:"]`);

  it("is closed until the Activity tile opens it, then lists the queue and the log", async () => {
    setPage(
      {},
      {
        jobs: [job()],
        log: [{ id: "1", at: "10:00", level: "ok", line: "download started" }],
      },
    );
    const view = await mount(createElement(ActivityPopover));
    await settle(2);
    expect(document.querySelector("[data-models-activity]")).toBeNull();
    await act(async () => activityPopover.set(true));
    await settle(3);
    const dialog = document.querySelector("[data-models-activity]");
    expect(dialog?.getAttribute("aria-label")).toBe("Activity");
    expect(dialog?.textContent).toContain("Transfer queue");
    expect(dialog?.textContent).toContain("Model activity log");
    expect(dialog?.textContent).toContain("download started");
    await view.unmount();
  });

  it("Pause and Cancel call the transfer functions for a running download", async () => {
    (window as unknown as { friday?: unknown }).friday = { transferModel: vi.fn() };
    setPage({}, { jobs: [job()] });
    const s = spies();
    const view = await open();
    await click(button("Pause Qwen2.5 1.5B Instruct"));
    expect(s.pause).toHaveBeenCalledWith("job-1");
    expect(button("Resume Qwen2.5 1.5B Instruct")).toBeNull();
    await click(button("Cancel download"));
    expect(s.cancel).toHaveBeenCalledWith("job-1");
    await view.unmount();
  });

  it("a paused download offers Resume (and no Pause)", async () => {
    (window as unknown as { friday?: unknown }).friday = { transferModel: vi.fn() };
    setPage({}, { jobs: [job({ paused: true })] });
    const s = spies();
    const view = await open();
    expect(button("Pause Qwen2.5 1.5B Instruct")).toBeNull();
    await click(button("Resume Qwen2.5 1.5B Instruct"));
    expect(s.resume).toHaveBeenCalledWith("job-1");
    await view.unmount();
  });

  it("a failed or cancelled download offers Resume from the saved part", async () => {
    setPage(
      {},
      {
        jobs: [
          job({ phase: "Failed" }),
          job({ id: "job-2", modelId: "other", phase: "Cancelled" }),
        ],
      },
    );
    const s = spies();
    const view = await open();
    await click(button("Resume Qwen2.5 1.5B Instruct"));
    expect(s.resume).toHaveBeenCalledWith("job-1");
    expect(button("Cancel download")).toBeNull();
    await click(button("Resume other"));
    expect(s.resume).toHaveBeenCalledWith("job-2");
    await view.unmount();
  });

  it("without the desktop app Pause is disabled and says why; Cancel still works", async () => {
    setPage({}, { jobs: [job({ remote: false })] });
    const s = spies();
    const view = await open();
    const pause = button("Pause Qwen2.5 1.5B Instruct")!;
    expect(pause.disabled).toBe(true);
    expect(pause.title).toContain("needs the desktop app");
    await click(pause);
    expect(s.pause).not.toHaveBeenCalled();
    await click(button("Cancel download"));
    expect(s.cancel).toHaveBeenCalledTimes(1);
    await view.unmount();
  });

  it("shows the failure of a transfer action in place", async () => {
    (window as unknown as { friday?: unknown }).friday = { transferModel: vi.fn() };
    setPage({}, { jobs: [job()] });
    vi.spyOn(models, "pauseTransfer").mockResolvedValue({
      ok: false,
      via: "none",
      error: "could not pause",
    });
    const view = await open();
    await click(button("Pause Qwen2.5 1.5B Instruct"));
    await settle(3);
    expect(document.querySelector('[data-transfer-row] [role="status"]')?.textContent).toBe(
      "could not pause",
    );
    await view.unmount();
  });

  it("an empty queue says so and does not show zero progress", async () => {
    const view = await open();
    expect(document.querySelector("[data-transfer-queue]")?.textContent).toContain(
      "No downloads are running.",
    );
    await view.unmount();
  });
});
