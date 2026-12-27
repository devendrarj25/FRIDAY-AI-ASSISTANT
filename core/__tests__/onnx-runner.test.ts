/**
 * Own models in the ONNX format (electron/onnx-runner.cjs): what counts as one, one small server that changes models, and
 * a chat model that says which package it misses. The server itself is tested in kernel/tests/test_onnx_server.py.
 */
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const onnx = require_("../../electron/onnx-runner.cjs");
const models = require_("../../electron/models.cjs");

let root = "";
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "friday-onnx-"));
});
afterEach(() => {
  models.setOnnxRunner(null);
  rmSync(root, { recursive: true, force: true });
});

function own(slug: string, kind: string, files: string[]) {
  const dir = path.join(root, "models", "imported", slug);
  for (const name of files) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), "bytes");
  }
  writeFileSync(path.join(dir, ".friday-import.json"), JSON.stringify({ schema: 1, kind }));
}

function make(over: Record<string, unknown> = {}) {
  const started: string[][] = [];
  const envs: Record<string, string>[] = [];
  const asked: { url: string; key: string | null; body: Record<string, unknown> }[] = [];
  let alive = 0;
  const runner = onnx.createOnnxRunner({
    root: () => root,
    python: () => "/py/python",
    ready: () => true,
    track: () => undefined,
    priority: {},
    stepMs: 1,
    spawn: (_bin: string, args: string[], options: { env: Record<string, string> }) => {
      expect(alive).toBe(0);
      alive += 1;
      started.push(args);
      envs.push(options.env);
      const child = Object.assign(new EventEmitter(), {
        pid: 1,
        kill: () => {
          setTimeout(() => {
            alive -= 1;
            child.emit("exit", 0);
          }, 1);
        },
      });
      return child;
    },
    fetch: async (url: string, init: RequestInit = {}) => {
      if (url.endsWith("/health")) return new Response("{}");
      // The real server asks every caller for this launch's key.
      if (!new Headers(init.headers).get("authorization"))
        return new Response("{}", { status: 401 });
      const body = JSON.parse(String(init.body));
      asked.push({ url, key: new Headers(init.headers).get("authorization"), body });
      if (url.endsWith("/rerank"))
        return new Response(
          JSON.stringify({ results: [{ relevance_score: -5 }, { relevance_score: 2 }] }),
        );
      if (url.endsWith("/embeddings"))
        return new Response(JSON.stringify({ data: [{ embedding: [1, 2] }] }));
      return new Response(JSON.stringify({ choices: [{ message: { content: "ready" } }] }));
    },
    ...over,
  });
  return { runner, started, envs, asked };
}

describe("an own ONNX model", () => {
  it("is a folder with its graph and the kind the import read, never a path from outside", () => {
    own("mem", "embedding", ["onnx/model.onnx", "onnx/model.onnx_data", "tokenizer.json"]);
    own("talk", "chat", ["model.onnx", "genai_config.json"]);
    own("plain", "chat", ["model.onnx"]);
    own("ear", "ear", ["model.onnx"]);
    own("empty", "rerank", ["config.json"]);
    expect(onnx.list(root).map((m: { slug: string; kind: string }) => [m.slug, m.kind])).toEqual([
      ["mem", "embedding"],
      ["talk", "chat"],
    ]);
    expect(onnx.modelAt(root, "mem").bytes).toBe(10);
    for (const slug of ["..", "../mem", "a/b", ""]) expect(onnx.modelAt(root, slug)).toBeNull();
  });

  it("answers from one server that makes room for the next model, with a key no argument shows", async () => {
    own("mem", "embedding", ["model.onnx"]);
    own("rank", "rerank", ["model.onnx"]);
    const { runner, started, envs, asked } = make();
    expect(await runner.test("mem", "embedding")).toMatchObject({ ok: true });
    const ranked = await runner.rank("rank", { query: "tea", texts: ["car", "tea"] });
    expect(ranked).toMatchObject({ ok: true, model: "imported-rank" });
    expect(ranked.scores[1]).toBe(1);
    expect(started).toHaveLength(2);
    expect(started[1]!.join(" ")).toMatch(
      /onnx_server\.py --model .*rank --kind rerank --port 8084/,
    );
    const key = envs[0]!["FRIDAY_ONNX_KEY"]!;
    expect(asked[0]!.key).toBe(`Bearer ${key}`);
    expect(started.flat().join(" ")).not.toContain(key);
    runner.stop();
  });

  it("says what it misses instead of starting", async () => {
    own("talk", "chat", ["model.onnx", "genai_config.json"]);
    const { runner, started } = make({ ready: (kind: string) => kind !== "chat" });
    expect(await runner.open("talk")).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/ONNX runner package/),
    });
    expect(await runner.open("gone")).toMatchObject({ ok: false });
    expect(started).toHaveLength(0);
  });

  it("stands in the engine list without a call over the network, and only chat models are offered to answer", async () => {
    own("talk", "chat", ["model.onnx", "genai_config.json"]);
    own("mem", "embedding", ["model.onnx"]);
    models.setOnnxRunner({ list: () => onnx.list(root), running: () => false, key: "k" });
    const row = await models.localEngine("onnx");
    expect(row.models.map((m: { id: string }) => m.id)).toEqual(["imported-talk"]);
    expect(row.endpoint).toBe(`${onnx.ENDPOINT}/v1`);
    expect(JSON.stringify(row)).not.toContain('"k"');
  });
});
