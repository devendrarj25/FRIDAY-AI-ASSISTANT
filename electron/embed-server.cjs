/**
 * FRIDAY · the memory (embedding) model on llama.cpp.
 *
 * `llama-server --embeddings` on the very file the other runner used, so its numbers are the same (measured 2026-12-27:
 * cosine 0.99999997 between the two) and nothing has to be read again. Which file: the tag's own (electron/chat-files.cjs);
 * for bge-m3 also FRIDAY's recall file (config/friday-core.json). It has its own small server (electron/llama-side-server.cjs):
 * the kernel asks for it before a search and talks to it directly.
 */
"use strict";

const fs = require("node:fs");
const { createSideServer, IDLE_MS } = require("./llama-side-server.cjs");

/** Four texts are read side by side; each has room for a passage of 1500 characters, Devanagari included. */
const SLOTS = 4;
const TEXT_TOKENS = 2048;

function serverArgs(file, port, threads, onCard = false) {
  return [
    ...["-m", file, "--embeddings", "--host", "127.0.0.1", "--port", String(port)],
    ...["-c", String(SLOTS * TEXT_TOKENS), "-np", String(SLOTS)],
    ...["-b", String(TEXT_TOKENS), "-ub", String(TEXT_TOKENS)],
    // "-ngl 0" alone still takes a few hundred MB of the card for its work; without a device it takes none.
    ...(onCard ? ["-ngl", "99"] : ["-ngl", "0", "--device", "none"]),
    ...["-t", String(threads), "--no-webui"],
  ];
}

/**
 * @param {object} deps those of the side server, and `fileOf(tag)` (the file of an embedding model, or ""), `onCard()`
 *   (is there room on the graphics card now)
 */
function createEmbedServer(deps = {}) {
  const side = createSideServer({
    label: "memory model server",
    args: (file, port, threads) => serverArgs(file, port, threads, deps.onCard?.() === true),
    ...deps,
  });
  return {
    /** The server that holds this model now, started when it is not: `{ ok, base, key }` or `{ ok: false, reason }`. */
    async open(tag) {
      const file = String(deps.fileOf?.(tag) || "");
      if (!file || !fs.existsSync(file))
        return { ok: false, reason: "llama.cpp has no file of this memory model" };
      const at = await side
        .open(file)
        .catch((error) => ({ ok: false, reason: String(error?.message || error) }));
      return at.ok ? { ...at, base: `${at.base}/v1` } : at;
    },
    stop: side.stop,
    running: side.running,
  };
}

module.exports = { createEmbedServer, serverArgs, IDLE_MS };
