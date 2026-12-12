import { defineConfig, mergeConfig, type ConfigEnv, type UserConfig } from "vitest/config";
import web from "./vite.config.ts";

// The web build config stays the base (plugins, the @ alias). The one addition is the per-worker
// setup that keeps a child process of a test from deleting /dev/null, and the win32 retry for recursive removals (core/__tests__/helpers).
export default defineConfig(async (env: ConfigEnv) => {
  const base: UserConfig = typeof web === "function" ? await web(env) : await web;
  return mergeConfig(
    base,
    defineConfig({
      test: {
        setupFiles: [
          "./core/__tests__/helpers/dev-null-guard-setup.ts",
          "./core/__tests__/helpers/windows-rm-retry-setup.ts",
        ],
      },
    }),
  );
});
