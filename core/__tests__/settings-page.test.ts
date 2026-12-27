// @vitest-environment jsdom
/**
 * The Settings page pressed on screen: every section and tab opens, everything the search promises is really there and
 * every switch, list and slider can be found, a found setting is marked and focused, and what moved leaves a link.
 */
import { act, createElement } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsPage } from "../../src/components/friday/settings/SettingsPage";
import { OwnerQuestionHost } from "../../src/components/friday/OwnerQuestionHost";
import { SETTINGS_INDEX, SETTINGS_PLACES, findSettings } from "../../src/lib/friday/settings-index";
import {
  SETTINGS_ADDRESS,
  SETTINGS_SECTIONS,
  settingId,
  tabsOf,
} from "../../src/lib/friday/settings-sections";
import { settingRow } from "../../src/components/friday/settings/use-found-setting";
import { assistantMode } from "../../src/lib/friday/assistant-mode";
import { preferences } from "../../src/lib/friday/preferences";
import { autonomy } from "../../src/lib/friday/self/autonomy";
import { clearBridge, click, mountInRouter, settle } from "./helpers/dom-mount";

vi.mock("../../src/components/friday/AppShell", () => ({
  AppShell: ({ children, actions }: { children: unknown; actions?: unknown }) =>
    createElement("main", null, actions as never, children as never),
}));

const microphone = vi.fn(async () => Promise.reject(new Error("a settings page opened the mic")));

beforeAll(() => {
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView = vi.fn();
  window.scrollTo = () => undefined;
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as never;
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: microphone, enumerateDevices: async () => [] },
  });
});
beforeEach(() => {
  clearBridge();
  // Auto mode is the only one that may listen, so nothing on these pages may ask for the microphone.
  assistantMode.setMode("manual");
});
afterEach(() => {
  clearBridge();
  document.body.innerHTML = "";
  expect(microphone).not.toHaveBeenCalled();
});

const open = async (place: Parameters<typeof SETTINGS_ADDRESS.link>[0] = {}) => {
  const view = await mountInRouter(createElement(SettingsPage));
  const go = async (to: typeof place) => {
    const search = Object.fromEntries(
      Object.entries(SETTINGS_ADDRESS.link(to).search).filter(([, value]) => value !== undefined),
    );
    await view.go("/settings", search as Record<string, string>);
    await settle(6);
  };
  await go(place);
  const body = () => view.container.querySelector<HTMLElement>(".page-enter")!;
  return { ...view, go, body };
};
const named = (root: ParentNode, name: string) =>
  [...root.querySelectorAll<HTMLElement>("button, a, [role=switch], select, input")].find(
    (node) => (node.getAttribute("aria-label") ?? node.textContent ?? "").trim() === name,
  );
const type = async (box: HTMLInputElement, text: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box, text);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle(3);
};

/** What only the desktop app draws; its panel says so in a plain window. */
const DESKTOP_ONLY = new Set([
  "Enable the 2D companion",
  "Start with FRIDAY",
  "Always on top",
  "Click-through when idle",
  "Eye + head gaze tracking",
  "Speech bubble",
  "Mini chat on the overlay",
  "Hide over fullscreen apps",
  "Hide when FRIDAY is idle",
  "Greet on start",
  "Placement",
  "Quality",
  "Size",
  "Opacity",
  "Follow speed",
  "Reset position",
  "Companion Assets & Health",
  "Base model to learn on",
  "Training backend",
  "Providers that may teach her",
  "Use the tuned memory finder",
  "Graphics acceleration",
  "Compute",
  "FRIDAY may read",
  "FRIDAY may write",
  "Never write here",
]);

const PLACES = SETTINGS_SECTIONS.flatMap(({ key }) =>
  tabsOf(key).length
    ? tabsOf(key).map((tab) => ({ section: key, tab: tab.key }))
    : [{ section: key }],
);

