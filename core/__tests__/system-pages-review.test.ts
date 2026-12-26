// @vitest-environment jsdom
/**
 * Models, Install Manager, Settings, Status, Self-Management and Doctor say one thing about one fact: a voice that
 * cannot speak is not green, an address in a program's answer is no version, a note is not a question, one yes asks the
 * same everywhere, and a notice opens the tab it is about.
 */
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join, sep } from "node:path";
import { createElement, act } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { sourceLabel } from "../../src/lib/friday/installer-fit";
import { evidenceRows } from "../../src/lib/friday/models-limits";
import { voiceTile } from "../../src/lib/friday/models-strip";
import { cycleNotice, doctorNotice } from "../../src/lib/friday/notification-wiring";
import { palette } from "../../src/lib/friday/palette";
import { AUTONOMY_RANGES, DEFAULT_AUTONOMY, autonomy } from "../../src/lib/friday/self/autonomy";
import { governance } from "../../src/lib/friday/self/governance";
import { SETTINGS_SECTIONS } from "../../src/lib/friday/settings-sections";
import { mountInRouter, settle } from "./helpers/dom-mount";

const require = createRequire(import.meta.url);
const root = process.cwd();
const src = join(root, "src");
const files = (readdirSync(src, { recursive: true }) as string[])
  .filter((file) => /\.tsx?$/.test(file))
  .map((file) => file.split(sep).join("/"));
const read = (file: string) => readFileSync(join(src, file), "utf8");

beforeAll(() => {
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView ??= () => undefined;
});

afterEach(() => {
  act(() => palette.setOpen(false));
  autonomy.reset();
  localStorage.clear();
});

describe("what a row or tile says", () => {
  it("Java's version is the one it answers, not an address in the options it was given", () => {
    const { semver } = require("../../electron/toolchain.cjs");
    const said =
      'Picked up JAVA_TOOL_OPTIONS: -Dproxy=127.0.0.1\r\nopenjdk version "25.0.1" 2025-10-21';
    expect(semver(said)).toBe("25.0.1");
    expect(semver("git version 2.51.0")).toBe("2.51.0");
    expect(semver("")).toBeNull();
  });

  it("a chosen voice that cannot speak here is a warning, not green", () => {
    const tile = (ready?: boolean) =>
      voiceTile({
        phase: "ready",
        status: { speakerMode: "hybrid", local: { stt: null, tts: null } } as never,
        privacyMode: false,
        now: { name: "Online voice", place: "Hosted", ...(ready === undefined ? {} : { ready }) },
      });
    expect(tile(false).tone).toBe("warning");
    expect(tile(true).tone).toBe("accent");
    expect(tile().tone).toBe("accent");
  });

  it("a price that was read today says today, not 'today old'", () => {
    const row = (ageMs: number) =>
      evidenceRows([
        { id: "a", source: "https://a", basis: "", checkedAt: 1, ageMs, state: "fresh" },
      ] as never)[0]!.checked;
    expect(row(1000)).toBe("today");
    expect(row(3 * 86_400_000)).toBe("3d old");
  });

  it("where a program comes from is said without the way its page is read", () => {
    for (const key of ["html-regex", "json-path", "redirect-regex", "text-line", "hf-file"])
      expect(sourceLabel(key)).not.toMatch(/regex|json|text-line|hf-file/);
  });
});

describe("a look that is asked for says what it found", () => {
  it("Detect models and Check system wait for the read and end in words", async () => {
    const said: string[] = [];
    const { toast } = await import("sonner");
    const { models } = await import("../../src/lib/friday/models-engine");
    const { checkSystem, detectModels } =
      await import("../../src/components/friday/models/look-again");
    vi.spyOn(toast, "error").mockImplementation((line) => said.push(String(line)));
    const off = [
      vi.spyOn(models, "scan").mockImplementation(() => undefined),
      vi.spyOn(models, "probeSystem").mockImplementation(() => undefined),
    ];
    await detectModels();
    // The read brought nothing new: that is said, not passed over.
    await checkSystem();
    expect(off.every((spy) => spy.mock.calls.length === 1)).toBe(true);
    expect(said).toEqual(["This PC could not be read. The numbers are the ones from before."]);
    const heard = toast.getHistory().map((one) => String((one as { title?: unknown }).title));
    expect(heard.some((line) => /installed, voice models included/.test(line))).toBe(true);
    vi.restoreAllMocks();
  });
});

