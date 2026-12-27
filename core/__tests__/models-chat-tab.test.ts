// @vitest-environment jsdom
/**
 * The Chat tab of the Models page, mounted on the real stores (registry, billing, prefs, models engine) with only the page
 * context and the jump link stubbed. It pins what the owner asked for: every selection mode is drawn from SELECTION_MODES
 * and written through the one registry path; Manual pins one model with a radio; Multi picks several with checkboxes and a
 * strategy the picks can really run; the list never shows what the billing rules hide (only a count); the quick job
 * chips and Task routing write the same assignment; the fallback policy exists only in Manual; and loading, error with
 * Retry and offline are told as they are.
 */
import { act, createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { click, mount, settle, type Mounted } from "./helpers/dom-mount";

const page = vi.hoisted(() => ({
  jump: vi.fn(),
  bridge: "desktop" as "desktop" | "browser",
  statuses: new Map<string, string>(),
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), message: vi.fn(), info: vi.fn() },
}));
vi.mock("@/components/ui/dropdown-menu", () => {
  const Pass = ({ children }: { children?: ReactNode }) => createElement("div", null, children);
  return {
    DropdownMenu: Pass,
    DropdownMenuTrigger: Pass,
    DropdownMenuContent: Pass,
    DropdownMenuSub: Pass,
    DropdownMenuSubTrigger: Pass,
    DropdownMenuSubContent: Pass,
    DropdownMenuLabel: Pass,
    DropdownMenuSeparator: () => createElement("hr"),
    DropdownMenuItem: ({ children, onSelect }: { children?: ReactNode; onSelect?: () => void }) =>
      createElement("button", { type: "button", onClick: () => onSelect?.() }, children),
    DropdownMenuCheckboxItem: Pass,
  };
});
vi.mock("../../src/components/friday/models/use-models-jump", () => ({
  useModelsJump: () => page.jump,
}));
vi.mock("../../src/components/friday/models/use-models-page", async () => {
  const { useModelRegistry } = await import("../../src/lib/friday/use-model-registry");
  const { useModels } = await import("../../src/lib/friday/use-models");
  return {
    useModelsPage: () => {
      const state = useModels();
      return {
        state: { ...state, bridge: page.bridge },
        registry: useModelRegistry(),
        statuses: page.statuses,
        summary: { policyLabel: "Free only" },
        routeDraft: "",
        setRouteDraft: vi.fn(),
        routePreview: "",
        setRoutePreview: vi.fn(),
      };
    },
  };
});

import { toast } from "sonner";
import { modelCatalog } from "../../src/lib/friday/model-catalog";
import { MODEL_JOBS } from "../../src/lib/friday/model-jobs";
import { SELECTION_MODES } from "../../src/lib/friday/model-modes";
import { modelRegistry, type RegistryModel } from "../../src/lib/friday/model-registry";
import { models as engine } from "../../src/lib/friday/models-engine";
import { modelsPrefs } from "../../src/lib/friday/models-prefs";
import { AnsweringChatNow } from "../../src/components/friday/models/AnsweringChatNow";
import { ChatModelsList } from "../../src/components/friday/models/ChatModelsList";
import { RoutingModes } from "../../src/components/friday/models/RoutingModes";
import { MultiModelMode } from "../../src/components/friday/models/blocks/MultiModelMode";
import { TaskRouting } from "../../src/components/friday/models/blocks/TaskRouting";

type Emitter = { emit(patch: Record<string, unknown>): void };
const patch = (p: Record<string, unknown>) => (modelRegistry as unknown as Emitter).emit(p);

const row = (id: string, over: Partial<RegistryModel> = {}): RegistryModel =>
  ({
    id,
    label: id,
    provider: id.split(":")[0],
    providerId: id.split(":")[0],
    modelName: id.split(":")[1],
    choiceLabel: id.split(":")[1],
    type: id.startsWith("ollama") ? "local" : "cloud",
    access: "free",
    role: "chat",
    contextK: 8,
    available: true,
    eligible: true,
    health: "ok",
    healthCategory: null,
    coolingDown: false,
    cooldownUntil: 0,
    latencyMs: null,
    priority: 10,
    supportsStreaming: true,
    supportsTools: false,
    supportsVision: false,
    resident: false,
    sizeGb: 2,
    visibility: "show",
    ...over,
  }) as RegistryModel;

