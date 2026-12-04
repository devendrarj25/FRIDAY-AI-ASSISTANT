/**
 * Vitest setup file (vitest.config.ts `setupFiles`), run in every test worker before its tests: on linux the linker stand-ins
 * (helpers/linker-guard.ts) go first on this worker's PATH once, so every child any test spawns inherits them; after the
 * worker's tests, /dev/null must still be a character device or the worker fails loudly. Nothing happens on win32 and darwin.
 */
import { afterAll } from "vitest";
import { assertDevNullIsDevice, installLinkerGuard, uninstallLinkerGuard } from "./dev-null-guard";

installLinkerGuard();
afterAll(() => {
  try {
    assertDevNullIsDevice();
  } finally {
    uninstallLinkerGuard();
  }
});
