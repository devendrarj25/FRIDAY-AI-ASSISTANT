/**
 * FRIDAY · the reranking model (a cross-encoder) on this PC.
 *
 * Ollama has no rerank endpoint, so the model runs in the llama.cpp server FRIDAY installs: `llama-server --reranking`
 * on a free loopback port with a key made for this launch, on the processor only (it is 0.4 GB, and the graphics card
 * belongs to the chat model and the ear). It starts with the first memory search that wants it, ends after two quiet
 * minutes, and fails soft: without the program or the model file the order of the search stands.
 *
 * Endpoint: POST /v1/rerank {query, documents} -> results[{index, relevance_score}]
 * (github.com/ggml-org/llama.cpp, tools/server/README.md, read 2026-12-26).
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createSideServer, IDLE_MS } = require("./llama-side-server.cjs");

const MAX_TEXTS = 40;
const MAX_CHARS = 1500;
/** Room for the question and one passage of `MAX_CHARS`, Devanagari included (two characters to a token at worst). */
const CTX = 2048;

/** The model file of a reranker the owner installed: the one GGUF in its folder, or "". */
function modelFile(modelsDir, id) {
  if (!modelsDir || !/^[\w.-]+$/.test(String(id || ""))) return "";
  try {
    const dir = path.join(modelsDir, id);
    const found = fs.readdirSync(dir).filter((name) => /\.gguf$/i.test(name));
    return found.length === 1 ? path.join(dir, found[0]) : "";
  } catch {
    return "";
  }
}

function serverArgs(file, port, threads) {
  return [
    ...["-m", file, "--reranking", "--host", "127.0.0.1", "--port", String(port)],
    ...["-c", String(CTX), "-b", String(CTX), "-ub", String(CTX), "-np", "1"],
    ...["-ngl", "0", "--device", "none", "-t", String(threads), "--no-webui"],
  ];
}

/**
 * Raw scores to 0..1 with the best passage at 1: how likely each one is beside the best. The search blends this with
 * its own score, so only the order and the distance inside one answer mean anything.
 */
function relative(scores) {
  const top = Math.max(...scores);
  return scores.map((score) => Number(Math.exp(score - top).toFixed(6)));
}

function createReranker(deps = {}) {
  const side = createSideServer({ label: "reranking model server", args: serverArgs, ...deps });

  /** `{ ok, scores }` in the order given, or `{ ok: false, reason }`. Never throws. */
  async function rank({ model, query, texts } = {}) {
    const question = String(query || "").trim();
    const batch = (Array.isArray(texts) ? texts : [])
      .slice(0, MAX_TEXTS)
      .map((text) => String(text || "").slice(0, MAX_CHARS));
    if (!question || !batch.length) return { ok: false, reason: "nothing to rank" };
    const file = modelFile(deps.modelsDir(), model) || deps.fileOf?.(model) || "";
    if (!file) return { ok: false, reason: "this reranking model is not installed" };
    const done = await side.withServer(file, async ({ base, key }) => {
      const res = await side.request(`${base}/v1/rerank`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body: JSON.stringify({ query: question.slice(0, 400), documents: batch }),
        signal: AbortSignal.timeout(deps.answerMs ?? 20_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const scores = new Array(batch.length).fill(null);
      for (const row of (await res.json())?.results || [])
        if (row?.index in scores && Number.isFinite(row.relevance_score))
          scores[row.index] = row.relevance_score;
      if (scores.includes(null)) throw new Error("unexpected answer");
      return relative(scores);
    });
    if (done.ok) return { ok: true, model, scores: done.value };
    return {
      ok: false,
      reason: done.failed ? `the reranking model did not answer (${done.reason})` : done.reason,
    };
  }

  return { rank, stop: side.stop, running: side.running };
}

module.exports = { createReranker, modelFile, relative, serverArgs, IDLE_MS };
