/**
 * Toolkit signals (src/lib/friday/toolkit-signals.ts, electron/tools.cjs buildServices `speak`, main `toolpacks:speak`):
 * a toolkit's notice reaches a toast and its spoken line reaches Auto mode whatever page is open, as plain capped text.
 * No Electron, no audio.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { attachToolkitSignals } from "../../src/lib/friday/toolkit-signals";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const tools = require_("../../electron/tools.cjs") as {
  buildServices: (
    raw: Record<string, unknown>,
    resolution: Record<string, unknown>,
  ) => { speak: (text: unknown) => unknown };
};

function fakeBridge() {
  const handlers: Record<string, ((payload: unknown) => void) | null> = {};
  const sub = (name: string) => (cb: (payload: unknown) => void) => {
    handlers[name] = cb;
    return () => {
      handlers[name] = null;
    };
  };
  return { handlers, bridge: { onToolNotice: sub("notice"), onToolSpeak: sub("speak") } };
}

describe("toolkit signals in the page", () => {
  it("shows a notice and hands a spoken line to Auto mode, as capped plain text", () => {
    const { handlers, bridge } = fakeBridge();
    const notices: string[][] = [];
    const lines: string[] = [];
    const off = attachToolkitSignals(bridge, {
      notice: (title, body) => notices.push([title, body]),
      speak: (line) => lines.push(line),
    });
    handlers["notice"]?.({ title: "Timer", body: "Tea  is\nready" });
    handlers["notice"]?.({ body: 42 });
    handlers["speak"]?.({ text: "x".repeat(900) });
    handlers["speak"]?.({ text: "   " });
    handlers["speak"]?.("not an object");
    expect(notices).toEqual([
      ["Timer", "Tea is ready"],
      ["FRIDAY", ""],
    ]);
    expect(lines).toEqual(["x".repeat(300)]);
    off();
    expect(handlers["notice"]).toBeNull();
    expect(handlers["speak"]).toBeNull();
  });

  it("does nothing without a desktop bridge", () => {
    const off = attachToolkitSignals(null, { notice: () => undefined, speak: () => undefined });
    expect(() => off()).not.toThrow();
  });

  it("is attached once at the app root", () => {
    const src = readFileSync(path.join(root, "src/routes/__root.tsx"), "utf8");
    expect(src).toContain("attachToolkitSignals(");
    expect(src).toContain('assistantMode.announceTask(line, { priority: "direct" })');
  });
});

describe("a toolkit's speak door", () => {
  const resolution = { toolkitId: "tools/time/timers", actionName: "timer", effectiveRisk: "safe" };

  it("passes one capped, single-line string to main, with the caller", () => {
    const said: unknown[][] = [];
    const services = tools.buildServices(
      { speak: (line: string, meta: unknown) => (said.push([line, meta]), true) },
      resolution,
    );
    expect(services.speak(`Tea\n\nready ${"y".repeat(400)}`)).toBe(true);
    expect(services.speak("   ")).toBe(false);
    expect(said).toHaveLength(1);
    expect(String(said[0]?.[0])).toMatch(/^Tea ready y+$/);
    expect(String(said[0]?.[0]).length).toBe(300);
    expect(said[0]?.[1]).toEqual({ caller: "tools/time/timers#timer" });
  });

  it("answers false when main offers no voice", () => {
    expect(tools.buildServices({}, resolution).speak("hello")).toBe(false);
  });

  it("is sent by main as toolpacks:speak and exposed by the preload", () => {
    const main = readFileSync(path.join(root, "electron/main.cjs"), "utf8");
    const preload = readFileSync(path.join(root, "electron/preload.cjs"), "utf8");
    expect(main).toContain('send("toolpacks:speak"');
    expect(preload).toContain('onToolSpeak: on("toolpacks:speak")');
    expect(preload).toContain('onToolNotice: on("toolpacks:notice")');
  });
});

describe("a toolkit's notices", () => {
  it("are capped per toolkit per minute, so a looping action cannot flood the desktop", () => {
    const shown: string[] = [];
    const raw = { notify: (title: string) => (shown.push(title), true) };
    const mod = require_("../../electron/tools.cjs") as {
      NOTICES_PER_MINUTE: number;
      buildServices: (
        raw: Record<string, unknown>,
        resolution: Record<string, unknown>,
      ) => { notify: (title: string, body: string) => unknown };
    };
    const services = mod.buildServices(raw, {
      toolkitId: "tools/test/flood",
      actionName: "go",
      effectiveRisk: "safe",
    });
    const answers = Array.from({ length: mod.NOTICES_PER_MINUTE + 3 }, (_, i) =>
      services.notify(`n${i}`, "body"),
    );
    expect(shown).toHaveLength(mod.NOTICES_PER_MINUTE);
    expect(answers.filter((a) => a === false)).toHaveLength(3);
  });
});
