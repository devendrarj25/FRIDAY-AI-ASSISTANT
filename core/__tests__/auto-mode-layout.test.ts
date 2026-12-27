import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AutoMode } from "../../src/components/friday/AutoMode";
import { AutonomyDial } from "../../src/components/friday/AutonomyDial";
import { CaptionRow, VoiceTranscript } from "../../src/components/friday/VoiceTranscript";
import type { Caption } from "../../src/lib/friday/assistant-mode";

// A static render always reads the server snapshot (Compact). To render the
// other levels the saved level is forced here; everything else is real.
const forced = vi.hoisted(() => ({ level: null as 1 | 2 | 3 | null }));
vi.mock("../../src/lib/friday/chat-level", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/lib/friday/chat-level")>();
  return { ...real, useVoiceLevel: () => forced.level ?? real.useVoiceLevel() };
});

const source = (file: string) => readFileSync(join(__dirname, "../..", file), "utf8");

/**
 * Owner request 2026-10-22: diagnostics and the pipeline open from buttons on
 * the Live captions strip without disturbing the captions; the Auto Mode bar
 * is grouped with icons; the FRIDAY graphic is unchanged.
 */
describe("Auto Mode layout", () => {
  const html = renderToStaticMarkup(createElement(AutoMode));

  it("puts diagnostics and pipeline toggles on the captions strip, closed by default", () => {
    expect(html).toMatch(/aria-pressed="false"[^>]*>.*?diagnostics · /);
    expect(html).toMatch(/aria-pressed="false"[^>]*>.*?pipeline · \d+/);
    // Closed: no panel and no diagnostics rows render (nothing runs while closed).
    expect(html).not.toContain('aria-label="Voice diagnostics"');
    expect(html).not.toContain('aria-label="Voice pipeline"');
  });

  it("keeps the captions in their own scroller next to the panel slot", () => {
    const ui = source("src/components/friday/AutoMode.tsx");
    expect(ui).toContain('className="flex min-h-0 flex-1 flex-col md:flex-row"');
    expect(ui).toContain("min-h-0 flex-1 select-text space-y-1 overflow-y-auto px-3 py-1.5");
    expect(ui).toContain('{panel === "diagnostics" ? (');
    expect(ui).not.toContain("<details");
    expect(source("src/components/friday/VoiceDiagnostics.tsx")).not.toContain("<details");
  });

  it("groups the HUD with icons and keeps the FRIDAY graphic untouched", () => {
    for (const label of [
      "Pause listening",
      "Reset microphone",
      "Voice flow",
      "Ask every time",
      "Balanced",
      "Full autonomy",
      "Stop everything",
    ]) {
      expect(html, label).toMatch(new RegExp(`<svg[^>]*>.*?</svg>${label}`));
    }
    expect(html).toMatch(/role="group" aria-label="Autonomy"/);
    // The graphic is the window's own, the same one Chat shows (MainWindow.tsx).
    expect(source("src/components/friday/AutoMode.tsx")).not.toContain("<NeuralCircuit");
  });

  it("is not selectable chrome, while captions and panels stay selectable", () => {
    expect(html).toContain('<div class="flex min-h-0 flex-1 select-none flex-col">');
    expect(html).toContain("select-text");
  });

  it("keeps the full autonomy buttons for Flow Studio", () => {
    const full = renderToStaticMarkup(createElement(AutonomyDial));
    expect(full).not.toContain('aria-label="Autonomy"');
    expect(full).toContain("Stop everything");
  });
});

