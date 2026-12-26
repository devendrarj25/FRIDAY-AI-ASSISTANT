"use strict";
/**
 * CPU topology as facts: how many sockets, physical cores and logical threads the PC has, which cores are
 * performance (P) and which are efficiency (E), and which instruction sets they run. Pure module: no process spawn,
 * no file read, no clock. Callers pass raw probe output in; `electron/hardware.cjs` owns running the probes.
 *
 * Sources (read 2026-12-06, UNVERIFIED on Windows hardware):
 *   Win32_Processor (NumberOfCores, NumberOfLogicalProcessors, Name, MaxClockSpeed, one row per socket);
 *   GetLogicalProcessorInformationEx, RelationProcessorCore (PROCESSOR_RELATIONSHIP.EfficiencyClass: the higher
 *   class is the more performant core; Flags bit 0 LTP_PC_SMT); Linux /proc/cpuinfo; Node os.cpus().
 * Unknown stays null. A count is never guessed: a missing P/E split is null, not "all performance".
 */

const os = require("node:os");

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
};
const clean = (s) => (typeof s === "string" && s.trim() ? s.replace(/\s+/g, " ").trim() : null);
const asArray = (x) => (Array.isArray(x) ? x : x && typeof x === "object" ? [x] : []);

/**
 * PowerShell for Windows: Win32_Processor rows plus the per-core efficiency classes. Prints one compact JSON object
 * `{ processors: [...], cores: [{ cls, smt, threads }] }`; `cores` is empty when the API is missing (old Windows).
 * Hand it to `parseWindowsProbe`.
 */
const WINDOWS_PROBE_POWERSHELL = [
  "$ErrorActionPreference='SilentlyContinue';",
  "$p=@(Get-CimInstance Win32_Processor | Select-Object Name,Manufacturer,NumberOfCores,NumberOfLogicalProcessors,MaxClockSpeed);",
  "$c=@();",
  "try{",
  "Add-Type -TypeDefinition @'",
  "using System;using System.Collections.Generic;using System.Runtime.InteropServices;",
  "public static class FridayCpuTopo{",
  '[DllImport("kernel32.dll",SetLastError=true)]static extern bool GetLogicalProcessorInformationEx(int rel,IntPtr buf,ref int len);',
  'public static string Cores(){int len=0;GetLogicalProcessorInformationEx(0,IntPtr.Zero,ref len);if(len<=0)return "[]";',
  'IntPtr b=Marshal.AllocHGlobal(len);try{if(!GetLogicalProcessorInformationEx(0,b,ref len))return "[]";',
  "var o=new List<string>();int off=0;while(off<len){int size=Marshal.ReadInt32(b,off+4);byte fl=Marshal.ReadByte(b,off+8);byte cls=Marshal.ReadByte(b,off+9);",
  "short gc=Marshal.ReadInt16(b,off+30);int th=0;for(int g=0;g<gc;g++){long m=Marshal.ReadInt64(b,off+32+g*16);while(m!=0){th+=(int)(m&1);m=(long)((ulong)m>>1);}}",
  'o.Add("{\\"cls\\":"+cls+",\\"smt\\":"+((fl&1)!=0?"true":"false")+",\\"threads\\":"+th+"}");off+=size;}',
  'return "["+String.Join(",",o)+"]";}finally{Marshal.FreeHGlobal(b);}}}',
  "'@;",
  "$c=@(([FridayCpuTopo]::Cores()) | ConvertFrom-Json)",
  "}catch{};",
  "@{processors=$p;cores=$c} | ConvertTo-Json -Compress -Depth 4",
].join("\n");

function parseJsonLoose(text) {
  if (text && typeof text === "object") return text;
  try {
    return JSON.parse(String(text || "").trim() || "null");
  } catch {
    return null;
  }
}

/** The output of `WINDOWS_PROBE_POWERSHELL` as `{ processors, cores }`; null when it is not usable. */
function parseWindowsProbe(text) {
  const data = parseJsonLoose(text);
  if (!data || typeof data !== "object") return null;
  // A bare Win32_Processor array (the older probe) is accepted too.
  if (Array.isArray(data)) return { processors: data, cores: [] };
  const processors = asArray(data.processors);
  const cores = asArray(data.cores).filter((c) => c && Number.isFinite(Number(c.cls)));
  return processors.length || cores.length ? { processors, cores } : null;
}

