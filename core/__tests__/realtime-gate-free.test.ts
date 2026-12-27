import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const { cloudOpenGate, createRealtimeSessions } = require_(
  path.resolve(import.meta.dirname, "../../electron/realtime-session.cjs"),
);

const free = (provider: string, model: string) =>
  provider === "gemini" && model === "gemini-live-free";
const base = { consent: true, privacyOn: false, provider: "gemini", isFree: free };

describe("the main process gate for a cloud realtime session", () => {
  it("a free-proven Gemini Live model passes without the paid unlock", () => {
    expect(
      cloudOpenGate({
        ...base,
        model: "gemini-live-free",
        paid: { allowed: false, reason: "off" },
      }),
    ).toEqual({
      ok: true,
      free: true,
    });
  });

  it("an unknown or paid model stays blocked until paid access is on", () => {
    expect(
      cloudOpenGate({
        ...base,
        model: "gemini-live-unknown",
        paid: { allowed: false, reason: "paid models are off" },
      }),
    ).toEqual({ ok: false, error: "paid models are off" });
    expect(
      cloudOpenGate({ ...base, model: "gemini-live-unknown", paid: { allowed: true } }),
    ).toEqual({
      ok: true,
      free: false,
    });
  });

  it("consent and privacy mode off are still required, even for a free model", () => {
    expect(cloudOpenGate({ ...base, consent: false, model: "gemini-live-free" }).ok).toBe(false);
    expect(cloudOpenGate({ ...base, privacyOn: true, model: "gemini-live-free" }).ok).toBe(false);
    expect(cloudOpenGate({ ...base, model: "", paid: { allowed: true } }).ok).toBe(false);
  });

  it("a throwing billing read is not free", () => {
    expect(
      cloudOpenGate({
        ...base,
        model: "gemini-live-free",
        isFree: () => {
          throw new Error("no record");
        },
        paid: { allowed: false, reason: "off" },
      }).ok,
    ).toBe(false);
  });

  it("main asks the gate per model through model-access, never the renderer's freeProven", () => {
    const main = readFileSync(path.resolve(import.meta.dirname, "../../electron/main.cjs"), "utf8");
    const at = main.indexOf('ipcMain.handle("realtime:open-cloud"');
    const body = main.slice(at, main.indexOf('ipcMain.handle("realtime:send"', at));
    expect(body).toContain("cloudOpenGate({");
    expect(body).toContain("modelFreeOnEvidence(p, m)");
    expect(body).not.toContain("freeProven");
    expect(body).toMatch(/"x-goog-api-key": key/);
  });

  it("a stop while the live models are being read opens no session", () => {
    const main = readFileSync(path.resolve(import.meta.dirname, "../../electron/main.cjs"), "utf8");
    const at = main.indexOf('ipcMain.handle("realtime:open-cloud"');
    const body = main.slice(at, main.indexOf("startCloud(", at));
    expect(body).toMatch(
      /const since = realtimeCloses;\s*const found = await geminiLiveModels\([^)]*\);\s*if \(since !== realtimeCloses\) return \{ ok: false/,
    );
    expect(main).toMatch(/function closeRealtimeVoice\(\) \{\s*realtimeCloses \+= 1;/);
  });

  it("privacy mode asks no cloud model for model suggestions either", () => {
    const main = readFileSync(path.resolve(import.meta.dirname, "../../electron/main.cjs"), "utf8");
    const at = main.indexOf("async function askableCloudModels()");
    expect(main.slice(at, main.indexOf("refreshRoutable", at))).toMatch(
      /if \(voicePrivacyOn\(\) \|\| modelRouteMode\(\) === "local-only"[\s\S]*return \[\];/,
    );
  });

  it("closeAll ends every session and drops the resumption handles", () => {
    const sessions = createRealtimeSessions();
    expect(sessions.closeAll({ forget: true })).toEqual({ ok: true });
    expect(sessions.count()).toBe(0);
  });

  it("privacy on, Stop everything and leaving Auto close the realtime voice and forget its handle", () => {
    const main = readFileSync(path.resolve(import.meta.dirname, "../../electron/main.cjs"), "utf8");
    expect(main).toMatch(/if \(value\?\.voice\?\.privacyMode === true\) closeRealtimeVoice\(\);/);
    expect(main).toMatch(/if \(halted === true\) closeRealtimeVoice\(\);/);
    expect(main).toMatch(/if \(state && state\.mode !== "auto"\) closeRealtimeVoice\(\);/);
    expect(main).toContain("realtimeSessions.closeAll({ forget: true })");
  });
});