describe("Auto Mode levels: Compact, Expanded, Transcript", () => {
  const ui = source("src/components/friday/AutoMode.tsx");
  const renderAt = (level: 1 | 2 | 3) => {
    forced.level = level;
    try {
      return renderToStaticMarkup(createElement(AutoMode));
    } finally {
      forced.level = null;
    }
  };
  afterEach(() => {
    forced.level = null;
  });

  it("has the strip over the captions at Compact and Expanded, and a box to write in from Expanded on", () => {
    expect(renderAt(1)).toContain("Live captions");
    expect(renderAt(1)).not.toContain('aria-label="Message FRIDAY"');
    // Compact has a way to the box.
    expect(renderAt(1)).toContain('title="Type to her instead of speaking"');
    expect(renderAt(2)).toContain("Live captions");
    for (const level of [2, 3] as const) {
      expect(renderAt(level)).toContain('aria-label="Message FRIDAY"');
      expect(renderAt(level)).toContain('aria-label="Attach files"');
      expect(renderAt(level)).not.toContain('title="Type to her instead of speaking"');
    }
  });

  it("has Mute, New chat, Chat history, the devices and the speed on the bar at every level", () => {
    for (const level of [1, 2, 3] as const) {
      const html = renderAt(level);
      for (const label of ["Mute voice", "New chat", "Chat history", "Devices", "Hands-free"])
        expect(html, `${label} at ${level}`).toContain(`aria-label="${label}"`);
      // The voice mode and the model name what they are set to, so the name goes on after the word.
      expect(html, `Voice mode at ${level}`).toMatch(/aria-label="Voice mode: \w+/);
      expect(html, `Model at ${level}`).toMatch(/aria-label="Model: \w+/);
      for (const label of ["Recognition language", "Speaking speed"])
        expect(html, `${label} at ${level}`).toContain(`aria-label="${label}"`);
    }
  });

  it("keeps the mic chip and Stop everything visible at every level", () => {
    for (const level of [1, 2, 3] as const) {
      const html = renderAt(level);
      expect(html, `level ${level}`).toMatch(
        /role="status" aria-live="polite" aria-label="Microphone (off|listening|paused|error): /,
      );
      expect(html).toContain("voice-mic-chip");
      expect(html).toMatch(/<svg[^>]*>.*?<\/svg>Stop everything/);
      expect(html).toContain('aria-label="Stop everything"');
      // The chip is never a "More" item.
      expect(html).not.toMatch(/More voice tools[\s\S]*voice-mic-chip/);
    }
    expect(ui).toContain("voice-mic-chip");
    expect(source("src/styles.css")).not.toMatch(/\.voice-mic-chip[^{]*\{[^}]*display:\s*none/);
  });

  it("keeps every HUD label right after its icon at every level", () => {
    for (const level of [1, 2, 3] as const) {
      const html = renderAt(level);
      for (const label of [
        "Pause listening",
        "Reset microphone",
        "Voice flow",
        "Voice settings",
        "Ask every time",
        "Balanced",
        "Full autonomy",
        "Stop everything",
      ]) {
        expect(html, `${label} at ${level}`).toMatch(new RegExp(`<svg[^>]*>.*?</svg>${label}`));
      }
      expect(html).toMatch(/role="group" aria-label="Listen"/);
      expect(html).toMatch(/role="group" aria-label="Safety"/);
      expect(html).toMatch(/role="group" aria-label="Tools"/);
      expect(html).toContain('<div class="flex min-h-0 flex-1 select-none flex-col">');
      expect(html).toContain("select-text");
    }
    const transcript = renderAt(3);
    expect(transcript).toMatch(/<svg[^>]*>.*?<\/svg>Mute voice/);
    expect(transcript).toMatch(/<svg[^>]*>.*?<\/svg>Diagnostics/);
    expect(transcript).toMatch(/<svg[^>]*>.*?<\/svg>Pipeline/);
    expect(transcript).toMatch(/role="group" aria-label="Speak"/);
  });

  it("shows the size switch on the captions strip, and on the bar at Transcript", () => {
    for (const level of [1, 2, 3] as const) {
      const html = renderAt(level);
      expect(html).toContain('role="radiogroup" aria-label="Voice window size"');
      expect(html.match(/role="radio"/g)).toHaveLength(3);
      const label = { 1: "Compact", 2: "Expanded", 3: "Transcript" }[level];
      expect(html).toContain(`aria-checked="true" aria-label="${label} (Alt+${level})"`);
    }
    // The box fills the place the window gives it (chat-level.ts mainLayout) and never animates its own height.
    for (const level of [1, 2, 3] as const)
      expect(renderAt(level)).toContain("hud-panel flex min-h-0 flex-1 flex-col overflow-hidden");
    expect(renderAt(3)).toContain("voice-glass");
  });

  it("renders closed panels as nothing at every level", () => {
    for (const level of [1, 2, 3] as const) {
      const html = renderAt(level);
      expect(html).not.toContain('aria-label="Voice diagnostics"');
      expect(html).not.toContain('aria-label="Voice pipeline"');
      expect(html).not.toContain("Jump to latest");
    }
  });

  it("derives the level from the saved choice without touching voice logic", () => {
    const frame = source("src/components/friday/main-frame.tsx");
    expect(frame).toContain("state.expanded || state.pending !== null");
    expect(frame).toContain("voiceDisplayLevel(saved, lift || open)");
    expect(ui).toContain("if (next !== 3) assistantMode.setExpanded(next === 2);");
    // Alt+1/2/3 stays inside the window, never in a field, never global.
    expect(ui).toContain("if (isTypingTarget(event.target)) return;");
    expect(ui).toContain("levelForKey(event)");
    for (const file of [
      "src/components/friday/AutoMode.tsx",
      "src/components/friday/VoiceControlBar.tsx",
      "src/components/friday/VoiceTranscript.tsx",
    ]) {
      const text = source(file);
      expect(text).not.toContain('addEventListener("keydown"');
      expect(text).not.toContain("globalShortcut");
      expect(text).not.toContain("setInterval");
    }
    // Same hold-to-talk handlers as before.
    expect(ui).toContain("onPointerDown={() => assistantMode.holdToTalk(true)}");
    expect(ui).toContain("onPointerUp={() => assistantMode.holdToTalk(false)}");
    expect(ui).toContain("onPointerLeave={() => assistantMode.holdToTalk(false)}");
    expect(ui).toContain('search: { section: "voice" }');
  });

  it("pins the voice cursor, label and glass rules", () => {
    const css = source("src/styles.css");
    expect(css).toContain("html,\nbody,\n#root {\n  cursor: default;\n}");
    expect(css).toContain(
      ".friday-voice button:disabled {\n  pointer-events: auto;\n  cursor: not-allowed;\n}",
    );
    expect(css).toContain(
      ".friday-voice .voice-level-switch button,\n.friday-voice .voice-btn {\n  cursor: pointer;\n}",
    );
    expect(css).toContain(".friday-voice .voice-captions,\n.friday-voice aside {\n  cursor: text;");
    expect(css).toContain(".hud-viewport .neural-circuit {\n  cursor: default;");
    // The bar says itself when its labels go (voice-bar-fit.test.ts): below 60rem, and where its fixed controls would
    // not fit with them.
    expect(css).toContain(".voice-bar[data-icons] {");
    expect(source("src/components/friday/VoiceControlBar.tsx")).toContain("BAR_LABELS_REM = 60;");
    expect(css).toContain("content: attr(data-label);");
    // Only the Blur setting switches the voice blur off. Neon glow never does.
    expect(css).not.toContain("html.no-glow .voice-glass");
    expect(css).toContain("html.no-blur .voice-glass,");
    // The label text is hidden by size, never removed; only the hover pill
    // of the clipped autonomy dial is switched off.
    expect(css).not.toMatch(/\.voice-btn\s*\{[^}]*display:\s*none/);
    expect(css).toMatch(/\.voice-btn\s*\{[^}]*font-size:\s*0/);
  });
});

describe("Voice transcript rows", () => {
  const cap = (
    id: string,
    who: Caption["who"],
    text: string,
    extra: Partial<Caption> = {},
  ): Caption => ({
    id,
    who,
    text,
    at: 0,
    ...extra,
  });

  it("keeps today's one-line caption at Compact and Expanded", () => {
    const html = renderToStaticMarkup(
      createElement(CaptionRow, {
        caption: cap("a", "user", "what time is it", {
          tag: "addressed",
          language: "en",
          confidence: 0.91,
        }),
        layout: "line",
        showTime: false,
      }),
    );
    expect(html).toContain('<div class="flex gap-2 text-sm">');
    expect(html).toContain(">you</span>");
    expect(html).toContain("addressed · en · 0.91");
    expect(html).not.toContain("Copy this line");
  });

  it("lays out Transcript as you right, FRIDAY left, with copy, interim and the card", () => {
    const captions = Array.from({ length: 500 }, (_, i) =>
      cap(`c${i}`, i % 2 ? "friday" : "user", `line ${i}`),
    );
    const html = renderToStaticMarkup(
      createElement(VoiceTranscript, {
        captions,
        interim: "still talking",
        display: { kind: "text", text: "shown inline" },
        pending: { command: "delete the folder", reason: "destructive", at: 0 },
        layout: "bubble",
        showTime: false,
      }),
    );
    expect(html).toContain("mx-auto w-full max-w-[96rem] space-y-2");
    expect(html.match(/aria-label="Copy this line"/g)).toHaveLength(500);
    expect(html).toContain("group flex justify-end");
    expect(html).toContain("group flex justify-start");
    expect(html).toContain('italic text-foreground/70">still talking');
    expect(html).toContain("shown inline");
    expect(html).toContain("YES · run it");
    expect(html).toContain("NO · cancel");
  });

  it("shows times only when the timestamps preference is on", () => {
    const row = (showTime: boolean) =>
      renderToStaticMarkup(
        createElement(CaptionRow, {
          caption: cap("b", "friday", "It is ten."),
          layout: "bubble",
          showTime,
        }),
      );
    expect(row(false)).not.toContain("normal-case text-muted-foreground");
    expect(row(true)).toContain("normal-case text-muted-foreground");
  });
});