/**
 * Linux /proc/cpuinfo into the same raw shape: model, vendor, socket/core pairs, flags, clock.
 * ARM kernels name the flag line "Features" and have no model name; both are handled.
 */
function parseProcCpuinfo(text) {
  const blocks = String(text || "")
    .split(/\r?\n\s*\r?\n/)
    .filter((b) => /^processor\s*:/m.test(b));
  if (!blocks.length) return null;
  const pairs = new Set();
  const sockets = new Set();
  let perSocket = 0;
  let model = null;
  let vendor = null;
  let mhz = null;
  let flags = null;
  for (const b of blocks) {
    const get = (re) => re.exec(b)?.[1]?.trim();
    model ||= clean(
      get(/^model name\s*:\s*(.+)$/m) ||
        get(/^Hardware\s*:\s*(.+)$/m) ||
        get(/^cpu model\s*:\s*(.+)$/m),
    );
    vendor ||= clean(get(/^vendor_id\s*:\s*(.+)$/m));
    mhz ||= num(Number(get(/^cpu MHz\s*:\s*([\d.]+)/m)));
    const f = get(/^(?:flags|Features)\s*:\s*(.+)$/m);
    if (f && !flags) flags = f.split(/\s+/);
    const phys = get(/^physical id\s*:\s*(\d+)/m);
    const core = get(/^core id\s*:\s*(\d+)/m);
    const cc = num(get(/^cpu cores\s*:\s*(\d+)/m));
    if (phys !== undefined) sockets.add(phys);
    if (phys !== undefined && core !== undefined) pairs.add(`${phys}:${core}`);
    if (cc) perSocket = cc;
  }
  const physical = pairs.size || (perSocket ? perSocket * Math.max(1, sockets.size) : null);
  return {
    model,
    vendor,
    sockets: sockets.size || null,
    physical,
    logical: blocks.length,
    mhz,
    flags,
  };
}

/** Instruction sets from a flag list (Linux flags, Features or a Windows probe). Null for each when unknown. */
function isaFromFlags(flags, arch) {
  const none = { avx2: null, avx512: null, amx: null, neon: null, sve: null, fma: null };
  const list = Array.isArray(flags)
    ? flags
    : typeof flags === "string"
      ? flags.split(/[\s,]+/)
      : null;
  if (!list || !list.length) return none;
  const set = new Set(list.map((f) => String(f).toLowerCase()));
  const arm = /arm|aarch/i.test(arch || "");
  return {
    avx2: arm ? false : set.has("avx2"),
    avx512: arm ? false : set.has("avx512f"),
    amx: arm ? false : set.has("amx_tile") || set.has("amx-tile"),
    neon: arm ? set.has("asimd") || set.has("neon") : false,
    sve: arm ? set.has("sve") : false,
    fma: arm ? set.has("asimd") || set.has("fma") : set.has("fma") || set.has("fma3"),
  };
}

function vendorOf(model, raw) {
  const v = `${raw || ""} ${model || ""}`;
  if (/genuineintel|intel/i.test(v)) return "intel";
  if (/authenticamd|amd|ryzen|epyc/i.test(v)) return "amd";
  if (/qualcomm|snapdragon|oryon/i.test(v)) return "qualcomm";
  if (/apple/i.test(v)) return "apple";
  if (/arm/i.test(v)) return "arm";
  return null;
}

/** Name without trademark marks, the base-clock suffix and spacing noise, so one CPU reads the same everywhere. */
function cleanModel(name) {
  const s = clean(name);
  if (!s) return null;
  return (
    s
      .replace(/\((?:R|TM|tm|r)\)/g, "")
      .replace(/\s*@\s*[\d.]+\s*[GM]Hz/i, "")
      .replace(/\s+CPU\b/i, "")
      .replace(/\s+/g, " ")
      .trim() || null
  );
}

/** Split Windows efficiency-class records into P and E counts. Hybrid only with two or more distinct classes. */
function splitClasses(cores) {
  const list = asArray(cores).filter((c) => c && Number.isFinite(Number(c.cls)));
  if (!list.length)
    return { total: null, performance: null, efficiency: null, smt: null, threads: null };
  const classes = [...new Set(list.map((c) => Number(c.cls)))].sort((a, b) => b - a);
  const top = classes[0];
  const performance = list.filter((c) => Number(c.cls) === top).length;
  return {
    total: list.length,
    performance, // uniform CPU: every core is "performance"; the OS reported one class, so this is evidence
    efficiency: list.length - performance,
    smt: list.some((c) => c.smt === true),
    threads: list.reduce((s, c) => s + (num(c.threads) || 0), 0) || null,
  };
}

