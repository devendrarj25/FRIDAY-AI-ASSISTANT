/**
 * The main process wires the live performance rules in one place each (source contracts: main.cjs is not run here).
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "..", "..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
const main = read("electron/main.cjs");
const preload = read("electron/preload.cjs");

describe("the live sampler and the page's frames", () => {
  it("the system sampler follows the window's visibility, and starts from its current state", () => {
    expect(main).toMatch(
      /visibility\.onChange\(\(payload\) => \{\s*systemMonitor\.setActive\(payload\.active\);/,
    );
    expect(main).toContain("systemMonitor.setActive(visibility.isActive());");
  });

  it("the network counters follow the page's tier through one cadence reader", () => {
    expect(main).toContain("systemMonitor.setNetCadence(() => perfCadenceNow().netMs);");
    expect(main).toMatch(/cadenceFor\(pageFrames\.cadenceTier\(sentPerfProfile\?\.tier\)\)/);
  });

  it("the heartbeat carries the page's frame sample, strictly parsed in main, and the governor reads it fresh", () => {
    expect(preload).toContain("dataset?.fridayFrames");
    expect(preload).toMatch(/invoke\("watchdog:beat", frames\)/);
    expect(main).toMatch(
      /ipcMain\.handle\("watchdog:beat", \(_e, frames\) => \{[\s\S]*?pageFrames\.accept\(frames\)/,
    );
    expect(main).toContain("droppedPct: visibility.isActive() ? pageFrames.droppedPct() : 0,");
    expect(read("electron/ipc-budget-table.cjs")).toContain('"watchdog:beat": "quick"');
  });
});

describe("the process list, EcoQoS and the thread budget", () => {
  it("every reader shares one app-metrics cache; only the pressure monitor reads fresh", () => {
    const code = main.split("\n").filter((line) => !line.trim().startsWith("//"));
    expect(code.filter((line) => line.includes("app.getAppMetrics()"))).toHaveLength(1);
    expect(main).toContain("getMetrics: () => appMetricsCached(),");
    expect(main).toContain("getMetrics: () => appMetricsCached(0),");
  });

  it("one EcoQoS manager serves the run, and it is asked again when a process died, Auto listens or the window returns", () => {
    expect(main).toContain("qosManager ??= qos.createQosManager(");
    expect(main).not.toMatch(/\.createQosManager\(\{ log: \(line\) => log\(line\) \}\)\s*\.apply/);
    expect(main).toMatch(/app\.on\("child-process-gone"[\s\S]*?scheduleQos\(4000\)/);
    expect(main).toMatch(/autoListening && !autoWasListening\) scheduleQos\(\)/);
    expect(main).toMatch(/if \(payload\.active\) scheduleQos\(\)/);
    expect(main).toContain('role: "audio"');
  });

  it("the scheduler's own limits follow the tier, and the kernel gets the live budget file", () => {
    expect(main).toMatch(
      /function applyPcTier\(tier\) \{\s*scheduler\.setTier\(tier\);\s*applyPcConstraints\(\);/,
    );
    expect(main).toContain("FRIDAY_RUNTIME_BUDGET: runtimeBudgetFile(),");
    expect(main).toContain("currentPlan({ spawn: true }).threads");
    expect(main).toMatch(
      /pressureMonitor\.onChange\(\(snapshot\) => \{[\s\S]*?publishRuntimeBudget\(\);/,
    );
  });

  it("downloads read the line speed the governor learned", () => {
    expect(main).toContain(
      'require("./download-safety.cjs").setLineSpeedReader(() => (governor ? governor.lineBps() : 0));',
    );
  });
});
