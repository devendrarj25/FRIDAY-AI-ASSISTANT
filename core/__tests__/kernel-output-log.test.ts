import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "../..");
const bind = require_(path.join(root, "electron/kernel-bind.cjs"));
const harness = require_(path.join(root, "scripts/readiness-test.cjs")) as {
  launchFailureLines: (label: string, result: unknown, count?: number) => string[];
  restartReportLine: (second: unknown, first: unknown) => string;
};
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "friday-kernel-log-"));

describe("the kernel's own output is kept and shown", () => {
  it("writes one file per start under <root>/logs and reads the tail back", () => {
    const dir = tmp();
    const file = bind.startKernelOutput(dir, "[launcher] start: python main.py");
    expect(file).toBe(path.join(dir, "logs", "kernel-output.log"));
    bind.appendKernelOutput(dir, "line one\nTraceback (most recent call last):\n");
    bind.appendKernelOutput(dir, "ModuleNotFoundError: No module named 'x'\n");
    expect(bind.tailKernelOutput(dir, 2)).toEqual([
      "Traceback (most recent call last):",
      "ModuleNotFoundError: No module named 'x'",
    ]);
    // A new start begins the file again.
    bind.startKernelOutput(dir, "[launcher] start again");
    expect(bind.tailKernelOutput(dir)).toEqual(["[launcher] start again"]);
  });

  it("keeps the file under its cap, newest text last, and hides secrets", () => {
    const dir = tmp();
    bind.startKernelOutput(dir, "header");
    const chunk = `${"x".repeat(1000)}\n`;
    for (let i = 0; i < 400; i += 1) bind.appendKernelOutput(dir, chunk);
    bind.appendKernelOutput(dir, "last line api_key=abc123\n");
    const size = fs.statSync(bind.kernelOutputFile(dir)).size;
    expect(size).toBeLessThanOrEqual(bind.KERNEL_OUTPUT_MAX_BYTES + 2000);
    expect(bind.tailKernelOutput(dir, 1)).toEqual(["last line api_key=[redacted]"]);
  });

  it("never throws without a folder, a file or a writable disk", () => {
    expect(bind.tailKernelOutput("", 5)).toEqual([]);
    expect(bind.tailKernelOutput(path.join(tmp(), "missing"), 5)).toEqual([]);
    expect(() => bind.appendKernelOutput("", "text")).not.toThrow();
    expect(bind.startKernelOutput("", "h")).toBe("");
    const broken = {
      mkdirSync() {
        throw new Error("read-only");
      },
      writeFileSync() {
        throw new Error("read-only");
      },
    };
    expect(bind.startKernelOutput("/x", "h", broken)).toBe("");
  });

  it("the readiness console group prints the kernel process output, and says when there is none", () => {
    const lines = harness.launchFailureLines("launch 1", {
      exitCode: 1,
      output: "Error occurred in handler for 'kernel:rpc'",
      kernelLog: ["[launcher] start: python", "ImportError: DLL load failed"],
    });
    const text = lines.join("\n");
    expect(text).toContain("kernel process output (kernel-output.log, last 2 lines)");
    expect(text).toContain("ImportError: DLL load failed");
    expect(text.indexOf("kernel:rpc")).toBeLessThan(text.indexOf("ImportError: DLL load failed"));
    expect(lines[lines.length - 1]).toBe("::endgroup::");
    const none = harness.launchFailureLines("launch 1", { exitCode: 1, output: "x" }).join("\n");
    expect(none).toContain("kernel process output: none");
  });

  it("the restart line leads with the kernel's own last lines", () => {
    const line = harness.restartReportLine(
      {
        stages: [{ name: "KERNEL", ok: false, detail: "kernel did not answer /health" }],
        output: "Error occurred in handler for 'kernel:rpc'",
        kernelLog: ["[launcher] spawned pid 44", 'File "main.py", line 1', "ImportError: boom"],
        exitCode: 1,
      },
      { kernelLog: [] },
    );
    expect(line).toContain("kernel log: ");
    expect(line).toContain("ImportError: boom");
    expect(line).toContain("python import error");
  });

  it("the app writes the log, arms the stack dump in a readiness run, and the stage carries the tail", () => {
    const main = read("electron/main.cjs");
    expect(main).toContain("kernelBind.startKernelOutput(");
    // Kernel text reaches the file through the buffer (one asynchronous append per flush), launcher notes through it too.
    expect(main).toContain("kernelBind.createKernelOutputBuffer({");
    expect(main).toContain("kernelOut.push(level, text)");
    expect(main).toContain("noteLauncher(");
    expect(main).toContain("kernel exited: code");
    expect(main).toContain('PYTHONUNBUFFERED: "1"');
    expect(main).toContain('PYTHONFAULTHANDLER: "1"');
    expect(main).toMatch(
      /process\.env\.FRIDAY_READINESS === "1" \? \{ FRIDAY_KERNEL_HANG_DUMP: "40" \} : \{\}/,
    );
    expect(
      main.match(/kernelOutput: \(\) => kernelBind\.tailKernelOutput\(paths\.root\(\), 6\)/g),
    ).toHaveLength(2);
    const ready = read("electron/readiness.cjs");
    expect(ready).toContain("[kernel output: ");
    expect(read("scripts/readiness-test.cjs")).toContain("kernelLog: { first:");
    expect(read("kernel/main.py")).toContain("boot_hang_dump.disarm()");
  });
});
