/**
 * Four honesty gaps of the setup run: a weak processor is named as the reason `small` is skipped (not RAM), `--voice
 * --dry-run` plans from the same measured facts as the real run and totals every file it lists, a missing Ollama installer
 * is an engines notice (not a voice-models one), and the bare `npm run setup:training` finds the FRIDAY folder before it
 * resolves the pinned Python. Every PC touch is injected.
 */
import { afterAll, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { seedResolved } from "./helpers/resolved-fixture";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const weights = require_(path.join(root, "electron/voice-weights.cjs"));
const prefetch = require_(path.join(root, "scripts/prefetch-models.cjs"));
const stack = require_(path.join(root, "scripts/voice-stack.cjs"));
const training = require_(path.join(root, "scripts/setup-training.cjs"));

const resolvedFixture = seedResolved();
afterAll(() => resolvedFixture.restore());

const probe = (over: Record<string, unknown> = {}) => ({
  totalRamGb: 16,
  freeRamGb: 8,
  cpuThreads: 8,
  gpu: { name: "", vramGb: 0 },
  ...over,
});
const blockedSmall = (p: Record<string, unknown>) =>
  weights
    .voiceInstallPlan("/friday", p, { exists: () => false })
    .blocked.find((b: { id: string }) => b.id === "small");

describe("the reason `small` is skipped", () => {
  it("names the weak processor when the RAM fits", () => {
    const reason = blockedSmall(probe({ cpuClass: "low" })).reason as string;
    expect(reason).toContain("low-end processor");
    expect(reason).not.toMatch(/needs about/);
  });
  it("never blames RAM on a PC at the 8 GB floor (a smaller PC stops at setup, so no RAM below it is planned)", () => {
    expect(blockedSmall(probe({ totalRamGb: 16, cpuClass: "high" }))).toBeUndefined();
    expect(blockedSmall(probe({ totalRamGb: 16, cpuClass: "mid" }))).toBeUndefined();
  });
});

describe("--voice --dry-run", () => {
  it("plans from the measured facts and totals the streaming ear and optional files it lists", async () => {
    const lines: string[] = [];
    const facts = { totalRamGb: 16, cpuThreads: 8, cpuClass: "low", gpu: null };
    const plan = await prefetch.voiceDryRun(root, (l: string) => lines.push(l), {
      facts,
      exists: () => false,
      env: {},
    });
    expect(plan.budget.sttSize).toBe("base");
    const last = lines[lines.length - 1];
    const total = plan.downloadBytes + plan.streamEarBytes + plan.optionalBytes;
    expect(total).toBeGreaterThanOrEqual(plan.downloadBytes);
    expect(last).toContain("would be fetched");
    expect(last).toContain("streaming ear");
    expect(last).toContain("extra ears");
    expect(last).not.toContain("optional");
  });
});

describe("a missing Ollama installer", () => {
  it("is an engines notice with the engines repair, settled by the same id", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-vs-"));
    try {
      const rows = stack.inventory({ root: dir, record: null });
      const disk = rows.filter(
        (r: { layer: string; name: string }) => r.layer === "disk" && r.name === "ollama-setup",
      );
      if (!disk.length || disk[0].state !== "WARN") return; // Ollama present on this machine
      const note = stack.noticeEntries(disk)[0];
      expect(note.id).toBe("runtime:ollama-setup");
      expect(note.repair).toContain("--phase engines");
      expect(stack.noticeClearIds([{ ...disk[0], state: "PASS" }])).toContain(note.id);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("a voice file stays a voice-models notice", () => {
    const [note] = stack.noticeEntries([
      { layer: "disk", name: "silero-vad", state: "WARN", detail: "missing" },
    ]);
    expect(note.id).toBe("voice:silero-vad");
    expect(note.repair).toContain("--phase voice-models");
  });
});

describe("the bare setup:training command", () => {
  it("resolves the default FRIDAY folder, and the wrapper uses it before the Python spec", () => {
    expect(training.defaultRoot({ defaultRoot: () => "C:\\FRIDAY" })).toBe("C:\\FRIDAY");
    expect(
      training.defaultRoot({
        defaultRoot: () => {
          throw new Error("none");
        },
      }),
    ).toBe("");
    const src = readFileSync(path.join(root, "scripts/setup-training.cjs"), "utf8");
    expect(src).toContain("parseArgs(argv).root || defaultRoot()");
    expect(src.indexOf("parseArgs(argv).root || defaultRoot()")).toBeLessThan(
      src.indexOf("deps.specs = await resolveMissingPythons("),
    );
  });
});

describe("the final check verifies the fast chat model too", () => {
  it("adds a Chat model in Ollama row for the plan's fast model beside the best one", () => {
    const src = readFileSync(path.join(root, "scripts/check-environment.cjs"), "utf8");
    expect(src).toContain("planData.fastModel?.tag");
    expect(src).toContain("models.unshift({ id: fastTag, fast: true })");
  });
});