/**
 * One topology from whatever probes ran. Every field is optional.
 * @param {object} raw `{ platform, arch, windows: parseWindowsProbe(...), cpuinfo: parseProcCpuinfo(...),
 *   osCpus: os.cpus(), flags: string[] }`
 */
function normalizeCpuTopology(raw = {}) {
  const win = raw.windows || null;
  const info = raw.cpuinfo || null;
  const osCpus = asArray(raw.osCpus).length && Array.isArray(raw.osCpus) ? raw.osCpus : [];
  const rows = asArray(win?.processors);
  const arch = clean(raw.arch) || null;

  let physical = null;
  let logical = null;
  if (rows.length) {
    physical = rows.reduce((s, r) => s + (num(r?.NumberOfCores) || 0), 0) || null;
    logical = rows.reduce((s, r) => s + (num(r?.NumberOfLogicalProcessors) || 0), 0) || null;
  }
  const split = splitClasses(win?.cores);
  // Hybrid chips report cores in the efficiency records even if the CIM row is short; trust the larger evidence.
  if (!physical && split.total) physical = split.total;
  if (!logical && split.threads) logical = split.threads;
  if (info) {
    physical ||= num(info.physical);
    logical ||= num(info.logical);
  }
  logical ||= osCpus.length || null;

  const sockets = rows.length ? rows.length : num(info?.sockets) || (physical ? 1 : null);
  const model = cleanModel(rows[0]?.Name || info?.model || osCpus[0]?.model);
  const vendor = vendorOf(model, rows[0]?.Manufacturer || info?.vendor);
  const mhzRows = rows.map((r) => num(r?.MaxClockSpeed)).filter(Boolean);
  const baseMHz = mhzRows.length ? Math.max(...mhzRows) : num(info?.mhz) || num(osCpus[0]?.speed);

  let performanceCores = null;
  let efficiencyCores = null;
  if (split.total && (!physical || split.total === physical)) {
    performanceCores = split.performance;
    efficiencyCores = split.efficiency;
  }
  let smt = null;
  if (split.total) smt = split.smt;
  else if (physical && logical) smt = logical > physical;

  return {
    model,
    vendor,
    arch,
    sockets,
    physicalCores: physical,
    logicalThreads: logical,
    performanceCores,
    efficiencyCores,
    smt,
    baseMHz,
    isa: isaFromFlags(raw.flags || info?.flags || win?.flags, arch || ""),
  };
}

/** The facts that identify this CPU for the PC fingerprint: no clock, no other noise. */
function stableIdentity(t) {
  const x = t || {};
  const isa = x.isa || {};
  return {
    model: x.model ?? null,
    vendor: x.vendor ?? null,
    arch: x.arch ?? null,
    sockets: x.sockets ?? null,
    physicalCores: x.physicalCores ?? null,
    logicalThreads: x.logicalThreads ?? null,
    performanceCores: x.performanceCores ?? null,
    efficiencyCores: x.efficiencyCores ?? null,
    smt: x.smt ?? null,
    isa: {
      avx2: isa.avx2 ?? null,
      avx512: isa.avx512 ?? null,
      amx: isa.amx ?? null,
      neon: isa.neon ?? null,
      sve: isa.sve ?? null,
      fma: isa.fma ?? null,
    },
  };
}

const ROLES = ["llm", "voice", "build", "training", "background", "all"];
const GEN_CAP = 16; // decode is memory-bound; matches TUNING_MAX_THREADS in llama-runtime.cjs
const BATCH_CAP = 32;
const BUILD_CAP = 32;
const TRAIN_CAP = 16;
const BUILD_GB_PER_JOB = 1.5; // a C++/TypeScript job at peak; only applied when RAM is passed

