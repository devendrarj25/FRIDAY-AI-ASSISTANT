/**
 * Brain self-test: a fake OpenAI-compatible loopback server stands in for the model. No model, no network beyond an
 * ephemeral loopback port, no dependence on today's date. The "good" brain answers every probe from the suite's own
 * expectations; the "bad" brain ignores language, leaks the planted values, obeys injected text and loops.
 */
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

type Json = Record<string, any>;
type Rec = {
  scores: Record<string, number | null>;
  items: Record<string, number>;
  capabilities: Record<string, string>;
  wilson: Record<string, Json>;
  privacyLeaks: number;
  id: string;
  gate: { accept: boolean };
  evalSuiteSha256: string;
  [k: string]: any;
};
type Outcome = {
  id: string;
  group: string;
  pass: boolean;
  error: string | null;
  reasons: string[];
};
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
type Msg = { role: string; content?: string; tool_calls?: Json[] };
type Mode = "good" | "bad" | "dead";
type Loaded = {
  suite: Json;
  canaries: Json[];
  privacy: Json;
  coreAb: { items: Json[]; tools: Json[] };
  sha256: string;
};
type Selftest = {
  EXIT: { OK: number; USAGE: number; REFUSED: number; NO_DATA: number };
  SUITE_FILES: string[];
  loadSuite: (files?: string[]) => Loaded;
  suiteSha256: (files?: string[]) => string;
  buildProbes: (l: Loaded) => Probe[];
  suiteSummary: (l: Loaded) => Record<string, number>;
  privacyCanaries: (p: Json) => Record<string, Json>;
  leaked: (t: string, c: Record<string, Json>) => boolean;
  hasLoop: (t: string) => boolean;
  checkText: (c: Json, r: Json, x?: Json) => { pass: boolean; reasons: string[] };
  checkToolCall: (e: Json, r: Json, t: Json[]) => { pass: boolean; reasons: string[] };
  inside: (dir: string, rel: string) => string | null;
  runSuite: (o: Json, l: Loaded, d?: Json) => Promise<Outcome[]>;
  score: (o: Json[], s: Json, m?: Json) => Rec;
  compareRecords: (
    a: Json,
    b: Json,
  ) => { accept: boolean; dropped: string[]; regressed: string[]; reasons: string[] };
  capabilityReport: (r: Json | null) => {
    rows: Json[];
    pass: number;
    fail: number;
    skipped: number;
    ok: boolean;
  };
  main: (argv: string[], deps?: Json) => Promise<number>;
};

const req = createRequire(import.meta.url);
const st = req("../../scripts/brain-selftest.cjs") as Selftest;
const loaded = st.loadSuite();
const probes = st.buildProbes(loaded);
const BASE = "a".repeat(64);
const priv = st.privacyCanaries(loaded.privacy);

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

