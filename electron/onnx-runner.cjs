/**
 * FRIDAY · the ONNX runner: own models in the ONNX format, the ones llama.cpp and Ollama cannot open.
 *
 * kernel/onnx_server.py serves one folder of models/imported at a time, on this PC only, with a key made for each app run.
 * Memory (embedding) and reranking folders need nothing more than the kernel's own Python packages. A chat folder needs
 * the optional "ONNX runner" package; without it the model is listed as what it is and the page offers the install.
 * The server starts with the first use and ends after two quiet minutes (electron/llama-side-server.cjs).
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createSideServer } = require("./llama-side-server.cjs");

const TOOL_ID = "ONNX runner";
/** The address of kernel/local_engines.json: a chat turn is sent there with this run's key. */
const PORT = 8084;
const ENDPOINT = `http://127.0.0.1:${PORT}`;
const IDLE_MS = 5 * 60 * 1000;

const python = () => require("./python.cjs").helperPython();

/** The folders packages lie in, beside an interpreter. */
function packageFolders(exe) {
  const home = path.dirname(path.dirname(exe));
  const list = (dir) => {
    try {
      return fs.readdirSync(dir);
    } catch {
      return [];
    }
  };
  return [
    path.join(home, "Lib", "site-packages"),
    path.join(path.dirname(exe), "Lib", "site-packages"),
    ...list(path.join(home, "lib")).map((name) => path.join(home, "lib", name, "site-packages")),
  ];
}
const has = (name, exe = python()) =>
  Boolean(exe) && packageFolders(exe).some((dir) => fs.existsSync(path.join(dir, name)));

/** Can it run this kind now? Chat needs the optional package, the memory kinds only what the kernel has. */
const ready = (kind) =>
  has("onnxruntime") && (kind === "chat" ? has("onnxruntime_genai") : has("tokenizers"));

/** For the runner list: installed means that it can do everything it is offered for. */
const detect = () => ({ installed: ready("chat") });

/** An own ONNX folder by its slug, `{ slug, tag, dir, kind, bytes }`, or null. The import wrote its note beside the files. */
function modelAt(root, slug) {
  if (!root || !/^[\w.-]+$/.test(String(slug || "")) || /^\.+$/.test(slug)) return null;
  const dir = path.join(root, "models", "imported", slug);
  try {
    const { kind } = JSON.parse(fs.readFileSync(path.join(dir, ".friday-import.json"), "utf8"));
    if (!["chat", "embedding", "rerank"].includes(kind)) return null;
    let bytes = 0;
    let graph = kind === "chat" && fs.existsSync(path.join(dir, "genai_config.json"));
    for (const at of [dir, path.join(dir, "onnx")])
      for (const name of fs.existsSync(at) ? fs.readdirSync(at) : []) {
        if (!/\.onnx([._]data(_\d+)?)?$/i.test(name)) continue;
        bytes += fs.statSync(path.join(at, name)).size;
        graph ||= /\.onnx$/i.test(name) && kind !== "chat";
      }
    return graph && bytes ? { slug, tag: `imported-${slug}`, dir, kind, bytes } : null;
  } catch {
    return null;
  }
}

/** Every own ONNX model. */
function list(root) {
  try {
    return fs
      .readdirSync(path.join(root, "models", "imported"))
      .map((slug) => modelAt(root, slug))
      .filter(Boolean);
  } catch {
    return [];
  }
}

function scriptPath() {
  const here = path.join(__dirname, "..", "kernel", "onnx_server.py");
  if (fs.existsSync(here)) return here;
  return path.join(process.resourcesPath || "", "kernel", "onnx_server.py");
}

