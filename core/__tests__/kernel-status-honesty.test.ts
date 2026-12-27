import { describe, expect, it } from "vitest";
import {
  CORE_MISSES,
  createCoreLive,
  presentDesktopKernelStatus,
} from "../../src/lib/friday/use-kernel-status";
import { kernelStatus as previewStatus } from "../../src/lib/friday/mock";

describe("desktop kernel status is never sample data", () => {
  it("reports not connected instead of a live-looking default host", () => {
    const view = presentDesktopKernelStatus(null, null, null, null);
    expect(view.connected).toBe(false);
    expect(view.host).toBe("not connected");
    expect(view.version).toBe("not connected");
    expect(view.gpu).toBe("not connected");
    expect(view.host).not.toBe(previewStatus.host);
    expect(view.gpu).not.toContain("RTX");
  });

  it("uses the kernel payload only when connected is true", () => {
    const view = presentDesktopKernelStatus(
      {
        connected: true,
        host: "127.0.0.1:8765",
        version: "0.9.1",
        dataDir: "C:\\FRIDAY",
        gpu: "NVIDIA RTX 2000",
      },
      null,
      "C:\\FRIDAY",
      1_000,
      4_000,
    );
    expect(view.connected).toBe(true);
    expect(view.host).toBe("127.0.0.1:8765");
    expect(view.version).toBe("0.9.1");
    expect(view.uptime).toBe("00:00:03");
    expect(view.dataDir).toBe("C:\\FRIDAY");
  });

  it("ignores a payload that does not claim a live connection", () => {
    const view = presentDesktopKernelStatus(
      { host: "127.0.0.1:8765", version: "0.9.1" },
      null,
      null,
      1_000,
    );
    expect(view.connected).toBe(false);
    expect(view.host).toBe("not connected");
    expect(view.version).toBe("not connected");
  });
});

describe("the graphic's own idea of the core", () => {
  it("does not go grey for one late answer, and does after several in a row", () => {
    const core = createCoreLive();
    expect(core.live()).toBe(true);
    for (let i = 1; i < CORE_MISSES; i += 1) expect(core.note("miss")).toBe(true);
    expect(core.unsure()).toBe(true);
    expect(core.note("answer")).toBe(true);
    expect(core.unsure()).toBe(false);
    for (let i = 1; i < CORE_MISSES; i += 1) core.note("miss");
    expect(core.note("miss")).toBe(false);
    expect(core.unsure()).toBe(false);
    expect(core.note("answer")).toBe(true);
  });

  it("goes grey at once when the service says so or has ended", () => {
    const core = createCoreLive();
    expect(core.note("down")).toBe(false);
    // A missing answer after that is no way back.
    expect(core.note("miss")).toBe(false);
    expect(core.note("answer")).toBe(true);
  });
});
