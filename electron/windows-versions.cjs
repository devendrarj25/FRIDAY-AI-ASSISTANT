/**
 * Real versions for the Windows components that are detected by a file or an alias and have no `--version`:
 * the Visual C++ runtime, Visual Studio Build Tools, Windows Terminal and the Windows SDK.
 *
 * Each probe asks Windows itself and hands the text to a parser that has no side effect, so the parsers are tested
 * against recorded output on any machine:
 *
 *   vc-runtime        the file version of System32\vcruntime140.dll (PowerShell), else the registry value
 *                     HKLM\SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\X64 "Version"
 *   vs-build-tools    vswhere.exe (the Visual Studio Installer ships it) -> installationVersion of the newest instance
 *                     that carries the C++ tools component
 *   windows-terminal  Get-AppxPackage Microsoft.WindowsTerminal (the MSIX package version)
 *   windows-sdk       the sub-keys of HKLM\SOFTWARE\Microsoft\Windows Kits\Installed Roots, else the ProductVersion of
 *                     HKLM\SOFTWARE\WOW6432Node\Microsoft\Microsoft SDKs\Windows\v10.0
 *
 * A probe returns `{ version, path }` with the real version (or null), and never throws: a PC where the answer cannot
 * be read gets `{ version: null }`, never a guess. `run(cmd, args, timeoutMs)` is injected (it returns the text a
 * command printed, or null), so nothing here starts a process of its own.
 */
"use strict";

const path = require("node:path");

const PS = "powershell.exe";
const PS_ARGS = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command"];
const DOTTED = /(\d+(?:\.\d+){1,3})/;

/** The first dotted number (two to four parts) of a text; null for text with none. */
function dottedVersion(text) {
  const m = DOTTED.exec(String(text ?? ""));
  return m ? m[1] : null;
}

/** -1, 0 or 1 for two dotted versions, compared part by part as numbers. */
function compareDotted(a, b) {
  const x = String(a).split(".").map(Number);
  const y = String(b).split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

const newestOf = (versions) =>
  versions
    .filter(Boolean)
    .reduce((best, v) => (!best || compareDotted(v, best) > 0 ? v : best), null);

/* ------------------------------------------------------------------ parsers */

/** `14.44.35211.0` from the PowerShell file-version line, or from `Version    REG_SZ    v14.44.35211.00`. */
function parseVcRuntime(text) {
  const raw = String(text ?? "");
  const reg = /Version\s+REG_SZ\s+v?(\d+(?:\.\d+){1,3})/i.exec(raw);
  const found = reg ? reg[1] : dottedVersion(raw);
  if (!found) return null;
  // Four parts always: `14.44.35211.00` is the same build as `14.44.35211.0`.
  const parts = found.split(".").map((n) => String(Number(n)));
  while (parts.length < 4) parts.push("0");
  return parts.join(".");
}

/** The vswhere JSON array -> { version, path, name } of the newest instance (it must carry the C++ tools when it says what it has). */
function parseVswhere(text) {
  let list;
  try {
    list = JSON.parse(String(text ?? "").trim() || "[]");
  } catch {
    return null;
  }
  if (!Array.isArray(list)) return null;
  const live = list.filter(
    (item) =>
      item &&
      typeof item === "object" &&
      dottedVersion(item.installationVersion) &&
      item.isComplete !== false,
  );
  let best = null;
  for (const item of live) {
    const version = dottedVersion(item.installationVersion);
    if (!best || compareDotted(version, best.version) > 0)
      best = {
        version,
        path: item.installationPath ? String(item.installationPath) : null,
        name: item.displayName ? String(item.displayName) : null,
      };
  }
  return best;
}

/** The `Get-AppxPackage ... Version` answer: one or more version lines; the newest wins. */
function parseAppxVersion(text) {
  const versions = String(text ?? "")
    .split(/\r?\n/)
    .map((line) => (/^\s*\d+(?:\.\d+){1,3}\s*$/.test(line) ? line.trim() : null));
  return newestOf(versions);
}

/**
 * The Windows SDK from `reg query` output: the sub-keys of Installed Roots (`...\Installed Roots\10.0.26100.0`) or the
 * `ProductVersion    REG_SZ    10.0.26100` value. A key such as `KitsRoot10` is not a version and is ignored; only a
 * 10.0.NNNNN build counts.
 */
function parseSdkRegistry(text) {
  const versions = [];
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const key = /Installed Roots\\(10\.0\.\d+(?:\.\d+)?)\s*$/i.exec(line.trim());
    if (key) versions.push(key[1]);
    const value = /ProductVersion\s+REG_SZ\s+(10\.0\.\d+(?:\.\d+)?)/i.exec(line);
    if (value) versions.push(value[1]);
  }
  return newestOf(versions);
}