/** `deps`: `root()`, `admit(run)`, and what a test replaces (`python`, `port`, `spawn`, `fetch`, `idleMs`, ...). */
function createOnnxRunner(deps = {}) {
  const llama = require("./llama-runtime.cjs");
  const key = llama.newLaunchKey();
  let current = null;
  const side = createSideServer({
    label: "ONNX model server",
    idleMs: IDLE_MS,
    startMs: 60_000,
    // The shared part starts any loopback server with a key: here it is the kernel's Python.
    runtime: {
      findServer: () => (deps.python || python)(),
      freeLoopbackPort: async () => deps.port || PORT,
      newLaunchKey: () => key,
      coreEnv: () => ({
        ...require("./python-places.cjs").isolatedPythonEnv(process.env),
        FRIDAY_ONNX_KEY: key,
        FRIDAY_PARENT_PID: String(process.pid),
      }),
    },
    missing: "FRIDAY's Python environment is not ready",
    args: (dir, port, threads) => [
      scriptPath(),
      ...["--model", dir, "--kind", modelAt(deps.root(), path.basename(dir))?.kind || "chat"],
      ...["--port", String(port), "--threads", String(threads)],
    ],
    ...deps,
  });

  /** Have this model answer: `{ ok, base, key }` or `{ ok: false, reason }`. */
  async function open(slug) {
    const model = modelAt(deps.root(), slug);
    if (!model) return { ok: false, reason: "this ONNX model is not on this PC" };
    if (!(deps.ready || ready)(model.kind))
      return {
        ok: false,
        reason:
          model.kind === "chat"
            ? "it needs the ONNX runner package (Models, Local, Engines)"
            : "FRIDAY's Python environment has no ONNX Runtime",
      };
    if (side.running() && current?.slug !== slug) await side.stopAndWait();
    current = model;
    const at = await side.open(model.dir);
    return at.ok ? { ...at, base: `${at.base}/v1`, model } : at;
  }

  async function ask(slug, where, body, timeout = 60_000) {
    const at = await open(slug);
    if (!at.ok) return at;
    try {
      const res = await side.request(`${at.base}${where}`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${at.key}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeout),
      });
      const answer = await res.json().catch(() => null);
      return res.ok
        ? { ok: true, body: answer }
        : {
            ok: false,
            reason: String(answer?.error?.message || `HTTP ${res.status}`).slice(0, 200),
          };
    } catch (error) {
      return { ok: false, reason: String(error?.message || error) };
    }
  }

  /** The scores of a reranking model in the order given, 0 to 1 beside the best (as electron/rerank-server.cjs). */
  async function rank(slug, { query, texts } = {}) {
    const documents = (Array.isArray(texts) ? texts : [])
      .slice(0, 40)
      .map((text) => String(text || "").slice(0, 1500));
    if (!String(query || "").trim() || !documents.length)
      return { ok: false, reason: "nothing to rank" };
    const done = await ask(slug, "/rerank", { query: String(query).slice(0, 400), documents });
    if (!done.ok) return { ok: false, reason: done.reason };
    const scores = (done.body?.results || []).map((row) => row.relevance_score);
    return scores.length === documents.length && scores.every(Number.isFinite)
      ? {
          ok: true,
          model: `imported-${slug}`,
          scores: require("./rerank-server.cjs").relative(scores),
        }
      : { ok: false, reason: "unexpected answer" };
  }

  /** One real question of the model's own kind: only an answer makes it ready. */
  async function test(slug, kind) {
    if (kind === "rerank") {
      const done = await rank(slug, { query: "tea", texts: ["a cup of tea", "a red car"] });
      return done.ok ? { ok: true } : { ok: false, error: done.reason };
    }
    const chat = kind === "chat";
    const done = await ask(
      slug,
      chat ? "/chat/completions" : "/embeddings",
      chat
        ? {
            messages: [{ role: "user", content: "Reply with the single word: ready." }],
            max_tokens: 24,
          }
        : { input: ["ready"] },
      120_000,
    );
    const said = chat
      ? String(done.body?.choices?.[0]?.message?.content || "").trim()
      : done.body?.data?.[0]?.embedding?.length;
    return done.ok && said
      ? { ok: true, response: chat ? said.slice(0, 200) : undefined }
      : { ok: false, error: done.reason || "it gave no answer" };
  }

  return {
    open,
    rank,
    test,
    key,
    stop: side.stop,
    running: side.running,
    list: () => list(deps.root()),
  };
}

module.exports = { createOnnxRunner, detect, ready, modelAt, list, TOOL_ID, PORT, ENDPOINT };
