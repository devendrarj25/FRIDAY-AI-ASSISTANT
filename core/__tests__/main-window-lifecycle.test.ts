/**
 * Main window glue: the saved landing page, the strip's Close, the Restart and Shutdown confirm, the notification
 * "Show on main screen", the mode switch before its engine loads, the Stage keyboard, the start-up note and the
 * kernel model sync after a restart. Source contracts: no window, no display and no kernel are used.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (file: string) => readFileSync(file, "utf8").replace(/\r\n/g, "\n");
const shell = read("src/components/friday/AppShell.tsx");
const strip = read("src/components/friday/TitleStrip.tsx");
const stage = read("src/components/friday/Stage.tsx");
const centre = read("src/components/friday/NotificationCenter.tsx");
const life = read("src/components/friday/use-life-dialog.ts");
const landing = read("src/lib/friday/landing-once.ts");
const once = read("src/lib/friday/once-toggle.ts");
const note = read("src/components/friday/BackgroundStartupNote.tsx");
const root = read("src/routes/__root.tsx");
const main = read("electron/main.cjs");

describe("landing page", () => {
  it("is applied only after the saved preferences have arrived", () => {
    expect(shell).toContain("applyLandingOnce({");
    expect(shell).toContain("hydrate: () => preferences.hydrate()");
    expect(shell).toContain("pathnameRef.current");
    expect(landing.indexOf("await deps.hydrate()")).toBeLessThan(
      landing.indexOf("deps.storage.setItem(LANDING_APPLIED_KEY"),
    );
    expect(landing).toContain('here === "/"');
  });
});

describe("window close", () => {
  it("the strip's X goes through the window's own close handler", () => {
    const handler = main.slice(main.indexOf('ipcMain.on("window:close"'));
    const body = handler.slice(0, handler.indexOf("\n});"));
    expect(body).toContain("target.close()");
    expect(body).not.toContain("hideToBackground");
  });

  it("the failure pages carry a Close control and a client-side Go home", () => {
    expect(root).toContain("CloseWindowButton");
    expect(root).toContain('router.navigate({ to: "/" })');
    expect(root).not.toContain('href="/"');
  });
});

describe("Restart and Shutdown confirm", () => {
  it("resets the busy state on a failed or refused call and guards a double click", () => {
    expect(shell).toContain("useLifeDialog()");
    expect(life).toContain("if (lifeBusy || lifeAsking || asking.current) return;");
    expect(life).toMatch(/result\.ok === false[\s\S]{0,200}setLifeBusy\(false\)/);
    expect(life).toMatch(/catch \(error\)[\s\S]{0,300}setLifeBusy\(false\)/);
    expect(life).toContain("only available in the desktop app");
  });
});

describe("notification centre", () => {
  it("Show on main screen goes home first, and the bell is a popup button", () => {
    const show = centre.slice(centre.indexOf("const showOnScreen"));
    expect(show.slice(0, 300)).toContain('navigate({ to: "/" })');
    expect(centre).toContain('aria-haspopup="dialog"');
    expect(centre).toContain("aria-expanded={open}");
  });
});

describe("mode switch before its engine loads", () => {
  it("draws the saved side and lets one click through at a time", () => {
    expect(strip).toContain('readLocalState<string>("friday.assistant.mode") !== "manual"');
    expect(strip).toContain("createOnceToggle(");
    expect(once).toContain("if (pending) return;");
    expect(once).toContain(".finally(");
  });
});

describe("Stage keyboard", () => {
  it("is a dialog that takes focus, closes on Escape and gives focus back", () => {
    expect(stage).toContain('role="dialog"');
    expect(stage).toContain('e.key === "Escape"');
    expect(stage).toContain("closeRef.current?.focus()");
    expect(stage).toContain("opener.focus()");
    expect(stage).toContain("disabled={single}");
  });
});

describe("background start-up note", () => {
  it("seeds from the boot snapshot and reads the bridge through desktopApi", () => {
    expect(note).toContain("getBootSnapshot");
    expect(note).toContain("desktopApi()");
    expect(note).not.toContain("window as unknown");
  });
});

describe("kernel restart", () => {
  it("forgets the synced model list for a new kernel and syncs when it is ready", () => {
    expect(main).toMatch(
      /kernelInstanceId = crypto\.randomUUID\(\);\n(?:[^\n]*\n){1,4}?\s*lastKernelSyncHash = "";/,
    );
    const effects = main.slice(main.indexOf("kernelReadyEffects = kernelInstanceId;"));
    expect(effects.slice(0, 1500)).toContain("void syncKernelModels(true);");
  });

  it("the update gate counts a chat turn from its start, not from its socket", () => {
    expect(main).toContain("chatsInFlight.add(requestId)");
    expect(main).toContain("chatsInFlight.delete(requestId)");
    expect(main).toContain("Math.max(activeChats.size, chatsInFlight.size)");
  });
});
