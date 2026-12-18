/**
 * The old Live Status panel is split into three blocks that each own their part: Router health (Chat), Voice stack
 * (Voice) and Usage and spend (Limits). Every label it had is still on the page exactly once, the transfer queue and
 * the activity log exist only inside the Activity popover, and nothing imports the old file.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { modelsFiles } from "./helpers/models-sources";

const root = path.resolve(import.meta.dirname, "../..");
const MODELS = "src/components/friday/models";
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const occurrences = (haystack: string, needle: string) => haystack.split(needle).length - 1;

/** The source of every Models file that is not a test, minus comments, so a label counts where it is drawn. */
const page = () =>
  modelsFiles()
    .map((file) =>
      read(file)
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/^\s*\/\/.*$/gm, ""),
    )
    .join("\n");

describe("live panel split", () => {
  it("the old ModelsLivePanel file is gone and nothing imports it", () => {
    expect(existsSync(path.join(root, "src/components/friday/ModelsLivePanel.tsx"))).toBe(false);
    expect(page()).not.toContain("ModelsLivePanel");
  });

  it("each part lives in the block that owns it", () => {
    expect(read(`${MODELS}/RouterHealth.tsx`)).toContain('title="Router"');
    expect(read(`${MODELS}/RouterHealth.tsx`)).toContain('title="Last models tried"');
    expect(read(`${MODELS}/RouterHealth.tsx`)).toContain('title="Model status"');
    expect(read(`${MODELS}/RouterHealth.tsx`)).toContain("Send one test request");
    expect(read(`${MODELS}/VoiceStackLive.tsx`)).toContain('title="Voice stack (live)"');
    expect(read(`${MODELS}/VoiceStackLive.tsx`)).toContain("voiceStackLines(");
    expect(read(`${MODELS}/UsageSpend.tsx`)).toContain('title="Usage and spend"');
    expect(read(`${MODELS}/UsageSpend.tsx`)).toContain("modelLive.reset()");
  });

  it("every old control label appears once", () => {
    const source = page();
    for (const label of [
      'title="Reset all usage counts"',
      'title="Send one test request"',
      'title="Re-read the voice state"',
      "No model has been used yet",
      "Tokens today",
      "Cooling / quarantined",
    ]) {
      expect(occurrences(source, label), label).toBe(1);
    }
  });

  it("the sections mount the real blocks", () => {
    expect(read(`${MODELS}/ChatSection.tsx`)).toContain("health: <RouterHealth />");
    expect(read(`${MODELS}/VoiceSection.tsx`)).toContain("stack: <VoiceStackLive />");
    expect(read(`${MODELS}/LimitsSection.tsx`)).toContain("usage: <UsageSpend />");
  });

  it("the transfer queue and the activity log exist only in the Activity popover", () => {
    const source = page();
    expect(occurrences(source, "<TransferQueue")).toBe(1);
    expect(occurrences(source, "<ActivityLog")).toBe(1);
    const popover = read(`${MODELS}/ActivityPopover.tsx`);
    expect(popover).toContain("<TransferQueue");
    expect(popover).toContain("<ActivityLog");
    for (const label of ["Pause keeps the partial file", "Cancel download", "Resume"]) {
      expect(read(`${MODELS}/blocks/TransferQueue.tsx`)).toContain(label);
    }
  });
});