/**
 * The ONE split of the cores. `cores` are the cores that do heavy maths (all physical cores, or the performance cores
 * of a hybrid chip), `efficiency` the efficiency cores (0 when the chip is not hybrid). The interface takes one core
 * (an efficiency core on a hybrid chip, so it costs nothing); the rest is divided between the speech stack (a third
 * of them, at most 4) and the language model (the rest, at most GEN_CAP). Their sum with the interface never
 * exceeds the physical cores, from 3 cores up. A hybrid chip with 4 or fewer performance cores lends the language
 * model efficiency cores (up to 4 threads in all) so decode is not left on one or two threads; the interface keeps one
 * of them. Under 3 cores the roles take turns (2 cores: the interface at normal priority preempts the workers).
 * `voiceBurst` is what the final speech reader may use while the language model is idle: a turn runs the reader
 * and then the model, never both at once, so the reader is not held to the steady share.
 *
 * `llmOn: "gpu"` is a PC whose language model computes on the graphics card: its cores would stand idle, so the speech
 * stack gets them (at most 6) and the model keeps one for its host thread. From 7 free cores up the speech stack has at
 * least 3 on any PC, so the live ear computes on two threads. This is the one table of speech threads: the ear and the
 * voice both ask `kernel/voice_budget.py`, which divides the figure exported here (`coreEnv`).
 */
const VOICE_GPU_CAP = 6;
function coreSplit(cores, efficiency, { llmOn = "cpu" } = {}) {
  const n = Math.max(1, Math.floor(cores));
  const hybrid = efficiency > 0;
  let ui = hybrid ? 0 : 1;
  let pool = hybrid ? n : n - 1;
  if (pool < 2) {
    // 1 or 2 cores: speech and model take turns; with 2 cores the interface joins them at higher priority
    ui = 0;
    pool = n;
  }
  if (llmOn === "gpu" && pool >= 3) {
    const voice = Math.min(VOICE_GPU_CAP, pool - 1);
    return { ui, voice, llm: 1, voiceBurst: pool };
  }
  const voice = Math.max(pool >= 7 ? 3 : 1, Math.min(4, Math.floor(pool / 3)));
  let llm = Math.max(1, Math.min(GEN_CAP, pool - voice));
  if (hybrid && n <= 4) {
    // efficiency cores the interface leaves free, less any the two shares already took past the performance cores
    const spare = efficiency - 1 - Math.max(0, voice + llm - pool);
    llm += Math.max(0, Math.min(spare, 4 - llm));
  }
  return { ui, voice, llm, voiceBurst: voice + llm };
}

/**
 * Evidence-based thread counts. Work runs on performance cores only (efficiency cores stall the sync points of
 * generation and batch maths); one physical core always stays free for the interface. Unknown counts fall back to
 * the logical thread count as if each thread were a core, which is the safe, smaller side for memory-bound work.
 * @param {object} topology from `normalizeCpuTopology`
 * @param {{ role?: string, ramGb?: number, llmOn?: "cpu" | "gpu" }} [opts]
 */
function recommendThreads(topology, opts = {}) {
  const role = ROLES.includes(opts.role) ? opts.role : "all";
  const t = topology || {};
  const physical = num(t.physicalCores);
  const logical = num(t.logicalThreads);
  const perf = num(t.performanceCores);
  const eff = Number.isInteger(t.efficiencyCores) ? t.efficiencyCores : null;
  const known = !!(physical || logical || perf);

  let work; // cores that do heavy maths
  let basis;
  if (perf) {
    work = perf;
    basis = eff
      ? "performance cores (efficiency cores left to the OS and the UI)"
      : "physical cores";
  } else if (physical) {
    work = physical;
    basis = "physical cores";
  } else if (logical) {
    work = logical;
    basis = "logical threads (physical count unknown)";
  } else {
    work = 4;
    basis = "unknown CPU, assumed 4 cores";
  }
  // The UI needs one physical core; a hybrid PC with efficiency cores gives it one of those at no cost.
  const uiOnEfficiency = !!(eff && eff > 0);
  const free = uiOnEfficiency ? work : Math.max(1, work - 1);
  const totalPhysical = physical || work;
  const anyLogical = logical || totalPhysical;

  const batch = Math.max(1, Math.min(BATCH_CAP, free));
  let build = Math.max(1, Math.min(BUILD_CAP, anyLogical - 1 || 1));
  if (num(opts.ramGb))
    build = Math.max(1, Math.min(build, Math.floor(opts.ramGb / BUILD_GB_PER_JOB)));
  const training = Math.max(1, Math.min(TRAIN_CAP, free));
  const background = backgroundThreads({ performanceCores: perf, efficiencyCores: eff, free });

  const split = coreSplit(work, uiOnEfficiency ? eff : 0, { llmOn: opts.llmOn });
  split.free = free;
  const generation = split.llm; // ONE number for the language model: the role, the share and the launch agree
  const voice = split.voice;
  const counts = { llm: generation, voice, build, training, background, all: generation };
  const reason =
    `${known ? `${t.model || "CPU"}: ` : ""}${basis}=${work}, ` +
    `${uiOnEfficiency ? "interface on an efficiency core" : "one core kept for the interface"}; ` +
    `generation ${generation}, batch ${batch}, voice ${voice}, build ${build}, training ${training}`;
  return {
    role,
    threads: counts[role],
    generation,
    batch,
    voice,
    build,
    training,
    background,
    reservedForUi: uiOnEfficiency ? 0 : 1,
    split,
    basis,
    reason,
  };
}

