/**
 * A child process that imports a Python package with a native library (sounddevice) makes `ctypes.util.find_library`
 * run `gcc -Wl,-t -o /dev/null` and `ld -t -o /dev/null`. GNU ld removes that output file when the link fails, and as root
 * (a container, a cloud agent) that deletes the /dev/null device itself, so every later spawn in the same machine fails with
 * ENOENT. `linkerGuardPath()` is a PATH entry holding stand-ins for those tools that only exit 1 and touch nothing; put it
 * first on the PATH of a test child that runs the real check-environment.cjs.
 */
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const TOOLS = ["ld", "gcc", "cc", "ldconfig", "x86_64-linux-gnu-ld", "x86_64-linux-gnu-gcc"];
let dir = "";

/** One directory per process, removed when it exits. A no-op PATH entry on Windows (no such tools there). */
export function linkerGuardPath(): string {
  if (dir) return dir;
  dir = mkdtempSync(path.join(tmpdir(), "friday-no-linker-"));
  // The stand-ins are shell scripts for the Linux linker only; Windows gets an empty folder.
  if (process.platform !== "win32") {
    for (const name of TOOLS) {
      const file = path.join(dir, name);
      writeFileSync(file, "#!/bin/sh\nexit 1\n");
      chmodSync(file, 0o755);
    }
  }
  const made = dir;
  process.once("exit", () => rmSync(made, { recursive: true, force: true }));
  return dir;
}

/**
 * The PATH of a PC on which Git is missing, for a child that has to report an open row: on a machine that has everything the
 * check has nothing to print. It holds the stand-ins above and Node.js. Windows keeps its own PATH (its programs need it).
 */
export function barePath(): string {
  if (process.platform === "win32")
    return `${linkerGuardPath()}${path.delimiter}${process.env["PATH"] ?? ""}`;
  const at = linkerGuardPath();
  const from = path.dirname(process.execPath);
  for (const name of ["node", "npm", "npx"])
    if (existsSync(path.join(from, name)) && !existsSync(path.join(at, name)))
      symlinkSync(realpathSync(path.join(from, name)), path.join(at, name));
  return at;
}

/** Remove the directory now (a test worker is killed without an exit event) and forget it; the next call makes a new one. */
export function releaseLinkerGuard(): void {
  if (!dir) return;
  rmSync(dir, { recursive: true, force: true });
  dir = "";
}