describe("the graphics card in Performance", () => {
  it("Check again answers, also when nothing changed or the read failed", async () => {
    let broken = false;
    const gpuState = async () => {
      if (broken) throw new Error("no driver");
      return { state: null, mode: { graphics: "auto", compute: "auto" }, saved: true };
    };
    vi.stubGlobal("friday", { isDesktop: true, gpuState });
    const { GpuControls } = await import("../../src/components/friday/settings/GpuControls");
    const view = await mountInRouter(createElement(GpuControls));
    const again = async () => {
      const button = [...document.querySelectorAll("button")].find((one) =>
        one.textContent?.includes("Check again"),
      );
      await act(async () => button!.click());
      await settle(6);
      return document.body.textContent;
    };
    await settle(10);
    expect(await again()).toContain("Read again just now.");
    broken = true;
    expect(await again()).toContain("could not be read: no driver");
    await view.unmount();
    vi.unstubAllGlobals();
  });
});

describe("what waits for the owner", () => {
  it("a finding that was only noted is not counted as waiting", () => {
    const noted = governance.discover({
      kind: "research",
      title: "Learn: a new way",
      rationale: "found while idle",
      risk: "review",
    } as never);
    expect(noted.stage).toBe("discovered");
    expect(governance.pending().map((item) => item.id)).toContain(noted.id);
    expect(governance.waiting()).toEqual([]);
    // Everything that tells the owner a number of waiting things counts only those.
    const counting = /gov(?:ernance)?(?:\.getSnapshot\(\))?\.pending(?:\(\))?\??\.length/;
    expect(files.filter((file) => counting.test(read(file)))).toEqual([]);
  });

  it("every Allow asks the same way: no page skips the second question", () => {
    // Filed by a yes the owner has just given to the very same words: there is no second button.
    const own = [
      "lib/friday/self/gate-allow.ts",
      "lib/friday/self/dev-pipeline.ts",
      "lib/friday/automations-host.ts",
    ];
    const direct = files.filter((file) => /governance\.approve\(/.test(read(file)));
    expect(direct.filter((file) => !own.includes(file))).toEqual([]);
  });
});

describe("one setting, one range, one place", () => {
  it("both pages offer the same numbers, and the defaults lie inside", () => {
    for (const [key, { min, max }] of Object.entries(AUTONOMY_RANGES)) {
      const value = DEFAULT_AUTONOMY[key as keyof typeof AUTONOMY_RANGES];
      expect(value).toBeGreaterThanOrEqual(min);
      expect(value).toBeLessThanOrEqual(max);
      for (const page of ["self/PolicyPanel.tsx", "settings/AutonomySettings.tsx"])
        expect(read(`components/friday/${page}`)).toContain(`{...AUTONOMY_RANGES.${key}}`);
    }
  });

  it("Reset to defaults never lets a stopped FRIDAY run again", () => {
    autonomy.stopEverything();
    autonomy.reset({ keepStop: true });
    expect(autonomy.getSnapshot().halted).toBe(true);
  });

  it("Ctrl+K names the sections at first and finds the exact setting when it is typed", async () => {
    const { CommandPaletteLazy } = await import("../../src/components/friday/CommandPaletteLazy");
    await import("../../src/components/friday/CommandPalette");
    const view = await mountInRouter(
      createElement(CommandPaletteLazy, { onLife: () => undefined }),
    );
    await act(async () => {
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true }),
      );
    });
    await settle(6);
    const rows = () =>
      [...document.querySelectorAll("[cmdk-item]")].map((row) => row.textContent ?? "");
    for (let tries = 0; tries < 100 && !rows().length; tries += 1) await settle(4);
    expect(rows().some((row) => row.includes("Timezone"))).toBe(false);
    for (const { label } of SETTINGS_SECTIONS)
      expect(
        rows().some((row) => row.includes(label)),
        `${label} in ${rows().join("|")}`,
      ).toBe(true);
    const box = document.querySelector<HTMLInputElement>('[aria-label="Find anything"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        box,
        "timezone",
      );
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await settle(4);
    const hit = [...document.querySelectorAll<HTMLElement>("[cmdk-item]")].find((row) =>
      row.textContent?.includes("Timezone"),
    );
    expect(hit, rows().join("|")).toBeTruthy();
    await act(async () => hit!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    await settle(4);
    expect(view.path()).toContain("/settings");
    await view.unmount();
  });
});

describe("a notice opens the matter itself", () => {
  it("a failed check opens that check, an improvement opens Proposals", () => {
    const check = { id: "ocr", label: "OCR", group: "core", status: "Missing", detail: "gone" };
    expect(doctorNotice(check as never)?.route).toBe("/doctor?section=checks&item=ocr");
    const cycle = { at: 1, discovered: 2, note: "two" } as never;
    expect(cycleNotice(cycle)?.route).toBe("/self-management?section=improvements&part=proposals");
  });
});

describe("the bridge", () => {
  it("the window hears that a model is being loaded, which the main process sends", () => {
    const read = (file: string) => readFileSync(join(root, file), "utf8");
    expect(read("electron/main.cjs")).toContain('send("chat:model-loading"');
    expect(read("electron/preload.cjs")).toContain('onChatModelLoading: on("chat:model-loading")');
    expect(read("src/lib/friday/brain-engine.ts")).toContain("onChatModelLoading?.(");
  });
});
