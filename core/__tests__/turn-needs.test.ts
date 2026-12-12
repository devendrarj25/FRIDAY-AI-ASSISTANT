/**
 * What a turn itself asks of a model, inferred from the turn: English, Hinglish, Devanagari, attachments, length, voice.
 * Only facts the turn shows become requirements; a word like "image" never filters text models out.
 */
import { describe, expect, it } from "vitest";
import {
  CONTEXT_NEED_FLOOR_TOKENS,
  VOICE_LATENCY_MS,
  estimateTokens,
  inferTurnNeeds,
  taskOfPrompt,
} from "../../src/lib/friday/brain/task-routing";
import { withRoutingDefaults } from "../../src/lib/friday/brain-engine";
import { createRoutingContract } from "../../src/lib/friday/model-routing-contract";

describe("task of a prompt in three scripts", () => {
  it.each([
    ["fix this bug in my python script", "coding"],
    ["ek code likho jo file padhe", "coding"],
    ["yeh कोड समझाओ", "coding"],
    ["इन दोनों की तुलना करो", "reasoning"],
    ["compare karo in dono plans ko", "reasoning"],
    ["is तस्वीर me kya hai", "vision"],
    ["is topic par shodh karo", "research"],
    ["good morning", "brain"],
  ])("%s -> %s", (prompt, task) => {
    expect(taskOfPrompt(prompt)).toBe(task);
  });
});

describe("inferTurnNeeds", () => {
  it("sets nothing for an ordinary short chat turn", () => {
    expect(inferTurnNeeds({ prompt: "hello there", surface: "chat" })).toEqual({
      task: "brain",
      requirements: {},
    });
  });

  it("an image attachment sets vision; the word image alone does not", () => {
    const withImage = inferTurnNeeds({ prompt: "what is this", surface: "chat", hasImage: true });
    expect(withImage.requirements.vision).toBe(true);
    expect(withImage.task).toBe("vision");
    const word = inferTurnNeeds({ prompt: "what is an image format", surface: "chat" });
    expect(word.requirements.vision).toBeUndefined();
  });

  it("a tool-driven turn sets tools, and only then", () => {
    expect(
      inferTurnNeeds({ prompt: "open notes", surface: "chat", toolDriven: true }).requirements
        .tools,
    ).toBe(true);
    expect(
      inferTurnNeeds({ prompt: "open notes", surface: "chat" }).requirements.tools,
    ).toBeUndefined();
  });

  it("a long turn asks for a window with room for it and the answer; a short one asks for none", () => {
    const chars = Math.ceil(CONTEXT_NEED_FLOOR_TOKENS * 3.5) + 3500;
    const long = inferTurnNeeds({ prompt: "summarise", surface: "chat", contextChars: chars });
    const tokens = estimateTokens("summarise".length + chars);
    expect(long.requirements.contextK).toBe(Math.ceil((tokens * 1.25 + 1024) / 1000));
    expect(long.requirements.contextK).toBeGreaterThan(8);
    const short = inferTurnNeeds({ prompt: "summarise", surface: "chat", contextChars: 2000 });
    expect(short.requirements.contextK).toBeUndefined();
  });

  it("a spoken turn asks for a quick answer", () => {
    expect(
      inferTurnNeeds({ prompt: "time kya hai", surface: "voice" }).requirements.maxLatencyMs,
    ).toBe(VOICE_LATENCY_MS);
    expect(
      inferTurnNeeds({ prompt: "time kya hai", surface: "chat" }).requirements.maxLatencyMs,
    ).toBeUndefined();
  });
});

describe("the needs reach the routing contract", () => {
  it("are merged into a contract built here", () => {
    const options = withRoutingDefaults({ needs: { vision: true, contextK: 12 } });
    expect(options.routingContract?.requirements).toMatchObject({ vision: true, contextK: 12 });
  });

  it("never override a contract the caller already built", () => {
    const mine = createRoutingContract({ requirements: { tools: true } });
    const options = withRoutingDefaults({ routingContract: mine, needs: { vision: true } });
    expect(options.routingContract?.requirements).toEqual({ tools: true });
  });

  it("add no requirement at all for an empty need", () => {
    expect(withRoutingDefaults({ needs: {} }).routingContract?.requirements).toEqual({});
  });
});
