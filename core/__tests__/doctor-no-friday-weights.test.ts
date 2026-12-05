/**
 * Owner order: FRIDAY weight packs (Core, Recall, Brain, Memory, Voice weights) are never downloaded, assembled,
 * verified or repaired by Setup, Doctor or the build. They stay on the Install Manager package and the Models page.
 * Doctor and the environment check therefore carry no row, phase or repair command for them.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");
const probes = require_("../../scripts/doctor-probes.cjs");
const engine = require_("../../scripts/doctor-fix.cjs");

describe("Doctor and the environment check know no FRIDAY weight pack", () => {
  it("the probes export no Core or weights row builder, repair command or phase", () => {
    for (const name of ["coreRows", "weightsRows", "CORE_REPAIR", "OPTIONAL_WEIGHTS_WANT"])
      expect(probes[name]).toBeUndefined();
    for (const list of [probes.PHASES, probes.REPAIR_PHASES]) {
      expect(list).not.toContain("core");
      expect(list).not.toContain("weights");
    }
  });

  it("no phase command and no catalogue entry runs --core or --phase weights", () => {
    for (const phase of probes.PHASES)
      expect(probes.phaseCommand(phase, { win: true })).not.toMatch(/--core|--phase weights/);
    for (const entry of engine.CATALOGUE) {
      const row = { name: "x", ok: false, required: true, phase: "core" };
      expect(entry.matches(row) && entry.id === "models").toBe(false);
    }
  });

  it("the scripts never build a FRIDAY Core, Recall or weights row nor name the repair", () => {
    for (const file of [
      "scripts/doctor.cjs",
      "scripts/doctor-fix.cjs",
      "scripts/doctor-probes.cjs",
      "scripts/check-environment.cjs",
    ]) {
      const text = read(file);
      expect(text, file).not.toMatch(
        /prefetch-models\.cjs --core|--phase weights|--verify-weights/,
      );
      expect(text, file).not.toMatch(/FRIDAY (Core|Recall|Brain|Memory|Voice) (weights|embedder)/);
    }
  });
});
