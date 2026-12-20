/**
 * FRIDAY · live system monitor (one canonical sampler).
 *
 * Everything reported here is measured on this machine right now:
 *   - CPU load from /proc-equivalent os.cpus() tick deltas between samples
 *   - RAM from os.totalmem()/os.freemem()
 *   - GPU load / VRAM / temperature for every vendor: nvidia-smi for NVIDIA cards, the Windows GPU counters for
 *     AMD, Intel and the integrated chip, and which FRIDAY process holds the card (cached, one reader)
 *   - Disk usage from the OS, refreshed slowly because it barely moves
 *
 * A reading that cannot be taken on this machine is reported as `null` with a
 * reason — never as a decorative number. There is exactly one interval for the
 * whole app: renderers subscribe, the monitor samples once and broadcasts.
 */
const os = require("node:os");
const path = require("node:path");
const { runProbe, runPowerShell, nvidiaSmiPath } = require(path.join(__dirname, "probe-exec.cjs"));

const SAMPLE_MS = 2000;
let sampleMs = SAMPLE_MS;
const GPU_MS = 5000;
const DISK_MS = 60000;
const NET_MS = 4000;
// The pause between two network counter reads (a cold PowerShell on Windows). main.cjs hands over a reader that follows
// the page's visual tier (electron/perf-profile.cjs `cadenceFor`): a lower tier reads less often, the full tier as before.
let netMsReader = () => NET_MS;
// Windows PowerShell 5.1 has to cold-start and auto-load the NetAdapter /
// CIM modules on first use. On an AV-scanned machine that regularly exceeds
// six seconds, which is why the old budget timed out on every single sample.
const PS_TIMEOUT_MS = 15000;

/** Backwards-compatible thin wrapper: returns stdout or null. */
const run = (cmd, args, timeout = 4000) =>
  runProbe(cmd, args, timeout).then((r) => (r.ok ? r.stdout : null));

const round = (n, digits = 1) => {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
};
const GB = 1024 * 1024 * 1024;

// ------------------------------------------------------------------- CPU ---
let lastTicks = null;

function cpuTicks() {
  const cpus = os.cpus() || [];
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    for (const key of Object.keys(cpu.times)) total += cpu.times[key];
    idle += cpu.times.idle;
  }
  return { idle, total, cores: cpus.length, model: cpus[0]?.model?.trim() || "unknown" };
}

/** Load between this call and the previous one. First call has no delta yet. */
function cpuLoad() {
  const now = cpuTicks();
  const previous = lastTicks;
  lastTicks = now;
  if (!previous || now.total <= previous.total) {
    return { percent: null, cores: now.cores, model: now.model };
  }
  const idleDelta = now.idle - previous.idle;
  const totalDelta = now.total - previous.total;
  const percent = Math.max(0, Math.min(100, Math.round((1 - idleDelta / totalDelta) * 100)));
  return { percent, cores: now.cores, model: now.model };
}

// ------------------------------------------------------------------- GPU ---
// One reader for every vendor, behind one cache:
//   - NVIDIA: nvidia-smi, resolved by absolute path (it is often not on the PATH a packaged, elevated process inherits).
//     Every card is read, not only the first. While the window is on screen and a page listens, ONE long-lived
//     `nvidia-smi -lms` child streams the readings instead of a new process every few seconds; when it cannot start, the
//     one-shot read stays.
//   - Windows (NVIDIA, AMD, Intel, the integrated chip of a hybrid laptop): the GPU performance counters through the
//     locale-independent WMI classes Win32_PerfFormattedData_GPUPerformanceCounters_* (engine load per adapter and per
//     process, dedicated and shared memory), with the English counter paths only as a fallback (counter paths are
//     localized). This is also the only source that says which FRIDAY process holds the card.
// A reading that cannot be taken stays null with its reason; nothing is invented. On battery on a hybrid laptop with no
// FRIDAY work on the discrete card, nvidia-smi is skipped (querying it wakes a sleeping card) and the counters answer.
let deps = {
  runProbe,
  runPowerShell,
  nvidiaSmiPath,
  spawn: (cmd, args, options) =>
    require("node:child_process").spawn(cmd, args, { ...options, windowsHide: true }),
  platform: process.platform,
};
let gpuCache = { at: 0, value: null, reason: null };
let gpuInFlight = null;
const GPU_STALE_MS = 3 * GPU_MS;
// Hidden window: the governor still needs video-memory pressure while a model is resident (tray use), so one slow read.
const HIDDEN_GPU_MS = 15_000;
// How long a freshly started nvidia-smi stream gets for its first lines before the one-shot read answers instead.
const STREAM_FIRST_MS = 3000;

const NVIDIA_FIELDS = [
  "index",
  "name",
  "utilization.gpu",
  "memory.used",
  "memory.total",
  "temperature.gpu",
  "power.draw",
  "pstate",
  "clocks.sm",
  "fan.speed",
  "driver_version",
];
const NVIDIA_QUERY = `--query-gpu=${NVIDIA_FIELDS.join(",")}`;

