"use strict";

/**
 * FRIDAY · PC inventory: installed software, running apps, listening ports and peripherals.
 *
 * Read-only and local. Every reader is one short PowerShell query behind an injected `runPowerShell`, so a test never
 * touches a real PC and the packaged app never needs more than the shell it already has. Only names, versions,
 * publishers, counts and sizes are kept: no install folder, uninstall command, serial number, MAC address, command
 * line, window title or user path leaves this file, and every kept string goes through `redactPcText` first.
 * Off Windows each reader answers `supported:false` with a reason, never an invented list.
 *
 * Results are cached ten minutes (software, peripherals) or thirty seconds (running apps, ports), capped, and shared
 * by one in-flight job per kind. The scripts hold no double quote and no write verb (core/__tests__/pc-inventory.test.ts).
 */

const { scrubPaths } = require("./path-scrub.cjs");

const SOFTWARE_TTL_MS = 10 * 60 * 1000;
const LIVE_TTL_MS = 30 * 1000;
const MAX_SOFTWARE = 600;
const MAX_APPS = 80;
const MAX_PORTS = 60;
const MAX_ITEMS = 40;
const MAX_TEXT = 120;

/* ----------------------------------------------------------------- redaction */

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PHONE = /(?<![\w.])\+?\d[\d\s().-]{8,}\d(?![\w.])/g;
const KEY_PREFIX =
  /\b(?:sk|pk|ghp|gho|ghu|ghs|github_pat|xox[abprs]|AIza|AKIA|hf)[-_A-Za-z0-9]{12,}/g;
const LONG_TOKEN = /\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{32,}\b/g;
const JWT = /\beyJ[\w-]{6,}\.[\w-]{6,}\.[\w-]*/g;
const SECRET_ASSIGN = /\b(password|passwd|pwd|secret|token|api[_-]?key)\s*[:=]\s*\S+/gi;

