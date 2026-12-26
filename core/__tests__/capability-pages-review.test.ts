// @vitest-environment jsdom
/**
 * What the six capability pages share beyond their list: one group for one subject, long lists in steps, runs told in
 * plain words, the ways Back works in a window without an address bar, and the open page in view in the side bar.
 */
import { act, createElement, useRef } from "react";
import { Link, useRouterState } from "@tanstack/react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  capabilityView,
  categoryOf,
} from "../../src/components/friday/capability/capability-model";
import { RunsPanel } from "../../src/components/friday/capability/RunsPanel";
import { useRevealOpenRow } from "../../src/components/friday/nav-thumb";
import type { RuntimeRow } from "../../src/components/friday/tools/RuntimesPanel";
import { runtimesShown } from "../../src/components/friday/tools/runtimes-shown";
import {
  askerWords,
  decisionWords,
  matchesQuery,
  tookWords,
  type ToolRun,
} from "../../src/components/friday/tools/tool-model";
import type { CapabilityItem } from "../../src/lib/friday/capability-trees";
import {
  bindHistoryKeys,
  historyStepOfButton,
  historyStepOfKey,
} from "../../src/lib/friday/history-keys";
import { PLUGINS_ADDRESS } from "../../src/lib/friday/plugins-sections";
import { TOOL_SECTIONS } from "../../src/lib/friday/tool-sections";
import { ArgsForm } from "../../src/components/friday/capability/ArgsForm";
import { InputFields } from "../../src/components/friday/workflows/InputFields";
import { GrowingText } from "../../src/components/friday/GrowingText";
import { pluginMayDo } from "../../src/components/friday/plugins/plugin-model";
import type { ToolActionView } from "../../src/components/friday/tools/tool-model";
import { mount, mountInRouter, settle } from "./helpers/dom-mount";

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

const key = (over: Partial<KeyboardEventInit>) => ({
  key: "",
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  ...over,
});

describe("the groups of a list", () => {
  it("puts two words for one subject in one group, and the old word still finds the item", () => {
    expect(["dev", "Developer", "code"].map((word) => categoryOf(word).toLowerCase())).toEqual([
      "developer",
      "developer",
      "developer",
    ]);
    expect(categoryOf("study")).toBe("study");
    const view = capabilityView({
      id: "skills/core/a",
      tree: "skills",
      segment: "core",
      origin: "app",
      name: "A",
      version: "1",
      summary: "Does it.",
      description: "",
      category: "finance",
      path: "",
      manifestFile: null,
      entry: null,
      permissions: [],
      inputs: [],
      approvalPrompt: "",
      risk: "safe",
      enabled: true,
      configured: true,
      updatedAt: 0,
    } as unknown as CapabilityItem);
    expect(view.category).toBe("money");
    expect(matchesQuery(view, "finance")).toBe(true);
  });
});

describe("a run in plain words", () => {
  it("tells time, decision and who asked", () => {
    expect([12.4, 4210, 60_000, 185_000].map(tookWords)).toEqual([
      "12 ms",
      "4.2 s",
      "1 min",
      "3 min 5 s",
    ]);
    // No "60.0 s" on the way to a minute.
    expect(tookWords(59_990)).toBe("1 min");
    expect(decisionWords("ask")).toBe("asked you");
    expect(decisionWords("")).toBe("");
    const nameOf = (id: string) => (id === "plugins/installed/heat" ? "Heat Guard" : "");
    expect(askerWords("plugins/installed/heat", nameOf)).toBe("asked by Heat Guard");
    expect(askerWords("plugins/installed/gone-away", nameOf)).toBe("asked by gone away");
    expect(askerWords("model", nameOf)).toBe("asked by the model");
    expect(askerWords("mcp", nameOf)).toBe("asked by a connected app");
  });

  it("shows those words in Activity, never the id of the one that asked", async () => {
    const run = {
      at: 1,
      id: "tools/core/system",
      action: "sensors",
      ok: true,
      ms: 2,
      decision: "allow",
      via: "plugins/installed/heat",
    } as unknown as ToolRun;
    const nothing = () => undefined;
    const view = await mount(
      createElement(RunsPanel, {
        runs: [run],
        error: null,
        now: 2,
        nameOf: () => "System Monitor",
        askerOf: () => "Heat Guard",
        actionOf: () => "Read the sensors",
        onRetry: nothing,
        onRunAgain: nothing,
        onClear: nothing,
        clearing: false,
        canClear: true,
      }),
    );
    expect(view.container.textContent).toContain("Read the sensors · asked by Heat Guard");
    expect(view.container.textContent).not.toContain("plugins/installed");
    await view.unmount();
  });
});