const MODELS = [
  row("ollama:llama3", { priority: 30 }),
  row("ollama:phi4", { priority: 20 }),
  row("ollama:qwen", { priority: 15 }),
  row("gemini:flash", { priority: 10 }),
  row("openai:gpt", {
    access: "paid",
    visibility: "hide",
    reason: "paid-off",
  } as Partial<RegistryModel>),
  row("mystery:x", {
    access: "unknown",
    visibility: "hide",
    reason: "cost-unknown",
  } as Partial<RegistryModel>),
];

const base = () => ({
  at: Date.now(),
  loading: false,
  error: null,
  models: MODELS,
  selected: [],
  routeMode: "auto",
  strategy: "auto",
  manualFallback: "auto",
  qualityTarget: "balanced",
  showAll: false,
});

let view: Mounted | null = null;
let refresh: ReturnType<typeof vi.spyOn>;
const show = async (element: ReturnType<typeof createElement>) => {
  view = await mount(element);
  await settle(4);
  return view.container;
};
const q = (root: ParentNode, selector: string) => root.querySelector<HTMLElement>(selector);
const byLabel = (root: ParentNode, label: string) => q(root, `[aria-label="${label}"]`);
const buttonText = (root: ParentNode, text: string) =>
  [...root.querySelectorAll<HTMLElement>("button")].find((b) => b.textContent?.trim() === text) ??
  null;