/** One redaction pass for every PC fact: user paths, e-mails, phone numbers, key-looking and long token strings. */
function redactPcText(value) {
  return scrubPaths(String(value ?? ""))
    .replace(SECRET_ASSIGN, "$1=<hidden>")
    .replace(JWT, "<token>")
    .replace(KEY_PREFIX, "<key>")
    .replace(LONG_TOKEN, "<token>")
    .replace(EMAIL, "<email>")
    .replace(PHONE, "<number>")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const clean = (value, max = MAX_TEXT) => redactPcText(value).slice(0, max);

function jsonRows(text) {
  if (!text || !String(text).trim()) return [];
  try {
    const parsed = JSON.parse(String(text));
    if (Array.isArray(parsed)) return parsed.filter((item) => item && typeof item === "object");
    return parsed && typeof parsed === "object" ? [parsed] : [];
  } catch {
    return [];
  }
}

/* ------------------------------------------------------------------- scripts */

const PS_SOFTWARE =
  "$ErrorActionPreference='SilentlyContinue'; " +
  "$keys=@('HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'); " +
  "Get-ItemProperty $keys | Where-Object { $_.DisplayName -and $_.SystemComponent -ne 1 -and -not $_.ParentKeyName } | " +
  "Select-Object @{n='n';e={$_.DisplayName}},@{n='v';e={$_.DisplayVersion}},@{n='p';e={$_.Publisher}} | ConvertTo-Json -Compress";
const PS_START_APPS =
  "Get-StartApps -ErrorAction SilentlyContinue | Select-Object @{n='n';e={$_.Name}} | ConvertTo-Json -Compress";
const PS_APPS =
  "$ErrorActionPreference='SilentlyContinue'; " +
  "Get-Process | Group-Object ProcessName | ForEach-Object { $w=($_.Group | Where-Object { $_.MainWindowHandle -ne 0 }).Count; " +
  "[pscustomobject]@{ n=$_.Name; c=$_.Count; mb=[int](($_.Group | Measure-Object WorkingSet64 -Sum).Sum/1MB); " +
  "cpu=[int](($_.Group | Measure-Object CPU -Sum).Sum); w=[int]$w } } | Sort-Object mb -Descending | Select-Object -First 80 | ConvertTo-Json -Compress";
const PS_PORTS =
  "$ErrorActionPreference='SilentlyContinue'; " +
  "$names=@{}; Get-Process | ForEach-Object { $names[[int]$_.Id]=$_.ProcessName }; " +
  "Get-NetTCPConnection -State Listen | Select-Object -First 200 @{n='port';e={$_.LocalPort}},@{n='loop';e={ $_.LocalAddress -in @('127.0.0.1','::1') }},@{n='proc';e={$names[[int]$_.OwningProcess]}} | ConvertTo-Json -Compress";
const PS_AUDIO =
  "Get-CimInstance Win32_SoundDevice -ErrorAction SilentlyContinue | Select-Object @{n='n';e={$_.Name}},@{n='s';e={$_.Status}} | ConvertTo-Json -Compress";
const PS_DISPLAYS =
  "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Screen]::AllScreens | ForEach-Object { [pscustomobject]@{ w=$_.Bounds.Width; h=$_.Bounds.Height; primary=[bool]$_.Primary } } | ConvertTo-Json -Compress";
const PS_PERIPHERALS =
  "Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue | Where-Object { $_.Class -in @('Mouse','Keyboard','Camera','Image','Bluetooth','Printer','HIDClass','USB','Monitor') } | " +
  "Select-Object -First 120 @{n='c';e={$_.Class}},@{n='n';e={$_.FriendlyName}} | ConvertTo-Json -Compress";
const PS_ADAPTERS =
  "Get-NetAdapter -ErrorAction SilentlyContinue | Select-Object @{n='n';e={$_.Name}},@{n='d';e={$_.InterfaceDescription}},@{n='s';e={[string]$_.Status}},@{n='speed';e={$_.LinkSpeed}} | ConvertTo-Json -Compress";
const PS_DRIVER_ERRORS =
  "Get-CimInstance Win32_PnPEntity -ErrorAction SilentlyContinue | Where-Object { $_.ConfigManagerErrorCode -ne 0 } | Select-Object -First 30 @{n='n';e={$_.Name}},@{n='code';e={$_.ConfigManagerErrorCode}} | ConvertTo-Json -Compress";

/* ------------------------------------------------------------------- parsers */

/** Registry rows to { name, version, publisher }: one row per name and version, names only, sorted, capped. */
function parseSoftware(text) {
  const seen = new Set();
  const out = [];
  for (const row of jsonRows(text)) {
    const name = clean(row.n, 100);
    if (!name || /^(kb\d{6,}|update for |security update)/i.test(name)) continue;
    const version = clean(row.v, 40);
    const key = `${name.toLowerCase()}|${version}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ name, version: version || null, publisher: clean(row.p, 80) || null });
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return out.slice(0, MAX_SOFTWARE);
}

function parseStartApps(text) {
  const names = new Set();
  for (const row of jsonRows(text)) {
    const name = clean(row.n, 100);
    if (name) names.add(name);
  }
  return [...names].sort((a, b) => a.localeCompare(b)).slice(0, MAX_SOFTWARE);
}

/** Process groups to { name, count, memoryMb, cpuSeconds, hasWindow }. No command line, no path, no title. */
function parseApps(text) {
  return jsonRows(text)
    .map((row) => ({
      name: clean(row.n, 60),
      count: Math.max(1, Number(row.c) || 1),
      memoryMb: Math.max(0, Number(row.mb) || 0),
      cpuSeconds: Math.max(0, Number(row.cpu) || 0),
      hasWindow: Number(row.w) > 0,
    }))
    .filter((row) => row.name)
    .slice(0, MAX_APPS);
}

/** Listening ports to { port, scope, process }: scope is "this PC only" or "network"; no address is kept. */
function parsePorts(text) {
  const seen = new Set();
  const out = [];
  for (const row of jsonRows(text)) {
    const port = Number(row.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
    const scope = row.loop === true ? "loopback" : "network";
    const key = `${port}|${scope}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ port, scope, process: clean(row.proc, 60) || null });
  }
  out.sort((a, b) => a.port - b.port);
  return out.slice(0, MAX_PORTS);
}

const named = (text, field = "n") =>
  jsonRows(text)
    .map((row) => clean(row[field], 90))
    .filter(Boolean)
    .slice(0, MAX_ITEMS);

function parseDisplays(text) {
  return jsonRows(text)
    .map((row) => ({
      width: Number(row.w) || 0,
      height: Number(row.h) || 0,
      primary: row.primary === true,
    }))
    .filter((row) => row.width > 0 && row.height > 0)
    .slice(0, 8);
}

