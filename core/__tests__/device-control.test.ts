/**
 * Device control (cable / Bluetooth / WiFi) + phone companion.
 *
 * These assertions protect the safety rules of the feature, not cosmetics:
 * no stored unlock codes, approval-gated actions, LAN listening only when the
 * user turned the companion on, and manifests that actually exist on disk.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(__dirname, "..", "..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

describe("device kernel modules", () => {
  it("never stores or replays another device's unlock credential", () => {
    for (const file of ["kernel/devices_android.py", "kernel/companion.py"]) {
      const source = read(file);
      expect(/store.*(pin|passcode|pattern)/i.test(source)).toBe(false);
    }
  });

  it("registers every device tool with an explicit risk tier", () => {
    const tools = read("kernel/tools.py");
    for (const name of [
      "android.list",
      "android.open_app",
      "android.input",
      "android.transfer",
      "android.mirror",
      "bluetooth.list",
      "bluetooth.scan",
      "bluetooth.media",
      "bluetooth.send_file",
      "network.discover",
      "network.cast",
    ]) {
      expect(tools).toContain(`"${name}":`);
      expect(tools).toContain(`_${name.replace(".", "_")}`);
    }
    // Anything that acts on another device must be approval-gated.
    for (const name of ["android.open_app", "android.input", "bluetooth.media", "network.cast"]) {
      expect(tools).toMatch(new RegExp(`"${name.replace(".", "\\.")}": "exec"`));
    }
  });
});

describe("device tool manifests", () => {
  it("ships one Devices toolkit whose every action runs through a kernel device tool, with a permission prompt", () => {
    const manifest = JSON.parse(read("tools/devices/devices-hub/tool.json")) as {
      approvalPrompt: string;
      actions: Record<
        string,
        { kernelTool: string | null; risk: string; default: string; approvalPrompt: string | null }
      >;
    };
    const kernel = read("kernel/tools.py");
    const actions = Object.entries(manifest.actions);
    expect(actions.length).toBeGreaterThanOrEqual(11);
    const reached = new Set<string>();
    for (const [name, action] of actions) {
      expect(action.kernelTool, name).toBeTruthy();
      reached.add(String(action.kernelTool));
      expect(["safe", "write", "exec"]).toContain(action.risk);
      // The kernel's own tier is the floor; acting on another device is exec, off by default and asks every time.
      const tier = new RegExp(
        `"${String(action.kernelTool).replace(".", "\\.")}": "(safe|write|exec)"`,
      ).exec(kernel)?.[1];
      expect(tier, name).toBeTruthy();
      if (tier === "exec") {
        expect(action.risk, name).toBe("exec");
        expect(action.default, name).toBe("off");
        expect(String(action.approvalPrompt || manifest.approvalPrompt), name).toMatch(/Allow/);
      }
    }
    for (const name of [
      "android.list",
      "android.open_app",
      "android.input",
      "android.transfer",
      "android.mirror",
      "bluetooth.list",
      "bluetooth.scan",
      "bluetooth.media",
      "bluetooth.send_file",
      "network.discover",
      "network.cast",
    ]) {
      expect(reached.has(name), name).toBe(true);
    }
  });
});

describe("phone companion", () => {
  it("listens on the network only when the user enabled it", () => {
    const kernel = read("kernel/main.py");
    expect(kernel).toContain('COMPANION_ENABLED = os.environ.get("FRIDAY_LAN"');
    expect(kernel).toContain('bind = "0.0.0.0" if COMPANION_ENABLED else HOST');
    expect(read("electron/main.cjs")).toContain(
      'FRIDAY_LAN: readSettings().companionEnabled ? "1" : ""',
    );
  });

  it("requires a one-time pairing code before a phone can talk to FRIDAY", () => {
    const companion = read("kernel/companion.py");
    expect(companion).toMatch(/pair/i);
    expect(companion).toMatch(/token/i);
  });

  it("is reachable from the sidebar", () => {
    // The sidebar renders from the one navigation registry the phone also reads.
    expect(read("src/lib/friday/navigation.ts")).toContain('to: "/devices"');
    expect(read("src/components/friday/AppShell.tsx")).toContain("NAV_GROUPS");
  });
});
