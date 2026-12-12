import { createRequire } from "node:module";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { extractFromMain, mainText, streamHarness } from "./helpers/main-stream";

const require_ = createRequire(resolve(__dirname, "../../electron/main.cjs"));
const { createChatAbortRegistry, legOf } = require_("./chat-abort.cjs");

describe("chat abort registry", () => {
  it("matches the turn and every leg, and nothing else", () => {
    const reg = createChatAbortRegistry();
    reg.abort("chat-run1");
    expect(reg.isAborted("chat-run1")).toBe(true);
    expect(reg.isAborted("chat-run1-h0")).toBe(true);
    expect(reg.isAborted("chat-run1-multi")).toBe(true);
    expect(reg.isAborted("chat-run1-multi-2")).toBe(true);
    expect(reg.isAborted("chat-run2")).toBe(false);
    expect(reg.isAborted("chat-run10")).toBe(false);
    reg.forget("chat-run1");
    expect(reg.isAborted("chat-run1")).toBe(false);
  });

  it("is bounded and keeps the newest ids", () => {
    const reg = createChatAbortRegistry(3);
    for (const id of ["a", "b", "c", "d"]) reg.abort(id);
    expect(reg.size()).toBe(3);
    expect(reg.isAborted("a")).toBe(false);
    expect(reg.isAborted("d")).toBe(true);
  });
});

describe("stop before the kernel socket exists", () => {
  it("a stopped turn opens no socket, sends no frame and reports cancelled", async () => {
    const h = streamHarness();
    h.chatAborts.abort("chat-r1");
    const result = await h.run({
      requestId: "chat-r1",
      request: {},
      prompt: "hello",
      model: { id: "m", type: "local", label: "m" },
    });
    expect(result).toMatchObject({ ok: false, cancelled: true });
    expect(h.sockets()).toHaveLength(0);
    expect(h.authorised).toHaveLength(0);
  });

  it("stopChat closes every leg of a collaboration and records the stop", () => {
    const activeChats = new Map<string, { close: () => void; __fridayCancelled?: boolean }>();
    const closed: string[] = [];
    for (const id of ["chat-r2", "chat-r2-h1", "chat-r2-multi-0", "chat-r3"]) {
      activeChats.set(id, { close: () => closed.push(id) });
    }
    const chatAborts = createChatAbortRegistry();
    const stop = new Function(
      "activeChats",
      "chatAborts",
      "legOf",
      `${extractFromMain("function stopChat(requestId)")}\nreturn stopChat;`,
    )(activeChats, chatAborts, legOf) as (id: string) => void;
    stop("chat-r2");
    expect(closed.sort()).toEqual(["chat-r2", "chat-r2-h1", "chat-r2-multi-0"]);
    expect([...activeChats.keys()]).toEqual(["chat-r3"]);
    expect(chatAborts.isAborted("chat-r2-multi")).toBe(true);
  });

  it("the walk checks the stop after every wait before it contacts the kernel", () => {
    const src = mainText();
    const turn = src.slice(src.indexOf("async function startChatTurn("));
    const head = turn.slice(0, turn.indexOf("candidates = settleColdStart"));
    expect(head.match(/chatAborts\.isAborted\(requestId\)/g)?.length).toBeGreaterThanOrEqual(3);
    const once = extractFromMain("async function streamOnce(args)");
    expect(once.match(/chatAborts\.isAborted\(args\.requestId\)/g)?.length).toBe(3);
  });
});