/**
 * Threads for BACKGROUND inference (embedding refresh, summaries, idle self-training, a standby model): never the
 * foreground chat. A hybrid chip gives it its efficiency cores (at most 4); other chips a quarter of the cores the
 * interface leaves free (1 to 4). The foreground language model keeps the performance cores.
 */
function backgroundThreads({ efficiencyCores = null, free = 1 } = {}) {
  const eff = Number.isInteger(efficiencyCores) ? efficiencyCores : 0;
  if (eff > 0) return Math.max(1, Math.min(4, eff));
  return Math.max(1, Math.min(4, Math.floor(Math.max(1, free) / 4)));
}

/**
 * Battery rule: on battery (a battery is present and the PC is not on mains) the language model and the batch maths use
 * at most half of their threads (never under 2, never more than asked), so the fans stay quiet and the charge lasts. The
 * owner's `fullPower` (the "full power on battery" choice) lifts it. Pure: `power` is the hardware facts' `power`.
 * @returns `{ threads, capped, reason }`
 */
function powerAwareThreads(threads, { power = null, fullPower = false } = {}) {
  const n = num(threads);
  if (!n) return { threads: n, capped: false, reason: "no thread count" };
  const onBattery = !!(power && power.batteryPresent === true && power.onAc === false);
  if (!onBattery) return { threads: n, capped: false, reason: "on mains or no battery" };
  if (fullPower === true)
    return { threads: n, capped: false, reason: "on battery, full power chosen by the owner" };
  const capped = Math.min(n, Math.max(2, Math.ceil(n / 2)));
  return {
    threads: capped,
    capped: capped < n,
    reason: `on battery: ${capped} of ${n} threads (the owner can choose full power)`,
  };
}

/** `--numa` mode for llama.cpp: only a PC with more than one socket benefits (workstation); otherwise null (no flag). */
function numaMode(topology) {
  return num(topology?.sockets) && Number(topology.sockets) > 1 ? "distribute" : null;
}

/**
 * Should background inference give way right now? Foreground work (the chat the owner is waiting on) NEVER yields.
 * Background work yields (lowest scheduler class) while memory pressure is high or critical, or the window is dropping
 * frames, and returns to its normal class after `calmSamples` calm readings. Pure decision: `{ yield, reason }`.
 */
function yieldDecision({ foreground = false, pressure = "ok", frameDrop = false } = {}) {
  if (foreground) return { yield: false, reason: "foreground work never yields" };
  if (frameDrop) return { yield: true, reason: "the window is dropping frames" };
  if (pressure === "high" || pressure === "critical")
    return { yield: true, reason: `memory pressure ${pressure}` };
  return { yield: false, reason: "no pressure" };
}

/**
 * Keeps the scheduler class of background inference processes: lowered to the lowest class while `update` says pressure or
 * dropped frames, restored (to their normal below-normal class, set by electron/process-priority.cjs when they started)
 * after `calmSamples` calm readings in a row. A foreground process is tracked but never touched. Nothing is spawned; every
 * call to the OS is best effort and silent (`FRIDAY_PRIORITY=0` turns it off). `osModule` is injected by tests.
 */
