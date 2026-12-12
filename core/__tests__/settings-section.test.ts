import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { updatesSource } from "./helpers/updates-source";

const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), "utf8");

describe("Settings section upgrade", () => {
  it("keeps Companion and Updates and does not edit the navigation registry", () => {
    const page = read("src/routes/settings.tsx");
    expect(page).toContain('key: "companion"');
    expect(page).toContain('key: "updates"');
    expect(page).toContain('key: "general"');
    expect(page).toContain('key: "appearance"');
    expect(page).toContain('key: "ai"');
    expect(page).toContain('key: "autonomy"');
    expect(page).toContain('key: "voice"');
    expect(page).toContain('key: "memory"');
    expect(page).toContain('key: "permissions"');
    expect(page).toContain('key: "security"');
    expect(page).toContain('key: "performance"');
    expect(page).toContain('key: "notifications"');
    expect(page).toContain('key: "backup"');
    expect(page).toContain('key: "advanced"');
    expect(page).not.toContain('from "@/lib/friday/navigation"');
  });

  it("does not ship fake AI temperature or context bars", () => {
    const ai = read("src/components/friday/settings/AISettings.tsx");
    expect(ai).not.toContain("0.35 · deterministic");
    expect(ai).not.toContain("32k of 64k tokens");
    expect(ai).toContain("ctxK");
    expect(ai).toContain("rememberChats");
  });

  it("wires General startup to the Electron login-item bridge", () => {
    const general = read("src/components/friday/settings/GeneralSettings.tsx");
    expect(general).toContain("getStartWithWindows");
    expect(general).toContain("setStartWithWindows");
    expect(general).toContain("githubSetConfig");
    expect(general).not.toContain('setField("githubToken")');
  });

  it("applies appearance, tray, and permission overlays from the real stores", () => {
    const appearance = read("src/lib/friday/appearance.ts");
    expect(appearance).toContain('classList.toggle("no-circuit"');
    expect(appearance).toContain('classList.toggle("no-gpu"');
    const main = read("electron/main.cjs");
    expect(main).toContain("function ownerPrefToggle");
    expect(main).toContain("applyOwnerPermissionOverlay");
    expect(main).toContain("blockUnknownHosts");
    expect(main).toContain("security:encryption");
    expect(main).toContain("window:open-devtools");
    const preload = read("electron/preload.cjs");
    expect(preload).toContain("encryptionStatus");
    expect(preload).toContain("reportBusy");
    expect(main).toContain("setSampleMs");
    expect(main).toContain("launchMinimized");
    expect(main).not.toContain("if (true)");
  });

  it("keeps the GitHub token on the credential store", () => {
    const general = read("src/components/friday/settings/GeneralSettings.tsx");
    const updates = updatesSource();
    expect(general).toContain("githubSetConfig");
    expect(updates).toContain("githubSetConfig");
  });

  it("wires new Settings controls to real engines", () => {
    const appearance = read("src/lib/friday/appearance.ts");
    const chat = read("src/components/friday/ChatDock.tsx");
    const notes = read("src/components/friday/settings/NotificationSettings.tsx");
    const backup = read("src/components/friday/settings/BackupSettings.tsx");
    const creds = read("electron/credentials.cjs");
    const monitor = read("electron/system-monitor.cjs");
    expect(appearance).toContain("followSystem");
    expect(chat).toContain("chatTimestamps");
    expect(notes).toContain("doNotDisturb");
    expect(notes).toContain("quietHours");
    expect(backup).toContain("SETTINGS_BACKUP_KIND");
    expect(creds).toContain("ownerRefusesUnencrypted");
    expect(monitor).toContain("function setSampleMs");
  });

  it("keeps color mode and accent independent and loads the offered webfonts", () => {
    const appearance = read("src/lib/friday/appearance.ts");
    const panel = read("src/components/friday/settings/AppearanceSettings.tsx");
    const css = read("src/styles.css");
    const html = read("src/renderer/index.html");
    const root = read("src/routes/__root.tsx");
    expect(appearance).toContain("persistAccent");
    expect(appearance).toContain("persistColorMode");
    expect(appearance).toContain("bodyFont");
    expect(appearance).toContain("Atkinson Hyperlegible");
    expect(panel).toContain("Color combinations");
    // FRIDAY Glass options, grouped, each wired to its preference field.
    for (const group of [
      'title="Theme"',
      'title="Look"',
      'title="Motion"',
      'title="Text and layout"',
    ]) {
      expect(panel).toContain(group);
    }
    // Fonts and text have their own Settings section; Appearance only points to it.
    expect(read("src/routes/settings.tsx")).toContain('key: "text"');
    expect(read("src/routes/settings.tsx")).toContain("<TextSettings />");
    expect(panel).toContain('section: "text"');
    const reading = read("src/components/friday/settings/TextSettings.tsx");
    for (const label of [
      "High contrast text",
      "Chat bubble style",
      "Show timestamps on chat messages",
    ]) {
      expect(reading, label).toContain(label);
      expect(panel, label).not.toContain(label);
    }
    expect(panel).toContain('label="Interface style"');
    expect(panel).toContain('onChange={setField("uiStyle")}');
    expect(panel).toContain('label="Glass depth"');
    expect(panel).toContain('onChange={setField("glassDepth")}');
    expect(panel).toContain('label="Corner style"');
    expect(panel).toContain('onChange={setField("cornerStyle")}');
    expect(panel).toContain('label="Ambient light"');
    expect(panel).toContain('onChange={setField("ambientLight")}');
    expect(panel).toContain('label="Ambient motion"');
    expect(panel).toContain('onChange={setField("ambientMotion")}');
    // The live preview uses the real bubble, switch, segmented control and panel.
    expect(panel).toContain('aria-label="Live preview of the look"');
    expect(panel).toContain("<SegmentedControl");
    expect(panel).toContain("bubble-user");
    expect(panel).toContain("bubble-friday");
    expect(panel).toContain('label="Button labels"');
    expect(panel).toContain('onChange={setField("buttonLabels")}');
    expect(panel).toContain('aria-label="Preview of your current choices"');
    expect(panel).toContain("persistAccent");
    expect(panel).not.toContain("preferences.setTheme(a)");
    expect(css).toContain("--friday-panel-opacity");
    expect(css).toContain("--friday-density-scale");
    expect(css).toContain('html[data-text-size="Small"]');
    expect(css).toContain(".theme-daylight.theme-green");
    // The offered webfonts ship with the app (src/lib/friday/fonts.ts) and the entry loads them; no page links a font host.
    const fonts = read("src/lib/friday/fonts.ts");
    for (const pkg of [
      "inter-tight",
      "atkinson-hyperlegible",
      "lexend",
      "orbitron",
      "rajdhani",
      "exo-2",
    ]) {
      expect(fonts).toContain(pkg);
    }
    expect(read("src/renderer/main.tsx")).toContain("@/lib/friday/fonts");
    expect(root).toContain("../lib/friday/fonts");
    expect(html).not.toContain("fonts.googleapis.com");
    expect(root).not.toContain("fonts.googleapis.com");
    // The text settings have their own panel with every control.
    expect(reading).toContain("<FontsAndTextSettings />");
    const text = read("src/components/friday/settings/FontsAndTextSettings.tsx");
    for (const label of [
      "UI / heading font",
      "Body / chat font",
      "Code font",
      "Text size",
      "Chat text size",
      "Small text",
      "Line spacing",
      "Letter spacing",
      "Text weight",
      "Fine text size",
      "Reset text settings",
    ]) {
      expect(text, label).toContain(label);
    }
  });

  it("does not leave Voice save or session-lock copy stuck", () => {
    const voice = read("src/components/friday/settings/VoiceSettings.tsx");
    const lock = read("src/components/friday/settings/SessionLock.tsx");
    const permissions = read("src/components/friday/settings/PermissionSettings.tsx");
    expect(voice).toContain(".finally(() => setBusy(false))");
    expect(lock).toContain('lockedBy === "now"');
    expect(permissions).toContain('toast.error("Could not update tool policy")');
  });
});