/** Device classes to counts plus a few friendly names. Instance ids (they carry serial numbers) are never read. */
function parsePeripherals(text) {
  const byClass = new Map();
  for (const row of jsonRows(text)) {
    const cls = clean(row.c, 30);
    const name = clean(row.n, 80);
    if (!cls || !name) continue;
    const entry = byClass.get(cls) || { class: cls, count: 0, names: [] };
    entry.count += 1;
    if (entry.names.length < 4 && !entry.names.includes(name)) entry.names.push(name);
    byClass.set(cls, entry);
  }
  return [...byClass.values()].sort((a, b) => b.count - a.count);
}

/** Adapter rows keep the name, description, link state and speed. The MAC address is never selected. */
function parseAdapters(text) {
  return jsonRows(text)
    .map((row) => ({
      name: clean(row.n, 40),
      description: clean(row.d, 80),
      status: clean(row.s, 20) || "unknown",
      speed: clean(row.speed, 20) || null,
    }))
    .filter((row) => row.name)
    .slice(0, 16);
}

function parseDriverErrors(text) {
  return jsonRows(text)
    .map((row) => ({ name: clean(row.n, 80), code: Number(row.code) || 0 }))
    .filter((row) => row.name && row.code)
    .slice(0, 30);
}

/* ------------------------------------------------------------ app resolution */

const LAUNCH_LEAD =
  /^(?:please\s+)?(?:open|launch|start|run|chalu\s+kar|chalao|kholo|khol|shuru\s+kar)\s+(?:the\s+|my\s+)?/i;
const LAUNCH_TAIL =
  /\s+(?:app|application|ko\s+(?:kholo|khol|chalao|open\s+kar)|kholo|khol|chalao|open\s+karo|karo|please)$/i;