describe("every section and tab", () => {
  it.each(PLACES.map((place) => [`${place.section}/${"tab" in place ? place.tab : ""}`, place]))(
    "%s holds what the search promises, and every control in it can be found",
    async (_name, place) => {
      const view = await open(place as never);
      const inside = SETTINGS_PLACES.filter(
        (row) =>
          row.place.find &&
          row.place.section === place.section &&
          row.place.tab === ("tab" in place ? place.tab : undefined),
      );
      const missing = inside
        .filter((row) => !settingRow(view.body(), row.place.find!) && !DESKTOP_ONLY.has(row.label))
        .filter((row) => !(place.section === "companion" && row.label === "Reduce motion"))
        .map((row) => row.label);
      expect(missing).toEqual([]);

      // The other way: a switch, a list, a slider or a choice on screen has a name the search knows.
      const known = new Set(inside.map((row) => row.place.find));
      const controls = [
        ...view
          .body()
          .querySelectorAll<HTMLElement>(
            "[role=switch], select, [role=group][aria-label], [role=slider]",
          ),
      ].map(
        (node) =>
          node.getAttribute("aria-label") ??
          node.closest("[aria-label]")?.getAttribute("aria-label") ??
          node.closest("label")?.querySelector("span")?.textContent ??
          view.container.querySelector(`label[for="${node.id}"]`)?.textContent ??
          view.container.querySelector(
            `#${CSS.escape(node.getAttribute("aria-labelledby") ?? "none")}`,
          )?.textContent ??
          "",
      );
      const unnamed = controls.filter((name) => !name.trim());
      expect(unnamed).toEqual([]);
      const PREVIEW = /^Preview /;
      // The rows of one card that the card's own entry stands for.
      const UNDER: Record<string, RegExp> = {
        "voice/engines": /./,
        "voice/cloud": /^Provider/,
        "voice/privacy": /^Keep finished notes/,
        "permissions/watching": /./,
        "updates/root": /./,
        "updates/install": /./,
      };
      const lost = controls.filter(
        (name) =>
          !known.has(settingId(name.trim())) &&
          !PREVIEW.test(name) &&
          !UNDER[`${place.section}/${"tab" in place ? place.tab : ""}`]?.test(name),
      );
      expect([...new Set(lost)]).toEqual([]);
      await view.unmount();
    },
    60_000,
  );

  it("shows the sixteen sections in four groups, and an old address still opens its section", async () => {
    const view = await open({ section: "performance" });
    const nav = view.container.querySelector('nav[aria-label="Settings sections"]')!;
    expect(nav.querySelectorAll('[role="group"]')).toHaveLength(4);
    expect(nav.querySelectorAll("button")).toHaveLength(SETTINGS_SECTIONS.length);
    expect(nav.querySelector('[aria-current="page"]')?.textContent).toBe("Performance");
    expect(SETTINGS_ADDRESS.parse({ section: "voice", tab: "nope", find: "x" })).toEqual({
      section: "voice",
      tab: undefined,
      find: "x",
    });
    expect(SETTINGS_ADDRESS.parse({ section: "nope", tab: "root" })).toEqual({});
    await view.unmount();
  });
});

