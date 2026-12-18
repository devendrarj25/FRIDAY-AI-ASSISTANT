/**
 * EcoQoS opt-out for FRIDAY's own foreground processes (Windows 11, best effort).
 *
 * Windows 11 may put a process it thinks is "background" into EcoQoS: the scheduler then runs it on efficiency cores at
 * a low clock. That is right for a wake-word listener and an embedding refresh, and wrong for the window, the GPU
 * process, the AI service and the model that is answering the owner right now. `SetProcessInformation` with
 * `ProcessPowerThrottling` (class 4) and `StateMask = 0` for `PROCESS_POWER_THROTTLING_EXECUTION_SPEED` turns the
 * throttling off for one process. Node has no binding for it and FRIDAY ships no native module for it, so one
 * PowerShell `Add-Type` P/Invoke does it, once, after the window has settled.
 *
 * Rules: Windows only; one call for a batch of process ids; a timeout; every failure is silent (the log gets one
 * line, the app runs as before); a pid is never asked twice by one manager (main.cjs keeps ONE manager for the whole run
 * and asks again after a process went away, Auto mode started listening and the window came back, so a respawned
 * renderer, graphics or audio process is covered too); background roles are never touched (they keep the system's own
 * EcoQoS decision, so they stay efficient). `FRIDAY_QOS=0` turns it off, and so do the readiness harnesses.
 *
 * Source (read 2026-12-07, unverified on a Windows PC): Microsoft Learn, "SetProcessInformation" and
 * "PROCESS_POWER_THROTTLING_STATE" (Version 1, ControlMask / StateMask, EXECUTION_SPEED = 0x1).
 */
"use strict";

const DEFAULT_TIMEOUT_MS = 10_000;

/** Roles that serve the owner right now: they opt out of EcoQoS. */
const FOREGROUND_ROLES = new Set([
  "main",
  "renderer",
  "gpu",
  "kernel",
  "llm",
  "chat-engine",
  "tts",
  "voice",
  // Chromium's audio service (a Utility process): the microphone and the speaker run through it.
  "audio",
]);
/** Roles that should stay efficient: never touched. */
const EFFICIENT_ROLES = new Set([
  "wake",
  "stt-idle",
  "worker",
  "embedding",
  "training",
  "standby",
  "plugin",
  "sandbox",
  "runner",
  "engine",
]);

/** The PowerShell text for a list of process ids. ASCII only, no network, no secrets: pids are integers. */
function buildScript(pids) {
  const list = [...new Set(pids)].filter((p) => Number.isInteger(p) && p > 0 && p < 0x7fffffff);
  return [
    "$ErrorActionPreference='SilentlyContinue';",
    "Add-Type -TypeDefinition @'",
    "using System;using System.Runtime.InteropServices;",
    "public static class FridayQos{",
    "[StructLayout(LayoutKind.Sequential)]struct State{public uint Version;public uint ControlMask;public uint StateMask;}",
    '[DllImport("kernel32.dll",SetLastError=true)]static extern IntPtr OpenProcess(uint access,bool inherit,int pid);',
    '[DllImport("kernel32.dll",SetLastError=true)]static extern bool CloseHandle(IntPtr h);',
    '[DllImport("kernel32.dll",SetLastError=true)]static extern bool SetProcessInformation(IntPtr h,int cls,ref State s,int size);',
    "public static bool Off(int pid){IntPtr h=OpenProcess(0x200,false,pid);if(h==IntPtr.Zero)return false;",
    "try{State s=new State();s.Version=1;s.ControlMask=1;s.StateMask=0;",
    "return SetProcessInformation(h,4,ref s,Marshal.SizeOf(typeof(State)));}finally{CloseHandle(h);}}}",
    "'@;",
    `foreach($p in @(${list.join(",")})){if([FridayQos]::Off($p)){Write-Output ('ok:'+$p)}}`,
  ].join("\n");
}

/** `ok:1234` lines from the script output, as pids. */
function parseApplied(stdout) {
  return String(stdout || "")
    .split(/\r?\n/)
    .map((line) => /^ok:(\d+)$/.exec(line.trim()))
    .filter(Boolean)
    .map((m) => Number(m[1]));
}

/** Which of `[{ pid, role }]` opt out and which stay efficient. An unknown role stays untouched. */
function plan(processes) {
  const optOut = [];
  const keep = [];
  for (const row of Array.isArray(processes) ? processes : []) {
    if (!row || !Number.isInteger(row.pid) || row.pid <= 0) continue;
    if (FOREGROUND_ROLES.has(row.role)) optOut.push(row.pid);
    else keep.push(row.pid);
  }
  return { optOut: [...new Set(optOut)], keep: [...new Set(keep)] };
}

function enabled(env = process.env) {
  if (env.FRIDAY_READINESS === "1" || env.FRIDAY_BOOT_SELFTEST) return false;
  return String(env.FRIDAY_QOS ?? "1") !== "0";
}

/**
 * `spawner(script, timeoutMs)` resolves `{ ok, stdout }` and never throws (production: `probe-exec.runPowerShell`).
 * `apply` is meant to run once, at idle, after the window has settled; a later call only handles new pids.
 */
function createQosManager({
  spawner,
  platform = process.platform,
  env = process.env,
  log = () => {},
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const on = enabled(env) && platform === "win32";
  const done = new Set();
  let running = null;
  const run = spawner || ((script, ms) => require("./probe-exec.cjs").runPowerShell(script, ms));
  return {
    enabled: on,
    plan,
    /** @returns {Promise<{ applied: number[], skipped: number[] }>} never rejects */
    async apply(processes) {
      const { optOut, keep } = plan(processes);
      if (!on) return { applied: [], skipped: [...optOut, ...keep] };
      const fresh = optOut.filter((pid) => !done.has(pid));
      if (!fresh.length) return { applied: [], skipped: keep };
      if (running) await running;
      let applied = [];
      running = (async () => {
        try {
          const res = await run(buildScript(fresh), timeoutMs);
          applied = res && res.ok !== false ? parseApplied(res.stdout) : [];
          if (!applied.length) log("EcoQoS opt-out not applied (the PC keeps its own choice)");
        } catch (error) {
          log(`EcoQoS opt-out failed quietly: ${String((error && error.message) || error)}`);
        }
        // A pid is asked once, answered or not: a refused call is not retried in a loop.
        for (const pid of fresh) done.add(pid);
      })();
      await running;
      running = null;
      return { applied, skipped: keep };
    },
  };
}

module.exports = {
  FOREGROUND_ROLES,
  EFFICIENT_ROLES,
  buildScript,
  parseApplied,
  plan,
  enabled,
  createQosManager,
};
