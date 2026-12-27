#!/usr/bin/env node
/**
 * The proof that llama.cpp, FRIDAY's main runner, really serves on this PC.
 *
 *   canServeSeveral(server)   reads `llama-server --help`: does this build know the flags of its router mode
 *                             (`--models-preset`, `--models-max`)? A build without them can only hold one model.
 *   proveModel({ ... })       starts the installed server on a free loopback port with one model file, asks one short
 *                             question and one counting prompt, reads the speed, and stops the server again.
 *
 * Setup asks `proveModel` after a chat file arrived; Doctor's thorough check runs this file as a program, because its own
 * rows are synchronous: `node scripts/llama-proof.cjs --json` proves the smallest installed chat model through the router.
 * Nothing here downloads, and nothing outlives the call: only the server started here is stopped.
 */
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn: nodeSpawn, spawnSync } = require("node:child_process");

const load = (name) => require("./electron-module.cjs").load(name);
const LOOPBACK = "127.0.0.1";
/** The marker before the JSON line, so a line the server or a hook prints cannot be mistaken for the answer. */
const PROOF_JSON = "FRIDAY_LLAMA_PROOF ";
/** A large model from a slow disk needs minutes the first time. */
const LOAD_LIMIT_MS = 240_000;
const LOG_CAP = 16_000;

/** Whether the `--help` text names the router flags (electron/llama-runtime.cjs owns the rule). Pure. */
const helpRoutes = (text) => load("llama-runtime.cjs").routerCapable(String(text || "")) === true;

/** `true` or `false`, or null when the program did not answer `--help`. Never throws. */
function canServeSeveral(server, { run = spawnSync } = {}) {
  try {
    const env = { ...process.env };
    delete env.LLAMA_API_KEY;
    const out = run(server, ["--help"], {
      encoding: "utf8",
      timeout: 15_000,
      windowsHide: true,
      shell: false,
      cwd: path.dirname(String(server)),
      env,
    });
    const text = `${out?.stdout || ""}${out?.stderr || ""}`;
    return !out || out.error || !text.trim() ? null : helpRoutes(text);
  } catch {
    return null;
  }
}

