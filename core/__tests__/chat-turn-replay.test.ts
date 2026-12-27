/**
 * Regenerate and Edit send the same turn again (attachments, pinned models, typed origin), take the old pair out
 * only once the new turn is accepted, and keep the kernel thread in step. A failed turn reads as a plain sentence.
 * No kernel, no network.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const globals = globalThis as unknown as { window?: unknown; friday?: unknown };
globals.window ??= globalThis;
for (const name of ["addEventListener", "removeEventListener"] as const) {
  (globalThis as unknown as Record<string, unknown>)[name] ??= () => undefined;
}
globals.friday = { isDesktop: true, sendChat: () => "x", abortChat: () => undefined };

const { brain } = await import("../../src/lib/friday/brain-engine");

type Msg = { id: string; role: "user" | "friday"; text: string; at: number; runId?: string };
type Inner = {
  state: { messages: Msg[]; activeRunId: string | null; runs: unknown[] };
  replayOf: Map<string, Record<string, unknown>>;
  send: (
    text: string,
    options?: Record<string, unknown>,
  ) => { accepted: boolean; message: string | null };
  syncKernelThread: () => void;
};
const inner = brain as unknown as Inner;
const m = (id: string, role: "user" | "friday", text = id): Msg => ({ id, role, text, at: 1 });

const thread = () => [
  m("u1", "user", "read the file"),
  m("f1", "friday", "answer"),
  m("u2", "user", "again"),
  m("f2", "friday", "old"),
];

beforeEach(() => {
  inner.state.activeRunId = null;
  inner.state.messages = thread();
  inner.replayOf = new Map();
  inner.syncKernelThread = vi.fn();
});

describe("Regenerate replays the whole turn", () => {
  it("sends the last line again with its attachment words, pinned models and typed origin", () => {
    const options = {
      extra: "FILE BLOCK",
      ownerText: "words in the file",
      modelIds: ["m1"],
      routeMode: "manual",
      routingSurface: "chat",
      promptOrigin: "typed",
    };
    inner.replayOf.set("u2", options);
    const send = vi.fn(() => ({ accepted: true, message: null }));
    inner.send = send;
    brain.regenerate();
    expect(send).toHaveBeenCalledWith("again", options);
    expect(inner.state.messages.map((x) => x.id)).toEqual(["u1", "f1"]);
    // The kernel thread was shortened before the new turn, so the phone thread shows no stale pair.
    expect(inner.syncKernelThread).toHaveBeenCalled();
  });

  it("puts the thread back exactly when the send is refused", () => {
    inner.send = vi.fn(() => ({ accepted: false, message: "not now" }));
    brain.regenerate();
    expect(inner.state.messages.map((x) => x.id)).toEqual(["u1", "f1", "u2", "f2"]);
    expect(vi.mocked(inner.syncKernelThread).mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("does nothing while a reply is running", () => {
    inner.state.activeRunId = "run-1";
    const send = vi.fn(() => ({ accepted: true, message: null }));
    inner.send = send;
    brain.regenerate();
    expect(send).not.toHaveBeenCalled();
    expect(inner.state.messages).toHaveLength(4);
    inner.state.activeRunId = null;
  });
});

describe("Edit and resend", () => {
  it("offers only the owner's own newest message while quiet", () => {
    expect(brain.editableLast()?.id).toBe("u2");
    inner.state.messages = [m("u1", "user"), { ...m("u9", "user"), via: "phone" } as Msg];
    expect(brain.editableLast()).toBeNull();
    inner.state.activeRunId = "run-1";
    expect(brain.editableLast()).toBeNull();
  });

  it("replaces that message and its answer with the edited words", () => {
    const send = vi.fn(() => ({ accepted: true, message: null }));
    inner.send = send;
    brain.resendEdited("u1", "read the other file", { modelIds: ["m2"] });
    expect(send).toHaveBeenCalledWith("read the other file", { modelIds: ["m2"] });
    expect(inner.state.messages).toHaveLength(0);
    expect(brain.resendEdited("nope", "x")).toBeNull();
  });
});

describe("the sources keep the rest of the contract", () => {
  const source = readFileSync("src/lib/friday/brain-engine.ts", "utf8").replace(/\r\n/g, "\n");

  it("a failed turn reads through plainFailure and keeps the raw error in the log", () => {
    // The one plain sentence, in the language he wrote in; what is shown and settled is that sentence, not the error.
    expect(source).toMatch(
      /const plain = ownAnswer\(\s*run\.prompt,\s*plainFailure\(error, \{ attempts: [^}]+\}\),?\s*\);\s*const settled = settleInterrupted\(run\.answer, plain\);/,
    );
    expect(source).toMatch(/run \$\{run\.id\} failed — \$\{error\}/);
  });

  it("a repair pass clears the first engine's strip", () => {
    expect(source).toMatch(/delete run\.answeredBy;/);
  });

  it("a loaded chat clears the engine strip and the stream updates the last bubble in place", () => {
    expect(source).toMatch(
      /this\.state\.runs = \[\];\n\s+this\.state\.approval = null;\n\s+this\.syncSharedSurfaces\("adopt"\)/,
    );
    expect(source).toMatch(/next\[at\] = \{ \.\.\.next\[at\]!, text: shown \}/);
  });

  it("New chat writes the empty kernel thread again after a stopped turn has landed", () => {
    expect(source).toMatch(/ABORT_SETTLE_MS/);
    expect(source).toMatch(
      /if \(this\.state\.activeRunId \|\| this\.state\.messages\.length\) return;/,
    );
  });
});
