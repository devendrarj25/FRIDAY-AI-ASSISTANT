"use strict";
/**
 * The one place that makes this process see what was installed.
 *
 * A package manager or an installer writes the new PATH to the registry, and a program folder (LibreOffice\program,
 * a winget package folder) appears while this process runs, but a process keeps the PATH it started with. Three steps
 * make it honest, in this order: the Machine and User PATH of the registry is merged in (entries already in the
 * process stay first), then the folders FRIDAY unpacked herself (runtime\<tool>) and the folders PC-wide installs use
 * (config/agent-toolkit.json probe dirs, WinGet Links and Packages, cargo) are added when they exist at that instant.
 * Setup, Doctor, the build and the Install Manager all call this, before they probe and after every install, so a
 * later scan finds exactly what the install put there. `scripts/win-path.cjs` re-exports it for the command line.
 * Unverified on Windows (written and tested on Linux with injected readers).
 */
const { spawnSync } = require("node:child_process");

// Windows PowerShell 5.1 writes piped output in the OEM code page, so a folder with a Hindi or accented letter would
// reach Node as "?". The value leaves PowerShell as Base64 of its UTF-8 bytes (plain ASCII) and is decoded here.
const READ_PATH =
  "[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')))";
const READ_ARGS = ["-NoProfile", "-NonInteractive", "-Command", READ_PATH];

/** Decode the Base64 line that READ_PATH prints. Empty when the text is not Base64. */
function decodePathOutput(text) {
  const encoded = String(text || "").replace(/\s+/g, "");
  if (!encoded || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return "";
  return Buffer.from(encoded, "base64").toString("utf8").trim();
}

function readRegistryPath(spawn = spawnSync) {
  const out = spawn("powershell", READ_ARGS, {
    encoding: "utf8",
    windowsHide: true,
    timeout: 15000,
  });
  return out && out.status === 0 ? decodePathOutput(out.stdout) : "";
}

/** Merge two PATH strings, first one first, without duplicates (Windows paths ignore case). */
function mergePaths(current, fresh) {
  const seen = new Set();
  const merged = [];
  for (const part of `${current || ""};${fresh || ""}`.split(";")) {
    const dir = part.trim().replace(/[\\/]+$/, "");
    if (!dir) continue;
    const key = dir.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(dir);
  }
  return merged.join(";");
}

/** Merge `fresh` (the registry's PATH) into `env`. True when PATH changed. */
function applyFreshPath(env, fresh) {
  if (!fresh) return false;
  const key = Object.keys(env).find((name) => name.toLowerCase() === "path") || "PATH";
  const next = mergePaths(env[key], fresh);
  const changed = next !== env[key];
  env[key] = next;
  return changed;
}

/** Returns true when PATH changed. Off Windows it does nothing. */
function refreshWindowsPath(
  env = process.env,
  read = readRegistryPath,
  platform = process.platform,
) {
  if (platform !== "win32") return false;
  return applyFreshPath(env, read());
}

/**
 * Registry PATH, FRIDAY's managed folders, machine and winget folders, into `env`. Folders are judged at call time, so
 * one created by an install a moment ago is added now, not on the next scan. `read` returns the registry PATH text
 * (sync; the async caller passes the text it read as `fresh`). Returns `{ registry, dirs, changed }`.
 */
function refreshProcessPath({
  root = "",
  tools = [],
  env = process.env,
  platform = process.platform,
  read = readRegistryPath,
  fresh,
  managed = require("./managed-path.cjs"),
  io = {},
} = {}) {
  let registry = false;
  if (platform === "win32") registry = applyFreshPath(env, fresh !== undefined ? fresh : read());
  let dirs = [];
  let added = false;
  try {
    if (root) {
      const got = managed.applyManagedPath(root, tools, env, { platform, ...io });
      dirs = got.dirs;
      added = got.changed;
    }
  } catch {
    /* the folders are a convenience: the registry PATH is already in */
  }
  return { registry, dirs, changed: registry || added };
}

module.exports = {
  READ_PATH,
  READ_ARGS,
  decodePathOutput,
  readRegistryPath,
  mergePaths,
  applyFreshPath,
  refreshWindowsPath,
  refreshProcessPath,
};
