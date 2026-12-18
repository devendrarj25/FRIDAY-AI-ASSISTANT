/**
 * A key typed in "Connect a cloud provider" goes to the main process (Windows secure storage) and is checked once. The
 * models store, which is saved to disk, keeps only the word "stored": never the key, not even for a moment after.
 */
import { describe, expect, it, vi } from "vitest";

const bridge = vi.hoisted(() => ({
  setProviderKey: vi.fn(async () => undefined),
  testModelProvider: vi.fn(async () => ({
    id: "openai",
    online: true,
    latencyMs: 12,
    error: null,
    models: 3,
  })),
}));
vi.mock("../../src/lib/friday/desktop", async (orig) => ({
  ...(await orig<typeof import("../../src/lib/friday/desktop")>()),
  desktopApi: () => bridge,
}));

import { models } from "../../src/lib/friday/models-engine";

const TYPED = "sk-typed-key-must-not-stay";

describe("the typed provider key", () => {
  it("is handed to the main process and replaced by the word stored", async () => {
    models.state.bridge = "desktop";
    const result = await models.connectProvider("openai", TYPED);
    expect(result.ok).toBe(true);
    expect(bridge.setProviderKey).toHaveBeenCalledWith("openai", TYPED);
    expect(bridge.testModelProvider).toHaveBeenCalledWith("openai", TYPED);
    expect(models.state.providerState["openai"]?.apiKey).toBe("stored");
    expect(JSON.stringify(models.state)).not.toContain(TYPED);
  });

  it("is dropped when the write to secure storage failed", async () => {
    models.state.bridge = "desktop";
    bridge.setProviderKey.mockRejectedValueOnce(new Error("storage is locked"));
    const result = await models.connectProvider("openai", TYPED);
    expect(result.ok).toBe(false);
    expect(models.state.providerState["openai"]?.apiKey).toBeNull();
    expect(JSON.stringify(models.state)).not.toContain(TYPED);
  });
});