describe("a run list that is full", () => {
  it("says that it holds only the newest, because the tab counts every run of today", async () => {
    const panel = (count: number) =>
      createElement(RunsPanel, {
        runs: Array.from({ length: count }, (_, i) => ({
          at: i + 1,
          id: "plugins/installed/heat",
          action: "x",
          ok: true,
          ms: 1,
          decision: "",
        })) as unknown as ToolRun[],
        error: null,
        now: 100,
        nameOf: () => "Heat Guard",
        onRetry: () => undefined,
        onRunAgain: () => undefined,
        onClear: () => undefined,
        clearing: false,
        canClear: true,
      });
    const full = await mount(panel(58));
    expect(full.container.textContent).toContain("the newest 50 · inputs are not kept");
    await full.unmount();
    const short = await mount(panel(3));
    expect(short.container.textContent).not.toContain("the newest");
    await short.unmount();
  });
});

describe("a text pasted into a field", () => {
  const NOTES = "Asha sends the quote by Friday\nRavi fixes the printer";
  /** What the browser does on a paste: the field itself decides which characters it can hold. */
  const paste = async (field: Element | null, text: string) => {
    const box = field as HTMLInputElement | HTMLTextAreaElement;
    const proto = box instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(proto.prototype, "value")!.set!.call(box, text);
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };

  it("keeps its lines in the Run fields of a workflow and in the Test form of every kind", async () => {
    const run = vi.fn();
    const first = await mount(
      createElement(InputFields, {
        specs: [{ name: "text", label: "The text, pasted", type: "text" }] as never,
        values: {},
        onChange: run,
      }),
    );
    await paste(first.container.querySelector("textarea, input"), NOTES);
    expect(run).toHaveBeenLastCalledWith({ text: NOTES });
    await first.unmount();

    const test = vi.fn();
    const second = await mount(
      createElement(ArgsForm, {
        action: {
          name: "run",
          params: { type: "object", properties: { text: { type: "string" } } },
        } as unknown as ToolActionView,
        text: "{}",
        onText: test,
        disabled: false,
      }),
    );
    await paste(second.container.querySelector("textarea, input"), NOTES);
    expect(JSON.parse(test.mock.lastCall![0])).toEqual({ text: NOTES });
    await second.unmount();
  });

  it("still sends on Enter, and not on Shift+Enter or while a Hindi word is being typed", async () => {
    const sent = vi.fn();
    const view = await mount(createElement(GrowingText, { onEnter: sent, "aria-label": "Say it" }));
    const press = async (over: KeyboardEventInit) =>
      act(async () => {
        view.container
          .querySelector("textarea")!
          .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, ...over }));
      });
    await press({ shiftKey: true });
    await press({ isComposing: true });
    expect(sent).not.toHaveBeenCalled();
    await press({});
    expect(sent).toHaveBeenCalledTimes(1);
    await view.unmount();
  });
});

describe("what a plugin may do", () => {
  it("names its writing buttons, though the plugin as a whole only watches", () => {
    const door = (label: string, risk: string) => ({ label, risk }) as never;
    const lines = pluginMayDo({
      permissions: ["notify"],
      toolInfo: [door("Backup status", "safe")],
      commandInfo: [door("Watch a folder", "write")],
      uses: ["tools/filesystem/backup-sync#run"],
    });
    expect(lines).toEqual([
      "Reads and answers without asking: Backup status.",
      "Changes files or settings, and asks first: Watch a folder.",
      "Does not use the network.",
      "May ask for 1 of FRIDAY's tools; one that changes something asks you itself.",
    ]);
  });
});

