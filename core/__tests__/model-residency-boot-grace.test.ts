/**
 * The boot grace of the speech ear (electron/model-residency.cjs setBootVoiceIntent): when the owner's stored voice
 * mode is Auto, or hands-free is on, an ear that the start warmed keeps the voice-engine class idle time until the
 * renderer's first `voice:state`, instead of 0 (which swept the start's warm 15 s later). Loading is not listening:
 * the grace opens no microphone and pins nothing, pressure still frees the ear, and the first report from the renderer
 * ends the grace whatever it says.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const res = require_("../../electron/model-residency.cjs");
const tiersFile = JSON.parse(readFileSync(path.join(root, "config", "chat-tiers.json"), "utf8"));
const ttlFile = JSON.parse(readFileSync(path.join(root, "config", "capability-ttl.json"), "utf8"));

function make() {
  return res.createResidency({
    readTiers: () => tiersFile,
    readTtl: () => ttlFile,
    getFacts: () => ({ ramGb: 16, vramGb: 0 }),
    getPower: () => ({ onBattery: false }),
    now: () => 0,
  });
}

describe("a boot-warmed ear is not swept before the renderer reports", () => {
  it("without a stored voice intent the ear idles at 0 before the first report, as before", () => {
    const r = make();
    expect(r.setBootVoiceIntent({ mode: "chat", handsFree: false })).toBe(false);
    expect(r.voiceEngineIdleMs("stt")).toBe(0);
  });

  it("stored Auto or hands-free keeps the class idle time, opens no microphone and pins nothing", () => {
    for (const intent of [{ mode: "auto" }, { mode: "manual", handsFree: true }]) {
      const r = make();
      expect(r.setBootVoiceIntent(intent)).toBe(true);
      const ms = r.voiceEngineIdleMs("stt");
      expect(Number.isFinite(ms) && ms > 0).toBe(true);
      // Not a live session: no microphone, the wake engine stays off, nothing is pinned.
      expect(r.voiceEnginesWanted()).toBe(false);
      expect(r.voiceSessionLive()).toBe(false);
      expect(r.voiceEngineIdleMs("wake")).toBe(0);
      expect(r.isPinned({ role: "stt", id: "voice-stt", kind: "voice-engine" })).toBe(false);
      // Pressure still frees it.
      expect(r.voiceEngineIdleMs("stt", { level: "high" })).toBe(0);
      expect(r.voiceEngineIdleMs("stt", { level: "critical" })).toBe(0);
    }
  });

  it("the renderer's first report ends the grace, whatever it says", () => {
    const r = make();
    r.setBootVoiceIntent({ mode: "auto" });
    r.setVoiceMode("chat");
    expect(r.voiceEngineIdleMs("stt")).toBe(0);
    const s = make();
    s.setBootVoiceIntent({ mode: "auto" });
    s.setVoiceMode("auto");
    // Auto with the microphone on: the live hold rules (never idle), the grace is over.
    expect(s.voiceEngineIdleMs("stt")).toBe(Infinity);
    s.setVoiceMode("manual");
    expect(s.voiceEngineIdleMs("stt")).toBe(0);
  });
});
