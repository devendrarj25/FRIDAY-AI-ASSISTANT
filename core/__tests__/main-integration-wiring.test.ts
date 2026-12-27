import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const main = readFileSync("electron/main.cjs", "utf8");

describe("main process wiring of the runner manager, QoS, graphics record and thread yield", () => {
  it("builds the runner manager once, joins the capability wiring, the status and the Doctor", () => {
    expect(main).toContain("runners: () => runnerManager");
    expect(main).toContain("runners: capabilities?.runners ?? null");
    expect(main).toContain("await runnersNow().doctorRows()");
    expect(main).toContain('id: "runner-registry"');
    expect(main).toMatch(/governor\?\.status\(\)\.halted\) void runnerManager\.halt\(/);
  });

  it("opts FRIDAY processes out of EcoQoS once, at idle, on Windows only", () => {
    expect(main).toContain('id: "ecoqos-opt-out"');
    expect(main).toMatch(/process\.platform !== "win32" \|\| !qos\.enabled\(\)/);
  });

  it("persists the graphics record and feeds the thread yield from the governor tick", () => {
    expect(main).toContain("gpuStatus.writeStatus(paths.root(), report)");
    expect(main).toContain("inferenceYield.update({");
    expect(main).toContain("inferenceYield.track(pid");
    // The ear leaves the background while Auto has the microphone, and goes back to it afterwards.
    expect(main).toMatch(/EAR_ROLES\.has\(role\)\) inferenceYield\.setRole\(pid, "foreground"\)/);
    expect(main).toMatch(/priority\.setVoiceLive\(earLive\);/);
    expect(main).toMatch(/for \(const pid of moved\) inferenceYield\.setRole\(pid, "background"\)/);
  });

  it("gives the speech stack the cores of a brain that computes on the graphics card, and follows it when it moves", () => {
    expect(main).toMatch(/llmOn: chatComputesOn\(hardware\)/);
    expect(main).toMatch(/placementOf\(fit\);\s*noteChatPlacement\(placement\);/);
    expect(main).toMatch(/exportCoreBudget\(lastHardware\);\s*stt\.noteVoiceCores\?\.\(\);/);
    // A figure the owner set himself is never replaced.
    expect(main).toMatch(/process\.env\[key\] === ownCoreBudget\.get\(key\)/);
  });

  it("gives the Core launch the PC facts and awaits the registry on the user-started probes", () => {
    expect(main).toContain("engine: { facts: routingHardwareFacts() }");
    expect(main).toContain("facts: () => routingHardwareFacts(),");
    expect(main).toContain("discoverLocalBuildsAsync");
  });
});
