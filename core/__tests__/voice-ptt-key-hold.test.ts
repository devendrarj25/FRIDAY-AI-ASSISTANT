/**
 * Push-to-talk as a real key HOLD inside Auto: key down opens or continues the turn, key up ends it, a configurable key,
 * and one global toggle shortcut that exists only while Auto asks for it. Fake clocks, fake keys, fake registrations.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  createHoldKeyHandlers,
  holdKeyDown,
  holdKeyUp,
  pttKeyChoice,
  pttKeyHint,
  PTT_ACCELERATORS,
  PTT_KEY_CHOICES,
  PTT_KEY_DEFAULT,
  sanitizePttKey,
  type PttKeyEvent,
} from "../../src/lib/friday/push-to-talk-key";
import {
  pttActive,
  pttCapturing,
  pttPhase,
  pttPress,
  pttRelease,
  pttSetAllowed,
  resetPtt,
  PTT_TAIL_DEFAULT_MS,
  PTT_TOGGLE_ACCELERATOR,
} from "../../src/lib/friday/push-to-talk";
import { DEFAULT_PREFERENCES, preferences } from "../../src/lib/friday/preferences";

const require_ = createRequire(import.meta.url);
const shortcutModule = require_("../../electron/ptt-shortcut.cjs") as {
  ACCELERATORS: readonly string[];
  DEFAULT_ACCELERATOR: string;
  resolveAccelerator: (value: unknown) => string;
  createPttShortcut: (deps: {
    register: (accelerator: string, handler: () => void) => boolean;
    unregister: (accelerator: string) => void;
    onToggle: () => void;
  }) => {
    set: (
      on: boolean,
      accelerator?: string,
    ) => { ok: boolean; registered: boolean; accelerator: string; reason: string };
    held: () => string;
  };
};
const read = (file: string) => readFileSync(resolve(process.cwd(), file), "utf8");

const T0 = 5_000_000;
const ctrlSpace: PttKeyEvent = { code: "Space", key: " ", ctrlKey: true };

describe("the hold key choices", () => {
  it("defaults to Ctrl+Space and reads an unknown stored value as the default", () => {
    expect(PTT_KEY_DEFAULT).toBe("ctrl-space");
    expect(DEFAULT_PREFERENCES.voice.pttKey).toBe("ctrl-space");
    for (const junk of [undefined, null, "", "Ctrl+Space", 5, "ctrl+x", {}]) {
      expect(sanitizePttKey(junk)).toBe("ctrl-space");
    }
    for (const choice of PTT_KEY_CHOICES) expect(sanitizePttKey(choice.id)).toBe(choice.id);
  });

  it("matches each choice exactly, so plain Space and typing keys stay free", () => {
    expect(holdKeyDown("ctrl-space", ctrlSpace)).toBe(true);
    expect(holdKeyDown("ctrl-space", { code: "Space", ctrlKey: false })).toBe(false);
    expect(holdKeyDown("ctrl-space", { code: "KeyA", key: "a", ctrlKey: true })).toBe(false);
    expect(holdKeyDown("ctrl-shift-space", { ...ctrlSpace, shiftKey: true })).toBe(true);
    expect(holdKeyDown("ctrl-shift-space", ctrlSpace)).toBe(false);
    expect(holdKeyDown("f9", { code: "F9" })).toBe(true);
    expect(holdKeyDown("f9", { code: "F9", ctrlKey: true })).toBe(false);
    expect(holdKeyDown("right-ctrl", { code: "ControlRight", ctrlKey: true })).toBe(true);
    expect(holdKeyDown("right-ctrl", { code: "ControlLeft", ctrlKey: true })).toBe(false);
  });

  it("ends the hold on the release of any key of the combination", () => {
    expect(holdKeyUp("ctrl-space", { code: "Space" })).toBe(true);
    expect(holdKeyUp("ctrl-space", { key: "Control", code: "ControlLeft" })).toBe(true);
    expect(holdKeyUp("ctrl-space", { code: "KeyA" })).toBe(false);
    expect(holdKeyUp("ctrl-shift-space", { key: "Shift", code: "ShiftLeft" })).toBe(true);
    expect(holdKeyUp("f9", { code: "F9" })).toBe(true);
    expect(holdKeyUp("f9", { code: "Space" })).toBe(false);
  });

  it("the picked key is what the button title tells the owner", () => {
    expect(pttKeyHint("ctrl-space")).toBe(
      "Hold to talk. Ctrl+Space in this window, Ctrl+Alt+Space toggles from anywhere.",
    );
    expect(pttKeyHint("f9")).toContain("F9 in this window");
    expect(pttKeyHint("nonsense")).toContain("Ctrl+Space");
  });

  it("stores the picked key through the preferences and refuses a junk one", () => {
    preferences.setVoice({ pttKey: "f9" });
    expect(preferences.getSnapshot().voice.pttKey).toBe("f9");
    preferences.setVoice({ pttKey: "bogus" as never });
    expect(preferences.getSnapshot().voice.pttKey).toBe("ctrl-space");
  });
});

describe("a real hold: key down opens, key up ends, the tail finishes", () => {
  beforeEach(() => resetPtt());
  afterEach(() => resetPtt());

  const harness = (over: Partial<{ enabled: boolean; key: unknown }> = {}) => {
    const log: string[] = [];
    let clock = T0;
    const config = { enabled: over.enabled ?? true, key: over.key ?? "ctrl-space" };
    const handlers = createHoldKeyHandlers({
      key: () => config.key,
      enabled: () => config.enabled,
      active: () => pttActive(clock),
      press: () => pttPress(clock),
      release: () => pttRelease(clock),
      changed: () => log.push("changed"),
      held: () => log.push("held"),
    });
    return {
      handlers,
      log,
      config,
      at: (ms: number) => {
        clock = T0 + ms;
      },
      now: () => clock,
    };
  };

  it("opens on key down, ignores the repeat of the held key, and ends on key up with a tail", () => {
    const h = harness();
    expect(h.handlers.down(ctrlSpace)).toBe(true);
    expect(pttActive(h.now())).toBe(true);
    expect(pttPhase(h.now())).toBe("listening");
    h.at(400);
    // The operating system repeats the key while it is down: the same hold, nothing restarts.
    expect(h.handlers.down({ ...ctrlSpace, repeat: true })).toBe(true);
    expect(h.log.filter((entry) => entry === "held")).toHaveLength(1);
    expect(pttActive(h.now())).toBe(true);
    h.at(2000);
    expect(h.handlers.up({ code: "Space" })).toBe(true);
    expect(pttActive(h.now())).toBe(false);
    expect(pttPhase(h.now())).toBe("finishing");
    expect(pttCapturing(h.now() + PTT_TAIL_DEFAULT_MS - 1)).toBe(true);
    expect(pttCapturing(h.now() + PTT_TAIL_DEFAULT_MS)).toBe(false);
  });

  it("takes the talk key only while Auto is on with push-to-talk: Chat and Manual never open anything", () => {
    const h = harness({ enabled: false });
    expect(h.handlers.down(ctrlSpace)).toBe(false);
    expect(pttActive(h.now())).toBe(false);
    expect(h.log).toEqual([]);
    expect(h.handlers.up({ code: "Space" })).toBe(false);
  });

  it("follows a changed key at once and does not answer the old one", () => {
    const h = harness({ key: "f9" });
    expect(h.handlers.down(ctrlSpace)).toBe(false);
    expect(h.handlers.down({ code: "F9" })).toBe(true);
    expect(pttActive(h.now())).toBe(true);
    h.at(1000);
    expect(h.handlers.up({ code: "Space" })).toBe(false);
    expect(pttActive(h.now())).toBe(true);
    expect(h.handlers.up({ code: "F9" })).toBe(true);
    expect(pttActive(h.now())).toBe(false);
  });

  it("opens nothing while the microphone is not allowed (mute, pause, Stop everything)", () => {
    const h = harness();
    pttSetAllowed(false);
    expect(h.handlers.down(ctrlSpace)).toBe(true);
    expect(pttActive(h.now())).toBe(false);
    pttSetAllowed(true);
  });

  it("a tap shorter than the slip window opens nothing", () => {
    const h = harness();
    h.handlers.down(ctrlSpace);
    h.at(100);
    h.handlers.up({ code: "Space" });
    expect(pttCapturing(h.now())).toBe(false);
  });
});

describe("the global toggle shortcut", () => {
  const make = (registerOk = true) => {
    const calls: string[] = [];
    const slot = shortcutModule.createPttShortcut({
      register: (accelerator) => {
        calls.push(`register:${accelerator}`);
        if (!registerOk) throw new Error("refused");
        return true;
      },
      unregister: (accelerator) => calls.push(`unregister:${accelerator}`),
      onToggle: () => calls.push("toggle"),
    });
    return { slot, calls };
  };

  it("the renderer table and the main table hold the same accelerators", () => {
    expect([...shortcutModule.ACCELERATORS].sort()).toEqual([...PTT_ACCELERATORS].sort());
    expect(shortcutModule.DEFAULT_ACCELERATOR).toBe(PTT_TOGGLE_ACCELERATOR);
    for (const choice of PTT_KEY_CHOICES) {
      expect(shortcutModule.resolveAccelerator(choice.accelerator)).toBe(choice.accelerator);
      expect(pttKeyChoice(choice.id).accelerator).toBe(choice.accelerator);
    }
  });

  it("registers only what the table allows: anything else reads the default, never an arbitrary key", () => {
    for (const junk of ["Control+Alt+Delete", "Alt+F4", "", undefined, 5, "CommandOrControl+Q"]) {
      expect(shortcutModule.resolveAccelerator(junk)).toBe("Control+Alt+Space");
    }
    const { slot, calls } = make();
    expect(slot.set(true, "Alt+F4").accelerator).toBe("Control+Alt+Space");
    expect(calls).toEqual(["register:Control+Alt+Space"]);
  });

  it("is held only while asked, and released the moment Auto stops asking", () => {
    const { slot, calls } = make();
    expect(slot.held()).toBe("");
    expect(slot.set(true)).toMatchObject({ ok: true, registered: true, reason: "" });
    expect(slot.held()).toBe("Control+Alt+Space");
    // Asking again for the same key registers nothing twice.
    slot.set(true, "Control+Alt+Space");
    expect(calls.filter((call) => call.startsWith("register"))).toHaveLength(1);
    expect(slot.set(false)).toMatchObject({ ok: true, registered: false });
    expect(slot.held()).toBe("");
    expect(calls).toContain("unregister:Control+Alt+Space");
    // Releasing a key that is not held does nothing.
    const before = calls.length;
    slot.set(false);
    expect(calls).toHaveLength(before);
  });

  it("moves to a new key by releasing the old one first, so two keys are never held", () => {
    const { slot, calls } = make();
    slot.set(true);
    const row = slot.set(true, "Control+Alt+F9");
    expect(row).toMatchObject({ ok: true, registered: true, accelerator: "Control+Alt+F9" });
    expect(calls).toEqual([
      "register:Control+Alt+Space",
      "unregister:Control+Alt+Space",
      "register:Control+Alt+F9",
    ]);
    expect(slot.held()).toBe("Control+Alt+F9");
  });

  it("says why when the system refuses, and never claims a key nobody holds", () => {
    const refused = make(false);
    const row = refused.slot.set(true);
    expect(row.ok).toBe(false);
    expect(row.registered).toBe(false);
    expect(row.reason).toContain("the system refused that shortcut");
    expect(refused.slot.held()).toBe("");
    const busy = shortcutModule.createPttShortcut({
      register: () => false,
      unregister: () => undefined,
      onToggle: () => undefined,
    });
    expect(busy.set(true)).toMatchObject({
      ok: false,
      registered: false,
      reason: "another app holds that shortcut",
    });
  });

  it("main registers it only through the slot, on request, and releases it on quit", () => {
    const main = read("electron/main.cjs");
    expect(main).toContain('require("./ptt-shortcut.cjs").createPttShortcut');
    expect(main).toContain('ipcMain.handle("voice:ptt-shortcut", (_e, on, accelerator)');
    expect(main).toMatch(/app\.on\("will-quit", \(\) => \{\s*setPttShortcut\(false\);/);
    expect(main).not.toMatch(/globalShortcut\.register\(PTT/);
  });

  it("the session asks for it only while Auto is on with push-to-talk, with the picked key, and releases it", () => {
    const mode = read("src/lib/friday/assistant-mode.ts");
    expect(mode).toContain(
      'const want = this.state.mode === "auto" && this.listenStyle() === "push-to-talk"',
    );
    expect(mode).toContain("pttKeyChoice(voice.pttKey).accelerator");
    expect(mode).toContain("api?.setPttShortcut?.(want, accelerator)");
    expect(mode).toContain("api?.setPttShortcut?.(false, shortcutKey)");
    expect(mode).toContain(
      'if (this.state.mode !== "auto" || this.listenStyle() !== "push-to-talk") return;',
    );
  });
});
