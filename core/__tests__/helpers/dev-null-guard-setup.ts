/**
 * Vitest setup file (vitest.config.ts `setupFiles`), run in every test worker before its tests: on linux the linker stand-ins
 * (helpers/linker-guard.ts) go first on this worker's PATH once, so every child any test spawns inherits them; after the
 * worker's tests, /dev/null must still be a character device or the worker fails loudly. Nothing of that happens on win32 and
 * darwin. On every system a file ends only when the parts it asked for with import() are there: on a slow machine one that
 * came later failed the run after its last test.
 */
import { afterAll, vi } from "vitest";
import { assertDevNullIsDevice, installLinkerGuard, uninstallLinkerGuard } from "./dev-null-guard";

installLinkerGuard();
// A limited or unreachable source is asked again after a pause (pin-resolver); a test never waits for it.
process.env["FRIDAY_RETRY_PAUSE_MS"] ??= "0";
afterAll(() => {
  try {
    assertDevNullIsDevice();
  } finally {
    uninstallLinkerGuard();
  }
});
afterAll(() => vi.dynamicImportSettled());
