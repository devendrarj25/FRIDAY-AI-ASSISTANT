/**
 * The routing surface of a turn (voice or chat) travels to the kernel with chat.stream, so the kernel recalls memory
 * on the short voice budget and does not repeat its persona for a spoken turn. Anything else is not forwarded.
 */
import { describe, expect, it } from "vitest";
import { streamHarness } from "./helpers/main-stream";

const model = { id: "local:test", type: "local", label: "Test", meta: {} };

async function sentParams(
  request: Record<string, unknown>,
  options: Parameters<typeof streamHarness>[0] = {},
  asked: Record<string, unknown> = model,
) {
  const harness = streamHarness(options);
  const done = harness.run({ requestId: "r1", request, prompt: "hello there", model: asked });
  await new Promise((resolve) => setImmediate(resolve));
  const socket = harness.socket();
  socket.ready();
  const params = socket.params;
  socket.delta("ok");
  socket.result();
  await done;
  return params;
}

describe("chat.stream forwards the routing surface", () => {
  it.each(["voice", "chat"])("forwards %s", async (surface) => {
    expect((await sentParams({ routingSurface: surface }))["routingSurface"]).toBe(surface);
  });

  it("forwards nothing for an unknown or missing surface", async () => {
    expect(await sentParams({ routingSurface: "other" })).not.toHaveProperty("routingSurface");
    expect(await sentParams({})).not.toHaveProperty("routingSurface");
  });
});

describe("chat.stream carries what belongs to this surface and this model", () => {
  it("a turn without a route mode of its own takes the one of its surface", async () => {
    const own = { voiceMode: "local-only" };
    expect((await sentParams({ routingSurface: "voice" }, own))["routeMode"]).toBe("local-only");
    expect((await sentParams({ routingSurface: "chat" }, own))["routeMode"]).toBe("auto");
    expect(
      (await sentParams({ routingSurface: "voice", routeMode: "hybrid" }, own))["routeMode"],
    ).toBe("hybrid");
  });

  it("tells Ollama how long to hold the model: for ever while it is held, else the time of its class", async () => {
    const ollama = {
      id: "ollama:m:2b",
      type: "local",
      label: "m",
      meta: { providerId: "ollama", modelName: "m:2b" },
    };
    const voice = { routingSurface: "voice" };
    expect((await sentParams(voice, { held: "m:2b" }, ollama))["keepAlive"]).toBe(-1);
    expect((await sentParams(voice, {}, ollama))["keepAlive"]).toBe("20m");
    // Another engine or the cloud gets no such word.
    expect(await sentParams(voice, { held: "m:2b" })).not.toHaveProperty("keepAlive");
  });

  it("the time to the first words comes back with the answer, and a silent one has none", async () => {
    const harness = streamHarness();
    const done = harness.run({ requestId: "r1", request: {}, prompt: "hello there", model });
    await new Promise((resolve) => setImmediate(resolve));
    const socket = harness.socket();
    socket.ready();
    socket.delta("\n");
    await new Promise((resolve) => setTimeout(resolve, 15));
    socket.delta("ok");
    socket.result();
    const result = (await done) as { ttftMs?: number; latencyMs?: number };
    expect(result.ttftMs).toBeGreaterThanOrEqual(10);
    expect(result.ttftMs).toBeLessThanOrEqual(result.latencyMs!);
  });
});