/** The line of the server's log that says why a model did not load, or "". Pure. */
function reasonFromLog(log) {
  const lines = String(log || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const hit =
    lines.find((line) => /subprocess is not enabled/i.test(line)) ||
    lines.find((line) =>
      /unknown model architecture|error loading model|invalid magic/i.test(line),
    ) ||
    lines.find((line) => /out of memory|failed to allocate|unable to allocate/i.test(line)) ||
    lines.find((line) => /\berror\b|failed/i.test(line));
  return String(hit || "")
    .replace(/^(?:\[\d+\]\s*)?(?:[\d.]+\s+)?[EWI]\s+/, "")
    .slice(0, 200);
}

/** The preset of one model for the router. The name carries no ":" (the server reads what follows one as a quant). Pure. */
function presetText({ name, model, mmproj = "", ctx = 4096 }) {
  return [
    "version = 1",
    "",
    "[*]",
    "cache-ram = 0",
    "parallel = 1",
    "",
    `[${name}]`,
    `model = ${model}`,
    ...(mmproj ? [`mmproj = ${mmproj}`] : []),
    `ctx-size = ${ctx}`,
    "",
  ].join("\n");
}

/**
 * Start `server`, load `model`, ask, measure, stop. Resolves
 * `{ ok, tokPerS, seconds }` or `{ ok: false, error, timedOut? }`; never throws. `router: true` goes through the router
 * mode the app uses (one parent, one child for the model); the default is one plain server, which is enough for a file.
 * Injectable for tests: `spawn`, `fetchImpl`, `freePort`, `stop`, `sleep`, `now`.
 */
async function proveModel({
  server,
  model,
  mmproj = "",
  ctx = 0,
  router = false,
  speed = true,
  timeoutMs = LOAD_LIMIT_MS,
  spawn = nodeSpawn,
  fetchImpl = fetch,
  freePort,
  stop,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = Date.now,
} = {}) {
  let child = null;
  let dir = "";
  let log = "";
  let ended = null;
  let onExit = null;
  const startedAt = now();
  const left = () => Math.max(0, timeoutMs - (now() - startedAt));
  const failed = (error, extra = {}) => ({
    ok: false,
    error: String(error).slice(0, 220),
    ...extra,
  });
  try {
    const runtime = load("llama-runtime.cjs");
    const key = runtime.newLaunchKey();
    const port = await (freePort || runtime.freeLoopbackPort)();
    const window = Number(ctx) > 0 ? Math.round(Number(ctx)) : 4096;
    const name = "friday-proof";
    let args;
    if (router) {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-llama-proof-"));
      const preset = path.join(dir, "presets.ini");
      fs.writeFileSync(preset, presetText({ name, model, mmproj, ctx: window }), "utf8");
      args = ["--models-preset", preset, "--models-max", "1"];
    } else
      args = [
        "-m",
        model,
        ...(mmproj ? ["--mmproj", mmproj] : []),
        "-c",
        String(window),
        "-np",
        "1",
        "--cache-ram",
        "0",
      ];
    // The key stays in the environment: another program of the user can read a command line.
    child = spawn(
      server,
      [...args, "--host", LOOPBACK, "--port", String(port), "--no-webui", "--no-warmup"],
      {
        cwd: path.dirname(server),
        env: runtime.coreEnv(key),
        windowsHide: true,
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    // Ctrl+C in the middle of a proof leaves no server behind.
    onExit = () => child.kill("SIGKILL");
    process.once("exit", onExit);
    const keep = (chunk) => {
      if (log.length < LOG_CAP) log += String(chunk).slice(0, LOG_CAP - log.length);
    };
    child.stdout?.on("data", keep);
    child.stderr?.on("data", keep);
    child.once("exit", (code) => (ended = `it stopped with exit code ${code}`));
    child.once("error", (err) => (ended = String(err?.message || err)));
    const base = `http://${LOOPBACK}:${port}`;
    for (;;) {
      if (ended) return failed(reasonFromLog(log) || ended);
      const up = await fetchImpl(`${base}/health`, { signal: AbortSignal.timeout(2000) }).then(
        (res) => res.ok,
        () => false,
      );
      if (up) break;
      if (!left()) return failed("it did not finish loading in time", { timedOut: true });
      await sleep(400);
    }
    const ask = async (text, tokens) => {
      const res = await fetchImpl(`${base}/v1/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model: name,
          messages: [{ role: "user", content: text }],
          max_tokens: tokens,
          temperature: 0,
          stream: false,
          // A thinking model spends a short budget on its thinking and answers nothing.
          chat_template_kwargs: { enable_thinking: false },
        }),
        signal: AbortSignal.timeout(Math.max(1000, left())),
      });
      if (!res.ok) {
        const said = await res.text().catch(() => "");
        throw new Error(reasonFromLog(log) || said.slice(0, 160) || `HTTP ${res.status}`);
      }
      return res.json();
    };
    const spoken = (body) => {
      const message = body?.choices?.[0]?.message || {};
      return `${message.content || ""}${message.reasoning_content || ""}`.trim();
    };
    const first = await ask("Reply with the single word: ready", 32);
    if (!spoken(first)) return failed("empty answer");
    let tokPerS = 0;
    if (speed) {
      const counted = await ask("Count from one to twenty in words.", 48).catch(() => null);
      tokPerS = Number(counted?.timings?.predicted_per_second) || 0;
    }
    return {
      ok: true,
      tokPerS: tokPerS > 0 ? tokPerS : null,
      seconds: Math.round((now() - startedAt) / 1000),
    };
  } catch (err) {
    const timedOut = err?.name === "TimeoutError" || err?.name === "AbortError";
    return failed(timedOut ? "it did not answer in time" : (err && err.message) || err, {
      ...(timedOut ? { timedOut: true } : {}),
    });
  } finally {
    if (child?.pid && ended === null) {
      try {
        await (stop || stopChild)(child);
      } catch {
        /* a server that is already gone */
      }
    }
    if (onExit) process.removeListener("exit", onExit);
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

/** Stop the server started here, its child included, and wait a moment for its files to be let go. */
async function stopChild(child) {
  const gone = new Promise((resolve) => child.once("exit", resolve));
  const lifecycle = load("app-lifecycle.cjs");
  lifecycle.stopTreeSync(child.pid, { signal: "SIGTERM", timeoutMs: 15_000 });
  let timer;
  await Promise.race([gone, new Promise((resolve) => (timer = setTimeout(resolve, 8000)))]);
  clearTimeout(timer);
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
}

/** The smallest installed chat model as a file (electron/chat-files.cjs `list`), or null. */
function smallestChatFile(root, { list, env = process.env } = {}) {
  const rows = (list || load("chat-files.cjs").list)({ root, env }) || [];
  return (
    rows
      .filter((row) => row?.model && !/embed|bge-|minilm|rerank/i.test(String(row.tag)))
      .sort((a, b) => (Number(a.bytes) || 0) - (Number(b.bytes) || 0))[0] || null
  );
}

/**
 * The whole proof for Doctor: the installed server, the router mode, the smallest chat model, one answer.
 * `{ state: "ok" | "failed" | "no-runner" | "no-model" | "one-model", tag?, tokPerS?, error? }`; never throws.
 */
async function proveRunner(root, deps = {}) {
  try {
    const server = (deps.findServer || load("llama-runtime.cjs").findServer)(root);
    if (!server) return { state: "no-runner" };
    const several = (deps.canServeSeveral || canServeSeveral)(server);
    const row = smallestChatFile(root, deps);
    if (!row) return { state: "no-model", several };
    const out = await (deps.prove || proveModel)({
      server,
      model: row.model,
      mmproj: row.mmproj || "",
      ctx: 2048,
      router: several === true,
      timeoutMs: deps.timeoutMs || 150_000,
    });
    if (!out.ok) return { state: "failed", tag: row.tag, several, error: out.error };
    return {
      state: several === true ? "ok" : "one-model",
      tag: row.tag,
      several,
      tokPerS: out.tokPerS,
      seconds: out.seconds,
    };
  } catch (err) {
    return { state: "failed", error: String((err && err.message) || err).slice(0, 200) };
  }
}

/** The same proof for a synchronous caller (scripts/check-environment.cjs): one child process, or null without an answer. */
function proveRunnerSync({ run = spawnSync, env = process.env, timeoutMs = 200_000 } = {}) {
  try {
    const out = run(process.execPath, [__filename, "--json"], {
      encoding: "utf8",
      timeout: timeoutMs,
      windowsHide: true,
      shell: false,
      env,
    });
    const line = String(out?.stdout || "")
      .split(/\r?\n/)
      .reverse()
      .find((text) => text.startsWith(PROOF_JSON));
    return line ? JSON.parse(line.slice(PROOF_JSON.length)) : null;
  } catch {
    return null;
  }
}

module.exports = {
  PROOF_JSON,
  helpRoutes,
  canServeSeveral,
  reasonFromLog,
  presetText,
  proveModel,
  smallestChatFile,
  proveRunner,
  proveRunnerSync,
};

if (require.main === module) {
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => process.exit(130));
  const root = require("./friday-root.cjs").workspaceRootOrDev({ record: false }).root;
  // The models Ollama holds are read where this PC keeps them.
  process.env.FRIDAY_ROOT = process.env.FRIDAY_ROOT || root;
  load("tool-places.cjs").applyToolPlaces({ root: process.env.FRIDAY_ROOT });
  proveRunner(root).then((proof) => {
    process.stdout.write(`${PROOF_JSON}${JSON.stringify(proof)}\n`);
    require("./leave.cjs").leave(proof.state === "failed" ? 1 : 0);
  });
}
