/**
 * The Auto bar's quick controls and small states: Replay, speak replies, voice mode, device and language switches,
 * the Reset microphone and Pause listening words, the copy and delete-heard steps.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Mic } from "lucide-react";
import {
  languageRows,
  lastReplyText,
  QUICK_LANGUAGES,
  replayBlockedReason,
  VOICE_MODE_LABEL,
  voiceModeTitle,
} from "../../src/lib/friday/voice-quick";
import {
  copyStripFace,
  deleteHeardFace,
  DELETE_CONFIRM_MS,
  pauseTitle,
  resetMicBlockedReason,
} from "../../src/components/friday/auto-bar-model";
import { HudButton } from "../../src/components/friday/VoiceControlBar";
import { DevicePickers, SpeakQuickControls } from "../../src/components/friday/VoiceQuickControls";
import { preferences } from "../../src/lib/friday/preferences";
import { voiceModeOf } from "../../src/lib/friday/voice-engine/voice-setup";
import { voiceSettingsSource } from "./helpers/voice-settings-source";

const read = (file: string) => readFileSync(resolve(process.cwd(), file), "utf8");

describe("Replay last reply", () => {
  it("replays the last finished line she said, never a partial one or a line of the owner's", () => {
    expect(
      lastReplyText([
        { who: "friday", text: "first" },
        { who: "user", text: "and you?" },
        { who: "friday", text: "  second answer  " },
        { who: "friday", text: "still being said", partial: true },
        { who: "user", text: "stop" },
      ]),
    ).toBe("second answer");
    expect(lastReplyText([])).toBe("");
    expect(lastReplyText([{ who: "user", text: "hello" }])).toBe("");
    expect(lastReplyText([{ who: "friday", text: "   " }])).toBe("");
  });

  it("says why it cannot run: Chat and Manual stay silent, Stop everything and Mute win, nothing to say yet", () => {
    const ok = { auto: true, muted: false, stopped: false, hasReply: true };
    expect(replayBlockedReason(ok)).toBe("");
    expect(replayBlockedReason({ ...ok, auto: false })).toContain("Auto mode");
    expect(replayBlockedReason({ ...ok, muted: true })).toContain("muted");
    expect(replayBlockedReason({ ...ok, stopped: true })).toContain("Stop everything");
    expect(replayBlockedReason({ ...ok, hasReply: false })).toContain("not said anything");
    // Stop everything is named before Mute when both are on, as everywhere else.
    expect(replayBlockedReason({ ...ok, muted: true, stopped: true })).toContain("Stop everything");
  });

  it("runs through the one speech path, Auto only, refuses under Mute and Stop everything, never opens the microphone", () => {
    const mode = read("src/lib/friday/assistant-mode.ts");
    const start = mode.indexOf("  replayLastReply(): boolean {");
    const body = mode.slice(start, mode.indexOf("A turn is on its way to the Brain", start));
    expect(body).toContain("replayBlockedReason({");
    expect(body).toContain('auto: this.state.mode === "auto"');
    expect(body).toContain("muted: this.state.muted");
    expect(body).toContain("stopped: this.stopped()");
    expect(body).toContain("lastReplyText(this.state.captions)");
    expect(body).toContain(
      "this.playSpoken(text, this.speechGen, looksSensitive(text) || asksForSecret(text))",
    );
    expect(body).not.toMatch(/openAutoMic|startRecognition|setPaused|resume/);
  });
});

describe("voice mode chip", () => {
  it("has one word for hearing, thinking and speaking together, and Custom when they differ", () => {
    const voice = preferences.getSnapshot().voice;
    const with3 = (ear: string, brain: string, speaker: string) =>
      voiceModeOf({
        ...voice,
        earMode: ear,
        speakerMode: speaker,
        stageModes: { brain },
      } as never);
    expect(with3("local", "local", "local")).toBe("local");
    // Listening and speaking agree, but the brain goes elsewhere: the chip must not say Local.
    expect(with3("local", "auto", "local")).toBe("custom");
    expect(with3("cloud", "cloud", "cloud")).toBe("cloud");
    expect(Object.keys(VOICE_MODE_LABEL)).toEqual(["auto", "local", "cloud", "hybrid", "custom"]);
  });

  it("every hint names what stays on the PC, and Cloud and Hybrid say privacy mode still wins", () => {
    expect(voiceModeTitle("local")).toContain("thinking and speaking stay on this PC");
    expect(voiceModeTitle("cloud")).toContain("Privacy mode");
    expect(voiceModeTitle("hybrid")).toContain("sensitive lines always stay local");
    expect(voiceModeTitle("custom")).toContain("one by one");
    expect(voiceModeTitle("auto")).toContain("on this PC");
  });

  it("opens the one control of Settings, Voice, which sets all three and asks before his voice leaves", () => {
    const chip = read("src/components/friday/VoiceModeChip.tsx");
    expect(chip).toContain('import("@/components/friday/settings/VoiceModePicker")');
    // No write of its own: a second road could forget the brain or the question again.
    expect(chip).not.toMatch(/setVoice\(|earMode|speakerMode/);
    const bar = read("src/components/friday/VoiceQuickControls.tsx");
    expect(bar).not.toMatch(/earMode|speakerMode/);
    // Both chips are seen at every width: the voice mode never leaves the row, the model is the last to go.
    expect(bar).toContain('<BarItem id="voice-mode" rank={0}>');
    expect(bar).toContain('<BarItem id="model" rank={1}>');
    expect(bar).toContain('<ModelQuickPick surface="voice"');
  });
});

describe("language quick switch", () => {
  it("uses the stored values Settings > Voice writes, and keeps a value set elsewhere visible", () => {
    expect(QUICK_LANGUAGES.map((row) => row.value)).toEqual([
      "auto",
      "hi-IN",
      "hi-Latn",
      "en-IN",
      "en-US",
    ]);
    expect(languageRows("hi-IN")).toBe(QUICK_LANGUAGES);
    const odd = languageRows("ta-IN");
    expect(odd.at(-1)).toEqual({ value: "ta-IN", label: "ta-IN" });
    expect(languageRows("")).toBe(QUICK_LANGUAGES);
    const settings = voiceSettingsSource();
    for (const row of QUICK_LANGUAGES) expect(settings).toContain(`value: "${row.value}"`);
  });
});

describe("Auto bar small states", () => {
  it("Pause listening says it also stops voice tasks and the current turn", () => {
    expect(pauseTitle({ paused: false })).toContain("running voice tasks");
    expect(pauseTitle({ paused: false })).toContain("current turn");
    expect(pauseTitle({ paused: true })).toContain("Resume");
  });

  it("Reset microphone explains itself when muted, paused or stopped, and is free otherwise", () => {
    expect(resetMicBlockedReason({ muted: false, paused: false, stopped: false })).toBe("");
    expect(resetMicBlockedReason({ muted: true, paused: false, stopped: false })).toContain(
      "muted",
    );
    expect(resetMicBlockedReason({ muted: false, paused: true, stopped: false })).toContain(
      "paused",
    );
    expect(resetMicBlockedReason({ muted: true, paused: true, stopped: true })).toContain(
      "Stop everything",
    );
  });

  it("copy has a copied and a failed note", () => {
    expect(copyStripFace("idle")).toEqual({ label: "copy", title: "Copy transcript" });
    expect(copyStripFace("copied").label).toBe("copied");
    expect(copyStripFace("failed").label).toBe("copy failed");
    expect(copyStripFace("failed").title).toContain("could not be copied");
  });

  it("delete heard asks once more and cancels itself", () => {
    expect(deleteHeardFace("idle")).toEqual({
      label: "delete heard",
      title: "Delete the heard log on this PC",
    });
    expect(deleteHeardFace("confirm").label).toContain("click again");
    expect(deleteHeardFace("confirm").title).toContain("cannot be undone");
    expect(DELETE_CONFIRM_MS).toBeGreaterThanOrEqual(3000);
    expect(DELETE_CONFIRM_MS).toBeLessThanOrEqual(10_000);
  });
});

describe("Auto bar wiring", () => {
  const ui = read("src/components/friday/AutoMode.tsx");

  it("the follow/paused strip button has a stable name with aria-pressed", () => {
    expect(ui).toContain('stableLabel="Follow latest captions"');
    expect(ui).toContain("pressed={follow}");
  });

  it("every existing label stays", () => {
    for (const label of [
      '"Resume listening" : "Pause listening"',
      'label="Reset microphone"',
      '"Unmute voice" : "Mute voice"',
      'stableLabel="Hands-free"',
      'stableLabel="Mute voice and microphone"',
      'label="delete heard"',
    ]) {
      // "delete heard" now comes from the face model; the idle label is pinned by the model test above.
      if (label === 'label="delete heard"') continue;
      expect(ui).toContain(label);
    }
  });

  it("the delete and copy steps use the models, and the heard log is cleared on the second click only", () => {
    expect(ui).toContain("deleteHeardFace(deleteStep)");
    expect(ui).toContain("copyStripFace(copied)");
    expect(ui).toContain('"delete heard"');
    const start = ui.indexOf("const deleteHeard = useCallback(() => {");
    expect(start).toBeGreaterThan(-1);
    const fn = ui.slice(start, ui.indexOf("return (", start));
    expect(fn.indexOf("if (!deleteArmed.current)")).toBeLessThan(
      fn.indexOf("assistantMode.clearHeardLog()"),
    );
  });

  it("Reset microphone is disabled with its reason, Pause says what it also stops, push-to-talk reads the picked key", () => {
    expect(ui).toContain("disabled={Boolean(resetBlocked)}");
    expect(ui).toContain("title={resetBlocked ||");
    expect(ui).toContain("title={pauseTitle({ paused: voice.paused })}");
    expect(ui).toContain("pttKeyHint(prefs.voice.pttKey)");
    // The default key keeps the baseline words exactly.
    expect(ui).toContain(
      '"Hold to talk. Ctrl+Space in this window, Ctrl+Alt+Space toggles from anywhere."',
    );
  });

  it("the quick controls sit in the existing Listen and Speak groups", () => {
    expect(ui).toContain('<HudGroup label="Listen">');
    expect(ui).toContain('<HudGroup label="Speak">');
    expect(ui.indexOf("<ListenQuickControls />")).toBeGreaterThan(
      ui.indexOf('<HudGroup label="Listen">'),
    );
    expect(ui.indexOf("<ListenQuickControls />")).toBeLessThan(
      ui.indexOf('<HudGroup label="Speak">'),
    );
    expect(ui.indexOf("<SpeakQuickControls voice={voice} model={!full} />")).toBeGreaterThan(
      ui.indexOf('<HudGroup label="Speak">'),
    );
  });

  it("every select of the bar has an icon in front that says what it is", () => {
    const controls = read("src/components/friday/VoiceQuickControls.tsx");
    for (const [icon, name] of [
      ["Languages", "Recognition language"],
      ["Hand", "Push-to-talk key"],
      ["Gauge", "Speaking speed"],
    ])
      expect(controls, name).toMatch(
        new RegExp(
          `<${icon} className="size-3 [^>]*aria-hidden="true" />\\s*<select\\s+aria-label="${name}"`,
        ),
      );
    // The speed is the stored rate of Settings, Voice, and a slider value between the steps is shown as it is.
    expect(controls).toContain("setVoiceDelivery({ rate: Number(event.target.value) })");
    expect(controls).toContain("[rate, ...SPEEDS]");
  });
});

describe("a disabled HUD button", () => {
  it("is really disabled and keeps its title and name", () => {
    const html = renderToStaticMarkup(
      createElement(HudButton, {
        icon: Mic,
        label: "Reset microphone",
        title: "Reset microphone is off while voice is muted. Unmute first.",
        disabled: true,
      }),
    );
    expect(html).toContain("disabled");
    expect(html).toContain("Unmute first");
    expect(html).toContain('aria-label="Reset microphone"');
  });

  it("is enabled by default", () => {
    expect(
      renderToStaticMarkup(createElement(HudButton, { icon: Mic, label: "Reset" })),
    ).not.toContain("disabled");
  });
});

describe("the Speak quick controls draw with names for every control", () => {
  const voice = (over: Record<string, unknown> = {}) =>
    ({
      mode: "auto",
      muted: false,
      stopped: false,
      captions: [{ who: "friday", text: "Hello" }],
      ...over,
    }) as never;

  it("names Replay, Speak replies, Voice mode and a device state", () => {
    const html = renderToStaticMarkup(createElement(SpeakQuickControls, { voice: voice() }));
    expect(html).toContain('aria-label="Replay last reply"');
    expect(html).toContain('aria-label="Speak replies"');
    expect(html).toMatch(/aria-label="Voice mode: \w+"/);
    expect(html).toMatch(/aria-label="Model: Auto/);
    expect(html).toContain('aria-label="Speaking speed"');
    // Devices are read when their panel opens; a first paint says it is reading and never shows an empty select.
    const devices = renderToStaticMarkup(createElement(DevicePickers));
    expect(devices).toContain("Reading microphones");
    expect(devices).toContain("Reading speakers");
  });

  it("disables Replay with the reason when muted or in Manual", () => {
    const muted = renderToStaticMarkup(
      createElement(SpeakQuickControls, { voice: voice({ muted: true }) }),
    );
    expect(muted).toMatch(
      /<button[^>]*disabled[^>]*aria-label="Replay last reply"|aria-label="Replay last reply"[^>]*disabled/,
    );
    expect(muted).toContain("Unmute to hear her again");
    const manual = renderToStaticMarkup(
      createElement(SpeakQuickControls, { voice: voice({ mode: "manual" }) }),
    );
    expect(manual).toContain("Replay speaks in Auto mode");
  });
});
