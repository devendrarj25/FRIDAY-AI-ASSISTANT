/**
 * Vitest setup file (vitest.config.ts `setupFiles`): on win32 only, a recursive fs.rmSync, fs.rm or fs.promises.rm that
 * names no retry gets the same retry as helpers/temp-dir.ts TEMP_RM_OPTIONS. Defender or a just-exited interpreter can
 * hold a temp folder for a moment (EPERM, EBUSY), and one bare cleanup call must not fail a test. A caller that sets
 * maxRetries or retryDelay keeps its own numbers. Nothing changes on linux and darwin.
 */
import fs from "node:fs";
import { TEMP_RM_OPTIONS } from "./temp-dir";

type RmOptions = fs.RmOptions | undefined;

export function withWindowsRetry(
  options: RmOptions,
  platform: string = process.platform,
): RmOptions {
  if (platform !== "win32" || !options || !options.recursive) return options;
  return {
    ...options,
    maxRetries: options.maxRetries ?? TEMP_RM_OPTIONS.maxRetries,
    retryDelay: options.retryDelay ?? TEMP_RM_OPTIONS.retryDelay,
  };
}

if (process.platform === "win32") {
  const rmSync = fs.rmSync.bind(fs);
  (fs as { rmSync: typeof fs.rmSync }).rmSync = ((target: fs.PathLike, options?: fs.RmOptions) =>
    rmSync(target, withWindowsRetry(options))) as typeof fs.rmSync;
  const promisesRm = fs.promises.rm.bind(fs.promises);
  (fs.promises as { rm: typeof fs.promises.rm }).rm = ((
    target: fs.PathLike,
    options?: fs.RmOptions,
  ) => promisesRm(target, withWindowsRetry(options))) as typeof fs.promises.rm;
}