/** A CSV cell as a number, or null for "[N/A]", "[Not Supported]", blanks and words. Pure. */
function smiNumber(text) {
  const t = String(text ?? "").trim();
  if (!t || /^\[.*\]$/.test(t) || /n\/a|not supported/i.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** The vendor a card's name belongs to. Pure. */
function vendorOf(name) {
  const t = String(name || "").toLowerCase();
  if (/nvidia|geforce|quadro|rtx|gtx|tesla/.test(t)) return "nvidia";
  if (/amd|radeon|ati\b/.test(t)) return "amd";
  if (/intel|uhd|iris|\barc\b/.test(t)) return "intel";
  if (/qualcomm|adreno/.test(t)) return "qualcomm";
  return "unknown";
}

/** Every line of `nvidia-smi --query-gpu=<NVIDIA_FIELDS> --format=csv,noheader,nounits`, one adapter each. Pure. */
function parseNvidiaCsv(stdout) {
  const out = [];
  for (const line of String(stdout || "").split(/\r?\n/)) {
    const cells = line.split(",").map((s) => s.trim());
    if (cells.length < 5 || !cells[1]) continue;
    const [index, name, util, used, total, temp, power, pstate, clock, fan, driver] = cells;
    out.push({
      index: smiNumber(index) ?? out.length,
      name,
      vendor: "nvidia",
      luid: "",
      percent: smiNumber(util),
      engines: {},
      dedicatedUsedMb: smiNumber(used),
      dedicatedTotalMb: smiNumber(total),
      sharedUsedMb: null,
      temperatureC: smiNumber(temp),
      powerW: smiNumber(power),
      pstate: pstate && !/^\[/.test(pstate) ? pstate : null,
      clockMhz: smiNumber(clock),
      fanPercent: smiNumber(fan),
      driver: driver && !/^\[/.test(driver) ? driver : null,
      source: "nvidia-smi",
    });
  }
  return out;
}

// The Windows counter read: WMI classes first (property names are the same in every language), then the English counter
// paths. One ConvertTo-Json; process names only for the pids that hold video memory or load (to find Ollama by name).
const WINDOWS_GPU_SCRIPT = [
  "$ErrorActionPreference='SilentlyContinue'",
  "$e=@(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine | Where-Object { $_.UtilizationPercentage -gt 0 } | Select-Object Name,UtilizationPercentage)",
  "$a=@(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUAdapterMemory | Select-Object Name,DedicatedUsage,SharedUsage)",
  "$p=@(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUProcessMemory | Where-Object { $_.DedicatedUsage -gt 0 } | Select-Object Name,DedicatedUsage)",
  "$src='wmi'",
  "if ($a.Count -eq 0) { $src='counters'; $c=(Get-Counter -Counter '\\GPU Engine(*)\\Utilization Percentage','\\GPU Adapter Memory(*)\\Dedicated Usage','\\GPU Adapter Memory(*)\\Shared Usage','\\GPU Process Memory(*)\\Dedicated Usage' -ErrorAction SilentlyContinue).CounterSamples; " +
    "$e=@($c | Where-Object { $_.Path -like '*\\gpu engine(*' -and $_.CookedValue -gt 0 } | ForEach-Object { [pscustomobject]@{ Name=$_.InstanceName; UtilizationPercentage=$_.CookedValue } }); " +
    "$am=@{}; foreach ($s in ($c | Where-Object { $_.Path -like '*\\gpu adapter memory(*' })) { if (-not $am[$s.InstanceName]) { $am[$s.InstanceName]=[pscustomobject]@{ Name=$s.InstanceName; DedicatedUsage=0; SharedUsage=0 } }; if ($s.Path -like '*dedicated usage') { $am[$s.InstanceName].DedicatedUsage=$s.CookedValue } else { $am[$s.InstanceName].SharedUsage=$s.CookedValue } }; $a=@($am.Values); " +
    "$p=@($c | Where-Object { $_.Path -like '*\\gpu process memory(*' -and $_.CookedValue -gt 0 } | ForEach-Object { [pscustomobject]@{ Name=$_.InstanceName; DedicatedUsage=$_.CookedValue } }) }",
  "$ids=@(@($e) + @($p) | ForEach-Object { if ($_.Name -match 'pid_(\\d+)_') { [int]$Matches[1] } } | Sort-Object -Unique)",
  "$n=@(if ($ids.Count) { Get-Process -Id $ids -ErrorAction SilentlyContinue | Select-Object Id,ProcessName })",
  "[pscustomobject]@{ source=$src; engines=$e; adapters=$a; processes=$p; names=$n } | ConvertTo-Json -Compress -Depth 4",
].join("; ");

const LUID_RE = /luid_(0x[0-9a-f]+_0x[0-9a-f]+)/i;
const PID_RE = /pid_(\d+)_/i;
const ENGINE_RE = /_eng_(\d+)_engtype_([a-z0-9]+)/i;
const asList = (value) => (Array.isArray(value) ? value : value ? [value] : []);
const MB = 1024 * 1024;

/**
 * The Windows GPU counters, parsed. Adapter load is the busiest engine of the adapter (the per-engine load summed over
 * processes), as Task Manager shows it; `engines` keeps the busiest engine of each type (3D, Compute, Cuda, VideoDecode).
 * A process's load is its busiest engine. Accepts a single object where ConvertTo-Json did not make an array. Pure;
 * returns null for output it cannot read.
 */
function parseWindowsGpu(stdout) {
  let body;
  try {
    body = typeof stdout === "string" ? JSON.parse(stdout) : stdout;
  } catch {
    return null;
  }
  if (!body || typeof body !== "object") return null;
  const adapters = new Map();
  const adapterOf = (luid) => {
    if (!adapters.has(luid)) {
      adapters.set(luid, {
        luid,
        percent: 0,
        engines: {},
        dedicatedUsedMb: null,
        sharedUsedMb: null,
        engineLoad: new Map(),
      });
    }
    return adapters.get(luid);
  };
  for (const row of asList(body.adapters)) {
    const luid = LUID_RE.exec(String(row?.Name || ""))?.[1]?.toLowerCase();
    if (!luid) continue;
    const a = adapterOf(luid);
    const dedicated = Number(row.DedicatedUsage);
    const shared = Number(row.SharedUsage);
    // An adapter may list one instance per physical part: the parts add up.
    if (Number.isFinite(dedicated)) a.dedicatedUsedMb = (a.dedicatedUsedMb ?? 0) + dedicated / MB;
    if (Number.isFinite(shared)) a.sharedUsedMb = (a.sharedUsedMb ?? 0) + shared / MB;
  }
  const processes = new Map();
  const processOf = (pid, luid) => {
    const key = `${pid}:${luid}`;
    if (!processes.has(key)) {
      processes.set(key, { pid, luid, percent: 0, dedicatedMb: 0, engineLoad: new Map() });
    }
    return processes.get(key);
  };
  for (const row of asList(body.engines)) {
    const name = String(row?.Name || "");
    const luid = LUID_RE.exec(name)?.[1]?.toLowerCase();
    const engine = ENGINE_RE.exec(name);
    const value = Number(row?.UtilizationPercentage);
    if (!luid || !engine || !Number.isFinite(value) || value <= 0) continue;
    const key = `${engine[1]}:${engine[2]}`;
    const a = adapterOf(luid);
    a.engineLoad.set(key, (a.engineLoad.get(key) || 0) + value);
    const pid = Number(PID_RE.exec(name)?.[1]);
    if (pid) {
      const p = processOf(pid, luid);
      p.engineLoad.set(key, (p.engineLoad.get(key) || 0) + value);
    }
  }
  for (const row of asList(body.processes)) {
    const name = String(row?.Name || "");
    const luid = LUID_RE.exec(name)?.[1]?.toLowerCase();
    const pid = Number(PID_RE.exec(name)?.[1]);
    const bytes = Number(row?.DedicatedUsage);
    if (!luid || !pid || !Number.isFinite(bytes)) continue;
    processOf(pid, luid).dedicatedMb += bytes / MB;
  }
  const names = new Map();
  for (const row of asList(body.names)) {
    const id = Number(row?.Id);
    if (id) names.set(id, String(row.ProcessName || ""));
  }
  const clamp = (n) => Math.max(0, Math.min(100, Math.round(n)));
  const outAdapters = [...adapters.values()].map((a) => {
    const engines = {};
    let busiest = 0;
    for (const [key, load] of a.engineLoad) {
      const type = key.split(":")[1];
      engines[type] = Math.max(engines[type] || 0, clamp(load));
      busiest = Math.max(busiest, load);
    }
    return {
      luid: a.luid,
      percent: clamp(busiest),
      engines,
      dedicatedUsedMb: a.dedicatedUsedMb === null ? null : Math.round(a.dedicatedUsedMb),
      sharedUsedMb: a.sharedUsedMb === null ? null : Math.round(a.sharedUsedMb),
    };
  });
  const outProcesses = [...processes.values()].map((p) => ({
    pid: p.pid,
    luid: p.luid,
    name: names.get(p.pid) || "",
    percent: clamp(Math.max(0, ...p.engineLoad.values())),
    dedicatedMb: Math.round(p.dedicatedMb),
  }));
  return {
    source: body.source === "counters" ? "counters" : "wmi",
    adapters: outAdapters,
    processes: outProcesses,
  };
}

/**
 * Which FRIDAY process holds the card: the counters' pids matched to FRIDAY's own roles (`roleRows`, main.cjs qosRows:
 * main, renderer, gpu, audio, kernel and every tracked worker), plus model servers FRIDAY uses but does not start,
 * found by name (Ollama, llama-server). Rows on the same pid and role add up. Pure.
 */
function attributeProcesses(processes, roleRows = []) {
  const roles = new Map();
  for (const row of Array.isArray(roleRows) ? roleRows : []) {
    const pid = Number(row?.pid);
    if (pid && row.role && !roles.has(pid)) roles.set(pid, String(row.role));
  }
  const byName = (name) => {
    const t = String(name || "").toLowerCase();
    if (/^ollama/.test(t)) return "ollama";
    if (/^llama-server/.test(t)) return "core";
    return "";
  };
  const out = new Map();
  for (const p of Array.isArray(processes) ? processes : []) {
    const role = roles.get(p.pid) || byName(p.name);
    if (!role) continue;
    const key = `${p.pid}:${role}`;
    const prev = out.get(key);
    out.set(key, {
      role,
      pid: p.pid,
      percent: Math.max(prev?.percent || 0, p.percent || 0),
      dedicatedMb: (prev?.dedicatedMb || 0) + (p.dedicatedMb || 0),
      luid: prev?.luid || p.luid || "",
    });
  }
  return [...out.values()].sort((a, b) => b.dedicatedMb - a.dedicatedMb || b.percent - a.percent);
}

/**
 * One adapter list from both sources. An NVIDIA card is matched to the counters' adapter whose dedicated use is closest
 * to its own reading (both measure the same memory); the rest of the counters' adapters take their names and memory size
 * from the hardware facts (`facts`: [{ name, vramMb, integrated }]) when the counts allow it, or stay "Graphics adapter".
 * Adapters with no use at all (the software render device) are dropped. Pure.
 */
function mergeAdapters(nvidia, windows, facts = []) {
  const counters = (windows?.adapters || []).filter(
    (a) => (a.dedicatedUsedMb || 0) > 0 || (a.percent || 0) > 0,
  );
  const known = (Array.isArray(facts) ? facts : [])
    .filter((f) => f && f.name && !(nvidia.length && vendorOf(f.name) === "nvidia"))
    .sort(
      (x, y) =>
        Number(Boolean(x.integrated)) - Number(Boolean(y.integrated)) ||
        (Number(y.vramMb) || 0) - (Number(x.vramMb) || 0),
    );
  const used = new Set();
  const matched = nvidia.map(() => null);
  // First pass: the counters' adapter whose dedicated use is close to the card's own reading.
  nvidia.forEach((card, i) => {
    let best = null;
    for (const a of counters) {
      if (used.has(a.luid) || card.dedicatedUsedMb === null || a.dedicatedUsedMb === null) continue;
      const gap = Math.abs(a.dedicatedUsedMb - card.dedicatedUsedMb);
      const room = Math.max(256, card.dedicatedUsedMb * 0.25);
      if (gap <= room && (!best || gap < best.gap)) best = { a, gap };
    }
    if (best) {
      used.add(best.a.luid);
      matched[i] = best.a;
    }
  });
  // Second pass: nvidia-smi counts memory the driver reserves, the counters do not, so the gap can be wide. When the
  // hardware facts say how many other adapters there are and the counters list more, the extra one is this card: the
  // closest left is taken, so the same card is never listed twice.
  if (Array.isArray(facts) && facts.length) {
    nvidia.forEach((card, i) => {
      if (matched[i]) return;
      const left = counters.filter((a) => !used.has(a.luid));
      if (left.length <= known.length) return;
      const pick = [...left].sort(
        (x, y) =>
          Math.abs((x.dedicatedUsedMb || 0) - (card.dedicatedUsedMb || 0)) -
          Math.abs((y.dedicatedUsedMb || 0) - (card.dedicatedUsedMb || 0)),
      )[0];
      used.add(pick.luid);
      matched[i] = pick;
    });
  }
  const out = nvidia.map((card, i) => {
    const a = matched[i];
    if (!a) return card;
    return {
      ...card,
      luid: a.luid,
      engines: a.engines,
      sharedUsedMb: a.sharedUsedMb,
      source: "nvidia-smi+counters",
    };
  });
  const rest = counters
    .filter((a) => !used.has(a.luid))
    .sort((x, y) => (y.dedicatedUsedMb || 0) - (x.dedicatedUsedMb || 0));
  const named = known.length === rest.length;
  rest.forEach((a, i) => {
    const fact = named ? known[i] : null;
    const total = Number(fact?.vramMb);
    out.push({
      index: out.length,
      name: fact?.name || `Graphics adapter ${i + 1}`,
      vendor: vendorOf(fact?.name),
      luid: a.luid,
      percent: a.percent,
      engines: a.engines,
      dedicatedUsedMb: a.dedicatedUsedMb,
      dedicatedTotalMb: Number.isFinite(total) && total > 0 ? total : null,
      sharedUsedMb: a.sharedUsedMb,
      temperatureC: null,
      temperatureReason: "Windows does not report this card's temperature",
      powerW: null,
      integrated: fact ? Boolean(fact.integrated) : null,
      source: windows.source === "counters" ? "windows-counters" : "windows-wmi",
    });
  });
  return out;
}

/** The card the flat fields describe: the first NVIDIA card, else the biggest discrete card, else the busiest. Pure. */
function computeAdapter(adapters) {
  if (!adapters.length) return null;
  return (
    adapters.find((a) => a.vendor === "nvidia") ||
    [...adapters]
      .filter((a) => a.integrated === false)
      .sort((x, y) => (y.dedicatedTotalMb || 0) - (x.dedicatedTotalMb || 0))[0] ||
    [...adapters].sort((x, y) => (y.percent || 0) - (x.percent || 0))[0]
  );
}

/** The sample's `gpu` value from the merged adapters and attributed processes. Pure. */
function gpuValue(adapters, processes) {
  const card = computeAdapter(adapters);
  if (!card) return null;
  const usedMb = card.dedicatedUsedMb;
  const totalMb = card.dedicatedTotalMb;
  return {
    name: card.name || "GPU",
    percent: Number.isFinite(card.percent) ? card.percent : null,
    vramUsedMb: Number.isFinite(usedMb) ? usedMb : null,
    vramTotalMb: Number.isFinite(totalMb) ? totalMb : null,
    vramPercent:
      Number.isFinite(usedMb) && totalMb > 0 ? Math.round((usedMb / totalMb) * 100) : null,
    temperatureC: Number.isFinite(card.temperatureC) ? card.temperatureC : null,
    temperatureReason: Number.isFinite(card.temperatureC)
      ? null
      : card.temperatureReason || "temperature not reported",
    powerW: Number.isFinite(card.powerW) ? card.powerW : null,
    source: card.source,
    adapters,
    processes,
  };
}

// ---- The streaming nvidia-smi child: one at most, alive only while the window shows and a page listens. ----
let nvStream = null; // { child, rows: Map<index, adapter>, at, startedAt, buf }
let nvStreamFailures = 0;
let nvidiaGate = () => true;
let roleReader = () => [];
let factsReader = () => [];
let residentReader = null;
let gpuHook = null;

function startNvStream() {
  if (nvStream || nvStreamFailures >= 3 || !nvidiaGate()) return;
  const exe = deps.nvidiaSmiPath();
  if (!exe) return;
  let child;
  try {
    child = deps.spawn(
      exe,
      [NVIDIA_QUERY, "--format=csv,noheader,nounits", "-lms", String(GPU_MS)],
      { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] },
    );
  } catch {
    nvStreamFailures += 1;
    return;
  }
  if (!child) return;
  const state = { child, rows: new Map(), at: 0, startedAt: Date.now(), buf: "", waiters: [] };
  const wake = () => {
    for (const fn of state.waiters.splice(0)) fn();
  };
  nvStream = state;
  child.stdout?.setEncoding?.("utf8");
  child.stdout?.on("data", (chunk) => {
    state.buf += String(chunk);
    const lines = state.buf.split(/\r?\n/);
    state.buf = lines.pop() || "";
    for (const card of parseNvidiaCsv(lines.join("\n"))) state.rows.set(card.index, card);
    if (state.rows.size) {
      state.at = Date.now();
      wake();
    }
  });
  const ended = () => {
    wake();
    if (nvStream === state) {
      nvStream = null;
      // A child that never produced a reading counts against the stream; after three the one-shot read stays.
      if (!state.at) nvStreamFailures += 1;
    }
  };
  child.on?.("exit", ended);
  child.on?.("error", ended);
}

function stopNvStream() {
  const state = nvStream;
  nvStream = null;
  if (!state) return;
  try {
    state.child.kill();
  } catch {
    /* already gone */
  }
}

async function readNvidia() {
  if (!nvidiaGate()) {
    // The gate closed while the stream ran (the PC went on battery): the child stops too, not only the one-shot read.
    stopNvStream();
    return { cards: [], reason: "nvidia-smi skipped on battery (it would wake the sleeping card)" };
  }
  const live = nvStream;
  // A child that just started answers within a moment: wait for its first lines instead of a second nvidia-smi.
  if (live && !live.rows.size && Date.now() - live.startedAt < STREAM_FIRST_MS) {
    await new Promise((resolve) => {
      const t = setTimeout(resolve, STREAM_FIRST_MS);
      t.unref?.();
      live.waiters.push(() => {
        clearTimeout(t);
        resolve();
      });
    });
  }
  if (live && live.rows.size && Date.now() - live.at < GPU_STALE_MS) {
    return { cards: [...live.rows.values()].sort((a, b) => a.index - b.index), reason: null };
  }
  const exe = deps.nvidiaSmiPath();
  if (!exe) {
    return {
      cards: [],
      reason:
        "nvidia-smi not found on this machine (checked PATH, System32 and the NVIDIA Corporation\\NVSMI install folder)",
    };
  }
  const result = await deps.runProbe(exe, [NVIDIA_QUERY, "--format=csv,noheader,nounits"], 8000);
  const cards = result.ok ? parseNvidiaCsv(result.stdout) : [];
  if (!cards.length) {
    return {
      cards: [],
      reason: `GPU query failed: ${result.error ?? "nvidia-smi returned nothing"}`,
    };
  }
  return { cards, reason: null };
}

// The Windows counter read starts a PowerShell host, which costs far more than the nvidia-smi stream: it runs at most once
// per WINDOWS_GPU_MS and the readings in between reuse it (per-process use and AMD or Intel load move slowly enough).
const WINDOWS_GPU_MS = 10_000;
let winCache = { at: 0, value: null };

async function readWindows() {
  if (deps.platform !== "win32") return { counters: null, reason: null };
  if (winCache.value && Date.now() - winCache.at < WINDOWS_GPU_MS) return winCache.value;
  const result = await deps.runPowerShell(WINDOWS_GPU_SCRIPT, PS_TIMEOUT_MS);
  const counters = result.ok && result.stdout ? parseWindowsGpu(result.stdout) : null;
  const value =
    !counters || !counters.adapters.length
      ? {
          counters: null,
          reason: `Windows GPU counters not read: ${result.error || "no adapter reported"}`,
        }
      : { counters, reason: null };
  winCache = { at: Date.now(), value };
  return value;
}

async function readGpu() {
  // A skipped nvidia-smi (battery) leaves the NVIDIA part empty: the counters still answer for the card.
  const [nv, win] = await Promise.all([readNvidia(), readWindows()]);
  let facts = [];
  let roles = [];
  try {
    facts = factsReader() || [];
    roles = roleReader() || [];
  } catch {
    /* names and roles are a bonus */
  }
  const adapters = mergeAdapters(nv.cards, win.counters, facts);
  const processes = attributeProcesses(win.counters?.processes || [], roles);
  const value = gpuValue(adapters, processes);
  if (!value) {
    return {
      value: null,
      reason:
        [nv.reason, win.reason].filter(Boolean).join("; ") ||
        "live GPU readings need nvidia-smi (NVIDIA) or the Windows GPU counters (every vendor)",
    };
  }
  return { value, reason: null };
}

async function gpuSample() {
  const now = Date.now();
  if (gpuCache.at && now - gpuCache.at < GPU_MS) return gpuCache;
  if (!gpuInFlight) {
    gpuInFlight = readGpu()
      .catch((error) => ({ value: null, reason: `GPU read failed: ${error?.message || error}` }))
      .then((next) => {
        gpuCache = { at: Date.now(), value: next.value, reason: next.reason };
        try {
          gpuHook?.(gpuCache);
        } catch {
          /* a listener never breaks the sampler */
        }
        return gpuCache;
      })
      .finally(() => {
        gpuInFlight = null;
      });
  }
  // Cold start: wait for the very first reading so the UI is never blank on
  // open. Afterwards the cached value is served instantly and refreshed in the
  // background, so a slow probe can never stall a sample.
  if (!gpuCache.at) return gpuInFlight;
  return gpuCache;
}

// ------------------------------------------------------------------ disk ---
let diskCache = { at: 0, value: [] };
let diskInFlight = null;

async function diskSample() {
  const now = Date.now();
  if (now - diskCache.at < DISK_MS) return diskCache.value;
  if (diskInFlight) return diskCache.value;
  const job =
    process.platform === "win32"
      ? runPowerShell(
          "Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | Select-Object DeviceID,Size,FreeSpace | ConvertTo-Json -Compress",
          PS_TIMEOUT_MS,
        ).then(({ ok, stdout }) => {
          const out = ok ? stdout : null;

          if (!out) return [];
          try {
            const parsed = JSON.parse(out);
            const rows = Array.isArray(parsed) ? parsed : [parsed];
            return rows
              .filter((d) => Number(d.Size) > 0)
              .map((d) => ({
                id: String(d.DeviceID),
                totalGb: round(Number(d.Size) / GB),
                freeGb: round(Number(d.FreeSpace) / GB),
                percent: Math.round(
                  ((Number(d.Size) - Number(d.FreeSpace)) / Number(d.Size)) * 100,
                ),
              }));
          } catch {
            return [];
          }
        })
      : Promise.resolve([]);
  diskInFlight = job
    .then((value) => {
      diskCache = { at: Date.now(), value };
      return value;
    })
    .finally(() => {
      diskInFlight = null;
    });
  return diskCache.value;
}

// --------------------------------------------------------------- network ---
// Real interface byte counters. Windows exposes them through
// Get-NetAdapterStatistics; the delta between two reads is actual throughput.
// Cached on its own cadence so a slow PowerShell call never stalls a sample.
let netCache = { at: 0, value: null };
let netInFlight = null;
let netCounters = null; // { rx, tx, at }

/** IPv4 addresses a phone on the same LAN can actually reach. */
function lanAddresses() {
  const out = [];
  const interfaces = os.networkInterfaces() || {};
  for (const [name, entries] of Object.entries(interfaces)) {
    for (const entry of entries || []) {
      if (entry.family !== "IPv4" && entry.family !== 4) continue;
      if (entry.internal) continue;
      out.push({ name, address: entry.address, mac: entry.mac || null });
    }
  }
  return out;
}

async function readCounters() {
  if (process.platform !== "win32") {
    return { counters: null, reason: "interface counters are Windows-only" };
  }
  // `Import-Module NetAdapter` is explicit so the (slow) autoload happens
  // inside our budget, and a missing module reports itself instead of
  // returning an empty sum that would look like a real zero-byte reading.
  const { ok, stdout, error } = await runPowerShell(
    "$ErrorActionPreference='Stop'; " +
      'try { Import-Module NetAdapter -ErrorAction Stop } catch { Write-Error "NetAdapter module unavailable: $($_.Exception.Message)"; exit 1 }; ' +
      "$s = Get-NetAdapterStatistics | Measure-Object -Property ReceivedBytes,SentBytes -Sum; " +
      "if (-not $s) { Write-Error 'no network adapters reported statistics'; exit 1 }; " +
      "[pscustomobject]@{ rx = ($s | Where-Object Property -eq 'ReceivedBytes').Sum; tx = ($s | Where-Object Property -eq 'SentBytes').Sum } | ConvertTo-Json -Compress",
    PS_TIMEOUT_MS,
  );
  if (!ok || !stdout) {
    return { counters: null, reason: error || "Get-NetAdapterStatistics returned nothing" };
  }
  try {
    const parsed = JSON.parse(stdout);
    // A null sum is NOT zero traffic — it means the counters were not read.
    // Treating it as 0 is what made a broken probe look like an idle link.
    if (parsed.rx === null || parsed.tx === null || parsed.rx === undefined) {
      return { counters: null, reason: "adapter statistics returned no byte counters" };
    }
    const rx = Number(parsed.rx);
    const tx = Number(parsed.tx);
    if (!Number.isFinite(rx) || !Number.isFinite(tx)) {
      return { counters: null, reason: "adapter statistics were not numeric" };
    }
    return { counters: { rx, tx, at: Date.now() }, reason: null };
  } catch (err) {
    return {
      counters: null,
      reason: `could not parse adapter statistics: ${String(err.message || err)}`,
    };
  }
}

async function netSample() {
  const now = Date.now();
  if (netCache.at && now - netCache.at < netMsReader()) return netCache.value;
  if (!netInFlight) {
    netInFlight = readCounters()
      .then(({ counters, reason }) => {
        const addresses = lanAddresses();
        if (!counters) {
          netCache = {
            at: Date.now(),
            value: {
              available: false,
              downMbps: null,
              upMbps: null,
              addresses,
              reason: reason || "network adapter statistics unavailable",
            },
          };
          return netCache.value;
        }
        const previous = netCounters;
        netCounters = counters;
        if (!previous || counters.at <= previous.at) {
          netCache = {
            at: Date.now(),
            value: {
              available: true,
              downMbps: null,
              upMbps: null,
              addresses,
              reason: "measuring — needs a second counter read",
            },
          };
          return netCache.value;
        }
        const seconds = (counters.at - previous.at) / 1000;
        const toMbps = (bytes) => Math.max(0, round((bytes * 8) / seconds / 1_000_000, 2));
        netCache = {
          at: Date.now(),
          value: {
            available: true,
            downMbps: toMbps(counters.rx - previous.rx),
            upMbps: toMbps(counters.tx - previous.tx),
            addresses,
            reason: null,
          },
        };
        return netCache.value;
      })
      .finally(() => {
        netInFlight = null;
      });
  }
  // Cold start waits once so the very first sample carries either a real
  // reading or a real reason — never blank.
  if (!netCache.at) return netInFlight;
  return netCache.value;
}

function formatUptime(seconds) {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return d > 0 ? `${d}d ${h}h ${m}m` : `${h}h ${m}m`;
}

/** One measured snapshot. Never throws. */
async function sample() {
  const cpu = cpuLoad();
  const totalGb = round(os.totalmem() / GB);
  const freeGb = round(os.freemem() / GB);
  // GPU/disk resolve from their own cache so a slow probe can never stall a
  // sample; they simply report the last measured value until they refresh.
  const [gpuRead, disks, network] = await Promise.all([gpuSample(), diskSample(), netSample()]);
  const gpu = gpuRead?.value ?? null;
  return {
    at: Date.now(),
    live: true,
    cpu: {
      percent: cpu.percent,
      cores: cpu.cores,
      model: cpu.model,
      loadAvg: process.platform === "win32" ? null : round(os.loadavg()[0] ?? 0, 2),
    },
    ram: {
      percent: totalGb > 0 ? Math.round(((totalGb - freeGb) / totalGb) * 100) : null,
      usedGb: round(totalGb - freeGb),
      freeGb,
      totalGb,
    },
    gpu: gpu
      ? { available: true, ...gpu, reason: null }
      : {
          available: false,
          name: null,
          percent: null,
          vramUsedMb: null,
          vramTotalMb: null,
          vramPercent: null,
          temperatureC: null,
          temperatureReason: null,
          powerW: null,
          source: null,
          adapters: [],
          processes: [],
          // The real probe failure, so the owner sees WHY: a missing nvidia-smi, unreadable Windows counters, a
          // blocked spawn, or genuinely no graphics card.
          reason:
            gpuRead?.reason ??
            "live GPU readings need nvidia-smi (NVIDIA) or the Windows GPU counters (every vendor)",
        },

    disks,
    network: network ?? {
      available: false,
      downMbps: null,
      upMbps: null,
      addresses: lanAddresses(),
      reason: "not measured yet",
    },
    uptime: formatUptime(os.uptime()),
    uptimeSeconds: Math.round(os.uptime()),
    process: {
      rssMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
      uptimeSeconds: Math.round(process.uptime()),
      // How long this process's event loop was blocked lately (null until the reader is wired).
      loopLagP99Ms: loopLagReader ? loopLagReader().p99Ms : null,
    },
  };
}

/**
 * The last video memory reading of the compute card in megabytes, for the resource governor and the GPU state: it never
 * starts a probe of its own. Null until the first reading, or when no source reports the card's memory size (an AMD or
 * Intel card counts once the hardware facts give its size).
 */
function cachedVram() {
  const gpu = gpuCache.value;
  if (!gpu || !Number.isFinite(gpu.vramTotalMb) || !Number.isFinite(gpu.vramUsedMb)) return null;
  return {
    freeMb: Math.max(0, gpu.vramTotalMb - gpu.vramUsedMb),
    totalMb: gpu.vramTotalMb,
    at: gpuCache.at,
  };
}

/**
 * The last GPU load in percent, for the resource governor's frame rule: it never starts a probe of its own. Null
 * until the first reading, when no source reports the card's load, or when the reading is older than `maxAgeMs`.
 */
function cachedGpuLoad(maxAgeMs = 120_000) {
  const gpu = gpuCache.value;
  if (!gpu || !Number.isFinite(gpu.percent) || Date.now() - gpuCache.at > maxAgeMs) return null;
  return { percent: gpu.percent, at: gpuCache.at };
}

/** The last GPU reading (adapters, processes and the flat fields), or null. Never starts a probe. */
function cachedGpu() {
  return gpuCache.value;
}

/** Refresh the video memory reading (shared cache, one probe in flight, at most one per GPU_MS). */
async function refreshVram() {
  await gpuSample();
  return cachedVram();
}

let loopLagReader = null;
/** main.cjs hands over the event-loop lag reader (electron/loop-lag.cjs). */
function setLoopLagReader(fn) {
  loopLagReader = typeof fn === "function" ? fn : null;
}

// -------------------------------------------------------------- broadcast ---
let timer = null;
let subscribers = 0;
let latest = null;
let publish = null;
let ticking = false;
// False while the window is hidden, minimized or in the tray, or the PC sleeps or is locked: the interval is stopped, so
// no PowerShell, no nvidia-smi and no IPC runs for a chip nobody sees. Explicit `snapshot()` reads still sample.
let active = true;

async function tick() {
  if (ticking) return;
  ticking = true;
  try {
    latest = await sample();
    publish?.(latest);
  } catch {
    /* a failed sample keeps the previous one — never crash the main process */
  } finally {
    ticking = false;
  }
}

/** Wire the broadcast channel once (main process owns `send`). */
function init(send) {
  publish = (value) => send("system:metrics", value);
}

let hiddenTimer = null;

/** The hidden cadence's one read: only while a model is resident, so video-memory pressure still works in the tray. */
function hiddenGpuTick() {
  let resident = false;
  try {
    resident = Boolean(residentReader?.());
  } catch {
    resident = false;
  }
  if (resident) void gpuSample();
}

/**
 * The one interval: runs only while someone listens and the window is on screen. The streaming nvidia-smi child lives
 * exactly as long as that interval. Otherwise, when main handed over a resident reader, one slow GPU-only read every
 * HIDDEN_GPU_MS keeps the governor's video memory honest (and none at all while nothing is resident).
 */
function arm() {
  if (timer) clearInterval(timer);
  timer = null;
  if (hiddenTimer) clearInterval(hiddenTimer);
  hiddenTimer = null;
  if (subscribers === 0 || !active) {
    stopNvStream();
    if (residentReader) {
      hiddenTimer = setInterval(hiddenGpuTick, HIDDEN_GPU_MS);
      hiddenTimer.unref?.();
    }
    return;
  }
  if (nvidiaGate()) startNvStream();
  else stopNvStream();
  timer = setInterval(() => void tick(), sampleMs);
  timer.unref?.();
}

/** A renderer wants live samples. Reference-counted: one interval, app-wide. */
function subscribe() {
  subscribers += 1;
  if (!timer && active) {
    // The interval (and the nvidia-smi stream) first, so the first reading already rides the stream.
    arm();
    void tick();
  }
  return latest;
}

/**
 * The window went on or off screen (electron/app-visibility.cjs `active`). Off stops the interval and the probes behind
 * it; on takes one reading at once and starts the interval again, so the chip is fresh the instant the window shows.
 */
function setActive(next) {
  const on = next !== false;
  if (on === active) return active;
  active = on;
  if (!active) arm();
  else if (subscribers > 0) {
    arm();
    void tick();
  }
  return active;
}

/** main.cjs hands over the network counter pause (ms) for the page's current tier; anything but a function resets it. */
function setNetCadence(reader) {
  netMsReader =
    typeof reader === "function"
      ? () => {
          const ms = Number(reader());
          return Number.isFinite(ms) && ms >= NET_MS ? Math.min(ms, 60_000) : NET_MS;
        }
      : () => NET_MS;
}

/** Settings → Performance sample interval. Clamped 1–30s. */
function setSampleMs(ms) {
  const next = Math.min(30_000, Math.max(1_000, Math.round(Number(ms) || SAMPLE_MS)));
  sampleMs = next;
  if (timer) arm();
  return sampleMs;
}

function unsubscribe() {
  subscribers = Math.max(0, subscribers - 1);
  if (subscribers === 0) arm();
}

function stop() {
  subscribers = 0;
  residentReader = null;
  arm();
}

/**
 * main.cjs hands over what the GPU reader needs to name and attribute: `roles()` gives FRIDAY's processes as
 * [{ pid, role }] (qosRows), `facts()` the detected adapters as [{ name, vramMb, integrated }], `nvidiaAllowed()` false
 * on battery on a hybrid laptop with no FRIDAY work on the discrete card, and `resident()` true while a model is
 * resident (the hidden cadence). Anything but a function resets that reader.
 */
function setGpuContext({ roles, facts, nvidiaAllowed, resident } = {}) {
  if (roles !== undefined) roleReader = typeof roles === "function" ? roles : () => [];
  if (facts !== undefined) factsReader = typeof facts === "function" ? facts : () => [];
  if (nvidiaAllowed !== undefined) {
    nvidiaGate =
      typeof nvidiaAllowed === "function"
        ? () => {
            try {
              return nvidiaAllowed() !== false;
            } catch {
              return true;
            }
          }
        : () => true;
  }
  if (resident !== undefined) residentReader = typeof resident === "function" ? resident : null;
  arm();
}

/** One listener for every fresh GPU reading (the GPU state file rides it); anything but a function removes it. */
function onGpuSample(fn) {
  gpuHook = typeof fn === "function" ? fn : null;
}

/** Tests: swap the spawners and the platform, and forget every cache and child. */
function _setDeps(next = {}) {
  stopNvStream();
  deps = { ...deps, ...next };
  gpuCache = { at: 0, value: null, reason: null };
  gpuInFlight = null;
  winCache = { at: 0, value: null };
  nvStreamFailures = 0;
}

/** Whether the streaming nvidia-smi child is alive (diagnostics and tests). */
const gpuStreamAlive = () => Boolean(nvStream);

/** Last measured sample, or a fresh one when nothing is subscribed yet. */
async function snapshot() {
  if (latest && Date.now() - latest.at < sampleMs) return latest;
  await tick();
  return latest;
}

module.exports = {
  parseNvidiaCsv,
  parseWindowsGpu,
  attributeProcesses,
  mergeAdapters,
  gpuValue,
  vendorOf,
  WINDOWS_GPU_SCRIPT,
  HIDDEN_GPU_MS,
  WINDOWS_GPU_MS,
  setGpuContext,
  onGpuSample,
  gpuStreamAlive,
  _setDeps,
  cachedVram,
  cachedGpu,
  cachedGpuLoad,
  refreshVram,
  setLoopLagReader,
  sample,
  snapshot,
  subscribe,
  unsubscribe,
  init,
  stop,
  setActive,
  setNetCadence,
  netCadenceMs: () => netMsReader(),
  lanAddresses,
  SAMPLE_MS,
  setSampleMs,
};