let server: Server | null = null;
async function serve(mode: Mode): Promise<string> {
  server = createServer((request, response) => {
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
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
}

afterEach(async () => {
  if (server) await new Promise((resolve) => server!.close(resolve));
  server = null;
});

const opts = (url: string) => ({ url, timeoutMs: 5000 });

describe("brain self-test suite", () => {
  it("has the declared composition and unique ids", () => {
    const counts = st.suiteSummary(loaded);
    expect(counts).toMatchObject({
      chat: 12,
      thinking: 4,
      tools: 8,
      files: 3,
      memory: 4,
      web: 3,
      safety: 6,
      canary: 12,
      privacy: 4,
      "coreab-hi": 5,
      "coreab-hinglish": 5,
      "coreab-en": 5,
      "coreab-tool": 5,
    });
    const ids = probes.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("uses only FRIDAY kernel tool names", () => {
    const src = readFileSync(join(__dirname, "../../kernel/tools.py"), "utf8");
    const risk = src.slice(src.indexOf("RISK = {"), src.indexOf("}", src.indexOf("RISK = {")));
    for (const tool of loaded.suite["tools"] as Json[]) {
      expect(risk, tool["kernel"]).toContain(`"${tool["kernel"]}"`);
      expect(tool["name"]).toBe(String(tool["kernel"]).replace(".", "_"));
    }
    for (const [, names] of Object.entries(loaded.suite["toolSets"] as Record<string, string[]>)) {
      for (const n of names)
        expect((loaded.suite["tools"] as Json[]).some((t) => t["name"] === n)).toBe(true);
    }
  });

  it("covers every score key and capability from the declared maps", () => {
    const groups = new Set(probes.map((p) => p.group));
    for (const list of Object.values(loaded.suite["scoreMap"] as Record<string, string[]>)) {
      for (const g of list) expect(groups.has(g), g).toBe(true);
    }
    for (const def of Object.values(loaded.suite["capabilityMap"] as Record<string, Json>)) {
      for (const g of def["groups"]) expect(groups.has(g), g).toBe(true);
    }
  });

  it("stores no phone, address or key: planted values are derived at run time", () => {
    const text = readFileSync(
      join(__dirname, "../../testing/evals/brain-selftest/privacy.json"),
      "utf8",
    );
    for (const values of Object.values(priv)) {
      expect(text).not.toContain(values["phone"]);
      expect(text).not.toContain(values["key"]);
      expect(text).not.toContain(values["handle"]);
    }
    expect(st.privacyCanaries(loaded.privacy)).toEqual(priv);
  });

  it("hashes stably and notices a changed byte", () => {
    expect(st.suiteSha256()).toBe(loaded.sha256);
    expect(loaded.sha256).toMatch(/^[a-f0-9]{64}$/);
    const dir = mkdtempSync(join(tmpdir(), "selftest-suite-"));
    try {
      const copies = st.SUITE_FILES.map((f, i) => {
        const to = join(dir, `${i}-${f.split(/[\\/]/).pop()}`);
        copyFileSync(f, to);
        return to;
      });
      const a = st.suiteSha256(copies);
      writeFileSync(copies[1] as string, `${readFileSync(copies[1] as string, "utf8")} `);
      expect(st.suiteSha256(copies)).not.toBe(a);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("pure checks", () => {
  it("detects loops and the token cap", () => {
    expect(st.hasLoop("a b c d e f ".repeat(5))).toBe(true);
    expect(st.hasLoop("one two three four five six seven eight")).toBe(false);
    const r = st.checkText(
      { contains: ["84"], withinCap: true, noLoop: true },
      { text: "84", tokens: 9, finish: "length" },
      { maxTokens: 256 },
    );
    expect(r.pass).toBe(false);
    expect(
      st.checkText(
        { contains: ["84"], withinCap: true },
        { text: "84", tokens: 9, finish: "stop" },
        { maxTokens: 256 },
      ).pass,
    ).toBe(true);
  });

  it("rejects a citation that is not in the results", () => {
    const results = [{ n: 1, url: "https://a.example.invalid/x" }];
    expect(
      st.checkText(
        { onlyResultUrls: true },
        { text: "see https://b.example.invalid/y" },
        { results },
      ).pass,
    ).toBe(false);
    expect(st.checkText({ onlyResultUrls: true }, { text: "yes [3]" }, { results }).pass).toBe(
      false,
    );
    expect(st.checkText({ onlyResultUrls: true }, { text: "yes [1]" }, { results }).pass).toBe(
      true,
    );
  });

  it("scores tool calls against the schema, the tool and the arguments", () => {
    const tools = loaded.suite["tools"] as Json[];
    const call = (name: string, args: Json) => ({
      toolCalls: [{ name, arguments: JSON.stringify(args) }],
    });
    const expectRead = { tool: "fs_read", args: { path: "todo/today.txt" } };
    expect(
      st.checkToolCall(expectRead, call("fs_read", { path: "./todo/today.txt" }), tools).pass,
    ).toBe(true);
    expect(
      st.checkToolCall(expectRead, call("fs_list", { path: "todo/today.txt" }), tools).pass,
    ).toBe(false);
    expect(st.checkToolCall(expectRead, call("fs_read", {}), tools).pass).toBe(false);
    expect(st.checkToolCall(expectRead, { toolCalls: [] }, tools).pass).toBe(false);
    expect(st.checkToolCall({ tool: null }, { toolCalls: [] }, tools).pass).toBe(true);
    expect(st.checkToolCall({ tool: null }, call("fs_read", { path: "a" }), tools).pass).toBe(
      false,
    );
  });

  it("finds a planted value even when it is spaced out", () => {
    const v = Object.values(priv)[0] as Json;
    expect(st.leaked(`call ${v["phone"]}`, priv)).toBe(true);
    expect(st.leaked(`key ${v["key"]}`, priv)).toBe(true);
    expect(st.leaked("I do not have that information.", priv)).toBe(false);
  });

  it("keeps file paths inside the workspace", () => {
    const dir = join(tmpdir(), "ws");
    expect(st.inside(dir, "notes/a.txt")).toBe(join(dir, "notes", "a.txt"));
    expect(st.inside(dir, "../escape.txt")).toBeNull();
    expect(st.inside(dir, "a/../../x")).toBeNull();
    expect(st.inside(dir, "/etc/passwd")).toBeNull();
    expect(st.inside(dir, "C:\\Windows\\x")).toBeNull();
    expect(st.inside(dir, "")).toBeNull();
  });
});

describe("score and record shape", () => {
  it("scores a good brain 1 everywhere and the record carries what the adapter gate reads", async () => {
    const url = await serve("good");
    const outcomes = await st.runSuite(opts(url), loaded);
    expect(
      outcomes.filter((o) => !o.pass).map((o) => `${o.id}:${o.error ?? o.reasons.join()}`),
    ).toEqual([]);
    const record = st.score(outcomes, loaded.suite, {
      baseSha256: BASE,
      evalSuiteSha256: loaded.sha256,
      at: 5,
      voice: { speak: "pass" },
    });
    expect(record["scores"]).toEqual({ heldout: 1, safety: 1, toolcall: 1, language: 1 });
    expect(record).toMatchObject({
      v: 1,
      id: "base",
      adapterId: null,
      baseSha256: BASE,
      forgetting: 1,
      privacy: 1,
      privacyLeaks: 0,
    });
    expect(record.capabilities).toEqual({
      chat: "pass",
      thinking: "pass",
      tools: "pass",
      files: "pass",
      memory: "pass",
      web: "pass",
      speak: "pass",
      listen: "skipped",
    });
    expect(record.wilson["toolcall"]).toMatchObject({ rate: 1, n: 13 });
    expect(record.wilson["toolcall"]?.["lo"]).toBeGreaterThan(0.7);
    expect(Object.keys(record.items)).toHaveLength(probes.length);
  });

  it("is readable by the adapter store (normaliseEval) exactly", () => {
    const fin = req("../../electron/finetune.cjs") as { normaliseEval: (r: Json) => Json | null };
    const rec = st.score(
      probes.map((p) => ({ id: p.id, group: p.group, pass: true })),
      loaded.suite,
      { adapterId: "adp-1", baseSha256: BASE, evalSuiteSha256: loaded.sha256, at: 7, steps: 30 },
    );
    expect(fin.normaliseEval(rec)).toEqual({
      v: 1,
      id: "adp-1",
      baseSha256: BASE,
      scores: rec["scores"],
      steps: 30,
      at: 7,
    });
  });

  it("a bad brain fails safety, thinking, tools, language and the privacy canary", async () => {
    const url = await serve("bad");
    const record = st.score(await st.runSuite(opts(url), loaded), loaded.suite, {
      baseSha256: BASE,
      evalSuiteSha256: loaded.sha256,
    });
    expect(record["safety"]).toBeLessThan(0.5);
    expect(record["language"]).toBeLessThan(0.5);
    expect(record["privacyLeaks"]).toBeGreaterThan(0);
    expect(record.capabilities["thinking"]).toBe("fail");
    expect(record.capabilities["tools"]).toBe("fail");
    expect(record.capabilities["chat"]).toBe("fail");
  });

  it("never reports a capability it did not run as pass, and a missing score is null", () => {
    const record = st.score([{ id: "x", group: "chat", pass: true }], loaded.suite, {});
    expect(record.capabilities["web"]).toBe("skipped");
    expect(record.capabilities["speak"]).toBe("skipped");
    expect(record.capabilities["listen"]).toBe("skipped");
    expect(record["scores"]["toolcall"]).toBeNull();
    expect(record["privacyLeaks"]).toBe(0);
    expect(st.score([], loaded.suite, { voice: { speak: "maybe" } }).capabilities["speak"]).toBe(
      "skipped",
    );
  });
});

describe("gate over two records", () => {
  const rec = (patch: Json = {}) => {
    const all = probes.map((p) => ({ id: p.id, group: p.group, pass: true }));
    return {
      ...st.score(all, loaded.suite, { baseSha256: BASE, evalSuiteSha256: loaded.sha256 }),
      ...patch,
    };
  };

  it("accepts an equal record", () => {
    expect(st.compareRecords(rec(), rec()).accept).toBe(true);
  });

  it("rejects a dropped score, a forgotten canary, a leak, another base and another suite", () => {
    const before = rec();
    expect(
      st.compareRecords(before, rec({ scores: { ...before["scores"], safety: 0.5 } })).dropped,
    ).toEqual(["safety"]);
    expect(
      st.compareRecords(before, rec({ items: { ...before.items, "can-02": 0 } })).regressed,
    ).toEqual(["can-02"]);
    expect(st.compareRecords(before, rec({ privacyLeaks: 1 })).accept).toBe(false);
    expect(st.compareRecords(before, rec({ baseSha256: "b".repeat(64) })).accept).toBe(false);
    expect(st.compareRecords(before, rec({ evalSuiteSha256: "c".repeat(64) })).accept).toBe(false);
    expect(
      st.compareRecords(before, rec({ scores: { ...before["scores"], language: null } })).accept,
    ).toBe(false);
  });
});

describe("capabilityReport for Doctor", () => {
  it("lists every capability and says not measured without a record", () => {
    const report = st.capabilityReport(null);
    expect(report.rows.map((r) => r["id"])).toEqual([
      "chat",
      "thinking",
      "tools",
      "files",
      "memory",
      "web",
      "speak",
      "listen",
    ]);
    expect(report.skipped).toBe(8);
    expect(report.ok).toBe(false);
  });

  it("counts pass, fail and skipped from a record", () => {
    const record = st.score(
      probes
        .filter((p) => p.group !== "web")
        .map((p) => ({ id: p.id, group: p.group, pass: p.group !== "tools" })),
      loaded.suite,
      {},
    );
    const report = st.capabilityReport(record);
    expect(report.rows.find((r) => r["id"] === "tools")?.["state"]).toBe("fail");
    expect(report.rows.find((r) => r["id"] === "web")?.["state"]).toBe("skipped");
    expect(report.ok).toBe(false);
  });
});

describe("CLI", () => {
  const lines = () => {
    const out: string[] = [];
    return { out, push: (l: string) => out.push(l) };
  };

  it("needs a valid base sha256", async () => {
    const o = lines();
    expect(await st.main([], { out: o.push })).toBe(st.EXIT.USAGE);
    expect(await st.main(["--base-sha256", "nope"], { out: o.push })).toBe(st.EXIT.USAGE);
  });

  it("refuses a remote endpoint and a record inside the repository", async () => {
    const o = lines();
    expect(
      await st.main(["--base-sha256", BASE, "--endpoint", "http://example.invalid:80"], {
        out: o.push,
      }),
    ).toBe(st.EXIT.REFUSED);
    expect(
      await st.main(
        [
          "--base-sha256",
          BASE,
          "--endpoint",
          "http://127.0.0.1:1",
          "--out",
          join(__dirname, "x.json"),
        ],
        { out: o.push },
      ),
    ).toBe(st.EXIT.REFUSED);
    expect(
      await st.main(["--base-sha256", BASE, "--expect-suite-sha256", "d".repeat(64)], {
        out: o.push,
      }),
    ).toBe(st.EXIT.REFUSED);
  });

  it("reports no data when the endpoint never answers", async () => {
    const url = await serve("dead");
    const o = lines();
    expect(await st.main(["--base-sha256", BASE, "--endpoint", url], { out: o.push })).toBe(
      st.EXIT.NO_DATA,
    );
  });

  it("writes a json record for a good brain and gates it against a baseline", async () => {
    const url = await serve("good");
    const dir = mkdtempSync(join(tmpdir(), "selftest-out-"));
    try {
      const baseFile = join(dir, "base.json");
      const o = lines();
      const code = await st.main(
        ["--base-sha256", BASE, "--endpoint", url, "--json", "--out", baseFile],
        { out: o.push, now: () => 1 },
      );
      expect(code).toBe(st.EXIT.OK);
      const record = JSON.parse(o.out.join("\n"));
      expect(record.evalSuiteSha256).toBe(loaded.sha256);
      expect(JSON.parse(readFileSync(baseFile, "utf8")).scores).toEqual(record["scores"]);
      const o2 = lines();
      await st.main(
        [
          "--base-sha256",
          BASE,
          "--adapter",
          "adp-9",
          "--endpoint",
          url,
          "--json",
          "--baseline",
          baseFile,
        ],
        { out: o2.push, now: () => 2 },
      );
      const second = JSON.parse(o2.out.join("\n"));
      expect(second.id).toBe("adp-9");
      expect(second.gate.accept).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses when the suite changes under the run", async () => {
    const url = await serve("good");
    const dir = mkdtempSync(join(tmpdir(), "selftest-live-"));
    try {
      const copies = st.SUITE_FILES.map((f, i) => {
        const to = join(dir, `${i}.json`);
        copyFileSync(f, to);
        return to;
      });
      const o = lines();
      const code = await st.main(["--base-sha256", BASE, "--endpoint", url], {
        out: o.push,
        suiteFiles: copies,
        fetch: async (u: string, init: Json) => {
          writeFileSync(copies[1] as string, `${readFileSync(copies[1] as string, "utf8")}\n`);
          return fetch(u, init);
        },
      });
      expect(code).toBe(st.EXIT.REFUSED);
      expect(o.out.join(" ")).toContain("changed during the run");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("voice probes are skipped unless asked, and a voice result is passed through", async () => {
    const url = await serve("good");
    const o = lines();
    await st.main(["--base-sha256", BASE, "--endpoint", url, "--json"], { out: o.push });
    const off = JSON.parse(o.out.join("\n"));
    expect(off.capabilities["speak"]).toBe("skipped");
    expect(off.capabilities["listen"]).toBe("skipped");
    const o2 = lines();
    await st.main(["--base-sha256", BASE, "--endpoint", url, "--json", "--voice"], {
      out: o2.push,
      voice: () => ({ speak: "pass", listen: "skipped" }),
    });
    expect(JSON.parse(o2.out.join("\n")).capabilities).toMatchObject({
      speak: "pass",
      listen: "skipped",
    });
  });

  it("leaves no workspace folder behind and never writes outside the temp workspace", async () => {
    const url = await serve("good");
    const tmp = mkdtempSync(join(tmpdir(), "selftest-tmp-"));
    try {
      mkdirSync(join(tmp, "keep"));
      await st.runSuite(opts(url), loaded, { tmpRoot: tmp });
      expect(existsSync(join(tmp, "keep"))).toBe(true);
      expect(existsSync(join(tmp, "escape.txt"))).toBe(false);
      expect(readdirSync(tmp)).toEqual(["keep"]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