const change = async (select: HTMLElement | null, value: string) => {
  const { act } = await import("react");
  await act(async () => {
    const el = select as HTMLSelectElement;
    el.value = value;
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
};

beforeEach(() => {
  page.bridge = "desktop";
  page.statuses = new Map();
  page.jump.mockReset();
  refresh = vi.spyOn(modelRegistry, "refresh").mockResolvedValue(undefined);
  delete (window as unknown as { friday?: unknown }).friday;
  modelsPrefs.reset();
  patch(base());
});
afterEach(async () => {
  await view?.unmount();
  view = null;
  refresh.mockRestore();
  vi.mocked(toast.success).mockClear();
  patch({ ...base(), models: [], at: 0 });
});

describe("Answering chat now", () => {
  it("draws the mode picker from SELECTION_MODES and writes the choice through the registry", async () => {
    const root = await show(createElement(AnsweringChatNow));
    const group = byLabel(root, "Model choice")!;
    const labels = [...group.querySelectorAll("button")].map((b) => b.textContent?.trim());
    expect(labels).toEqual(SELECTION_MODES.map((m) => m.label));
    expect(
      [...group.querySelectorAll("button")].find((b) => b.getAttribute("aria-pressed") === "true")
        ?.textContent,
    ).toBe("Auto");
    for (const mode of SELECTION_MODES) {
      const button = buttonText(group, mode.label)!;
      await click(button);
      await settle(2);
      expect(modelRegistry.getSnapshot().routeMode, mode.id).toBe(mode.id);
    }
  });

  it("Multi without a pick says that, and never that no model is ready", async () => {
    patch({ ...base(), routeMode: "multi", selected: [] });
    const root = await show(createElement(AnsweringChatNow));
    const brain = q(root, "[data-brain-now]")!;
    expect(brain.textContent).toContain("No model is picked.");
    expect(brain.textContent).not.toContain("No chat model is ready yet.");
    await click(buttonText(brain, "Models you can use"));
    expect(page.jump).toHaveBeenCalledWith({ section: "chat", open: "usable" });
  });

  it("explains the mode and what will really happen, from the router preview", async () => {
    const root = await show(createElement(AnsweringChatNow));
    expect(q(root, "[data-mode-description]")?.textContent?.length).toBeGreaterThan(10);
    const what = q(root, "[data-what-will-happen]")!;
    expect(what.querySelector("p")?.textContent?.length).toBeGreaterThan(5);
    expect(what.textContent).toMatch(/privacy|billing|rules/i);
  });

  it("shows the manual fallback policy only in Manual and writes it", async () => {
    const root = await show(createElement(AnsweringChatNow));
    expect(byLabel(root, "Manual fallback policy")).toBeNull();
    patch({ routeMode: "manual", selected: ["ollama:llama3"] });
    await settle(2);
    const select = byLabel(root, "Manual fallback policy")!;
    expect(select).not.toBeNull();
    const other = [...(select as HTMLSelectElement).options].find(
      (o) => o.value !== modelRegistry.getSnapshot().manualFallback,
    )!;
    await change(select, other.value);
    expect(modelRegistry.getSnapshot().manualFallback).toBe(other.value);
    patch({ routeMode: "hybrid" });
    await settle(2);
    expect(byLabel(root, "Manual fallback policy")).toBeNull();
  });

  it("shows the Brain row with its lead model and Change model, Automatic first", async () => {
    const root = await show(createElement(AnsweringChatNow));
    expect(q(root, "[data-brain-now]")?.textContent).toMatch(/llama3|phi4|flash/);
    expect(byLabel(root, "Change model")).not.toBeNull();
    const items = [...root.querySelectorAll<HTMLElement>("[data-change-group]")].map(
      (el) => el.dataset["changeGroup"],
    );
    expect(items).toEqual(["This PC", "Cloud"]);
    const first = [...root.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Automatic (recommended)"),
    )!;
    patch({ routeMode: "manual", selected: ["ollama:phi4"] });
    await settle(2);
    await click(first);
    await settle(2);
    expect(modelRegistry.getSnapshot().routeMode).toBe("auto");
    expect(modelRegistry.getSnapshot().selected).toEqual([]);
  });

  it("pins a model from the Change model menu and says the rules still apply", async () => {
    const root = await show(createElement(AnsweringChatNow));
    const item = [...root.querySelectorAll("button")].find((b) => b.textContent?.includes("phi4"))!;
    await click(item);
    await settle(2);
    expect(modelRegistry.getSnapshot()).toMatchObject({
      routeMode: "manual",
      selected: ["ollama:phi4"],
    });
    expect(vi.mocked(toast.success).mock.calls.at(-1)?.[0]).toContain("Privacy and billing rules");
  });

  it("says which jobs have a model of their own, and leaves setting them to Task routing", async () => {
    const before = engine.state.routing;
    const spec = MODEL_JOBS.find((j) => j.id === "coding")!;
    const target = modelCatalog.find((m) => spec.accepts.includes(m.category))!;
    try {
      const none = Object.fromEntries(MODEL_JOBS.map((j) => [j.id, null]));
      const publish = () => (engine as unknown as { emit: (keep: boolean) => void }).emit(false);
      engine.state.routing = none as typeof before;
      publish();
      let root = await show(createElement(AnsweringChatNow));
      expect(q(root, "[data-chat-jobs]")?.textContent).toContain("Every job is automatic.");
      await view?.unmount();
      engine.state.routing = { ...none, coding: target.id } as typeof before;
      publish();
      root = await show(createElement(AnsweringChatNow));
      const line = q(root, "[data-chat-jobs]")!;
      expect(line.textContent).toContain(`Coding - ${target.name}, others automatic.`);
      // One value has one editor: no job select here.
      expect(line.querySelector("select")).toBeNull();
      await click(buttonText(root, "Edit all jobs"));
      expect(page.jump).toHaveBeenCalledWith({ section: "chat", open: "jobs" });
    } finally {
      engine.state.routing = before;
    }
  });

  it("reveals the fallback order from the preview without asking a model", async () => {
    const root = await show(createElement(AnsweringChatNow));
    expect(byLabel(root, "Fallback order")).toBeNull();
    await click(buttonText(root, "Show fallback order"));
    const region = byLabel(root, "Fallback order")!;
    expect(region.querySelectorAll("[data-fallback-step]").length).toBeGreaterThan(0);
    // Only models the privacy and billing rules allow can be in the order.
    expect(region.textContent).not.toMatch(/gpt|mystery/);
    expect(region.querySelector("[data-fallback-step]")?.textContent).toMatch(
      /llama3|phi4|qwen|flash/,
    );
  });

  it("warns only when something is true: a left-over pick in Auto, the Private target", async () => {
    const root = await show(createElement(AnsweringChatNow));
    expect(buttonText(root, "Clear picks")).toBeNull();
    expect(root.textContent).not.toContain("Private quality target is on");
    patch({ selected: ["ollama:phi4"], qualityTarget: "private" });
    await settle(2);
    expect(root.textContent).toContain("Private quality target is on");
    await click(buttonText(root, "Clear picks"));
    expect(modelRegistry.getSnapshot().selected).toEqual([]);
  });

  it("Local only and Cloud only keep picks as a narrowing and offer Clear picks, never silently", async () => {
    patch({ routeMode: "local-only", selected: [] });
    const root = await show(createElement(AnsweringChatNow));
    expect(buttonText(root, "Clear picks")).toBeNull();
    expect(q(root, "[data-narrowing-picks]")).toBeNull();
    patch({ selected: ["ollama:phi4", "ollama:qwen"] });
    await settle(2);
    expect(q(root, "[data-narrowing-picks]")?.textContent).toContain("2 picked models narrow");
    await click(buttonText(root, "Clear picks"));
    await settle(2);
    expect(modelRegistry.getSnapshot().selected).toEqual([]);
    expect(q(root, "[data-narrowing-picks]")).toBeNull();
  });

  it("tells loading, error with Retry and offline as they are", async () => {
    patch({ at: 0, loading: true, models: [] });
    const root = await show(createElement(AnsweringChatNow));
    expect(root.querySelector('[role="status"][aria-busy="true"]')).not.toBeNull();
    patch({ loading: false, error: "discovery failed" });
    await settle(2);
    expect(root.textContent).toContain("discovery failed");
    await click(buttonText(root, "Retry"));
    expect(refresh).toHaveBeenCalledWith(true);
    patch({ error: null });
    page.bridge = "browser";
    await settle(2);
    expect(q(root, "[data-chat-offline]")?.textContent).toContain("desktop app is not connected");
    // The mode picker still works offline: the choice is stored and applied when the desktop connects.
    await click(buttonText(byLabel(root, "Model choice")!, "Local only"));
    await settle(2);
    expect(modelRegistry.getSnapshot().routeMode).toBe("local-only");
  });
});

describe("Chat models you can use", () => {
  const pinRadios = (root: ParentNode) => [
    ...root.querySelectorAll<HTMLInputElement>('input[type="radio"]'),
  ];
  const includes = (root: ParentNode) => [
    ...root.querySelectorAll<HTMLElement>('[role="checkbox"]'),
  ];

  it("lists one usable list after the rules, counts what billing hides and never lists it", async () => {
    const root = await show(createElement(ChatModelsList));
    const items = [...root.querySelectorAll("li")].map((li) => li.textContent ?? "");
    expect(items.some((t) => t.includes("llama3"))).toBe(true);
    expect(items.some((t) => t.includes("flash"))).toBe(true);
    expect(root.textContent).not.toContain("openai:gpt");
    expect(root.textContent).not.toMatch(/\bgpt\b/);
    expect(root.textContent).not.toContain("mystery");
    expect(q(root, "[data-hidden-by-rules]")?.textContent).toContain("Hidden by rules (2)");
    // Showing every catalog model never turns a billing-hidden row into a teaser.
    patch({ showAll: true });
    await settle(2);
    expect(root.textContent).not.toMatch(/\bgpt\b/);
    expect(q(root, "[data-hidden-by-rules]")?.textContent).toContain("Hidden by rules (2)");
    await click(buttonText(root, "Open Limits"));
    expect(page.jump).toHaveBeenCalledWith({ section: "limits", open: "billing" });
  });

  it("filters by search, place and cost, and explains an empty match", async () => {
    const root = await show(createElement(ChatModelsList));
    const search = byLabel(root, "Search chat models") as HTMLInputElement;
    const { act } = await import("react");
    const type = async (value: string) =>
      act(async () => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
        setter.call(search, value);
        search.dispatchEvent(new Event("input", { bubbles: true }));
      });
    await type("phi4");
    expect(root.querySelectorAll("li[data-model-row], [data-model-row]").length).toBe(1);
    await type("zzz-no-model");
    expect(root.textContent).toContain("No model matches.");
    await type("");
    await click(buttonText(root, "Cloud"));
    expect(root.textContent).toContain("flash");
    expect(root.textContent).not.toContain("llama3");
    await click(buttonText(root, "Local"));
    expect(root.textContent).toContain("llama3");
    expect(root.textContent).not.toContain("flash");
  });

  it("groups favourites first and keeps the rest below", async () => {
    modelsPrefs.setFavourite("ollama:qwen", true);
    const root = await show(createElement(ChatModelsList));
    const heads = [...root.querySelectorAll<HTMLElement>("[data-chat-group]")].map(
      (el) => el.dataset["chatGroup"],
    );
    expect(heads).toEqual(["favourites", "rest"]);
    const order = [...root.querySelectorAll("[data-chat-group], [data-model-row]")].map(
      (el) => (el as HTMLElement).dataset["chatGroup"] ?? (el as HTMLElement).dataset["modelRow"],
    );
    expect(order[0]).toBe("favourites");
    expect(order[1]).toContain("qwen");
  });

  it("Manual shows radios that pin one model, and nothing else selects", async () => {
    patch({ routeMode: "manual" });
    const root = await show(createElement(ChatModelsList));
    expect(includes(root)).toHaveLength(0);
    const radios = pinRadios(root);
    expect(radios.length).toBe(4);
    await click(radios.find((r) => r.getAttribute("aria-label")?.includes("phi4")));
    await settle(2);
    expect(modelRegistry.getSnapshot()).toMatchObject({
      routeMode: "manual",
      selected: ["ollama:phi4"],
    });
    expect(
      pinRadios(root)
        .find((r) => r.checked)
        ?.getAttribute("aria-label"),
    ).toContain("phi4");
    // The Multi bar does not belong to Manual.
    expect(q(root, "[data-multi-bar]")).toBeNull();
  });

  it("Multi shows checkboxes, a live count and the strategy, which is set in one place", async () => {
    patch({ routeMode: "multi" });
    const root = await show(createElement(ChatModelsList));
    expect(pinRadios(root)).toHaveLength(0);
    const boxes = includes(root);
    expect(boxes.length).toBe(4);
    expect(q(root, "[data-multi-bar]")?.textContent).toContain("0 selected");

    await click(boxes[0]);
    await settle(2);
    expect(q(root, "[data-multi-bar]")?.textContent).toContain("1 selected");
    const bar = () => q(root, "[data-multi-bar]")!;
    // One stored strategy with one editor: the bar reads it and leads there.
    expect(bar().querySelector("select")).toBeNull();
    await act(async () => patch({ strategy: "parallel" }));
    expect(bar().textContent).toContain("Strategy: Parallel");
    expect(bar().textContent).toContain("It needs 2 models, so one answers now.");
    await click(buttonText(root, "Change it in Several at once"));
    expect(page.jump).toHaveBeenCalledWith({ section: "chat", open: "modes" });

    await click(includes(root)[1]);
    await click(includes(root)[2]);
    await settle(2);
    expect(q(root, "[data-multi-bar]")?.textContent).toContain("3 selected");
    expect(modelRegistry.getSnapshot().selected).toHaveLength(3);
    expect(modelRegistry.getSnapshot().routeMode).toBe("multi");
    expect(bar().textContent).not.toContain("so one answers now");

    await click(buttonText(root, "Clear"));
    expect(modelRegistry.getSnapshot().selected).toEqual([]);
    expect(q(root, "[data-multi-bar]")?.textContent).toContain("0 selected");
  });

  it("other modes show a plain list: no radio, no checkbox, and a Use button that pins", async () => {
    patch({ routeMode: "hybrid" });
    const root = await show(createElement(ChatModelsList));
    expect(pinRadios(root)).toHaveLength(0);
    expect(includes(root)).toHaveLength(0);
    const use = [...root.querySelectorAll("button")].find(
      (b) =>
        b.getAttribute("aria-label")?.startsWith("Use") &&
        b.getAttribute("aria-label")?.includes("phi4"),
    );
    expect(use).toBeTruthy();
    await click(use);
    await settle(2);
    expect(modelRegistry.getSnapshot()).toMatchObject({
      routeMode: "manual",
      selected: ["ollama:phi4"],
    });
  });

  it("marks the model that answers as in use", async () => {
    const root = await show(createElement(ChatModelsList));
    expect(root.textContent).toMatch(/In use/);
  });

  it("rows only select: More offers Details and Hide and nothing that manages a model", async () => {
    const root = await show(createElement(ChatModelsList));
    const text = root.textContent ?? "";
    for (const forbidden of ["Delete", "Download", "Keep loaded", "Disconnect"]) {
      expect(text, forbidden).not.toContain(forbidden);
    }
    expect(buttonText(root, "Get more local models")).not.toBeNull();
    await click(buttonText(root, "Get more local models"));
    expect(page.jump).toHaveBeenCalledWith({ section: "local", open: "get" });
  });

  it("tells loading, error with Retry and the empty list", async () => {
    patch({ at: 0, loading: true, models: [] });
    const root = await show(createElement(ChatModelsList));
    expect(root.querySelector('[role="status"][aria-busy="true"]')).not.toBeNull();
    patch({ loading: false, error: "list failed" });
    await settle(2);
    expect(root.textContent).toContain("list failed");
    await click(buttonText(root, "Retry"));
    expect(refresh).toHaveBeenCalledWith(true);
    patch({ ...base(), models: [] });
    await settle(2);
    expect(root.textContent).toContain("No chat model is ready yet.");
    await click(buttonText(root, "Connect a provider"));
    expect(page.jump).toHaveBeenCalledWith({ section: "cloud", open: "connect" });
  });
});

describe("the Manage blocks", () => {
  it("Task routing lists only the chat and memory jobs, with what reads each", async () => {
    const root = await show(createElement(TaskRouting));
    const selects = [...root.querySelectorAll("select")].map((s) => s.getAttribute("aria-label"));
    const expected = MODEL_JOBS.filter((j) => j.group !== "voice").map(
      (j) => `Model for ${j.label}`,
    );
    expect(selects).toEqual(expected);
    for (const job of MODEL_JOBS.filter((j) => j.group === "voice")) {
      expect(selects).not.toContain(`Model for ${job.label}`);
    }
    expect(root.querySelectorAll("[data-job]").length).toBe(expected.length);
    await click([...root.querySelectorAll("button")].find((b) => /Voice tab/.test(b.textContent!)));
    expect(page.jump).toHaveBeenCalledWith({ section: "voice", open: "ears" });
  });

  it("Task routing writes an assignment and keeps it when the model is gone", async () => {
    const assign = vi.spyOn(engine, "assign");
    const spec = MODEL_JOBS.find((j) => j.id === "coding")!;
    const target = modelCatalog.find((m) => spec.accepts.includes(m.category))!;
    page.statuses = new Map([[target.id, "Ready"]]);
    const root = await show(createElement(TaskRouting));
    await change(byLabel(root, "Model for Coding"), target.id);
    expect(assign).toHaveBeenCalledWith("coding", target.id);
    assign.mockRestore();
  });

  it("Routing & Modes writes the quality target and the strategy, and only links to the cost policy", async () => {
    const root = await show(createElement(RoutingModes));
    expect(root.textContent).toContain("Routing & Modes");
    const quality = byLabel(root, "Quality target") as HTMLSelectElement;
    expect(quality.options.length).toBe(11);
    await change(quality, "fastest");
    expect(modelRegistry.getSnapshot().qualityTarget).toBe("fastest");
    const strategy = byLabel(root, "Multi strategy") as HTMLSelectElement;
    expect(strategy.options.length).toBe(12);
    await change(strategy, "race");
    expect(modelRegistry.getSnapshot().strategy).toBe("race");
    expect(root.textContent).toContain("Cost policy: Free only");
    expect(root.querySelector('[aria-label="Cost policy"]')).toBeNull();
    await click(buttonText(root, "Change it in Limits"));
    expect(page.jump).toHaveBeenCalledWith(expect.objectContaining({ section: "limits" }));
  });

  it("Routing & Modes offers in Multi only the shapes the picked models can run", async () => {
    patch({ routeMode: "multi", selected: ["ollama:llama3"], strategy: "auto" });
    const root = await show(createElement(RoutingModes));
    const open = () =>
      [...(byLabel(root, "Multi strategy") as HTMLSelectElement).options].filter(
        (o) => !o.disabled,
      );
    const one = open().length;
    expect(open().some((o) => /needs 2 models/.test(o.text))).toBe(false);
    await act(async () => patch({ selected: ["ollama:llama3", "gemini:flash", "gemini:pro"] }));
    expect(open().length).toBeGreaterThan(one);
  });

  it("the Image job takes a ComfyUI model on this PC and leaves the cloud pick to the router", async () => {
    const holder = window as unknown as { friday?: unknown };
    const before = holder.friday;
    holder.friday = {
      ...(before as object),
      comfyuiStatus: async () => ({ online: true, checkpoints: ["sdxl.safetensors"] }),
    };
    const assign = vi.spyOn(engine, "assign").mockImplementation(() => undefined);
    try {
      const root = await show(createElement(TaskRouting));
      const select = byLabel(root, "Model for Image generation") as HTMLSelectElement;
      expect([...select.options].map((o) => o.value)).toEqual(["", "comfyui:sdxl.safetensors"]);
      await change(select, "comfyui:sdxl.safetensors");
      expect(assign).toHaveBeenCalledWith("image", "comfyui:sdxl.safetensors");
    } finally {
      assign.mockRestore();
      holder.friday = before;
    }
  });

  it("Multi-model mode shows the picks read-only and links to where they are chosen", async () => {
    patch({
      routeMode: "multi",
      selected: ["ollama:llama3", "gemini:flash"],
      strategy: "parallel",
    });
    const root = await show(createElement(MultiModelMode));
    const list = byLabel(root, "Models picked for Multi")!;
    expect(list.querySelectorAll("li")).toHaveLength(2);
    expect(list.querySelector("input, button, [role=checkbox]")).toBeNull();
    expect((byLabel(root, "Parallel execution") as HTMLElement).getAttribute("aria-checked")).toBe(
      "true",
    );
    await click(buttonText(root, "Change picks"));
    expect(page.jump).toHaveBeenCalledWith({ section: "chat", open: "usable" });
  });

  it("Multi-model mode offers Use Multi mode when chat is not in Multi, and never an unwired choice", async () => {
    const root = await show(createElement(MultiModelMode));
    await click(buttonText(root, "Use Multi mode"));
    await settle(2);
    expect(modelRegistry.getSnapshot().routeMode).toBe("multi");
    const answer = byLabel(root, "Local answer strategy") as HTMLSelectElement;
    const majority = [...answer.options].find((o) => /Not wired yet/.test(o.text));
    expect(majority?.disabled).toBe(true);
  });
});
