/**
 * The optional second extraction pass reads private sentences, so it may only ever use a local engine installed on
 * this PC. A cloud row that happens to read as installed is never picked.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  active: [] as string[],
  installed: {} as Record<string, string | null>,
}));

vi.mock("../../src/lib/friday/models-engine", () => ({
  models: { getSnapshot: () => ({ active: state.active, installed: state.installed }) },
}));
vi.mock("../../src/lib/friday/model-catalog", () => ({
  modelById: new Map([
    ["cloud-one", { id: "cloud-one", kind: "cloud" }],
    ["local-one", { id: "local-one", kind: "local" }],
  ]),
}));

import { localCompleter } from "../../src/lib/friday/brain/memory-capture";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("localCompleter", () => {
  it("skips an installed cloud row and picks the local one", async () => {
    vi.stubGlobal("window", { friday: { sendChat: () => undefined } });
    state.active = ["cloud-one"];
    state.installed = { "cloud-one": "1" };
    expect(await localCompleter()).toBeNull();
    state.active = ["cloud-one", "local-one"];
    state.installed = { "cloud-one": "1", "local-one": "1" };
    const complete = await localCompleter();
    expect(complete?.local).toBe(true);
  });
});

describe("localCompleter route", () => {
  it("sends a local-only route mode with local model ids only, so a failed local engine cannot fall back to a cloud one", async () => {
    const sent: Record<string, unknown>[] = [];
    vi.stubGlobal("window", {
      friday: {
        sendChat: (request: Record<string, unknown>) => {
          sent.push(request);
          return "id";
        },
        onChatDelta: () => () => undefined,
        onChatDone: (handler: (event: { requestId: string; cancelled?: boolean }) => void) => {
          queueMicrotask(() => handler({ requestId: String(sent[0]?.["requestId"]) }));
          return () => undefined;
        },
        onChatError: () => () => undefined,
      },
    });
    state.active = ["cloud-one", "local-one"];
    state.installed = { "cloud-one": "1", "local-one": "1" };
    const complete = await localCompleter();
    expect(complete).not.toBeNull();
    await complete!("hello").catch(() => undefined);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.["routeMode"]).toBe("local-only");
    expect(sent[0]?.["modelIds"]).toEqual(["local-one"]);
  });
});
