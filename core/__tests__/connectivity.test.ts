/**
 * The wiring guard.
 *
 * These tests are what keeps FRIDAY connected as she grows: add an IPC handler
 * without exposing it, a kernel method nobody calls, or a route nobody can
 * reach, and the suite fails here instead of shipping a dead button.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "..", "..");
const connectivity = require_(path.join(ROOT, "electron", "connectivity.cjs"));

const graph = connectivity.buildGraph(ROOT);

describe("connectivity graph", () => {
  it("derives a graph from real project files", () => {
    expect(graph.summary.ipc).toBeGreaterThan(100);
    expect(graph.summary.pages).toBeGreaterThan(10);
    expect(graph.summary.kernelMethods).toBeGreaterThan(20);
    expect(graph.summary.capabilityTrees).toBeGreaterThan(5);
  });

  it("exposes every IPC handler through the preload bridge", () => {
    const missing = graph.issues.filter((i: { kind: string }) => i.kind === "ipc");
    expect(missing.map((i: { id: string }) => i.id)).toEqual([]);
  });

  it("has a caller for every kernel bridge method", () => {
    const orphans = graph.kernel.methods
      .filter((m: { callers: string[] }) => m.callers.length === 0)
      .map((m: { id: string }) => m.id);
    expect(orphans).toEqual([]);
  });

  it("keeps the typed kernel client in sync with the kernel dispatch", async () => {
    const { KERNEL_METHODS } = await import("../../src/lib/friday/kernel-api");
    const declared = new Set<string>(KERNEL_METHODS as readonly string[]);
    const missing = graph.kernel.methods
      .map((m: { id: string }) => m.id)
      .filter((id: string) => !declared.has(id));
    // Three are asked by the main process alone (what the voice brain reads ahead, where llama.cpp serves, what the
    // paid calls used): no window may call them, and nothing else may be left out here.
    const mainOnly = ["chat.prime", "runner.sync", "billing.uses"];
    expect(missing.filter((id: string) => !mainOnly.includes(id))).toEqual([]);
    const { isAllowedKernelMethod } = require_(path.join(ROOT, "electron", "kernel-methods.cjs"));
    for (const id of mainOnly) expect(isAllowedKernelMethod(id), id).toBe(false);
  });

  it("reports no broken links", () => {
    const errors = graph.issues.filter((i: { severity: string }) => i.severity === "error");
    expect(errors).toEqual([]);
  });

  it("a link that names a tab or a filter points at its page, and a watched channel is heard", () => {
    const missing = graph.issues.filter((i: { kind: string }) => i.kind === "route");
    expect(missing).toEqual([]);
    // Pages with a way to them, never more than there are.
    expect(graph.summary.navEntries).toBeLessThanOrEqual(graph.summary.pages);
    expect(graph.issues.map((i: { id: string }) => i.id)).not.toContain("telemetry:log-batch");
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-links-"));
    try {
      fs.mkdirSync(path.join(root, "src/routes"), { recursive: true });
      fs.writeFileSync(
        path.join(root, "src/routes/index.tsx"),
        'const a = { to: "/?tab=x" }; const b = { to: "/gone?tab=x" };',
      );
      const small = connectivity.buildGraph(root);
      const lost = small.issues.filter((i: { kind: string }) => i.kind === "route");
      expect(lost.map((i: { id: string }) => i.id)).toEqual(["/gone"]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("ConnectivityPanel refreshes the singleton store, not a second dynamic import", () => {
    const src = fs.readFileSync(
      path.join(ROOT, "src/components/friday/ConnectivityPanel.tsx"),
      "utf8",
    );
    expect(src).toMatch(/connectivity\.refresh/);
    expect(src).not.toMatch(/await import\(/);
  });
});
