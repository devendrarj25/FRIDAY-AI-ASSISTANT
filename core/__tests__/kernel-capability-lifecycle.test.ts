/**
 * FRIDAY · what the kernel loads on demand: the list of modules (manifests only, `module.sync` from the desktop), the
 * embedder and the model keep_alive table. The Python behaviour is in kernel/tests (test_modules_lazy.py,
 * test_capability_ttl.py, test_embedder.py, test_router_keep_alive.py, test_router_parallel_cleanup.py); this file
 * pins the desktop-side contract those tests rely on.
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const { KERNEL_METHODS, isAllowedKernelMethod } = require(
  path.join(ROOT, "electron/kernel-methods.cjs"),
) as {
  KERNEL_METHODS: string[];
  isAllowedKernelMethod: (method: string) => boolean;
};
const { KERNEL_CLASS } = require(path.join(ROOT, "electron/ipc-budget-table.cjs")) as {
  KERNEL_CLASS: Record<string, string>;
};

describe("module.sync", () => {
  it("is on the renderer allowlist, the typed client, the budget table and the kernel dispatch", () => {
    expect(KERNEL_METHODS).toContain("module.sync");
    expect(isAllowedKernelMethod("module.sync")).toBe(true);
    expect(KERNEL_CLASS["module.sync"]).toBe("quick");
    const client = read("src/lib/friday/kernel-api.ts");
    expect(client.slice(client.indexOf("KERNEL_METHODS"))).toContain('"module.sync"');
    expect(client).toContain('call<Record<string, unknown>>("module.sync"');
    expect(read("kernel/main.py")).toContain('if method == "module.sync":');
  });

  it("is not a read a paired phone may run", () => {
    const main = read("kernel/main.py");
    const reads = main.slice(main.indexOf("COMPANION_READS = {"));
    expect(reads.slice(0, reads.indexOf("}"))).not.toContain("module.sync");
  });
});

describe("what the kernel holds and loads", () => {
  const modules = read("kernel/modules.py");

  it("the kernel lists modules and never imports the code of one", () => {
    expect(modules).toContain("def load_all");
    expect(modules).not.toContain("exec_module");
    expect(modules).not.toContain("importlib");
  });

  it("a manifest without an enabled key is off", () => {
    expect(modules).toContain('m.get("enabled", False) is True');
    expect(modules).not.toContain('manifest.get("enabled", True)');
  });

  it("the kernel sweeps the tuned embedder from one timer", () => {
    const main = read("kernel/main.py");
    expect(main).toContain("embedder.sweep_loaded()");
    expect(main).toContain("sweeper.cancel()");
  });
});

describe("one keep_alive table", () => {
  it("the kernel reads the same keepAliveByClass key in chat-tiers.json that the plan records", () => {
    const router = read("kernel/router.py");
    expect(router).toContain('"keepAliveByClass"');
    expect(router).toContain("FRIDAY_OLLAMA_KEEP_ALIVE");
    expect(read("kernel/embedder.py")).toContain('"keep_alive": _embed_keep_alive()');
  });
});
