/**
 * The permission guide asks, explains, opens the right Windows page and re-checks; it never grants anything. Fake
 * Electron objects and a temp file: no Windows, no real Settings app. Unverified on Windows.
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TEMP_RM_OPTIONS } from "./helpers/temp-dir";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
const guideApi = require_("../../electron/permission-guide.cjs");
const made: string[] = [];
afterEach(() => {
  while (made.length) fs.rmSync(made.pop()!, TEMP_RM_OPTIONS);
});
const tmpFile = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-perm-"));
  made.push(dir);
  return path.join(dir, guideApi.FILE_NAME);
};

function make(over: Record<string, unknown> = {}) {
  const shell = { openExternal: vi.fn(async () => undefined) };
  const guide = guideApi.createGuide({
    file: tmpFile(),
    platform: "win32",
    shell,
    systemPreferences: {
      getMediaAccessStatus: (kind: string) => (kind === "camera" ? "granted" : "denied"),
    },
    app: { getLoginItemSettings: () => ({ openAtLogin: false }) },
    notificationSupported: true,
    speechReady: async () => false,
    graphicsPreference: async () => ({ state: "not-set" }),
    ...over,
  });
  return { guide, shell };
}

describe("states are read, never invented", () => {
  it("maps Windows answers to on, off and unknown", async () => {
    const { guide } = make();
    const list = await guide.list();
    const by = Object.fromEntries(
      list.items.map((i: { id: string; state: string }) => [i.id, i.state]),
    );
    expect(by).toMatchObject({
      microphone: "off",
      camera: "on",
      notifications: "unknown",
      // Starting with Windows is the owner's choice: not turned on is not something Windows blocks.
      startup: "unknown",
      speech: "off",
      graphics: "off",
    });
    const off = list.items.find((i: { id: string }) => i.id === "microphone");
    expect(off.hint).toMatch(/Check again/);
  });

  it("a reader that fails or is missing is unknown, never a throw", async () => {
    const { guide } = make({
      systemPreferences: {
        getMediaAccessStatus: () => {
          throw new Error("boom");
        },
      },
      speechReady: undefined,
      graphicsPreference: undefined,
    });
    const by = Object.fromEntries(
      (await guide.list()).items.map((i: { id: string; state: string }) => [i.id, i.state]),
    );
    expect(by["microphone"]).toBe("unknown");
    expect(by["speech"]).toBe("unknown");
    expect(by["graphics"]).toBe("unknown");
  });

  it("not Windows: everything is unknown and nothing opens", async () => {
    const { guide, shell } = make({ platform: "linux" });
    const list = await guide.list();
    expect(
      list.items.every(
        (i: { state: string; canOpen: boolean }) => i.state === "unknown" && !i.canOpen,
      ),
    ).toBe(true);
    expect(await guide.open("microphone")).toEqual({ ok: false, error: "not-windows" });
    expect(shell.openExternal).not.toHaveBeenCalled();
  });
});

describe("opening a page", () => {
  it("opens only the catalog page of an item, by id", async () => {
    const { guide, shell } = make();
    expect(await guide.open("microphone")).toMatchObject({
      ok: true,
      page: "ms-settings:privacy-microphone",
    });
    expect(shell.openExternal).toHaveBeenCalledWith("ms-settings:privacy-microphone");
    expect(await guide.open("https://evil.example")).toEqual({ ok: false, error: "unknown-item" });
    expect(shell.openExternal).toHaveBeenCalledTimes(1);
  });

  it("every page is a Microsoft Learn ms-settings link and the allow-list is exactly the catalog plus Sound", () => {
    for (const item of guideApi.ITEMS) {
      expect(item.page).toMatch(/^ms-settings:[a-z-]+$/);
      expect(guideApi.isAllowedPage(item.page)).toBe(true);
    }
    expect(guideApi.isAllowedPage("ms-settings:sound")).toBe(true);
    expect(guideApi.isAllowedPage("ms-settings:windowsdefender")).toBe(false);
    expect(guideApi.isAllowedPage("file:///c:/windows/system32/cmd.exe")).toBe(false);
  });

  it("the shell failing is an answer, not a throw", async () => {
    const { guide } = make({
      shell: {
        openExternal: async () => {
          throw new Error("no");
        },
      },
    });
    expect(await guide.open("camera")).toMatchObject({ ok: false, error: "open-failed" });
  });
});

describe("Not now is remembered per item, and a feature that needs it still asks", () => {
  it("survives a new guide on the same file, hides only that item, and needs() ignores it", async () => {
    const file = tmpFile();
    const a = make({ file }).guide;
    await a.notNow("microphone");
    const b = make({ file }).guide;
    const list = await b.list();
    expect(list.items.find((i: { id: string }) => i.id === "microphone").notNow).toBe(true);
    expect(list.items.find((i: { id: string }) => i.id === "startup").notNow).toBe(false);
    const need = await b.needs("microphone");
    expect(need.state).toBe("off");
    await b.clearNotNow("microphone");
    expect((await b.needs("microphone")).notNow).toBe(false);
  });

  it("a postponed item that is on again is no longer postponed, and a bad id is refused", async () => {
    const file = tmpFile();
    const guide = make({ file }).guide;
    await guide.notNow("camera");
    expect((await guide.needs("camera")).notNow).toBe(false);
    expect(await guide.notNow("nope")).toEqual({ ok: false, error: "unknown-item" });
    expect(await guide.needs("nope")).toBeNull();
  });
});

describe("the Doctor row and the wiring", () => {
  it("names what is off, or says nothing is blocked", async () => {
    const { guide } = make();
    const row = guideApi.doctorRow(await guide.list());
    expect(row).toMatchObject({ id: "permissions", status: "Warning", fixable: false });
    expect(row.detail).toMatch(/Microphone/);
    expect(guideApi.doctorRow({ items: [] }).status).toBe("Ready");
  });

  it("main, preload and the open-external gate use the guide; the module never writes to Windows", () => {
    const main = read("electron/main.cjs");
    const preload = read("electron/preload.cjs");
    for (const ch of ["list", "needs", "open", "not-now", "clear-not-now"]) {
      expect(main).toContain(`"permissions:${ch}"`);
      expect(preload).toContain(`"permissions:${ch}"`);
    }
    expect(main).toContain("permission-guide.cjs");
    expect(main).toMatch(/isAllowedPage\(target\)/);
    const source = read("electron/permission-guide.cjs");
    expect(source).not.toMatch(
      /execFile|spawn|reg add|setLoginItemSettings|askForMediaAccess|runas|netsh/,
    );
  });
});

describe("the page: states, controls and places", () => {
  const panel = read("src/components/friday/PermissionsPanel.tsx");
  it("has loading, empty, error with Retry, offline and desktop-only states and named controls", () => {
    for (const text of [
      "LoadingState",
      "EmptyState",
      "ErrorState",
      "onRetry",
      "You are offline",
      "Open the FRIDAY desktop app",
      "Check again",
      "Not now",
      "Ask me again",
      "aria-label",
    ]) {
      expect(panel).toContain(text);
    }
  });
  it("is on Setup & Doctor, at first run after boot, and in the voice settings as an in-context prompt", () => {
    expect(read("src/routes/doctor.tsx")).toContain("<PermissionsPanel />");
    expect(read("src/components/friday/AppShell.tsx")).toContain("<PermissionsFirstRun />");
    expect(read("src/components/friday/settings/VoiceSettings.tsx")).toContain(
      '<PermissionPrompt id="microphone" />',
    );
  });
  it("microphone links no longer rely on an http-only open", () => {
    expect(read("electron/main.cjs")).toMatch(/settingsPage/);
  });
});

describe("the speech answer does not cost the PC a probe on every look", () => {
  it("an engine that is installed but not loaded yet is on; only a missing one is off; an unclear answer is unknown", async () => {
    const answers: unknown[] = [
      { available: true, ready: false },
      { available: false, ready: false },
      {},
    ];
    for (const [i, expected] of [true, false, null].entries()) {
      const probe = guideApi.createSpeechProbe({ read: async () => answers[i] });
      expect(await probe()).toBe(expected);
    }
    const broken = guideApi.createSpeechProbe({
      read: async () => {
        throw new Error("probe failed");
      },
    });
    expect(await broken()).toBeNull();
  });

  it("remembers a positive answer for ten minutes and a negative one for one, and joins a read that is running", async () => {
    let clock = 1000;
    let calls = 0;
    let available = true;
    const probe = guideApi.createSpeechProbe({
      read: async () => {
        calls += 1;
        return { available };
      },
      now: () => clock,
    });
    expect(await Promise.all([probe(), probe(), probe()])).toEqual([true, true, true]);
    expect(calls).toBe(1);
    clock += 599_000;
    expect(await probe()).toBe(true);
    expect(calls).toBe(1);
    clock += 2_000;
    available = false;
    expect(await probe()).toBe(false);
    expect(calls).toBe(2);
    clock += 30_000;
    expect(await probe()).toBe(false);
    expect(calls).toBe(2);
    clock += 31_000;
    available = true;
    expect(await probe()).toBe(true);
    expect(calls).toBe(3);
  });

  it("main.cjs reads speech through that memory, never straight from the status on a window focus", () => {
    const main = read("electron/main.cjs");
    expect(main).toContain("speechReady: guideApi.createSpeechProbe({");
    expect(main).toContain("read: () => stt.status(false, { localOnly: true })");
  });
});

describe("an item the owner never asked to be on is not a warning", () => {
  const stateOf = async (id: string, over: Record<string, unknown>) => {
    const { guide } = make(over);
    const list = await guide.list();
    return list.items.find((i: { id: string }) => i.id === id);
  };

  it("start with Windows reads the sign-in entry through the reader that passes its path and arguments", async () => {
    // A bare getLoginItemSettings() never sees an entry that carries --friday-login: it would always say off.
    const bare = await stateOf("startup", {
      app: { getLoginItemSettings: () => ({ openAtLogin: false }) },
      startupEnabled: () => true,
    });
    expect(bare.state).toBe("on");
    const off = await stateOf("startup", { startupEnabled: () => false });
    expect(off.state).toBe("unknown");
    expect(off.hint).toBe("");
    const main = read("electron/main.cjs");
    expect(main).toContain("startupEnabled: () => loginItem.isEnabled(app),");
  });

  it("the graphics item is off only on a PC with two or more graphics chips and no preference", async () => {
    const main = read("electron/main.cjs");
    expect(main).toContain('(await graphicsAdapterCount()) >= 2 ? found : { state: "na" }');
    // The one-chip answer ("na") reads as unknown, never as a problem.
    const one = await stateOf("graphics", { graphicsPreference: async () => ({ state: "na" }) });
    expect(one.state).toBe("unknown");
    const two = await stateOf("graphics", {
      graphicsPreference: async () => ({ state: "not-set" }),
    });
    expect(two.state).toBe("off");
  });
});
