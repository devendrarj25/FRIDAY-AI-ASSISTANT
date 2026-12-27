/**
 * Auto mode shows a microphone fault through plainFaultLine with the real microphone class and the retry flag, so the
 * corrected text reaches the screen. Source-pinned: every call site passes the context.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (file: string) =>
  readFileSync(resolve(import.meta.dirname, "../../src/components/friday", file), "utf8").replace(
    /\r\n/g,
    "\n",
  );
const source = read("AutoMode.tsx");
/** The status word under the graphic, and the context itself, stand in the frame both modes share. */
const frame = read("main-frame.tsx");

describe("AutoMode fault lines", () => {
  const calls = `${source}${frame}`.match(/plainFaultLine\([^()]*(?:\([^()]*\))?[^()]*\)/g) ?? [];
  // The mic chip (one line for its name and its text), the fault line of the notice row and the line it is compared
  // with, the transcript's empty state, and the status word under the graphic.
  it("has the five call sites and each passes the fault context", () => {
    expect(calls).toHaveLength(5);
    for (const call of calls) expect(call).toContain("faultContext(voice)");
  });
  it("the mic chip's accessible name and its text are the same one fault line", () => {
    expect(source).toContain(
      "const micLine = plainFaultLine(voice.status, faultLang, faultContext(voice));",
    );
    const chip = source.slice(
      source.indexOf("voice-mic-chip") - 400,
      source.indexOf("voice-mic-chip") + 800,
    );
    expect(chip).toContain("aria-label={`Microphone ${micState(voice)}: ${micLine}`}");
    expect(chip).toContain("{micLine}");
    expect(chip).not.toContain("plainFaultLine(");
  });
  it("the context carries the microphone class and the retry flag from the real state", () => {
    const fn = frame.slice(frame.indexOf("function faultContext"));
    expect(fn.slice(0, 500)).toContain("voice.mic.state");
    expect(fn.slice(0, 500)).toContain("micState");
    expect(fn.slice(0, 500)).toContain("healing");
    expect(fn.slice(0, 500)).toContain('state !== "available"');
  });
});
