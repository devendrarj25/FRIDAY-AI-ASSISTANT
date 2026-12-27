/**
 * The Voice engine panel in the Auto window and the voice buttons around it: the panel is the same live component
 * as Settings > Voice (one source of truth for the mode, the ear and the voice), every state renders, the mode
 * toggle writes the stored mode, and a Fix control shows only for a real, fixable defect. Static render and source
 * contracts only: no microphone, no speech, no Windows. The packaged look is unverified.
 */
import fs from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { VoiceModePicker } from "../../src/components/friday/settings/VoiceModePicker";
import { DEFAULT_PREFERENCES } from "../../src/lib/friday/preferences";
import { ENGINE_MODE_PICKS } from "../../src/lib/friday/voice-engine/voice-mode";
import { applyVoiceSetup } from "../../src/lib/friday/voice-engine/voice-setup";

const read = (file: string) =>
  fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

const noop = () => undefined;
const render = (state: Parameters<typeof VoiceModePicker>[0]["state"]) =>
  renderToStaticMarkup(createElement(VoiceModePicker, { state, onRetry: noop, onChanged: noop }));

describe("the mode toggle", () => {
  it("offers Auto, Local, Cloud, Hybrid and Custom with an accessible group name", () => {
    expect([...ENGINE_MODE_PICKS].sort()).toEqual(["auto", "cloud", "hybrid", "local"]);
    const html = render({ phase: "offline" });
    for (const label of ["Auto", "Local", "Cloud", "Hybrid", "Custom"])
      expect(html).toContain(label);
    expect(html).toContain('aria-label="Voice mode"');
  });

  it("writes the stored mode and keeps the cloud switches in step", () => {
    const src = read("src/components/friday/settings/VoiceModePicker.tsx");
    // The mode is written by one function for every page (voice-setup.ts), and never by hand here.
    expect(src).toContain("<VoiceRunsOn");
    expect(src).not.toMatch(/earMode:|speakerMode:/);
    const made = applyVoiceSetup(
      DEFAULT_PREFERENCES.voice,
      { mode: "cloud" },
      { consent: true, keys: { gemini: true } },
    );
    expect(made).toMatchObject({
      ok: true,
      patch: { earMode: "cloud", speakerMode: "cloud", stageModes: { brain: "cloud" } },
    });
    expect(made.ok && made.patch.cloudVoice).toMatchObject({
      cloudEnabled: true,
      allowedProviders: ["gemini"],
    });
  });

  it("renders loading, offline and error-with-Retry states and never invents rows", () => {
    expect(render({ phase: "loading" })).not.toContain("Ears and voices");
    expect(render({ phase: "offline" })).toContain("FRIDAY desktop app");
    const err = render({ phase: "error", error: new Error("boom") });
    expect(err).toContain("could not be read");
    expect(err).toMatch(/Retry/);
  });
});

describe("the Voice engine panel in the Auto window", () => {
  const auto = read("src/components/friday/AutoMode.tsx");
  const panel = read("src/components/friday/VoiceEnginePanel.tsx");

  it("opens from the strip and from the HUD tools, closed by default, with stable names", () => {
    expect(read("src/components/friday/main-frame.tsx")).toContain('| "engine"');
    expect(auto).toContain("<VoiceEnginePanel />");
    expect(auto).toContain('"Open the voice engine"');
    expect(auto).toContain('"Close the voice engine"');
    expect(auto).toContain('<BarItem id="engine"');
  });

  it("reuses the Settings pickers, so the panel and the page cannot disagree", () => {
    expect(panel).toContain("<VoiceAudioPickers />");
    expect(panel).toContain('aria-label="Voice engine"');
    expect(panel).toContain('section: "voice"');
  });

  it("never opens the microphone or speaks by itself", () => {
    for (const word of [
      "startMic",
      "getUserMedia",
      "speakSample",
      "assistantMode.start",
      "setHandsFree",
    ]) {
      expect(panel).not.toContain(word);
    }
  });

  it("every control of the bar is an item of its one row, so none is lost when the row is narrow", () => {
    const names = [...auto.matchAll(/<BarItem id="([a-z-]+)" rank=\{(\d+)\}/g)].map((m) => m[1]);
    for (const id of ["flow", "settings", "diagnostics", "pipeline", "engine", "reset", "history"])
      expect(names, id).toContain(id);
    expect(new Set(names).size).toBe(names.length - 1); // Stop is one place with two faces
    // The microphone, the phase, Pause, Stop, Mute, the dial with Stop everything and the size switch never leave it.
    const fixed = [...auto.matchAll(/<BarItem id="([a-z-]+)" rank=\{0\}/g)].map((m) => m[1]);
    expect(fixed.sort()).toEqual(
      ["mic", "phase", "pause", "stop", "stop", "mute", "safety", "size"].sort(),
    );
  });
});

describe("Fix voice appears only for a real, fixable defect", () => {
  it("AutoMode and VoiceDiagnostics gate the control and show progress while repairing", () => {
    for (const file of [
      "src/components/friday/AutoMode.tsx",
      "src/components/friday/VoiceDiagnostics.tsx",
    ]) {
      const src = read(file);
      expect(src, file).toContain("voice.repair.running");
      expect(src, file).toContain("faultIsFixable(");
      const at = src.indexOf("onClick={() => assistantMode.fixVoice()}");
      expect(at, file).toBeGreaterThan(-1);
      const gate = src.lastIndexOf("voice.repair.fixable", at);
      expect(gate, file).toBeGreaterThan(-1);
      if (at - gate >= 400) {
        // The gate is one named value worked out once (it also feeds the error chip): it must be built from the
        // repair's own flag and the fault class, and it must be the condition right in front of the control.
        expect(src, file).toMatch(
          /const fixable = voice\.error \? voice\.repair\.fixable \|\| faultIsFixable\(\w+\) : false;/,
        );
        const near = src.lastIndexOf("fixable ? (", at);
        expect(near, file).toBeGreaterThan(gate);
        expect(at - near, file).toBeLessThan(400);
      } else {
        expect(at - gate, file).toBeLessThan(400);
      }
    }
  });

  it("the language-pack Install and Repair buttons show only when the card has an action and name why they are off", () => {
    const src = read("src/components/friday/VoicePacksCard.tsx");
    expect(src).toContain('card.action !== "none"');
    expect(src).toContain("disabled={blocked}");
    expect(src).toContain("Installing needs the desktop app and its kernel");
  });
});
