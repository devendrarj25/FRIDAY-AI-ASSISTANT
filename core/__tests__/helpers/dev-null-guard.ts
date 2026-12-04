/**
 * Pure parts of the worker-wide /dev/null guard (the vitest setup file dev-null-guard-setup.ts runs them).
 *
 * Why: a test child that imports a Python package with a native library (sounddevice) makes `ctypes.util.find_library` run
 * `ld -t -o /dev/null -lportaudio`. When that link fails as root, GNU ld deletes the /dev/null device itself, and every later
 * spawn with stdio "ignore" in the same machine fails with ENOENT (the scattered flakes of unrelated tests).
 */
import { statSync } from "node:fs";
import path from "node:path";
import { linkerGuardPath, releaseLinkerGuard } from "./linker-guard";

type StatLike = { isCharacterDevice(): boolean };

/** Put the stand-in linker directory first on `env.PATH` (once). Returns whether the PATH was changed. */
export function installLinkerGuard(
  env: NodeJS.ProcessEnv = process.env,
  platform: string = process.platform,
): boolean {
  if (platform !== "linux") return false;
  const guard = linkerGuardPath();
  const entries = (env["PATH"] ?? "").split(path.delimiter);
  if (entries[0] === guard) return false;
  env["PATH"] = [guard, ...entries.filter((entry) => entry !== guard && entry !== "")].join(
    path.delimiter,
  );
  return true;
}

/** Throws when /dev/null is gone or no longer a character device, naming the cause. No-op off linux. */
export function assertDevNullIsDevice(
  stat: (file: string) => StatLike = statSync,
  platform: string = process.platform,
): void {
  if (platform !== "linux") return;
  const cause =
    "A child test process ran the real linker (ld or gcc) against /dev/null as root, which removes the device node. " +
    "Run the child with the linker guard first on PATH (core/__tests__/helpers/linker-guard.ts); restore with: mknod -m 666 /dev/null c 1 3";
  let info: StatLike;
  try {
    info = stat("/dev/null");
  } catch {
    throw new Error(`/dev/null is missing. ${cause}`);
  }
  if (!info.isCharacterDevice()) throw new Error(`/dev/null is not a character device. ${cause}`);
}

/** Take the stand-in directory off `env.PATH` again and delete it (the setup file calls this after the worker's tests). */
export function uninstallLinkerGuard(
  env: NodeJS.ProcessEnv = process.env,
  platform: string = process.platform,
): void {
  if (platform !== "linux") return;
  const guard = linkerGuardPath();
  env["PATH"] = (env["PATH"] ?? "")
    .split(path.delimiter)
    .filter((entry) => entry !== guard)
    .join(path.delimiter);
  releaseLinkerGuard();
}
