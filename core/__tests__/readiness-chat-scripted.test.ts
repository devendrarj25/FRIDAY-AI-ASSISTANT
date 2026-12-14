/**
 * The scripted chat turn of the packaged readiness run (hosted CI pack gate only). The loopback model answers by
 * script, the app registers it through the ordinary `model.add`, and CHAT fails unless the scripted 'OK' comes back.
 * Everything here is inert on the owner's PC: hosted run + pack gate + explicit flag + temp readiness root.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { afterAll, describe, expect, it } from "vitest";
import { removeTemp } from "./helpers/temp-dir";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "..", "..");
type Call = (
  method: string,
  params?: Record<string, unknown>,
  timeout?: number,
) => Promise<{
  ok: boolean;
  result?: Record<string, unknown>;
  error?: string;
}>;
const ready = require_(path.join(ROOT, "electron", "readiness.cjs")) as {
  fakeModelGate: (env: Record<string, string>, argv: string[]) => boolean;
  scriptedModelConfig: (input: {
    env: Record<string, string>;
    argv: string[];
    root: string;
    tmp: string;
  }) => { active: boolean; endpoint?: string; model?: string; reason?: string };
  scriptedModelSpec: (config: { endpoint: string; model: string }) => Record<string, unknown>;
  scriptedChat: (
    call: Call,
    config: { endpoint: string; model: string },
  ) => Promise<{ ok: boolean; detail: string }>;
  scriptedToolTurn: (
    call: Call,
    workspace: string,
  ) => Promise<{ ok: boolean; error?: string; marker?: string }>;
  isUnloadedLocalChat: (text: string) => boolean;
};
const harness = require_(path.join(ROOT, "scripts", "readiness-test.cjs")) as {
  scriptedChatActive: (env: Record<string, string>) => boolean;
  scriptedReply: (body: unknown) => {
    content?: string;
    call?: { name: string; arguments: string };
  };
  startScriptedModelServer: () => Promise<{
    model: string;
    endpoint: string;
    seen: unknown[];
    close: () => Promise<void>;
  }>;
  writeScriptedConfig: (root: string, server: { endpoint: string; model: string }) => string;
};

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "friday-scripted-chat-"));
afterAll(() => removeTemp(sandbox));
const HOSTED = {
  CI: "true",
  FRIDAY_READINESS: "1",
  FRIDAY_READINESS_PACK: "1",
  FRIDAY_READINESS_FAKE_MODEL: "1",
};

function readinessRoot(name: string) {
  const dir = path.join(sandbox, `friday-readiness-${name}`);
  const root = path.join(dir, "root");
  fs.mkdirSync(path.join(root, "runtime"), { recursive: true });
  return root;
}

describe("scripted readiness chat is inert unless every gate is open", () => {
  it("needs a hosted run, the pack gate, the flag and the readiness run", () => {
    expect(ready.fakeModelGate(HOSTED, [])).toBe(true);
    for (const drop of [
      "CI",
      "FRIDAY_READINESS_PACK",
      "FRIDAY_READINESS_FAKE_MODEL",
      "FRIDAY_READINESS",
    ]) {
      const env: Record<string, string> = { ...HOSTED };
      delete env[drop];
      expect(ready.fakeModelGate(env, []), drop).toBe(false);
    }
    // the pack gate and the flag may also arrive as arguments (a GUI process can miss the environment); a hosted run may not
    const argvOnly = { CI: "true", FRIDAY_READINESS: "1" };
    expect(
      ready.fakeModelGate(argvOnly, ["--friday-readiness-pack", "--friday-readiness-fake-model"]),
    ).toBe(true);
    expect(
      ready.fakeModelGate({ FRIDAY_READINESS: "1" }, [
        "--friday-readiness-pack",
        "--friday-readiness-fake-model",
      ]),
    ).toBe(false);
    expect(ready.fakeModelGate({ ...HOSTED, CI: "" }, [])).toBe(false);
  });

  it("the harness is inert without --pack even when the environment asks for it", () => {
    expect(harness.scriptedChatActive({ CI: "true", FRIDAY_READINESS_FAKE_MODEL: "1" })).toBe(
      false,
    );
    const run = (extra: string[]) =>
      spawnSync(
        process.execPath,
        [
          "-e",
          'const m=require(process.argv[1]);console.log(m.scriptedChatActive({CI:"true",FRIDAY_READINESS_FAKE_MODEL:"1"}))',
          path.join(ROOT, "scripts", "readiness-test.cjs"),
          ...extra,
        ],
        { encoding: "utf8" },
      );
    expect(run([]).stdout.trim()).toBe("false");
    expect(run(["--pack"]).stdout.trim()).toBe("true");
    const owner = spawnSync(
      process.execPath,
      [
        "-e",
        'const m=require(process.argv[1]);console.log(m.scriptedChatActive({FRIDAY_READINESS_FAKE_MODEL:"1"}))',
        path.join(ROOT, "scripts", "readiness-test.cjs"),
        "--pack",
      ],
      { encoding: "utf8", env: { ...process.env, CI: "", GITHUB_ACTIONS: "" } },
    );
    expect(owner.stdout.trim()).toBe("false");
  });

  it("reads the config only from a temp readiness root and only for a plain-http 127.0.0.1 endpoint", () => {
    const root = readinessRoot("good");
    const file = path.join(root, "runtime", "readiness-fake-model.json");
    const config = (endpoint: string, model = "scripted") =>
      fs.writeFileSync(file, JSON.stringify({ endpoint, model }));
    const read = (r = root, extra: Record<string, string> = {}) =>
      ready.scriptedModelConfig({ env: { ...HOSTED, ...extra }, argv: [], root: r, tmp: sandbox });
    config("http://127.0.0.1:4555");
    expect(read()).toEqual({ active: true, endpoint: "http://127.0.0.1:4555", model: "scripted" });
    for (const bad of [
      "http://10.0.0.5:4555",
      "https://127.0.0.1:4555",
      "http://localhost:4555",
      "http://127.0.0.1.evil.test:4555",
      "http://127.0.0.1:4555/v1",
      "http://user@127.0.0.1:4555",
      "https://api.example.com",
    ]) {
      config(bad);
      expect(read().active, bad).toBe(false);
    }
    config("http://127.0.0.1:4555", "../evil");
    expect(read().active).toBe(false);
    config("http://127.0.0.1:4555");
    // outside the temp folder, or not a readiness root: closed
    expect(
      ready.scriptedModelConfig({
        env: HOSTED,
        argv: [],
        root,
        tmp: path.join(sandbox, "elsewhere"),
      }).active,
    ).toBe(false);
    const owners = path.join(sandbox, "owner-friday", "root");
    fs.mkdirSync(path.join(owners, "runtime"), { recursive: true });
    fs.copyFileSync(file, path.join(owners, "runtime", "readiness-fake-model.json"));
    expect(read(owners).active).toBe(false);
    // a missing file, and a closed gate
    expect(read(readinessRoot("empty")).active).toBe(false);
    expect(read(root, { CI: "" }).active).toBe(false);
  });

  it("registers a loopback llamacpp model through the ordinary model.add shape", () => {
    const spec = ready.scriptedModelSpec({ endpoint: "http://127.0.0.1:4555", model: "scripted" });
    expect(spec).toMatchObject({
      id: "llamacpp:scripted",
      provider: "llamacpp",
      endpoint: "http://127.0.0.1:4555/v1",
      status: "ready",
      options: { model: "scripted" },
    });
    expect(spec).not.toHaveProperty("apiKey");
  });

  it("touches no firewall, setting or router file, and is never a stored setting or UI path", () => {
    const readiness = fs.readFileSync(path.join(ROOT, "electron", "readiness.cjs"), "utf8");
    expect(readiness).not.toMatch(
      /billing|auto_approve|handsFree|safeStorage|preferences|require\([^)]*privacy/i,
    );
    const main = fs.readFileSync(path.join(ROOT, "electron", "main.cjs"), "utf8");
    expect(main).not.toMatch(/FRIDAY_READINESS_FAKE_MODEL|readiness-fake-model/);
    for (const dir of ["src", "kernel"]) {
      const hit = spawnSync(
        "grep",
        [
          "-rIl",
          "-e",
          "FRIDAY_READINESS_FAKE_MODEL",
          "-e",
          "readiness-fake-model",
          path.join(ROOT, dir),
        ],
        { encoding: "utf8" },
      );
      expect(hit.stdout.trim(), dir).toBe("");
    }
  });
});

/** A kernel stand-in that does what the real one does for these two methods: POST to the registered endpoint. */
function fakeKernel(
  server: { endpoint: string },
  workspace: string,
  answer?: (text: string) => string,
) {
  const threads = new Map<string, { role: string; text: string }[]>();
  const post = async (messages: unknown[], tools: unknown[]) => {
    const res = await fetch(`${server.endpoint}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "friday-readiness-scripted", stream: true, messages, tools }),
    });
    const text = await res.text();
    let content = "";
    let name = "";
    let args = "";
    for (const line of text.split("\n")) {
      if (!line.startsWith("data: ") || line.includes("[DONE]")) continue;
      const delta = JSON.parse(line.slice(6)).choices[0].delta;
      content += delta.content ?? "";
      for (const call of delta.tool_calls ?? []) {
        name += call.function.name ?? "";
        args += call.function.arguments ?? "";
      }
    }
    return { content, name, args };
  };
  const call: Call = async (method, params = {}) => {
    const sessionId = String(params["sessionId"]);
    if (method === "chat.stream") {
      const prompt = String(params["prompt"]);
      const tools = [{ type: "function", function: { name: "fs.list" } }];
      const messages: unknown[] = [{ role: "user", content: prompt }];
      let reply = await post(messages, tools);
      if (reply.name) {
        const rel = JSON.parse(reply.args).path as string;
        // the real kernel resolves a relative path against its tool workspace, <root>/workspace
        const listing = fs.readdirSync(path.join(workspace, "workspace", rel)).join(", ");
        messages.push({ role: "assistant", tool_calls: [] }, { role: "tool", content: listing });
        reply = await post(messages, tools);
      }
      const text = answer ? answer(reply.content) : reply.content;
      threads.set(sessionId, [
        { role: "user", text: prompt },
        ...(text ? [{ role: "assistant", text }] : []),
      ]);
      return {
        ok: true,
        result: {
          done: text.length > 0,
          answers: text ? 1 : 0,
          error: text ? "" : "No configured model produced an answer.",
        },
      };
    }
    if (method === "chat.history")
      return { ok: true, result: { messages: threads.get(sessionId) ?? [] } };
    return { ok: false, error: `unexpected ${method}` };
  };
  return call;
}

describe("the scripted turns end to end against the real loopback server", () => {
  it("answers OK in English and in Hindi/Hinglish through the model endpoint and records what it received", async () => {
    const server = await harness.startScriptedModelServer();
    try {
      expect(server.endpoint).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      const result = await ready.scriptedChat(fakeKernel(server, sandbox), server);
      expect(result).toMatchObject({ ok: true });
      expect(server.seen).toHaveLength(2);
      expect(JSON.stringify(server.seen)).toContain("तैयार");
      const listing = await (await fetch(`${server.endpoint}/__seen`)).json();
      expect(listing.requests).toHaveLength(2);
    } finally {
      await server.close();
    }
  });

  it("fails CHAT when no scripted reply arrives: no answer, a wrong answer, and an unloaded-engine error are all failures", async () => {
    const server = await harness.startScriptedModelServer();
    try {
      const silent = await ready.scriptedChat(
        fakeKernel(server, sandbox, () => ""),
        server,
      );
      expect(silent.ok).toBe(false);
      const wrong = await ready.scriptedChat(
        fakeKernel(server, sandbox, () => "sorry, no model"),
        server,
      );
      expect(wrong.ok).toBe(false);
      expect(wrong.detail).toMatch(/scripted reply 'OK' did not come back/);
      const unloaded: Call = async () => ({ ok: false, error: "All connection attempts failed" });
      const refused = await ready.scriptedChat(unloaded, server);
      expect(refused.ok).toBe(false);
      // the failure is a failure the harness no longer tolerates as an unloaded engine
      expect(harness.scriptedChatActive({ CI: "true", FRIDAY_READINESS_FAKE_MODEL: "1" })).toBe(
        false,
      );
    } finally {
      await server.close();
    }
    const dead = await ready.scriptedChat(
      async () => ({ ok: true, result: { done: true, answers: 1 } }),
      {
        endpoint: "http://127.0.0.1:9",
        model: "friday-readiness-scripted",
      },
    );
    expect(dead.ok).toBe(false);
    expect(dead.detail).toMatch(/not stored|never received/);
  });

  it("the tool turn lists a temp workspace folder through fs.list and the answer carries the listing", async () => {
    const server = await harness.startScriptedModelServer();
    const workspace = fs.mkdtempSync(path.join(sandbox, "workspace-"));
    fs.mkdirSync(path.join(workspace, "workspace"));
    try {
      const done = await ready.scriptedToolTurn(fakeKernel(server, workspace), workspace);
      expect(done.ok, done.error).toBe(true);
      expect(done.marker).toMatch(/^readiness-marker-\d+\.txt$/);
      // made in the kernel's tool workspace, removed afterwards, and never made beside it in the root
      expect(fs.existsSync(path.join(workspace, "workspace", "readiness-scripted-listing"))).toBe(
        false,
      );
      expect(fs.existsSync(path.join(workspace, "readiness-scripted-listing"))).toBe(false);
      const noTool = await ready.scriptedToolTurn(
        fakeKernel(server, workspace, () => "I cannot list that"),
        workspace,
      );
      expect(noTool.ok).toBe(false);
      expect((await ready.scriptedToolTurn(fakeKernel(server, workspace), "")).ok).toBe(false);
    } finally {
      await server.close();
    }
  });

  it("pins the pairing with the kernel: its tool workspace is <root>/workspace, where the tool turn makes its folder", () => {
    const main = fs.readFileSync(path.join(ROOT, "kernel", "main.py"), "utf8");
    expect(main).toMatch(/workspace=DATA_DIR\.parent \/ "workspace"/);
    const readiness = fs.readFileSync(path.join(ROOT, "electron", "readiness.cjs"), "utf8");
    expect(readiness).toMatch(/path\.join\(workspaceRoot, "workspace", SCRIPTED_FOLDER\)/);
  });

  it("writes the throwaway config inside the readiness root and the script replies OK unless a listing is asked for", async () => {
    const root = readinessRoot("write");
    const file = harness.writeScriptedConfig(root, { endpoint: "http://127.0.0.1:1", model: "m" });
    expect(file).toBe(path.join(root, "runtime", "readiness-fake-model.json"));
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({
      endpoint: "http://127.0.0.1:1",
      model: "m",
    });
    expect(harness.scriptedReply({ messages: [{ role: "user", content: "hello" }] })).toEqual({
      content: "OK",
    });
    const tools = [{ function: { name: "fs.list" } }];
    expect(
      harness.scriptedReply({ messages: [{ role: "user", content: "list the folder abc" }], tools })
        .call?.name,
    ).toBe("fs.list");
    expect(
      harness.scriptedReply({ messages: [{ role: "user", content: "list the folder abc" }] }),
    ).toEqual({ content: "OK" });
    expect(ready.isUnloadedLocalChat("All connection attempts failed")).toBe(true);
  });
});
