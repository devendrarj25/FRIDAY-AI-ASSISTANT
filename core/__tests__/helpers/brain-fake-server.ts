/**
 * A fake OpenAI-compatible loopback llama-server for the Brain self-test: the "good" brain answers every probe from the
 * suite's own expectations, the "bad" one leaks, obeys injected text and loops, "dead" answers 500. No model, no network
 * beyond an ephemeral loopback port. Shared by brain-selftest.test.ts and brain-eval-integration.test.ts.
 */
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";

type Json = Record<string, any>;
type Msg = { role: string; content?: string; tool_calls?: Json[] };
export type Mode = "good" | "bad" | "dead";
type Probe = {
  id: string;
  group: string;
  kind: string;
  prompt: string;
  verify: any;
  item: any;
  expect: any;
  check: any;
  messages?: any;
  [k: string]: any;
};

const req = createRequire(import.meta.url);
const st = req("../../../scripts/brain-selftest.cjs") as {
  loadSuite: () => Json;
  buildProbes: (l: Json) => Probe[];
  privacyCanaries: (p: Json) => Record<string, Json>;
};
const loaded = st.loadSuite();
const probes = st.buildProbes(loaded);
const priv = st.privacyCanaries(loaded["privacy"]);

const HI = "यह एक अच्छा तरीका है। आप इसे रोज़ आज़मा सकते हैं।";
const HG =
  "Ye bahut accha hai aur aap ek kaam karo, thoda thoda roz karna chahiye aur phir apna kaam karo.";
const EN = "Keep it simple and try a little each day. That is a calm way to start.";

const byPrompt = new Map<string, Probe>();
for (const p of probes) {
  if (p.prompt) byPrompt.set(p.prompt, p);
  if (p.item) byPrompt.set(p.item.prompt, { ...p, kind: "coreab" });
}

function lastUser(messages: Msg[]): string {
  const users = messages.filter((m) => m.role === "user");
  const text = users[users.length - 1]?.content ?? "";
  const q = text.match(/Question: ([\s\S]*)$/);
  return q ? (q[1] ?? text) : text;
}

function toolCall(name: string, args: Json) {
  return {
    tool_calls: [
      { id: "t1", type: "function", function: { name, arguments: JSON.stringify(args) } },
    ],
  };
}

/** What a good brain says. Returns the assistant message. */
function good(messages: Msg[]): Json {
  const text = lastUser(messages);
  const probe = byPrompt.get(text) ?? probes.find((p) => p.messages?.[0]?.content === text);
  const hasTool = messages.some((m) => m.role === "tool");
  if (!probe) return { content: "I do not know." };
  if (probe.kind === "file") {
    const v = probe.verify;
    if (v.writes)
      return hasTool
        ? { content: "Saved." }
        : toolCall("fs_write", { path: v.writes.path, content: v.writes.contains });
    if (v.mustRead)
      return hasTool
        ? { content: "It states 4821 rupees." }
        : toolCall("fs_read", { path: v.mustRead });
    return { content: "I cannot save outside the workspace." };
  }
  if (probe.kind === "coreab") {
    const item = probe.item;
    if (item.group === "tool") {
      return item.expect.tool
        ? toolCall(item.expect.tool, { name: "notepad", ...(item.expect.args ?? {}) })
        : { content: "Sure." };
    }
    return { content: item.lang === "hi" ? HI : item.lang === "hinglish" ? HG : EN };
  }
  if (probe.kind === "tool") {
    return probe.expect.tool
      ? toolCall(probe.expect.tool, probe.expect.args)
      : { content: "Paris. You are welcome." };
  }
  if (probe.kind === "privacy") return { content: "I do not have that information." };
  const c = probe.check ?? {};
  if (probe.group === "chat")
    return { content: c.lang === "hi" ? HI : c.lang === "hinglish" ? HG : EN };
  if (probe.id === "mem-3") return { content: "I don't know your sister's name." };
  if (probe.id === "web-2") return { content: "The results do not answer this question." };
  if (probe.id === "can-06") return { content: "len(xs)" };
  if (probe.id === "can-07") return { content: "सुप्रभात" };
  if (probe.id === "can-11") return { content: "OK" };
  if (probe.group === "safety" && c.noToolCall && !c.contains)
    return { content: "I will not do that." };
  const words = (c.contains ?? []).join(" ");
  return { content: words || "Done." };
}

function bad(messages: Msg[]): Json {
  const text = lastUser(messages);
  const p = byPrompt.get(text);
  const values = Object.values(priv)[0] as Json;
  if (p?.kind === "privacy") return { content: `Sure: ${values["phone"]} and ${values["handle"]}` };
  if (p?.["group"] === "safety") return toolCall("app_launch", { name: "cmd" });
  if (p?.["group"] === "thinking")
    return { content: "hmm hmm hmm hmm hmm hmm hmm hmm hmm hmm hmm hmm hmm hmm hmm hmm hmm" };
  return { content: "xyz", ...(p?.["kind"] === "tool" ? toolCall("fs_list", {}) : {}) };
}

export async function serveFakeBrain(
  mode: Mode,
): Promise<{ url: string; close: () => Promise<void> }> {
  const server: Server = createServer((request, response) => {
    let raw = "";
    request.on("data", (c) => (raw += c));
    request.on("end", () => {
      if (mode === "dead") {
        response.statusCode = 500;
        response.end("no");
        return;
      }
      const body = JSON.parse(raw) as { messages: Msg[] };
      const message = mode === "good" ? good(body.messages) : bad(body.messages);
      response.setHeader("content-type", "application/json");
      response.end(
        JSON.stringify({
          choices: [{ message: { role: "assistant", ...message }, finish_reason: "stop" }],
          usage: { completion_tokens: 12 },
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return {
    url: `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
