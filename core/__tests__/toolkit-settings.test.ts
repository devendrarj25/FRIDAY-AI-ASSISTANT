// @vitest-environment jsdom
/**
 * Toolkit settings (electron/tools.cjs sanitizeToolkitSettings, main `toolpacks:toolkit-settings[-set]`, the Details
 * fields in src/components/friday/tools/ToolkitSettingsFields.tsx): every value is checked, the HTTP client's local
 * addresses switch is on only when set to exactly true, a change comes only from FRIDAY's own window, and the fields
 * read and save through the bridge. Fake bridge; no Electron, no disk.
 */
import { createElement } from "react";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { click, mount, settle } from "./helpers/dom-mount";
import { ToolkitSettingsFields } from "../../src/components/friday/tools/ToolkitSettingsFields";
import { TOOLKIT_SETTING_FIELDS } from "../../src/components/friday/tools/tool-model";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const tools = require_("../../electron/tools.cjs") as {
  TOOLKIT_SETTINGS: string[];
  sanitizeToolkitSettings: (
    patch: unknown,
    current?: unknown,
  ) => { ok: boolean; settings?: Record<string, unknown>; error?: string };
};

describe("sanitizeToolkitSettings", () => {
  it("keeps the known keys, merges over what is stored, and clears an empty text", () => {
    const out = tools.sanitizeToolkitSettings(
      { homeCity: "  Jaipur ", units: "imperial", evil: "x" },
      { homeCity: "Delhi", timeZone: "Asia/Kolkata", other: 1 },
    );
    expect(out).toEqual({
      ok: true,
      settings: { homeCity: "Jaipur", units: "imperial", timeZone: "Asia/Kolkata" },
    });
    expect(tools.sanitizeToolkitSettings({ homeCity: "" }, { homeCity: "Delhi" }).settings).toEqual(
      {},
    );
  });

  it("turns local addresses on only for exactly true", () => {
    for (const value of ["true", 1, "yes", null, {}])
      expect(tools.sanitizeToolkitSettings({ httpAllowLocal: value }).settings).toEqual({
        httpAllowLocal: false,
      });
    expect(tools.sanitizeToolkitSettings({ httpAllowLocal: true }).settings).toEqual({
      httpAllowLocal: true,
    });
  });

  it("refuses a bad value and changes nothing", () => {
    expect(tools.sanitizeToolkitSettings({ units: "kelvin" }).ok).toBe(false);
    expect(tools.sanitizeToolkitSettings({ language: "english!" }).ok).toBe(false);
    expect(tools.sanitizeToolkitSettings({ timeZone: "Mars/Olympus" }).ok).toBe(false);
    expect(tools.sanitizeToolkitSettings({ homeCity: "<script>" }).ok).toBe(false);
    expect(tools.sanitizeToolkitSettings({ homeCity: 5 }).ok).toBe(false);
    expect(tools.sanitizeToolkitSettings(null).ok).toBe(false);
    expect(tools.sanitizeToolkitSettings({ timeZone: "Asia/Kolkata", language: "hi-IN" }).ok).toBe(
      true,
    );
  });

  it("main reads the same keys, takes a change only from its own window, and the preload and budget list both calls", () => {
    const main = readFileSync(path.join(root, "electron/main.cjs"), "utf8");
    const preload = readFileSync(path.join(root, "electron/preload.cjs"), "utf8");
    const budget = readFileSync(path.join(root, "electron/ipc-budget-table.cjs"), "utf8");
    const keys = main.match(/const TOOLKIT_SETTING_KEYS = new Set\((\[[^\]]*\])\)/)?.[1];
    expect(JSON.parse(String(keys).replace(/,\s*\]$/, "]"))).toEqual(tools.TOOLKIT_SETTINGS);
    const set = main.slice(main.indexOf('ipcMain.handle("toolpacks:toolkit-settings-set"'));
    expect(set.slice(0, set.indexOf("\n});"))).toContain("if (!fromMainWindow(e))");
    expect(main).toContain('if (key === "httpAllowLocal") return value === true;');
    for (const channel of ["toolpacks:toolkit-settings", "toolpacks:toolkit-settings-set"]) {
      expect(main).toContain(`ipcMain.handle("${channel}"`);
      expect(preload).toContain(`"${channel}"`);
      expect(budget).toContain(`"${channel}"`);
    }
    // Every field the page offers is a key main keeps.
    for (const fields of Object.values(TOOLKIT_SETTING_FIELDS))
      for (const key of fields) expect(tools.TOOLKIT_SETTINGS).toContain(key);
  });
});

describe("the Details fields", () => {
  afterEach(() => {
    delete (window as unknown as { friday?: unknown }).friday;
  });

  it("render nothing for a toolkit without settings", async () => {
    const mounted = await mount(
      createElement(ToolkitSettingsFields, { toolkitId: "tools/filesystem/files", name: "Files" }),
    );
    expect(mounted.container.textContent).toBe("");
    await mounted.unmount();
  });

  it("read the stored switch and save a change through the bridge", async () => {
    const setToolkitSettings = vi.fn(async (patch: Record<string, unknown>) => ({
      ok: true,
      settings: { ...patch },
    }));
    (window as unknown as { friday?: unknown }).friday = {
      toolkitSettings: async () => ({ ok: true, settings: { httpAllowLocal: false } }),
      setToolkitSettings,
    };
    const mounted = await mount(
      createElement(ToolkitSettingsFields, {
        toolkitId: "tools/data/http-client",
        name: "HTTP Client",
      }),
    );
    await settle(6);
    const toggle = mounted.container.querySelector('[aria-label="Allow local network addresses"]');
    expect(toggle?.getAttribute("aria-checked")).toBe("false");
    await click(toggle);
    await settle(6);
    expect(setToolkitSettings).toHaveBeenCalledWith({ httpAllowLocal: true });
    expect(toggle?.getAttribute("aria-checked")).toBe("true");
    await mounted.unmount();
  });

  it("show an error with Retry when the desktop app is not there", async () => {
    const mounted = await mount(
      createElement(ToolkitSettingsFields, {
        toolkitId: "tools/knowledge/weather",
        name: "Weather",
      }),
    );
    await settle(6);
    expect(mounted.container.textContent).toContain(
      "Toolkit settings are kept by the FRIDAY desktop app.",
    );
    expect(mounted.container.textContent).toContain("Retry");
    await mounted.unmount();
  });
});