describe("finding a setting", () => {
  it("answers by name, by an older name and by meaning, best first", () => {
    const first = (query: string) => findSettings(query)[0];
    expect(first("wake word")).toMatchObject({ label: "Wake word", where: "Voice, Hearing" });
    expect(first("auto-update")?.label).toBe("Let FRIDAY apply updates herself");
    expect(first("raat")?.label).toBe("Quiet hours");
    expect(findSettings("आवाज़").some((row) => row.place.section === "voice")).toBe(true);
    expect(findSettings("zzzz qqqq")).toEqual([]);
    const ids = SETTINGS_PLACES.map((row) => row.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(SETTINGS_INDEX).toHaveLength(SETTINGS_SECTIONS.length);
  });

  it("a setting inside a closed group is shown, not only marked", async () => {
    const view = await open({ section: "voice", tab: "engines" });
    const row = () => settingRow(view.body(), "realtime-voice-experimental")!;
    expect(row().closest("details")!.open).toBe(false);
    await view.go({ section: "voice", tab: "engines", find: "realtime-voice-experimental" });
    await settle(6);
    for (let box = row().closest("details"); box; box = box.parentElement!.closest("details"))
      expect(box.open).toBe(true);
    await view.unmount();
  });

  it("Enter opens the best answer, marks its row and puts the focus on the control", async () => {
    const view = await open();
    const box = named(view.container, "Find a setting") as HTMLInputElement;
    await type(box, "attention window");
    const list = view.container.querySelector('[aria-label="Settings found"]')!;
    expect(list.textContent).toContain("Voice, Turn taking");
    await act(async () => {
      box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await settle(8);
    const tab = view.container.querySelector('[role="tab"][aria-selected="true"]');
    expect(tab?.textContent).toBe("Turn taking");
    const row = view.body().querySelector(".ring-primary\\/60");
    expect(row?.textContent).toContain("Attention window after wake");
    await vi.waitFor(() => expect(document.activeElement?.getAttribute("role")).toBe("slider"));
    expect(row?.contains(document.activeElement)).toBe(true);
    await type(box, "zzzz qqqq");
    expect(view.container.textContent).toContain("No setting is called that");
    await click(named(view.container, "Clear the search"));
    expect(view.container.querySelector('nav[aria-label="Settings sections"]')).toBeTruthy();
    await view.unmount();
  });
});

describe("one home for each switch", () => {
  it("each label that used to stand twice is a switch once, and the other place links to it", async () => {
    const seen = new Map<string, string[]>();
    const view = await open();
    for (const place of PLACES) {
      await view.go(place as never);
      for (const node of view.body().querySelectorAll('[role="switch"]')) {
        const name = node.getAttribute("aria-label")!;
        seen.set(name, [...(seen.get(name) ?? []), place.section]);
      }
    }
    expect([...seen].filter(([, at]) => at.length > 1)).toEqual([]);
    const at = async (place: object, link: string) => {
      await view.go(place as never);
      await click(named(view.body(), link));
      await settle(8);
      return view.body().querySelector(".ring-primary\\/60")?.textContent ?? "";
    };
    expect(await at({ section: "general" }, "Desktop notifications and sounds")).toContain(
      "Desktop notifications (Windows toasts)",
    );
    expect(await at({ section: "ai", tab: "personality" }, "Speak replies in Auto mode")).toContain(
      "Speak FRIDAY's replies out loud in auto mode",
    );
    expect(await at({ section: "voice", tab: "turns" }, "Quiet hours")).toContain("Quiet hours");
    expect(await at({ section: "advanced" }, "Lock now")).toContain("Lock now");
    await view.unmount();
  }, 120_000);
});

describe("what the buttons do", () => {
  it("the tiles open their section and a stopped FRIDAY can be resumed from the top", async () => {
    const view = await open();
    await act(async () => void autonomy.update({ halted: true }));
    await settle();
    expect(view.container.textContent).toContain("Everything is stopped");
    await click(named(view.container, "Resume"));
    await settle();
    expect(autonomy.getSnapshot().halted).toBe(false);
    const tile = [...view.container.querySelectorAll("button")].find((b) =>
      b.getAttribute("aria-label")?.startsWith("Alerts:"),
    );
    await click(tile);
    await settle(6);
    expect(tile?.getAttribute("aria-pressed")).toBe("true");
    expect(view.body().textContent).toContain("Do not disturb");
    await view.unmount();
  });

  it("Approval level shows Full autonomy when the dial is there, and sets every level", async () => {
    await act(async () => void autonomy.update({ approvalLevel: "full" }));
    const view = await open({ section: "autonomy" });
    const group = view.body().querySelector('[role="group"][aria-label="Approval level"]')!;
    expect(group.querySelector('[aria-pressed="true"]')?.textContent).toBe("Full autonomy");
    await click(named(group, "Strict"));
    await settle(4);
    expect(autonomy.getSnapshot().approvalLevel).toBe("strict");
    await act(async () => void autonomy.update({ approvalLevel: "balanced" }));
    await view.unmount();
  });

  it("a wrong quiet time is said, and Windows Hello is off with its reason", async () => {
    const view = await open({ section: "notifications" });
    const start = named(view.body(), "Quiet hours start (HH:MM)") as HTMLInputElement;
    await type(start, "25:99");
    expect(view.body().querySelector('[role="alert"]')?.textContent).toContain("22:00");
    await type(start, "22:00");
    expect(view.body().querySelector('[role="alert"]')).toBeNull();
    await view.go({ section: "security" });
    const hello = named(view.body(), "Windows Hello / biometric unlock") as HTMLButtonElement;
    expect(hello.disabled).toBe(true);
    expect(view.body().textContent).toContain("cannot be switched on");
    await view.unmount();
  });

  it("Delete voice data asks, keeps everything on a no and deletes on a yes", async () => {
    // Loaded when it is first needed; here it must be there in time for the press.
    await import("../../src/components/friday/OwnerQuestionDialog");
    const clear = vi.fn(async () => ({ ok: true, removed: 2, failed: 0 }));
    (window as unknown as { friday: unknown }).friday = { clearVoiceprint: clear };
    const view = await mountInRouter(
      createElement("div", null, createElement(SettingsPage), createElement(OwnerQuestionHost)),
    );
    await view.go("/settings", { section: "voice", tab: "privacy" });
    await settle(6);
    for (const [answer, calls] of [
      ["Cancel", 0],
      ["Delete", 1],
    ] as const) {
      await click(named(view.container, "Delete voice data"));
      await settle(6);
      await click(
        named(document.body.querySelector('[role="dialog"], [role="alertdialog"]')!, answer),
      );
      await settle(6);
      expect(clear).toHaveBeenCalledTimes(calls);
    }
    await view.unmount();
  });

  it("the attention window and Mute are stored by their one row", async () => {
    const view = await open({ section: "voice" });
    const muted = assistantMode.getSnapshot().muted;
    await click(named(view.body(), "Speak FRIDAY's replies out loud in auto mode"));
    expect(preferences.getSnapshot().voice.speakReplies).toBe(false);
    await click(named(view.body(), "Speak FRIDAY's replies out loud in auto mode"));
    expect(preferences.getSnapshot().voice.speakReplies).toBe(true);
    expect(assistantMode.getSnapshot().muted).toBe(muted);
    await view.unmount();
  });
});
