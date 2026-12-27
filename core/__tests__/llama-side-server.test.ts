/**
 * A small llama.cpp server beside the main one (electron/llama-side-server.cjs): the right file for whoever asks, no
 * process left behind by a stop that comes while it loads, and no key for another program that sits on its port.
 */
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

const require_ = createRequire(import.meta.url);
const { createSideServer } = require_("../../electron/llama-side-server.cjs");

function make(over: Record<string, unknown> = {}) {
  const world = {
    healthy: true,
    bare: 401,
    port: 5000,
    alive: new Set<string>(),
    keys: [] as string[],
  };
  const side = createSideServer({
    root: () => "/r",
    label: "test server",
    args: (file: string) => [file],
    stepMs: 1,
    runtime: {
      findServer: () => "/x/llama-server",
      freeLoopbackPort: async () => (world.port += 1),
      newLaunchKey: () => "the-key",
      coreEnv: () => ({}),
    },
    track: () => undefined,
    priority: {},
    spawn: (_bin: string, [file]: string[]) => {
      world.alive.add(file!);
      const child = Object.assign(new EventEmitter(), {
        pid: 1,
        kill: () => {
          world.alive.delete(file!);
          child.emit("exit", 0);
        },
      });
      return child;
    },
    fetch: async (url: string, init: RequestInit = {}) => {
      const key = new Headers(init.headers).get("authorization");
      if (key) world.keys.push(key);
      if (url.endsWith("/health")) return new Response("{}", { status: world.healthy ? 200 : 503 });
      return new Response("{}", { status: world.bare });
    },
    ...over,
  });
  return { side, world };
}

describe("a small server beside the main one", () => {
  it("gives two callers with two files each their own model, one after the other", async () => {
    const { side, world } = make();
    const seen: string[] = [];
    await Promise.all(
      ["a.gguf", "b.gguf"].map((file) =>
        side.withServer(file, async () => seen.push(`${file} on ${[...world.alive]}`)),
      ),
    );
    expect(seen).toContain("b.gguf on b.gguf");
    expect(world.alive.size).toBe(1);
    side.stop();
    expect(world.alive.size).toBe(0);
  });

  it("leaves no process behind when a stop comes while it still loads, and may be asked again at once", async () => {
    const { side, world } = make();
    world.healthy = false;
    const opened = side.open("a.gguf");
    await vi.waitFor(() => expect(world.alive.size).toBe(1));
    side.stop();
    expect(await opened).toMatchObject({ ok: false, reason: "it was stopped" });
    expect(world.alive.size).toBe(0);
    expect(side.running()).toBe(false);
    world.healthy = true;
    expect(await side.open("a.gguf")).toMatchObject({ ok: true });
    side.stop();
  });

  it("never hands its key to another program that answers on the port", async () => {
    const { side, world } = make();
    world.bare = 404;
    expect(await side.open("a.gguf")).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/another program/),
    });
    expect(world.keys).toEqual([]);
    expect(world.alive.size).toBe(0);
  });
});