function createInferenceYield({
  osModule = os,
  calmSamples = 3,
  env = process.env,
  log = () => {},
} = {}) {
  const tracked = new Map(); // pid -> { role, lowered }
  let calm = 0;
  let yielding = false;
  const enabled = String(env.FRIDAY_PRIORITY ?? "1") !== "0";
  const prio = (osModule.constants && osModule.constants.priority) || {};
  const LOW = prio.PRIORITY_LOW ?? 19;
  const BASE = prio.PRIORITY_BELOW_NORMAL ?? 10;
  const set = (pid, level) => {
    try {
      osModule.setPriority(pid, level);
      return true;
    } catch (error) {
      log(`yield: priority of ${pid} not changed (${String((error && error.message) || error)})`);
      return false;
    }
  };
  const apply = (down) => {
    for (const [pid, entry] of tracked) {
      if (entry.role === "foreground") continue;
      if (down && !entry.lowered) entry.lowered = set(pid, LOW);
      else if (!down && entry.lowered && set(pid, BASE)) entry.lowered = false;
    }
  };
  return {
    enabled,
    track(pid, role = "background") {
      if (!Number.isInteger(pid) || pid <= 0) return false;
      tracked.set(pid, {
        role: role === "foreground" ? "foreground" : "background",
        lowered: false,
      });
      if (yielding && enabled) apply(true);
      return true;
    },
    untrack(pid) {
      tracked.delete(pid);
    },
    /** A tracked process starts or stops serving the owner live. A foreground one is lifted at once and never lowered. */
    setRole(pid, role) {
      const entry = tracked.get(pid);
      if (!entry) return false;
      entry.role = role === "foreground" ? "foreground" : "background";
      if (entry.role === "foreground" && entry.lowered && set(pid, BASE)) entry.lowered = false;
      else if (entry.role === "background" && yielding && enabled) apply(true);
      return true;
    },
    /** One reading of the governor (`pressure`: ok, high, critical) and the frame budget (`frameDrop`). */
    update({ pressure = "ok", frameDrop = false } = {}) {
      if (!enabled) return { yielding: false, reason: "switched off" };
      const d = yieldDecision({ foreground: false, pressure, frameDrop });
      if (d.yield) {
        calm = 0;
        if (!yielding) {
          yielding = true;
          apply(true);
          log(`background inference yields: ${d.reason}`);
        }
      } else if (yielding) {
        calm += 1;
        if (calm >= calmSamples) {
          yielding = false;
          calm = 0;
          apply(false);
          log("background inference restored");
        }
      }
      return { yielding, reason: d.reason };
    },
    isYielding: () => yielding,
    tracked: () => [...tracked].map(([pid, e]) => ({ pid, role: e.role, lowered: e.lowered })),
  };
}

/**
 * The environment the child processes read their core budget from, from the ONE thread rule: `FRIDAY_VOICE_CORES` (the
 * speech stack), `FRIDAY_TRAIN_CORES` (fine-tuning; the Python trainers also get OMP_NUM_THREADS and MKL_NUM_THREADS
 * from it) and `FRIDAY_BUILD_JOBS` (compile and pack work; capped by the planning RAM, 1.5 GB a job). `opts.llmOn` says where the language model
 * computes. A value already set in `env` (the owner's override) is never replaced. Never throws.
 */
function coreEnv(topology, opts = {}, env = {}) {
  try {
    const r = recommendThreads(topology, {
      role: "all",
      ramGb: opts.ramGb,
      llmOn: opts.llmOn,
    });
    const wanted = {
      FRIDAY_VOICE_CORES: r.split.voice,
      FRIDAY_VOICE_BURST_CORES: r.split.voiceBurst,
      FRIDAY_TRAIN_CORES: r.training,
      FRIDAY_BUILD_JOBS: r.build,
    };
    const out = {};
    for (const [key, value] of Object.entries(wanted))
      if (!Number.isInteger(Number(env[key])) || Number(env[key]) < 1) out[key] = String(value);
    return out;
  } catch {
    return {};
  }
}

module.exports = {
  coreEnv,
  WINDOWS_PROBE_POWERSHELL,
  ROLES,
  parseWindowsProbe,
  parseProcCpuinfo,
  isaFromFlags,
  normalizeCpuTopology,
  stableIdentity,
  recommendThreads,
  backgroundThreads,
  powerAwareThreads,
  numaMode,
  yieldDecision,
  createInferenceYield,
};
