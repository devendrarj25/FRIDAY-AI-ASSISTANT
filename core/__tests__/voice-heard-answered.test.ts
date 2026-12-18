/**
 * Which engine heard, answered and spoke is shown plainly: the read-outs are pure, the cloud-to-local brain fallback is
 * said once per cause (never spoken, never repeated), a resting lane and the paid-access wait are legible, and the
 * diagnostics panel and the assistant carry the lines. Nothing here changes a firewall.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  answeredByLine,
  brainFellBackNotice,
  heardByLine,
  waitingPaidLine,
} from "../../src/lib/friday/voice-engine/heard-answered";
import { modeRows } from "../../src/lib/friday/voice-engine/voice-choices";

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

describe("heard by", () => {
  it("says nothing has been heard before the first turn", () => {
    expect(heardByLine(null)).toMatch(/nothing has been heard/);
    expect(heardByLine({ engine: "" })).toMatch(/nothing has been heard/);
  });

  it("names the cloud ear that read a clip, and this PC's ear otherwise", () => {
    expect(heardByLine({ engine: "cloud:openai" })).toMatch(/OpenAI cloud ear/);
    expect(heardByLine({ engine: "faster-whisper" })).toBe("this PC's ear (faster-whisper)");
  });

  it("says why a cloud ear that was asked for did not read the clip", () => {
    const line = heardByLine({
      engine: "faster-whisper",
      cloudTried: { lane: "groq", why: "resting for 60 s after a failure" },
    });
    expect(line).toMatch(/this PC's ear \(faster-whisper\)/);
    expect(line).toMatch(/Groq cloud ear did not read it \(resting for 60 s after a failure\)/);
  });
});

describe("answered by and the brain fallback notice", () => {
  const fellBack = {
    badge: "LOCAL",
    display: "Qwen 9B",
    line: "Gemini failed (rate limit) → Qwen 9B answered",
    chain: [{ display: "Gemini", reason: "rate limit" }],
  };

  it("shows the router's own line", () => {
    expect(answeredByLine(fellBack)).toBe(fellBack.line);
    expect(answeredByLine(null)).toBe("no answer yet");
  });

  it("notices a cloud model that failed and a local one that answered, once per cause", () => {
    const notice = brainFellBackNotice(fellBack);
    expect(notice?.line).toBe("Gemini did not answer (rate limit), so Qwen 9B answered instead.");
    expect(brainFellBackNotice(fellBack)?.cause).toBe(notice?.cause);
    expect(
      brainFellBackNotice({
        ...fellBack,
        chain: [{ display: "Gemini", reason: "bad key" }],
      })?.cause,
    ).not.toBe(notice?.cause);
  });

  it("stays silent when nothing failed, or the answer was not a local one", () => {
    expect(brainFellBackNotice(undefined)).toBeNull();
    expect(brainFellBackNotice({ badge: "LOCAL", display: "Qwen 9B", chain: [] })).toBeNull();
    expect(brainFellBackNotice({ ...fellBack, badge: "FREE" })).toBeNull();
  });
});

describe("waiting for paid access", () => {
  const base = {
    earMode: "cloud",
    speakerMode: "hybrid",
    paidAccess: false,
    waitingPaid: { ear: ["openai", "groq"], speaker: ["elevenlabs"] },
  };

  it("says this PC listens or speaks meanwhile, naming the keyed lanes", () => {
    expect(waitingPaidLine(base, "ear")).toBe(
      "Cloud listening is waiting for paid access (OpenAI, Groq: no free-allowance proof). This PC listens meanwhile.",
    );
    expect(waitingPaidLine(base, "speaker")).toMatch(/Cloud speaking is waiting for paid access/);
  });

  it("is empty with paid access on, in Local or Auto, or with nothing waiting", () => {
    expect(waitingPaidLine({ ...base, paidAccess: true }, "ear")).toBe("");
    expect(waitingPaidLine({ ...base, earMode: "local" }, "ear")).toBe("");
    expect(waitingPaidLine({ ...base, earMode: "auto" }, "ear")).toBe("");
    expect(waitingPaidLine({ ...base, waitingPaid: { ear: [], speaker: [] } }, "ear")).toBe("");
    expect(waitingPaidLine(null, "ear")).toBe("");
  });
});

describe("a resting lane in the rows", () => {
  it("shows the cooldown and that this PC listens meanwhile", () => {
    const rows = modeRows(
      {
        lanes: [
          {
            id: "openai",
            label: "OpenAI",
            state: "ready",
            why: "",
            health: { state: "cooling", retryInS: 42, lastError: "rate limited" },
          },
        ],
      },
      { ttsEngine: "auto" },
    );
    const row = rows.find((item) => item.id === "cloud-openai");
    expect(row?.state).toBe("blocked");
    expect(row?.detail).toMatch(/Resting for 42 s after a failure \(rate limited\)/);
    expect(row?.detail).toMatch(/this PC listens meanwhile/);
  });
});

describe("wiring", () => {
  it("the diagnostics panel lists the heard-by and answered-by lines from the assistant", () => {
    const panel = read("src/components/friday/VoiceDiagnostics.tsx");
    expect(panel).toMatch(/label: "heard by \(last turn\)", value: assistantMode\.heardByLine\(\)/);
    expect(panel).toMatch(
      /label: "answered by \(last turn\)", value: assistantMode\.answeredByLine\(\)/,
    );
  });

  it("the assistant records the engine that heard and the model that answered, and says a brain fallback once", () => {
    const src = read("src/lib/friday/assistant-mode.ts");
    expect(src).toMatch(
      /if \(trimmed\) this\.lastHeardBy = meta\?\.heardBy\?\.engine \? meta\.heardBy : \{ engine: "local" \}/,
    );
    expect(src).toMatch(/this\.noteAnsweredBy\(answeredBy\)/);
    expect(src).toMatch(/!mayAnnounce\(notice\.cause, this\.spokenCauses\)/);
    // It is shown on the captions, never handed to the speaker.
    const body = src.slice(
      src.indexOf("private noteAnsweredBy"),
      src.indexOf("private conversationOpenForEar"),
    );
    expect(body).not.toMatch(/speak|say\(/);
  });
});
