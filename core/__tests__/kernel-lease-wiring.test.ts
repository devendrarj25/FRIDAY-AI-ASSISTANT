import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(join(__dirname, "..", "..", path), "utf8");

describe("the kernel asks the app governor before it loads a model", () => {
  const main = read("electron/main.cjs");
  const kernel = read("kernel/main.py");

  it("the kernel's embed request and the app's handler speak the same two messages", () => {
    expect(kernel).toContain('"governor.lease.ask"');
    expect(kernel).toContain('"governor.lease.release"');
    expect(kernel).toContain('incoming == "governor.lease.decide"');
    expect(main).toContain('message.type === "governor.lease.ask"');
    expect(main).toContain('message.type === "governor.lease.release"');
    expect(main).toContain('method: "governor.lease.decide"');
  });

  it("the admission is the governor's background model-load lane, bounded and freed at once (an embed holds no slot)", () => {
    expect(main).toContain('const lane = data.owner === "chat" ? "chat" : "background";');
    expect(main).toMatch(/loadLeases\.runLoad\(\s*lane,/);
    expect(main).toContain("deadlineMs: KERNEL_LEASE_DEADLINE_MS");
    expect(main).not.toContain("await held");
  });

  it("the speech worker is told the governor leased its memory", () => {
    expect(read("electron/stt.cjs")).toContain('FRIDAY_GOVERNED: loadLeases ? "1" : "0"');
  });
});
