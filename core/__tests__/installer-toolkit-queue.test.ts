/**
 * The Install Manager's "install toolkit" button queues what setup would install on this PC, not more:
 * a row with a fit the engine cannot measure waits for the setup plan, a row the scan marked unsupported
 * (Windows Sandbox on Home) is left out, and MinGit is queued only when the machine Git is missing.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function desktopInstaller() {
  vi.stubGlobal("window", {
    addEventListener: () => {},
    removeEventListener: () => {},
    friday: { isDesktop: true, detectTools: async () => ({ tools: [] }) },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
  });
  const { installer } = await import("../../src/lib/friday/installer-engine");
  installer.state.bridge = "desktop";
  return installer;
}

const queued = (installer: Awaited<ReturnType<typeof desktopInstaller>>) =>
  installer.getSnapshot().jobs.map((job) => job.pkg);

describe("installToolkit parity with setup", () => {
  it("does not queue the CUDA Toolkit, a setup-less Install Manager row, on a PC with an NVIDIA driver", async () => {
    const installer = await desktopInstaller();
    installer.state.probed = ["NVIDIA Driver"];
    installer.state.installed["NVIDIA Driver"] = "610.88";
    installer.installToolkit();
    expect(queued(installer)).not.toContain("CUDA Toolkit");
    installer.installToolkit({ optional: true });
    expect(queued(installer)).not.toContain("CUDA Toolkit");
  });

  it("leaves a row with a memory, disk or graphics fit to the setup plan, which measures this PC", async () => {
    const installer = await desktopInstaller();
    installer.installToolkit();
    for (const id of ["LibreOffice", "OpenJDK (Temurin)", "Go", "Playwright browsers"])
      expect(queued(installer), id).not.toContain(id);
    expect(queued(installer)).toContain("ripgrep");
  });

  it("leaves out a row the scan marked unsupported on this Windows edition", async () => {
    const installer = await desktopInstaller();
    const row = "Sandbox runner (Windows Sandbox)";
    installer.state.probed = [row];
    installer.state.probe[row] = { status: "Manual", unsupported: true } as never;
    installer.installToolkit();
    expect(queued(installer)).not.toContain(row);
  });

  it("queues MinGit only when the machine Git is missing, and after Git", async () => {
    const installer = await desktopInstaller();
    installer.state.probed = ["Git", "MinGit"];
    installer.state.installed["Git"] = "2.50.0";
    installer.installToolkit();
    expect(queued(installer)).not.toContain("MinGit");
  });

  it("queues MinGit behind Git when Git is not installed", async () => {
    const installer = await desktopInstaller();
    installer.state.probed = ["Git", "MinGit"];
    installer.state.installed["Git"] = null;
    installer.installToolkit();
    const order = queued(installer);
    expect(order).toContain("MinGit");
    expect(order.indexOf("Git")).toBeLessThan(order.indexOf("MinGit"));
  });
});
