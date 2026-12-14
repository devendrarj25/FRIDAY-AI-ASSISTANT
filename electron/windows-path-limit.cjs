/**
 * Windows long paths, read from the registry for the main process, asynchronously so the main loop never blocks:
 * `HKLM\SYSTEM\CurrentControlSet\Control\FileSystem\LongPathsEnabled` (1 = on). Read only; nothing here writes the
 * registry. Used by the source update (a deep file stops the apply before the backup); `listFolderHolders` is its read-only
 * list of programs running from the folder, shown when a file stays held.
 * The reg.exe call runs hidden. Not run on Windows here: unit tests inject the runner.
 */
const { execFile } = require("node:child_process");

/** Longest path Windows accepts without long paths: 260 including the terminating character. */
const MAX_PATH_CHARS = 259;

/** Default runner: reg.exe through execFile, resolved as `{ stdout, status, error }` and never rejected. */
function runReg(command, args, options) {
  return new Promise((resolve) => {
    execFile(command, args, options, (error, stdout) => {
      resolve({
        stdout: stdout || "",
        status: error ? (typeof error.code === "number" ? error.code : 1) : 0,
        error,
      });
    });
  });
}

/** `Enabled` (1), `Disabled` (0 or no value) or `Unknown` (not Windows, or the key could not be read). */
async function readLongPathsEnabled(platform = process.platform, run = runReg) {
  if (platform !== "win32") return "Unknown";
  try {
    const out = await run(
      "reg",
      ["query", "HKLM\\SYSTEM\\CurrentControlSet\\Control\\FileSystem", "/v", "LongPathsEnabled"],
      { encoding: "utf8", windowsHide: true, timeout: 8000 },
    );
    if (out.error || out.status !== 0) return "Disabled";
    const match = /LongPathsEnabled\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(out.stdout || "");
    return match && parseInt(match[1], 16) === 1 ? "Enabled" : "Disabled";
  } catch {
    return "Unknown";
  }
}

/**
 * Would the deepest file of an update sit past the Windows limit under `root`? Returns "" when it fits (or when
 * long paths are on, or this is not Windows), else the sentence that says which path and what to do.
 * @param {{ root: string, longest: number, platform?: string, state?: string, run?: Function }} input
 */
async function longPathProblem({ root, longest, platform = process.platform, state, run }) {
  if (platform !== "win32" || !longest) return "";
  const total = String(root || "").replace(/[\\/]+$/, "").length + 1 + longest;
  if (total <= MAX_PATH_CHARS) return "";
  const known = state || (await readLongPathsEnabled(platform, run));
  if (known !== "Disabled") return "";
  return `A file in this update would sit at a path of ${total} characters, past the ${MAX_PATH_CHARS} Windows allows while long paths are off. Nothing was changed. Move the FRIDAY folder somewhere shorter (for example C:\\FRIDAY), or turn on long paths (LongPathsEnabled in the registry, administrator rights needed), then apply the update again.`;
}

/** A folder name is limited to 248 characters, a file name to 259: past this the extended prefix is added. */
const EXTENDED_FROM = 240;

/**
 * The `\\?\` form of an absolute Windows path, so a file deeper than 259 characters can still be written or restored
 * (the Win32 file calls skip the MAX_PATH check for it). Only a long, absolute, drive or UNC path on Windows changes;
 * a short path, a relative one, one already prefixed, and every path on another system come back as they were.
 * @param {string} target
 * @param {string} [platform]
 */
function extendedPath(target, platform = process.platform) {
  const text = String(target || "");
  if (platform !== "win32" || text.length < EXTENDED_FROM) return text;
  if (text.startsWith("\\\\?\\") || text.startsWith("\\\\.\\")) return text;
  // `\\?\` paths are not normalised by Windows, so ".." and doubled separators are resolved here first.
  const flat = require("node:path").win32.normalize(text);
  if (/^[a-zA-Z]:\\/.test(flat)) return `\\\\?\\${flat}`;
  if (flat.startsWith("\\\\")) return `\\\\?\\UNC\\${flat.slice(2)}`;
  return text;
}

/** The read-only PowerShell query: which processes run from, or were started with a path inside, the FRIDAY folder. */
const HOLDER_SCRIPT =
  "$r=$env:FRIDAY_HOLDER_ROOT; if(-not $r){exit 0}; " +
  "$o=[StringComparison]::OrdinalIgnoreCase; " +
  "$x=@(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | " +
  "Where-Object { $_.ProcessId -ne $PID -and (($_.ExecutablePath -and $_.ExecutablePath.IndexOf($r,$o) -ge 0) -or " +
  "($_.CommandLine -and $_.CommandLine.IndexOf($r,$o) -ge 0)) } | Select-Object Name,ProcessId -First 8); " +
  "if($x.Count){ ConvertTo-Json -InputObject $x -Compress }";

/** `[{ name, pid }]` from the JSON the query prints (one object or an array); anything unreadable gives []. */
function parseHolders(text) {
  let data;
  try {
    data = JSON.parse(String(text || "").trim());
  } catch {
    return [];
  }
  const rows = Array.isArray(data) ? data : data && typeof data === "object" ? [data] : [];
  const out = [];
  for (const row of rows) {
    const name = row && typeof row.Name === "string" ? row.Name.trim() : "";
    const pid = row ? row.ProcessId : undefined;
    if (!/^[\w .()+-]{1,60}$/.test(name) || !Number.isInteger(pid) || pid <= 0) continue;
    out.push({ name, pid });
  }
  return out;
}

/** Runs the holder query; the folder travels in the environment, never inside the command text. */
function runHolderQuery(command, args, options) {
  return new Promise((resolve) => {
    execFile(command, args, options, (error, stdout) => {
      resolve({
        stdout: stdout || "",
        status: error ? (typeof error.code === "number" ? error.code : 1) : 0,
        error,
      });
    });
  });
}

/**
 * Programs running from this folder (read only; nothing is closed or killed here), so a file that stays held can be
 * named to the owner. Empty off Windows, empty when the query cannot run, and it never throws.
 * @param {{ root: string, platform?: string, run?: Function }} input
 */
async function listFolderHolders({ root, platform = process.platform, run = runHolderQuery }) {
  if (platform !== "win32" || !root) return [];
  try {
    const out = await run(
      "powershell",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", HOLDER_SCRIPT],
      {
        encoding: "utf8",
        windowsHide: true,
        timeout: 8000,
        env: { ...process.env, FRIDAY_HOLDER_ROOT: String(root) },
      },
    );
    if (!out || out.error || out.status !== 0) return [];
    return parseHolders(out.stdout);
  } catch {
    return [];
  }
}

module.exports = {
  parseHolders,
  listFolderHolders,
  MAX_PATH_CHARS,
  EXTENDED_FROM,
  readLongPathsEnabled,
  longPathProblem,
  extendedPath,
};