const fold = (value) =>
  String(value ?? "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/**
 * Map a spoken or typed app name to the installed apps. It never guesses: an exact name or one whole-word match is
 * a match; two or more matches of the same strength is "ambiguous" with the candidates listed; nothing found is
 * "none". Strength: the whole name, then a whole word of it, then a part of it.
 */
function resolveApp(query, names) {
  const wanted = fold(
    String(query ?? "")
      .replace(LAUNCH_LEAD, "")
      .replace(LAUNCH_TAIL, ""),
  );
  const list = [...new Set((names || []).map((name) => String(name)))];
  if (!wanted) return { status: "none", match: null, candidates: [] };
  const entries = list.map((name) => ({ name, folded: fold(name) }));
  const tiers = [
    entries.filter((entry) => entry.folded === wanted),
    entries.filter((entry) => entry.folded.split(" ").includes(wanted)),
    entries.filter((entry) => entry.folded.includes(wanted)),
  ];
  for (const tier of tiers) {
    if (tier.length === 1) {
      const strength = tiers[0].length === 1 ? "exact" : "single";
      return { status: strength, match: tier[0].name, candidates: [tier[0].name] };
    }
    if (tier.length > 1) {
      return {
        status: "ambiguous",
        match: null,
        candidates: tier.slice(0, 5).map((entry) => entry.name),
      };
    }
  }
  return { status: "none", match: null, candidates: [] };
}

/* ------------------------------------------------------------------ the owner */

/**
 * deps (all optional, for tests): { platform, runPowerShell, now, ttl }.
 * Every reader returns { supported, readAt, ... } and never throws; a failed probe is a reason, not a guess.
 */
function createPcInventory(deps = {}) {
  const platform = deps.platform || process.platform;
  const now = deps.now || (() => Date.now());
  const ps =
    deps.runPowerShell || ((script, ms) => require("./probe-exec.cjs").runPowerShell(script, ms));
  const cache = new Map();
  const jobs = new Map();

  const unsupported = (extra = {}) => ({
    supported: false,
    readAt: now(),
    reason: `not available on ${platform}`,
    ...extra,
  });

  const cached = (kind, ttl, build, force) => {
    const hit = cache.get(kind);
    if (!force && hit && now() - hit.at < ttl) return Promise.resolve(hit.value);
    if (jobs.has(kind)) return jobs.get(kind);
    const job = build()
      .then((value) => {
        cache.set(kind, { at: now(), value });
        return value;
      })
      .catch(
        (error) =>
          hit?.value || {
            supported: true,
            readAt: now(),
            reason: clean(error?.message || "read failed"),
          },
      )
      .finally(() => jobs.delete(kind));
    jobs.set(kind, job);
    return job;
  };

  const run = async (script, ms) => {
    try {
      const got = await ps(script, ms);
      return got && got.ok
        ? { ok: true, stdout: got.stdout }
        : { ok: false, error: clean(got?.error || "no answer", 160) };
    } catch (error) {
      return { ok: false, error: clean(error?.message || "probe failed", 160) };
    }
  };

  async function software(options = {}) {
    if (platform !== "win32") return unsupported({ apps: [], startApps: [] });
    return cached(
      "software",
      SOFTWARE_TTL_MS,
      async () => {
        const [installed, start] = await Promise.all([
          run(PS_SOFTWARE, 25000),
          run(PS_START_APPS, 15000),
        ]);
        const apps = installed.ok ? parseSoftware(installed.stdout) : [];
        const startApps = start.ok ? parseStartApps(start.stdout) : [];
        return {
          supported: true,
          readAt: now(),
          apps,
          startApps,
          ...(installed.ok
            ? {}
            : { reason: `the install list could not be read (${installed.error})` }),
        };
      },
      options.force === true,
    );
  }

  async function apps(options = {}) {
    if (platform !== "win32") return unsupported({ apps: [], ports: [] });
    return cached(
      "apps",
      LIVE_TTL_MS,
      async () => {
        const [procs, ports] = await Promise.all([run(PS_APPS, 12000), run(PS_PORTS, 12000)]);
        return {
          supported: true,
          readAt: now(),
          apps: procs.ok ? parseApps(procs.stdout) : [],
          ports: ports.ok ? parsePorts(ports.stdout) : [],
          ...(procs.ok ? {} : { reason: `running apps could not be read (${procs.error})` }),
        };
      },
      options.force === true,
    );
  }

  async function peripherals(options = {}) {
    if (platform !== "win32")
      return unsupported({ audio: [], displays: [], devices: [], adapters: [], driverErrors: [] });
    return cached(
      "peripherals",
      SOFTWARE_TTL_MS,
      async () => {
        const [audio, displays, devices, adapters, errors] = await Promise.all([
          run(PS_AUDIO, 10000),
          run(PS_DISPLAYS, 10000),
          run(PS_PERIPHERALS, 15000),
          run(PS_ADAPTERS, 10000),
          run(PS_DRIVER_ERRORS, 15000),
        ]);
        return {
          supported: true,
          readAt: now(),
          audio: audio.ok ? named(audio.stdout) : [],
          displays: displays.ok ? parseDisplays(displays.stdout) : [],
          devices: devices.ok ? parsePeripherals(devices.stdout) : [],
          adapters: adapters.ok ? parseAdapters(adapters.stdout) : [],
          driverErrors: errors.ok ? parseDriverErrors(errors.stdout) : null,
          unread: [
            ["audio", audio],
            ["displays", displays],
            ["devices", devices],
            ["adapters", adapters],
            ["driver errors", errors],
          ]
            .filter(([, got]) => !got.ok)
            .map(([label]) => label),
        };
      },
      options.force === true,
    );
  }

  /** Is a program running right now? A name match only; answers null when the list could not be read. */
  async function isRunning(name) {
    const live = await apps();
    if (!live.supported || !live.apps.length) return null;
    const wanted = fold(name).replace(/ /g, "");
    return live.apps.some((app) => fold(app.name).replace(/ /g, "") === wanted);
  }

  async function resolve(query) {
    const list = await software();
    const names = [...(list.startApps || []), ...(list.apps || []).map((app) => app.name)];
    return { ...resolveApp(query, names), supported: list.supported === true };
  }

  return { software, apps, peripherals, isRunning, resolve };
}

module.exports = {
  createPcInventory,
  redactPcText,
  resolveApp,
  parseSoftware,
  parseStartApps,
  parseApps,
  parsePorts,
  parseDisplays,
  parsePeripherals,
  parseAdapters,
  parseDriverErrors,
  SCRIPTS: {
    PS_SOFTWARE,
    PS_START_APPS,
    PS_APPS,
    PS_PORTS,
    PS_AUDIO,
    PS_DISPLAYS,
    PS_PERIPHERALS,
    PS_ADAPTERS,
    PS_DRIVER_ERRORS,
  },
};
