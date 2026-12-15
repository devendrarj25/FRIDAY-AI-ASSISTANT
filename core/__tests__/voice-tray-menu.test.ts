/**
 * The tray: its menu and tooltip are one pure model of the state it was given, the tooltip is the renderer's one status
 * line (so it agrees with the Auto bar), the kill switch stays one click, and the voice requests the menu makes (Mute,
 * Stop speaking, Open voice settings) reach the renderer as data it validates.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { listeningStatus } from "../../src/lib/friday/voice-health";
import { listeningOf, trayTooltip } from "../../src/lib/friday/listening-view";
import { normalizeTrayCommand, runTrayCommand } from "../../src/lib/friday/tray-commands";

const require_ = createRequire(import.meta.url);
const tray = require_("../../electron/tray.cjs") as {
  trayModel: (
    state: Record<string, unknown>,
    version?: string,
  ) => {
    tooltip: string;
    key: string;
    items: Array<{
      id?: string;
      label?: string;
      type: string;
      checked?: boolean;
      enabled?: boolean;
    }>;
  };
  cleanTooltip: (value: unknown) => string;
  setState: (next: Record<string, unknown>) => Record<string, unknown>;
  getState: () => Record<string, unknown>;
};
const read = (file: string) => readFileSync(resolve(process.cwd(), file), "utf8");

const base = { mode: "auto", listening: true, paused: false, muted: false, speaking: false };
const ids = (state: Record<string, unknown>) =>
  tray
    .trayModel(state, "9.9.9.9")
    .items.filter((row) => row.type !== "separator")
    .map((row) => row.id);
const row = (state: Record<string, unknown>, id: string) =>
  tray.trayModel(state, "9.9.9.9").items.find((item) => item.id === id);

describe("tray menu model", () => {
  it("lists the existing items plus Mute, Stop speaking and Open voice settings, in a fixed order", () => {
    expect(ids(base)).toEqual([
      "open",
      "pause",
      "mute",
      "stop-speaking",
      "voice-settings",
      "version",
      "quit",
    ]);
    expect(row(base, "open")?.label).toBe("Open FRIDAY");
    expect(row(base, "pause")?.label).toBe("Pause listening");
    expect(row(base, "mute")?.label).toBe("Mute voice");
    expect(row(base, "stop-speaking")?.label).toBe("Stop speaking");
    expect(row(base, "voice-settings")?.label).toBe("Open voice settings");
    expect(row(base, "version")?.label).toBe("Version 9.9.9.9");
    expect(row(base, "quit")?.label).toBe("Quit FRIDAY");
  });

  it("keeps the kill switch one click: a top-level Pause listening, always enabled, never inside a submenu", () => {
    for (const state of [
      base,
      { ...base, paused: true },
      { ...base, muted: true },
      { mode: "manual" },
    ]) {
      const pause = row(state, "pause");
      expect(pause?.type).toBe("checkbox");
      expect(pause?.enabled).toBe(true);
    }
    expect(row({ ...base, paused: true }, "pause")?.checked).toBe(true);
    expect(tray.trayModel(base).items.some((item) => "submenu" in item)).toBe(false);
  });

  it("shows Mute checked from the real state, and Stop speaking only while she speaks in Auto", () => {
    expect(row(base, "mute")?.checked).toBe(false);
    expect(row({ ...base, muted: true }, "mute")?.checked).toBe(true);
    expect(row(base, "stop-speaking")?.enabled).toBe(false);
    expect(row({ ...base, speaking: true }, "stop-speaking")?.enabled).toBe(true);
    // Chat and Manual never speak, so there is nothing to stop whatever a stale flag says.
    expect(row({ mode: "manual", speaking: true }, "stop-speaking")?.enabled).toBe(false);
  });

  it("rebuilds the menu only when pause, mute or speaking change (the version and tooltip never need it)", () => {
    const key = (state: Record<string, unknown>) => tray.trayModel(state).key;
    expect(key(base)).toBe(key({ ...base, tooltip: "something else", listening: false }));
    expect(
      new Set([key(base), key({ ...base, paused: true }), key({ ...base, muted: true })]).size,
    ).toBe(3);
    expect(key({ ...base, speaking: true })).not.toBe(key(base));
    expect(key({ mode: "manual", speaking: true })).toBe(key({ mode: "manual" }));
  });

  it("uses the renderer's one status line as the tooltip, cleaned and inside the Windows limit", () => {
    expect(
      tray.trayModel({ ...base, tooltip: "FRIDAY — getting my ears ready, 40%" }).tooltip,
    ).toBe("FRIDAY — getting my ears ready, 40%");
    expect(tray.cleanTooltip("a\nb\u0000c")).toBe("a b c");
    expect(tray.cleanTooltip("x".repeat(500)).length).toBe(127);
    expect(tray.cleanTooltip(42)).toBe("");
  });

  it("falls back to the plain state, never to an optimistic line, until the renderer has spoken", () => {
    expect(tray.trayModel({ ...base, paused: true }).tooltip).toContain("microphone paused");
    expect(tray.trayModel({ ...base, muted: true }).tooltip).toContain("muted");
    expect(tray.trayModel(base).tooltip).toContain("listening");
    expect(tray.trayModel({ mode: "auto", listening: false }).tooltip).toContain("getting ready");
    expect(tray.trayModel({ mode: "manual" }).tooltip).toContain("manual mode");
  });

  it("setState keeps only the known fields, each of the right kind, and a pause clears a stale line", () => {
    tray.setState({ mode: "auto", listening: true, tooltip: "FRIDAY — listening" });
    tray.setState({ evil: "x", paused: "yes", muted: 1, speaking: true, mode: "bogus" });
    const state = tray.getState();
    expect(state).not.toHaveProperty("evil");
    expect(state["paused"]).toBe(false);
    expect(state["muted"]).toBe(false);
    expect(state["speaking"]).toBe(true);
    expect(state["mode"]).toBe("manual");
    tray.setState({ paused: true, tooltip: "" });
    expect(tray.trayModel(tray.getState()).tooltip).toContain("paused");
    tray.setState({
      mode: "manual",
      listening: false,
      paused: false,
      muted: false,
      speaking: false,
      tooltip: "",
    });
  });
});

describe("the tray tooltip is the same status as the Auto bar", () => {
  const facts = (over: Record<string, unknown> = {}) =>
    ({
      mode: "auto",
      voiceState: "LISTENING",
      paused: false,
      muted: false,
      stopped: false,
      mic: { available: true, state: "available" },
      micReady: true,
      error: null,
      ear: {
        state: "ready",
        rung: "local",
        cause: "none",
        reason: "",
        percent: null,
        nextTryS: null,
      },
      ...over,
    }) as never;

  it("says muted while muted, and getting ready (with the percent) while the ear downloads", () => {
    expect(trayTooltip(facts({ muted: true }))).toBe(listeningOf(facts({ muted: true })).tray);
    expect(trayTooltip(facts({ muted: true }))).toContain("muted");
    const downloading = facts({
      ear: {
        state: "downloading",
        rung: "local",
        cause: "none",
        reason: "",
        percent: 40,
        nextTryS: null,
      },
    });
    expect(trayTooltip(downloading)).toContain("40%");
    expect(trayTooltip(downloading)).not.toContain("microphone starting");
  });

  it("matches listeningStatus for every key it can be in", () => {
    for (const over of [{}, { paused: true }, { muted: true }, { stopped: true }]) {
      const status = listeningStatus({
        active: true,
        paused: Boolean((over as { paused?: boolean }).paused),
        muted: Boolean((over as { muted?: boolean }).muted),
        stopped: Boolean((over as { stopped?: boolean }).stopped),
        micAvailable: true,
        ear: {
          state: "ready",
          rung: "local",
          cause: "none",
          reason: "",
          percent: null,
          nextTryS: null,
        },
      });
      expect(trayTooltip(facts(over))).toBe(status.tray);
    }
  });
});

describe("tray requests reach the renderer as validated data", () => {
  it("accepts exactly the three requests and nothing else", () => {
    expect(normalizeTrayCommand({ command: "mute", muted: true })).toEqual({
      command: "mute",
      muted: true,
    });
    expect(normalizeTrayCommand({ command: "mute" })).toEqual({ command: "mute", muted: false });
    expect(normalizeTrayCommand({ command: "stop-speaking" })).toEqual({
      command: "stop-speaking",
    });
    expect(normalizeTrayCommand({ command: "open-voice-settings" })).toEqual({
      command: "open-voice-settings",
    });
    for (const junk of [
      null,
      undefined,
      "mute",
      5,
      {},
      { command: "resume" },
      { command: "listen" },
    ]) {
      expect(normalizeTrayCommand(junk)).toBeNull();
    }
  });

  it("runs the matching handler once, and nothing for junk", () => {
    const calls: string[] = [];
    const handlers = {
      setMuted: (muted: boolean) => calls.push(`mute:${muted}`),
      stopSpeaking: () => calls.push("stop"),
      openVoiceSettings: () => calls.push("settings"),
    };
    expect(runTrayCommand({ command: "mute", muted: true }, handlers)).toBe(true);
    expect(runTrayCommand({ command: "stop-speaking" }, handlers)).toBe(true);
    expect(runTrayCommand({ command: "open-voice-settings" }, handlers)).toBe(true);
    expect(runTrayCommand({ command: "start-listening" }, handlers)).toBe(false);
    expect(calls).toEqual(["mute:true", "stop", "settings"]);
  });

  it("has no request that opens the microphone", () => {
    const source = read("src/lib/friday/tray-commands.ts");
    expect(source).not.toMatch(/resume|listen\(|openAutoMic|startRecognition/i);
  });
});

describe("tray wiring", () => {
  const main = read("electron/main.cjs");
  const preload = read("electron/preload.cjs");
  const trayFile = read("electron/tray.cjs");
  const mode = read("src/lib/friday/assistant-mode.ts");

  it("main passes the renderer's muted, speaking and tooltip to the tray, and the menu asks through one channel", () => {
    const handler = main.slice(
      main.indexOf('ipcMain.on("voice:state"'),
      main.indexOf('ipcMain.handle("voice:tray-state"'),
    );
    expect(handler).toContain("muted: Boolean(state?.muted)");
    expect(handler).toContain("speaking: Boolean(state?.speaking)");
    expect(handler).toContain('tooltip: typeof state?.tooltip === "string"');
    expect(main).toContain('send("voice:tray-command", { command: "mute"');
    expect(main).toContain('send("voice:tray-command", { command: "stop-speaking" })');
    expect(main).toContain('send("voice:tray-command", { command: "open-voice-settings" })');
    // The tray pause still flips the real microphone through voice:pause, and drops the now-stale line.
    expect(main).toContain('send("voice:pause", { paused })');
    expect(main).toContain('tray.setState({ paused, tooltip: "" })');
  });

  it("the bridge exposes the tray request listener and the keyed shortcut call", () => {
    expect(preload).toContain('onVoiceTrayCommand: on("voice:tray-command")');
    expect(preload).toContain('"voice:ptt-shortcut"');
    expect(preload).toContain("accelerator");
  });

  it("the tray never writes the microphone state itself and keeps its three original labels", () => {
    for (const label of ["Open FRIDAY", "Pause listening", "Quit FRIDAY"])
      expect(trayFile).toContain(label);
    expect(trayFile).toContain("hooks.onPauseToggle?.(item.checked)");
  });

  it("the session reports speaking to the tray, and the shell mounts the request host", () => {
    expect(mode).toContain("speaking: this.state.speaking");
    expect(read("src/components/friday/AppShell.tsx")).toContain("<TrayCommandHost />");
    expect(read("src/components/friday/TrayCommandHost.tsx")).toContain("onVoiceTrayCommand");
  });
});
