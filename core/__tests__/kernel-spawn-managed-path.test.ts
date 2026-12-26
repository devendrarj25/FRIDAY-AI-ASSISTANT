/**
 * The first kernel start already sees the Program Files tools (Tesseract, FFmpeg, Git) and what the registry holds
 * (PATH, CUDA_PATH ...): the PC's environment and the managed folders are applied to this process before the kernel is
 * spawned, the way the Install Manager does after an install, within a bounded wait.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const main = readFileSync("electron/main.cjs", "utf8");

describe("kernel spawn PATH", () => {
  it("applies the PC's PATH and the managed folders before the kernel process is spawned, and a failure never stops the boot", () => {
    const spawnAt = main.indexOf("kernel = spawn(python, [...pythonPrefix, entry]");
    expect(spawnAt).toBeGreaterThan(0);
    const before = main.slice(
      main.lastIndexOf("kernelInstanceId = crypto.randomUUID();", spawnAt),
      spawnAt,
    );
    // The registry read is awaited for 1.5 s at most; refreshProcessPathWithin applies the managed folders itself when
    // the read is late (core/__tests__/pc-programs-env.test.ts).
    expect(before).toContain("await toolchain.refreshProcessPathWithin(root, 1500)");
    const call = before.indexOf("await toolchain.refreshProcessPathWithin(root, 1500)");
    expect(before.slice(Math.max(0, call - 20), call)).toMatch(/try \{\s*$/);
    expect(before.slice(call)).toMatch(/\}\s*catch/);
    // The spawn env copies process.env after that call, so the kernel inherits the new PATH.
    expect(main.slice(spawnAt, spawnAt + 120)).toContain("env: {");
    // Without another program's PYTHONHOME or PYTHONPATH (electron/python-places.cjs isolatedPythonEnv); PATH stays.
    expect(main.slice(spawnAt, spawnAt + 200)).toContain("isolatedPythonEnv(process.env)");
  });
});
