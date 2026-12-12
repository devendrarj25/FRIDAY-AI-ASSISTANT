/**
 * Plain-sentence failures, the status words of a running turn, the attachment cap, the kernel notice and the
 * reply-surface rule of Auto mode. Pure functions, no window.
 */
import { describe, expect, it } from "vitest";
import { plainFailure } from "../../src/lib/friday/brain/failure-text";
import { chatStatusLabel, kernelChatNotice, READING_MESSAGE } from "../../src/lib/friday/chat-turn";
import {
  MAX_FILES,
  attachmentHint,
  droppedNotice,
  fitAttachments,
} from "../../src/lib/friday/attachments";
import { chatSurfaceRunIds, isChatSurfaceReply } from "../../src/lib/friday/reply-surface";

describe("a failed turn reads as one plain sentence with a next step", () => {
  it("never shows the raw transport error", () => {
    for (const raw of [
      "connection failed to the local AI service",
      "the local AI service disconnected",
      "ipc budget expired",
      "Could not reach FRIDAY's local AI service: ECONNREFUSED",
    ]) {
      const text = plainFailure(raw);
      expect(text).not.toBe(raw);
      expect(text).not.toMatch(/ipc|ECONN|budget/i);
      expect(text).toMatch(/send|again|restart|try|pick/i);
    }
  });

  it("gives offline, firewall, missing model and timeout each their own line", () => {
    const lines = new Set([
      plainFailure("network is unreachable"),
      plainFailure("blocked by the privacy firewall"),
      plainFailure("model not found: llama3"),
      plainFailure("the request timed out"),
    ]);
    expect(lines.size).toBe(4);
  });

  it("leaves a stop and a complete handoff alone, and any other error still gets a next step", () => {
    expect(plainFailure("Stopped by you.")).toBe("Stopped by you.");
    const handoff =
      "No model is connected.\n\nWant me to help you connect a model in Models, or start a local one with Ollama?";
    expect(plainFailure(handoff)).toBe(handoff);
    expect(plainFailure("Disk is full.")).toContain("Disk is full.");
  });
});

describe("the status words say what the turn is doing", () => {
  it("is the message count when idle", () => {
    expect(
      chatStatusLabel({ busy: false, count: 4, executeDetail: "", hasAnswerText: false }),
    ).toBe("4 messages");
  });
  it("waits, checks, repairs and streams in their own words", () => {
    const base = { busy: true, count: 1, hasAnswerText: false };
    expect(chatStatusLabel({ ...base, executeDetail: "" })).toBe("waiting for the model…");
    expect(chatStatusLabel({ ...base, executeDetail: "repairing — retrying" })).toMatch(
      /^repairing/,
    );
    expect(chatStatusLabel({ ...base, executeDetail: "Checking the answer" })).toMatch(/^Checking/);
    expect(chatStatusLabel({ ...base, executeDetail: "streaming from x" })).toBe("streaming…");
    expect(chatStatusLabel({ ...base, executeDetail: "", hasAnswerText: true })).toBe("streaming…");
  });
});

describe("attachments", () => {
  it("takes what fits and reports the rest", () => {
    expect(fitAttachments(0, 3)).toEqual({ take: 3, dropped: 0 });
    expect(fitAttachments(MAX_FILES - 1, 4).dropped).toBe(3);
    expect(fitAttachments(MAX_FILES, 2)).toEqual({ take: 0, dropped: 2 });
    expect(droppedNotice(0)).toBeNull();
    expect(droppedNotice(2)).toMatch(/2 files were not added/);
  });

  it("labels a picture honestly", () => {
    const hint = attachmentHint({
      id: "1",
      name: "a.png",
      kind: "image",
      size: 10,
      mime: "image/png",
    });
    expect(hint).toMatch(/name and size/);
    expect(hint).toMatch(/not|only/);
    expect(READING_MESSAGE).toMatch(/reading/i);
  });
});

describe("kernel notice", () => {
  it("shows only in the desktop app, after a first check, while it is down", () => {
    expect(kernelChatNotice({ desktop: true, connected: false, polled: true })).toMatch(
      /restarting/,
    );
    expect(kernelChatNotice({ desktop: true, connected: false, polled: false })).toBeNull();
    expect(kernelChatNotice({ desktop: true, connected: true, polled: true })).toBeNull();
    expect(kernelChatNotice({ desktop: false, connected: false, polled: true })).toBeNull();
  });
});

describe("a reply to a line typed in Chat is never spoken", () => {
  const rows = [
    { role: "user" as const, runId: "r1", source: "chat" as const },
    { role: "friday" as const, runId: "r1", source: "chat" as const },
    { role: "user" as const, runId: "r2", source: "voice" as const },
    { role: "friday" as const, runId: "r2", source: "voice" as const },
  ];
  it("tells the two surfaces apart", () => {
    const chat = chatSurfaceRunIds(rows);
    expect([...chat]).toEqual(["r1"]);
    expect(isChatSurfaceReply(rows[1]!, chat)).toBe(true);
    expect(isChatSurfaceReply(rows[3]!, chat)).toBe(false);
    expect(isChatSurfaceReply(rows[0]!, chat)).toBe(false);
  });
});