/* ------------------------------------------------------------------ probes */

const attempt = async (run, cmd, args, timeout) => {
  try {
    return await run(cmd, args, timeout);
  } catch {
    return null;
  }
};

async function probeVcRuntime({ run, env = process.env }) {
  const dll = path.win32.join(env.SystemRoot || "C:\\Windows", "System32", "vcruntime140.dll");
  const script =
    `$v=(Get-Item -LiteralPath '${dll.replace(/'/g, "''")}').VersionInfo;` +
    `'{0}.{1}.{2}.{3}' -f $v.FileMajorPart,$v.FileMinorPart,$v.FileBuildPart,$v.FilePrivatePart`;
  let version = parseVcRuntime(await attempt(run, PS, [...PS_ARGS, script], 10000));
  if (!version)
    version = parseVcRuntime(
      await attempt(
        run,
        "reg",
        [
          "query",
          "HKLM\\SOFTWARE\\Microsoft\\VisualStudio\\14.0\\VC\\Runtimes\\X64",
          "/v",
          "Version",
        ],
        6000,
      ),
    );
  return { version, path: dll };
}

async function probeVsBuildTools({ run, env = process.env }) {
  const base = env["ProgramFiles(x86)"] || env.ProgramFiles || "C:\\Program Files (x86)";
  const vswhere = path.win32.join(base, "Microsoft Visual Studio", "Installer", "vswhere.exe");
  const out = await attempt(
    run,
    vswhere,
    [
      "-products",
      "*",
      "-requires",
      "Microsoft.VisualStudio.Component.VC.Tools.x86.x64",
      "-format",
      "json",
      "-utf8",
    ],
    15000,
  );
  const found = parseVswhere(out);
  return found ? { version: found.version, path: found.path } : { version: null };
}

async function probeWindowsTerminal({ run }) {
  const script =
    "Get-AppxPackage -Name Microsoft.WindowsTerminal | " +
    "ForEach-Object { $_.Version.ToString() }";
  const version = parseAppxVersion(await attempt(run, PS, [...PS_ARGS, script], 15000));
  return { version };
}

async function probeWindowsSdk({ run }) {
  const roots = await attempt(
    run,
    "reg",
    ["query", "HKLM\\SOFTWARE\\Microsoft\\Windows Kits\\Installed Roots"],
    6000,
  );
  let version = parseSdkRegistry(roots);
  if (!version) {
    version = parseSdkRegistry(
      await attempt(
        run,
        "reg",
        [
          "query",
          "HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Microsoft SDKs\\Windows\\v10.0",
          "/v",
          "ProductVersion",
        ],
        6000,
      ),
    );
  }
  return { version };
}

const PROBES = Object.freeze({
  "vc-runtime": probeVcRuntime,
  "vs-build-tools": probeVsBuildTools,
  "windows-terminal": probeWindowsTerminal,
  "windows-sdk": probeWindowsSdk,
});

/** `{ version, path? }` for a probe name (`tool.versionProbe`); `{ version: null }` for an unknown name or any failure. */
async function readVersion(name, deps) {
  const probe = PROBES[name];
  if (!probe || typeof deps?.run !== "function") return { version: null };
  try {
    const got = await probe(deps);
    return { ...got, version: got?.version || null };
  } catch {
    return { version: null };
  }
}

module.exports = {
  PROBES: Object.keys(PROBES),
  readVersion,
  parseVcRuntime,
  parseVswhere,
  parseAppxVersion,
  parseSdkRegistry,
  dottedVersion,
  compareDotted,
};
