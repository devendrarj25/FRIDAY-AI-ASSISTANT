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

  it("the slot is the governor's background model-load lane, with a deadline so a lost release never holds it", () => {
    expect(main).toMatch(/loadLeases\.runLoad\(\s*"background"/);
    expect(main).toContain("deadlineMs: KERNEL_LEASE_DEADLINE_MS");
  });

  it("the speech worker is told the governor leased its memory", () => {
    expect(read("electron/stt.cjs")).toContain('FRIDAY_GOVERNED: loadLeases ? "1" : "0"');
  });
});
