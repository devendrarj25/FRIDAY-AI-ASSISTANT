/**
 * FRIDAY · what the kernel loads on demand: modules (manifest-only boot, `module.sync` from the desktop), the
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

describe("kernel modules load on demand", () => {
  const modules = read("kernel/modules.py");

  it("boot registers manifests and imports no module code", () => {
    const loadAll = modules.slice(modules.indexOf("def load_all"), modules.indexOf("def _load("));
    expect(loadAll).not.toContain("self._load(");
    expect(loadAll).not.toContain("exec_module");
  });

  it("a manifest without an enabled key is off", () => {
    expect(modules).toContain('m.get("enabled", False) is True');
    expect(modules).not.toContain('manifest.get("enabled", True)');
  });

  it("the kernel sweeps idle modules and the tuned embedder from one timer", () => {
    const main = read("kernel/main.py");
    expect(main).toContain("modules.sweep()");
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