describe("runtimes", () => {
  it("stand with an update first, then the installed ones, and each filter shows what it counts", () => {
    const row = (name: string, installed: string | null, outdated = false) =>
      ({ name, installed, outdated }) as unknown as RuntimeRow;
    const all = [row("a", null), row("b", "1"), row("c", "1", true), row("d", null)];
    const names = (show: Parameters<typeof runtimesShown>[1]) =>
      runtimesShown(all, show).map((rt) => rt.name);
    expect(names("all")).toEqual(["c", "b", "a", "d"]);
    expect(names("updates")).toEqual(["c"]);
    expect(names("installed")).toEqual(["c", "b"]);
    expect(names("missing")).toEqual(["a", "d"]);
  });
});

describe("the addresses", () => {
  it("end with Add & create and Activity on Tools as on its sister pages", () => {
    expect(TOOL_SECTIONS.slice(-2).map((section) => section.key)).toEqual(["create", "activity"]);
  });

  it("name one part of Events and permissions", () => {
    expect(PLUGINS_ADDRESS.parse({ section: "events", part: "permissions" })).toMatchObject({
      section: "events",
      part: "permissions",
    });
  });
});

describe("Back without an address bar", () => {
  it("knows Alt+Left, Alt+Right, the browser keys and the side buttons, and nothing near them", () => {
    expect(historyStepOfKey(key({ key: "ArrowLeft", altKey: true }))).toBe("back");
    expect(historyStepOfKey(key({ key: "ArrowRight", altKey: true }))).toBe("forward");
    expect(historyStepOfKey(key({ key: "BrowserBack" }))).toBe("back");
    expect(historyStepOfKey(key({ key: "ArrowLeft" }))).toBeNull();
    expect(historyStepOfKey(key({ key: "ArrowLeft", altKey: true, ctrlKey: true }))).toBeNull();
    expect([0, 1, 2, 3, 4].map(historyStepOfButton)).toEqual([null, null, null, "back", "forward"]);
  });

  it("goes nowhere under an open question or once it is let go", () => {
    const history = { back: vi.fn(), forward: vi.fn() };
    const off = bindHistoryKeys(history);
    const press = () =>
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowLeft", altKey: true, cancelable: true }),
      );
    press();
    expect(history.back).toHaveBeenCalledTimes(1);
    document.body.innerHTML = '<div role="alertdialog"></div>';
    press();
    expect(history.back).toHaveBeenCalledTimes(1);
    document.body.innerHTML = "";
    window.dispatchEvent(new MouseEvent("mouseup", { button: 4, cancelable: true }));
    expect(history.forward).toHaveBeenCalledTimes(1);
    off();
    press();
    expect(history.back).toHaveBeenCalledTimes(1);
  });
});

describe("the side bar", () => {
  it("brings the row of the open page into view after every change of page, not after a change of tab", async () => {
    const seen: (string | null)[] = [];
    const proto = Element.prototype as { scrollIntoView?: unknown };
    const before = proto.scrollIntoView;
    proto.scrollIntoView = function (this: Element) {
      seen.push(this.getAttribute("href"));
    };
    const Bar = () => {
      const bar = useRef<HTMLElement>(null);
      const path = useRouterState({ select: (state) => state.location.pathname });
      useRevealOpenRow(bar, []);
      return createElement(
        "nav",
        { ref: bar },
        ["/agents", "/plugins"].map((to) =>
          createElement(
            Link,
            { key: to, to, "aria-current": path === to ? "page" : undefined } as never,
            to,
          ),
        ),
      );
    };
    try {
      const view = await mountInRouter(createElement(Bar), "/agents");
      await settle();
      seen.length = 0;
      await view.go("/plugins");
      await settle();
      expect(seen).toEqual(["/plugins"]);
      await view.go("/plugins", { section: "events" });
      await settle();
      expect(seen).toEqual(["/plugins"]);
      await act(async () => undefined);
      await view.unmount();
    } finally {
      proto.scrollIntoView = before;
    }
  });
});
