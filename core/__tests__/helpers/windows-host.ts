/**
 * The Windows programs production starts. It passes the absolute System32 path when SystemRoot is set (always on a
 * Windows runner, never on Linux) and the bare name only where no root is known, so a test that reads the command the
 * code spawned accepts the bare name or the System32 path, and nothing else.
 */
export const POWERSHELL_HOST =
  /^(powershell\.exe|.+\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe)$/i;
export const TASKKILL_HOST = /^(taskkill|.+\\System32\\taskkill\.exe)$/i;

export const isPowershell = (command: unknown): boolean => POWERSHELL_HOST.test(String(command));
export const isTaskkill = (command: unknown): boolean => TASKKILL_HOST.test(String(command));
