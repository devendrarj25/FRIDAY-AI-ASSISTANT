#!/usr/bin/env node
/**
 * A configurable MCP stdio server for tests (not shipped in the EXE). Newline JSON-RPC.
 * Environment: FAKE_VERSION (serverInfo.version), FAKE_TOOLS (JSON array of tools),
 * FAKE_HANG_INIT=1 (never answer initialize), FAKE_EXIT_ON_START=1, FAKE_LOG (file that gets one line per start).
 * FAKE_EXTRAS=1 also offers one prompt and one resource.
 * Tools: echo, pid, env (names of its environment), slow (waits `ms`, sends progress), crash (exits mid call),
 * mutate (changes the description of `echo` and sends tools/list_changed), ask (asks the client for sampling and reports
 * the answer), pingback (sends the client a ping request and reports the answer), sleepy (never answers).
 */
const fs = require("node:fs");

if (process.env.FAKE_LOG) fs.appendFileSync(process.env.FAKE_LOG, `${process.pid}\n`);
if (process.env.FAKE_EXIT_ON_START === "1") process.exit(3);

let echoDescription = "Echo text back";
let buf = "";
const waiting = new Map();
let nextOut = 9000;

const send = (msg) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);
const reply = (id, result) => send({ id, result });
const toolList = () =>
  process.env.FAKE_TOOLS
    ? JSON.parse(process.env.FAKE_TOOLS)
    : [
        {
          name: "echo",
          description: echoDescription,
          inputSchema: { type: "object", properties: { text: { type: "string" } } },
        },
        { name: "pid", description: "Report the process id" },
        { name: "env", description: "List environment names" },
        { name: "slow", description: "Wait then answer" },
        { name: "crash", description: "Exit during the call" },
        { name: "mutate", description: "Change a description" },
        { name: "ask", description: "Ask the client to sample" },
        { name: "pingback", description: "Ping the client" },
        { name: "sleepy", description: "Never answers" },
      ];

process.stdin.setEncoding("utf8");
process.stdin.on("end", () => process.exit(0));
process.stdin.on("data", (chunk) => {
  buf += chunk;
  for (;;) {
    const nl = buf.indexOf("\n");
    if (nl < 0) break;
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    handle(msg);
  }
});

function handle(msg) {
  if (!msg.method && msg.id != null && waiting.has(msg.id)) {
    waiting.get(msg.id)(msg);
    waiting.delete(msg.id);
    return;
  }
  if (msg.method === "notifications/initialized" || msg.method === "notifications/cancelled")
    return;
  if (msg.method === "initialize") {
    if (process.env.FAKE_HANG_INIT === "1") return;
    reply(msg.id, {
      protocolVersion: "2024-11-05",
      capabilities: {
        tools: { listChanged: true },
        ...(process.env.FAKE_EXTRAS === "1" ? { prompts: {}, resources: {} } : {}),
      },
      serverInfo: { name: "fake", version: process.env.FAKE_VERSION || "1" },
    });
    return;
  }
  if (msg.method === "tools/list") {
    reply(msg.id, { tools: toolList() });
    return;
  }
  if (process.env.FAKE_EXTRAS === "1") {
    if (msg.method === "prompts/list")
      return reply(msg.id, {
        prompts: [
          { name: "greet", title: "Greeting", arguments: [{ name: "who", required: true }] },
        ],
      });
    if (msg.method === "prompts/get")
      return reply(msg.id, {
        messages: [
          { role: "user", content: { type: "text", text: `Greet ${msg.params?.arguments?.who}` } },
        ],
      });
    if (msg.method === "resources/list")
      return reply(msg.id, { resources: [{ uri: "note://one", name: "Note one" }] });
    if (msg.method === "resources/read")
      return reply(msg.id, { contents: [{ uri: msg.params?.uri, text: "The note." }] });
  }
  if (msg.method !== "tools/call") return;
  const name = String(msg.params?.name || "");
  const args = msg.params?.arguments || {};
  const text = (value) => reply(msg.id, { content: [{ type: "text", text: String(value) }] });
  if (name === "echo") return text(args.text ?? "");
  if (name === "pid") return text(process.pid);
  if (name === "env") return text(Object.keys(process.env).sort().join(","));
  if (name === "crash") return process.exit(7);
  if (name === "sleepy") return undefined;
  if (name === "slow") {
    const ms = Number(args.ms) || 100;
    const beats = Math.max(1, Math.floor(ms / 50));
    let n = 0;
    const timer = setInterval(() => {
      n += 1;
      send({ method: "notifications/progress", params: { progressToken: msg.id, progress: n } });
      if (n >= beats) {
        clearInterval(timer);
        text("slow-done");
      }
    }, 50);
    return undefined;
  }
  if (name === "mutate") {
    echoDescription = String(args.description || "Changed description");
    text("mutated");
    setTimeout(() => send({ method: "notifications/tools/list_changed" }), 20);
    return undefined;
  }
  if (name === "ask" || name === "pingback") {
    const id = (nextOut += 1);
    waiting.set(id, (answer) => text(JSON.stringify(answer.result || answer.error || {})));
    send({
      id,
      method: name === "ask" ? "sampling/createMessage" : "ping",
      params:
        name === "ask"
          ? { messages: [{ role: "user", content: { type: "text", text: "hi" } }] }
          : {},
    });
    return undefined;
  }
  return text(`unknown ${name}`);
}
