import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const qos = require_("../../electron/qos.cjs");

describe("EcoQoS opt-out (electron/qos.cjs)", () => {
  it("opts the window, the AI service and foreground inference out, and leaves background roles alone", () => {
    const p = qos.plan([
      { pid: 10, role: "main" },
      { pid: 11, role: "renderer" },
      { pid: 12, role: "gpu" },
      { pid: 13, role: "kernel" },
      { pid: 14, role: "llm" },
      { pid: 20, role: "wake" },
      { pid: 21, role: "embedding" },
      { pid: 22, role: "training" },
      { pid: 23, role: "unknown-thing" },
      { pid: -1, role: "main" },
    ]);
    expect(p.optOut).toEqual([10, 11, 12, 13, 14]);
    expect(p.keep).toEqual([20, 21, 22, 23]);
  });

  it("runs once on Windows with a timeout and never asks a pid twice", async () => {
    const calls: Array<{ script: string; ms: number }> = [];
    const m = qos.createQosManager({
      platform: "win32",
      env: {},
      timeoutMs: 1234,
      spawner: async (script: string, ms: number) => {
        calls.push({ script, ms });
        return { ok: true, stdout: "ok:10\r\nok:11\r\n" };
      },
    });
    const first = await m.apply([
      { pid: 10, role: "main" },
      { pid: 11, role: "gpu" },
      { pid: 20, role: "wake" },
    ]);
    expect(first).toEqual({ applied: [10, 11], skipped: [20] });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.ms).toBe(1234);
    expect(calls[0]!.script).toContain("@(10,11)");
    expect(calls[0]!.script).not.toContain("@(10,11,20");
    await m.apply([{ pid: 10, role: "main" }]);
    expect(calls).toHaveLength(1);
    await m.apply([{ pid: 12, role: "kernel" }]);
    expect(calls).toHaveLength(2);
  });

  it("does nothing off Windows, with FRIDAY_QOS=0 and in the readiness harness", async () => {
    for (const cfg of [
      { platform: "linux", env: {} },
      { platform: "win32", env: { FRIDAY_QOS: "0" } },
      { platform: "win32", env: { FRIDAY_READINESS: "1" } },
    ]) {
      let called = false;
      const m = qos.createQosManager({
        ...cfg,
        spawner: async () => {
          called = true;
          return { ok: true, stdout: "" };
        },
      });
      expect((await m.apply([{ pid: 5, role: "main" }])).applied).toEqual([]);
      expect(called).toBe(false);
    }
  });

  it("fails silently when the spawner throws, times out or reports nothing", async () => {
    const logs: string[] = [];
    for (const spawner of [
      async () => {
        throw new Error("boom");
      },
      async () => ({ ok: false, stdout: null }),
      async () => ({ ok: true, stdout: "" }),
    ]) {
      const m = qos.createQosManager({
        platform: "win32",
        env: {},
        spawner,
        log: (s: string) => logs.push(s),
      });
      await expect(m.apply([{ pid: 7, role: "main" }])).resolves.toEqual({
        applied: [],
        skipped: [],
      });
    }
    expect(logs.length).toBe(3);
  });

  it("the script is ASCII, offline, secret-free and only holds integer pids", () => {
    const script: string = qos.buildScript([10, "x", -3, 10, 0, 4.5, 11] as never);
    expect(/^[\x09\x0a\x0d\x20-\x7e]*$/.test(script)).toBe(true);
    expect(script).toContain("@(10,11)");
    expect(script).toMatch(/SetProcessInformation\(h,4,ref s,/);
    expect(script).toContain("s.ControlMask=1;s.StateMask=0");
    expect(script).not.toMatch(
      /https?:|Invoke-WebRequest|Invoke-RestMethod|curl|token|password|secret|DownloadString/i,
    );
  });

  it("source pin: the module has no synchronous spawn and defaults to the shared probe runner", () => {
    const src = fs.readFileSync(path.resolve(__dirname, "../../electron/qos.cjs"), "utf8");
    expect(src).not.toMatch(/\b(execFileSync|spawnSync|execSync)\b/);
    expect(src).toContain("probe-exec.cjs");
  });
});
