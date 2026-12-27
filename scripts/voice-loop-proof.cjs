#!/usr/bin/env node
/**
 * The whole voice loop, proven without a microphone: FRIDAY herself is started (the real window, main process, kernel,
 * speech worker, voice and brain), hears recorded speech through the page's own microphone door, and answers aloud into
 * a speaker nobody hears. What she heard, when she answered and when she stopped is measured on the sound itself.
 *
 *   node scripts/voice-loop-proof.cjs list                          the scenarios and the lines
 *   node scripts/voice-loop-proof.cjs run [--root FRIDAY_ROOT]      all scenarios
 *        [--only cold,lines,interrupt,...] [--lines q-time,s-haan]  only some
 *        [--brain ollama|script] [--ollama URL]                     the brain: an Ollama that runs, or the stand-in
 *        [--ear auto|nemotron|off]                                  the streaming ear: as the PC measures, always, never
 *        [--work DIR] [--keep] [--out REPORT.json]
 *
 * With --work or --keep the folder stays: heard/<line>.json is what happened, heard/<line>-*.wav what the ear got.
 *
 * The owner's data is never opened: FRIDAY runs on a new folder in the temporary place of this PC, whose `models` and
 * `cache/stt` only link to the models of FRIDAY_ROOT. Nothing is downloaded. The lines (testing/voice-loop/lines.json)
 * are spoken once with the voices of kernel/voices, so no recording lies in the repository; a room (noise, another voice,
 * distance, a very low voice) is added to the sound here, always the same way. The page side is testing/voice-loop/page.js.
 * The stand-in brain answers like Ollama, with a first word after about 0.4 s and then 25 words a second.
 *
 * What it cannot prove: a real microphone and room, the speaker, the echo removal of the browser (the sound that is let
 * back is raw, which is harder than a real room), Windows and a graphics card.
 *
 * Exit: 0 every scenario passed, 1 a scenario failed (its reason is printed), 2 refused (a part is missing).
 */
"use strict";

const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { loadTs } = require("./voice-eval.cjs");

const REPO = path.resolve(__dirname, "..");
const LINES_FILE = path.join(REPO, "testing", "voice-loop", "lines.json");
const PAGE_FILE = path.join(REPO, "testing", "voice-loop", "page.js");
const SURROUNDINGS_FILE = path.join(REPO, "testing", "voice-loop", "surroundings.cjs");
const RATE = 48_000;
const EXIT = { OK: 0, FAILED: 1, REFUSED: 2 };

const wait = (ms) => new Promise((done) => setTimeout(done, ms));

class Refused extends Error {}

/* ------------------------------------------------------------------ sound */

/** A 16-bit mono WAV as samples at RATE. */
function readWav(file) {
  const bytes = fs.readFileSync(file);
  let at = 12;
  let rate = 0;
  let data = null;
  while (at + 8 <= bytes.length) {
    const id = bytes.toString("latin1", at, at + 4);
    const size = bytes.readUInt32LE(at + 4);
    if (id === "fmt ") rate = bytes.readUInt32LE(at + 12);
    if (id === "data") data = bytes.subarray(at + 8, Math.min(bytes.length, at + 8 + size));
    at += 8 + size + (size % 2);
  }
  if (!rate || !data) throw new Refused(`${path.basename(file)} is no WAV file`);
  const samples = new Float32Array(Math.floor(data.length / 2));
  for (let i = 0; i < samples.length; i += 1) samples[i] = data.readInt16LE(i * 2) / 32768;
  if (rate === RATE) return samples;
  const out = new Float32Array(Math.floor((samples.length * RATE) / rate));
  for (let i = 0; i < out.length; i += 1) {
    const x = (i * rate) / RATE;
    const n = Math.floor(x);
    const a = samples[n] ?? 0;
    out[i] = a + ((samples[n + 1] ?? a) - a) * (x - n);
  }
  return out;
}

function wavBase64(samples) {
  const out = Buffer.alloc(44 + samples.length * 2);
  out.write("RIFF", 0, "latin1");
  out.writeUInt32LE(36 + samples.length * 2, 4);
  out.write("WAVEfmt ", 8, "latin1");
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(RATE, 24);
  out.writeUInt32LE(RATE * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write("data", 36, "latin1");
  out.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i += 1)
    out.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), 44 + i * 2);
  return out.toString("base64");
}

/** Only the speech: the quiet before and after it is cut off, so its end is the end of the last word. */
function trimmed(samples) {
  const step = RATE / 100;
  let first = -1;
  let last = 0;
  for (let at = 0; at + step <= samples.length; at += step) {
    let sum = 0;
    for (let i = 0; i < step; i += 1) sum += samples[at + i] ** 2;
    if (Math.sqrt(sum / step) < 0.006) continue;
    if (first < 0) first = at;
    last = at + step;
  }
  // A soft first letter ("Friday", "sunao") lies under the bar: it stays.
  return first < 0 ? samples : samples.slice(Math.max(0, first - RATE / 10), last);
}

const levelTo = (samples, rms) => {
  let sum = 0;
  for (const v of samples) sum += v * v;
  const gain = rms / Math.max(1e-6, Math.sqrt(sum / samples.length));
  return samples.map((v) => v * gain);
};

/** The same noise on every run. */
function seeded(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

/** A fan and a street: noise that is stronger in the low tones. */
function fan(seconds, rms) {
  const random = seeded(7919);
  const out = new Float32Array(Math.round(seconds * RATE));
  let low = 0;
  for (let i = 0; i < out.length; i += 1) {
    low += 0.03 * (random() * 2 - 1 - low);
    out[i] = low + 0.05 * (random() * 2 - 1);
  }
  return levelTo(out, rms);
}

/** Across the room: the high tones are gone, the walls answer, and it is quiet. */
function acrossTheRoom(samples) {
  const dull = new Float32Array(samples.length + RATE / 3);
  let low = 0;
  for (let i = 0; i < dull.length; i += 1) {
    low += 0.35 * ((samples[i] ?? 0) - low);
    dull[i] = low;
  }
  const out = Float32Array.from(dull);
  for (const [ms, gain] of [
    [23, 0.45],
    [41, 0.35],
    [67, 0.27],
    [109, 0.18],
    [173, 0.11],
  ]) {
    const by = Math.round((ms * RATE) / 1000);
    for (let i = by; i < out.length; i += 1) out[i] += gain * dull[i - by];
  }
  return levelTo(out, 0.012);
}

/** How long a fan or a television runs before somebody speaks. */
const ROOM_MS = 5_000;
/** The usual level of a voice at a desk. */
const NEAR = 0.06;
function inRoom(samples, room) {
  if (room === "far") return acrossTheRoom(samples);
  if (room === "low") return levelTo(samples, 0.006);
  return levelTo(samples, NEAR);
}

/* ------------------------------------------------------------------ the recordings */

function pythonExe(root) {
  const { resolvePython } = require("../electron/python.cjs");
  const venv = path.join(
    REPO,
    ".venv",
    process.platform === "win32" ? "Scripts/python.exe" : "bin/python",
  );
  if (fs.existsSync(venv)) return venv;
  const found = resolvePython({ root });
  return typeof found === "string" ? found : found?.exe || "python";
}

/** Speak every line once with the shipped voices; a clip that is there already is kept. */
async function record(lines, dir, root, log) {
  fs.mkdirSync(dir, { recursive: true });
  const jobs = [];
  for (const line of lines)
    line.say.split("|").forEach((text, part) => {
      const file = path.join(dir, `${line.id}-${part}.wav`);
      if (!fs.existsSync(file)) jobs.push({ text: text.trim(), style: line.voice, out: file });
    });
  if (!jobs.length) return;
  log(`recording ${jobs.length} clips with the voices of kernel/voices`);
  const worker = spawn(
    pythonExe(root),
    ["-B", path.join(REPO, "kernel", "voice_runtime.py"), "--serve"],
    {
      env: { ...process.env, FRIDAY_ROOT: root, PYTHONIOENCODING: "utf-8" },
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    },
  );
  let answer = null;
  let rest = "";
  worker.stdout.setEncoding("utf8");
  worker.stdout.on("data", (text) => {
    rest += text;
    const rows = rest.split("\n");
    rest = rows.pop();
    for (const row of rows) {
      try {
        const value = JSON.parse(row);
        if (value.id === "clip") answer?.(value);
      } catch {
        /* a line of the worker that is no answer */
      }
    }
  });
  try {
    for (const job of jobs) {
      const made = await new Promise((done) => {
        answer = done;
        worker.once("exit", () => done({ ok: false, reason: "the voice process ended" }));
        worker.stdin.write(`${JSON.stringify({ id: "clip", op: "speak", lang: "hi", ...job })}\n`);
      });
      if (!made.ok) throw new Refused(`the recordings could not be made: ${made.reason}`);
      if (made.engine && made.engine !== "friday-live")
        throw new Refused("the recordings need FRIDAY Voice Live in models/friday-live-voice");
    }
  } finally {
    worker.kill();
  }
}

/* ------------------------------------------------------------------ the brain */

/** Answers of the stand-in, by what was asked. The real words do not matter, their length and pace do. */
const STAND_IN = [
  [/long|lambi|लंबी|kahani|कहानी|story/i, "LONG"],
  [/capital|राजधानी|rajdhani/i, "Wo Dilli hai. Ek bada aur purana sheher."],
  [/./, "Haan ji, main yahin hoon. Batao, aage kya karna hai?"],
];
const LONG_ANSWER =
  "Ek gaon mein ek ladki rehti thi, jise taare bahut pasand the. Har raat woh chhat par jaati aur unhe ginti thi. Ek din usne ek naya taara dekha, jo sabse zyada chamak raha tha. Usne socha ki yeh taara usse kuch kehna chahta hai. Phir woh roz usse baat karne lagi, aur gaon ke log bhi uske saath aane lage.";

/** A server that speaks Ollama's language: list, show, chat. `state` is changed by the scenarios. */
function scriptedBrain() {
  const state = {
    firstMs: 400,
    wordsPerS: 25,
    models: true,
    hang: false,
    asked: [],
    askedAt: 0,
    lastAsk: null,
  };
  const name = "qwen3.5:2b";
  const details = {
    format: "gguf",
    family: "qwen35",
    families: ["qwen35"],
    parameter_size: "2.3B",
    quantization_level: "Q8_0",
  };
  const row = { name, model: name, size: 2_700_000_000, digest: "0".repeat(64), details };
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (part) => (body += part));
    req.on("end", async () => {
      const json = (value, status = 200) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(value));
      };
      const url = req.url.split("?")[0];
      if (url === "/" || url === "/api/version") return json({ version: "0.40.0" });
      if (url === "/api/tags") return json({ models: state.models ? [row] : [] });
      if (url === "/api/ps")
        return json({
          models: state.models ? [{ ...row, size_vram: 0, context_length: 8192 }] : [],
        });
      if (url === "/api/show")
        return json({ details, capabilities: ["completion", "tools"], model_info: {} });
      if (url === "/v1/models")
        return json({ data: state.models ? [{ id: name, object: "model" }] : [] });
      if (url !== "/api/chat" && url !== "/api/generate" && url !== "/v1/chat/completions")
        return json({ error: "not found" }, 404);
      if (!state.models) return json({ error: `model '${name}' not found` }, 404);
      const ask = JSON.parse(body || "{}");
      const text = String(ask.messages?.findLast?.((m) => m.role === "user")?.content ?? "");
      if (!ask.messages?.length) return json({ model: name, done: true, done_reason: "load" });
      state.asked.push(text);
      state.askedAt = Date.now();
      state.lastAsk = ask;
      let answer = STAND_IN.find(([test]) => test.test(text))?.[1] ?? "Haan ji.";
      if (answer === "LONG") answer = LONG_ANSWER;
      const open = url.startsWith("/v1");
      if (ask.stream === false)
        return json(
          open
            ? { choices: [{ message: { role: "assistant", content: answer } }] }
            : { model: name, message: { role: "assistant", content: answer }, done: true },
        );
      res.writeHead(200, { "Content-Type": open ? "text/event-stream" : "application/x-ndjson" });
      const send = (word, done) =>
        res.write(
          open
            ? `data: ${JSON.stringify({ choices: [{ delta: done ? {} : { content: word }, finish_reason: done ? "stop" : null }] })}\n\n${done ? "data: [DONE]\n\n" : ""}`
            : `${JSON.stringify({ model: name, message: { role: "assistant", content: word }, done, ...(done ? { done_reason: "stop", eval_count: 20, eval_duration: 8e8 } : {}) })}\n`,
        );
      await wait(state.firstMs);
      for (const word of answer.match(/\S+\s*/g)) {
        while (state.hang && !res.destroyed) await wait(100);
        if (res.destroyed) return;
        send(word, false);
        await wait(1000 / state.wordsPerS);
      }
      send("", true);
      res.end();
    });
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  return {
    state,
    listen: (port) => new Promise((done) => server.listen(port, "127.0.0.1", done)),
    /** The model server dies, connections and all. */
    kill: () => {
      const closed = new Promise((done) => server.close(done));
      for (const socket of sockets) socket.destroy();
      return closed;
    },
  };
}

/* ------------------------------------------------------------------ FRIDAY */

const freePort = () =>
  new Promise((done) => {
    const probe = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });

/** A folder that only points at the owner's models: his data stays unread and unwritten. */
function proofRoot(work, modelsRoot) {
  const root = path.join(work, "root");
  const link = (from, to) => {
    if (fs.existsSync(to) || !fs.existsSync(from)) return;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.symlinkSync(from, to, fs.statSync(from).isDirectory() ? "junction" : "file");
  };
  for (const place of ["models", path.join("cache", "stt")]) {
    const from = path.join(modelsRoot, place);
    if (!fs.existsSync(from)) continue;
    for (const entry of fs.readdirSync(from)) {
      if (fs.statSync(path.join(from, entry)).isDirectory())
        link(path.join(from, entry), path.join(root, place, entry));
    }
  }
  return root;
}

async function connect(port, until) {
  for (;;) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = list.find(
        (row) => row.type === "page" && /^http:\/\/127\.0\.0\.1/.test(row.url),
      );
      if (page) {
        const socket = new WebSocket(page.webSocketDebuggerUrl);
        await new Promise((done, fail) => {
          socket.onopen = done;
          socket.onerror = () => fail(new Error("no page"));
        });
        const waiting = new Map();
        let id = 0;
        socket.onmessage = (message) => {
          const reply = JSON.parse(message.data);
          const [done, fail] = waiting.get(reply.id) ?? [];
          waiting.delete(reply.id);
          if (reply.error) fail?.(new Error(reply.error.message));
          else done?.(reply.result);
        };
        socket.onclose = () => {
          for (const [, fail] of waiting.values()) fail(new Error("the page is gone"));
          waiting.clear();
        };
        const send = (method, params = {}) =>
          new Promise((done, fail) => {
            if (socket.readyState !== WebSocket.OPEN) return fail(new Error("the page is gone"));
            id += 1;
            waiting.set(id, [done, fail]);
            socket.send(JSON.stringify({ id, method, params }));
          });
        const run = async (code) => {
          const answer = await send("Runtime.evaluate", {
            expression: `(async()=>{${code}})()`,
            awaitPromise: true,
            returnByValue: true,
          });
          if (answer.exceptionDetails)
            throw new Error(
              answer.exceptionDetails.exception?.description || answer.exceptionDetails.text,
            );
          return answer.result.value;
        };
        return { send, run, close: () => socket.close() };
      }
    } catch {
      /* not up yet */
    }
    if (Date.now() > until) throw new Error("FRIDAY's window did not open");
    await wait(200);
  }
}

/** Every process below `pid`, as { pid, command }. */
function processesBelow(pid) {
  const rows = [];
  if (process.platform === "win32") {
    const out = spawnSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-Command",
        "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress",
      ],
      { encoding: "utf8", windowsHide: true, maxBuffer: 64 * 1024 * 1024 },
    );
    for (const row of JSON.parse(out.stdout || "[]"))
      rows.push({
        pid: row.ProcessId,
        parent: row.ParentProcessId,
        command: row.CommandLine || "",
      });
  } else {
    const out = spawnSync("ps", ["-eo", "pid=,ppid=,args="], { encoding: "utf8" });
    for (const row of out.stdout.split("\n")) {
      const [, id, parent, command] = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(row) ?? [];
      if (id) rows.push({ pid: Number(id), parent: Number(parent), command });
    }
  }
  const mine = new Set([pid]);
  for (let grew = true; grew;) {
    grew = false;
    for (const row of rows)
      if (mine.has(row.parent) && !mine.has(row.pid)) {
        mine.add(row.pid);
        grew = true;
      }
  }
  return rows.filter((row) => mine.has(row.pid) && row.pid !== pid);
}

const LIB = `/@fs${REPO.replace(/\\/g, "/").replace(/^([A-Za-z]:)/, "/$1")}/src/lib/friday/`;

/** What runs in the page beside FRIDAY: it writes down every change of what the owner would see and hear. */
const WATCH = `
  const { assistantMode } = await import("${LIB}assistant-mode.ts");
  const { spokenCaptions } = await import("${LIB}voice-engine/spoken-captions.ts");
  const { voiceLatency } = await import("${LIB}voice-engine/latency-monitor.ts");
  const { preferences } = await import("${LIB}preferences.ts");
  const { brain } = await import("${LIB}brain-engine.ts");
  const { autonomy } = await import("${LIB}self/autonomy.ts");
  // Nothing on this PC is opened, changed or sent for a proof: every action waits for a yes that never comes.
  autonomy.update({ approvalLevel: "strict" });
  const P = window.__proof;
  Object.assign(P, { assistantMode, preferences, brain, spokenCaptions });
  if (P.watching) return true;
  P.watching = true;
  let old = {};
  let log = 0;
  const seen = new Set();
  const look = () => {
    const s = assistantMode.getSnapshot();
    for (const key of ["voiceState", "status", "interim", "speaking", "listening", "awake", "mode", "error"])
      if (old[key] !== s[key]) P.note(key, { value: s[key] });
    old = { voiceState: s.voiceState, status: s.status, interim: s.interim, speaking: s.speaking, listening: s.listening, awake: s.awake, mode: s.mode, error: s.error };
    for (const row of s.captions) {
      const id = row.id + (row.partial ? "p" : "") + row.text + (row.tag ?? "");
      if (seen.has(id) || row.partial) continue;
      seen.add(id);
      P.note("caption", { who: row.who, text: row.text, tag: row.tag ?? "", id: row.id });
    }
    for (const row of s.voiceLog) {
      if (row.at <= log) continue;
      P.note("trace", { stage: row.stage, detail: row.detail });
      if (/^utterance captured/.test(row.detail)) P.got(assistantMode.dictation?.lastSamples);
    }
    log = Math.max(log, ...s.voiceLog.map((row) => row.at));
  };
  assistantMode.subscribe(look);
  look();
  const answering = new Set();
  window.friday?.onChatDelta?.((part) => {
    const id = String(part?.requestId ?? "");
    if (answering.has(id)) return;
    answering.add(id);
    P.note("first-word", { value: id });
  });
  let lit = "";
  spokenCaptions.subscribe(() => {
    const c = spokenCaptions.read();
    if (c.text === lit) return;
    lit = c.text;
    P.note("lit", { text: c.text, cut: c.cut });
  });
  const budget = voiceLatency.recordBudget.bind(voiceLatency);
  voiceLatency.recordBudget = (turn) => { P.note("stages", { turn: { ...turn } }); return budget(turn); };
  return true;`;

async function startFriday({ work, root, modelsRoot, ollama, vitePort, google = "", log }) {
  const electron = require("electron");
  const port = await freePort();
  const home = path.join(work, "home");
  const userData = path.join(home, "FRIDAY");
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(
    path.join(userData, "friday-settings.json"),
    JSON.stringify({ workspaceRoot: root }),
  );
  const env = {
    ...process.env,
    XDG_CONFIG_HOME: home,
    FRIDAY_NO_SPLASH: "1",
    FRIDAY_DEV_URL: `http://127.0.0.1:${vitePort}`,
    OLLAMA_HOST: ollama,
    // A FRIDAY that already runs on this PC keeps her own kernel.
    FRIDAY_KERNEL_PORT: String(await freePort()),
    PATH: `${path.dirname(pythonExe(modelsRoot))}${path.delimiter}${process.env.PATH}`,
    NO_PROXY: `127.0.0.1,localhost,${process.env.NO_PROXY || ""}`,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  delete env.FRIDAY_ROOT;
  if (google) env.FRIDAY_PROOF_GOOGLE = google;
  env.FRIDAY_PROOF_FREE_MB = path.join(work, "free-mb.txt");
  fs.rmSync(env.FRIDAY_PROOF_FREE_MB, { force: true });
  const switches = [
    "--require",
    SURROUNDINGS_FILE,
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userData}`,
    "--use-fake-device-for-media-stream",
    "--use-fake-ui-for-media-stream",
    "--autoplay-policy=no-user-gesture-required",
  ];
  if (process.platform === "linux") switches.push("--no-sandbox", "--ozone-platform=headless");
  const output = fs.openSync(path.join(work, "friday.log"), "a");
  const startedAt = Date.now();
  const child = spawn(electron, [...switches, REPO], {
    cwd: REPO,
    env,
    stdio: ["ignore", output, output],
    windowsHide: true,
  });
  const page = await connect(port, Date.now() + 90_000);
  await page.send("Page.enable");
  await page.send("Page.addScriptToEvaluateOnNewDocument", {
    source: fs.readFileSync(PAGE_FILE, "utf8"),
  });
  await page.send("Page.reload");
  const until = Date.now() + 90_000;
  for (;;) {
    try {
      if (await page.run(`if (!window.__proof) return false; ${WATCH}`)) break;
    } catch {
      /* the page is still loading */
    }
    if (Date.now() > until) throw new Error("FRIDAY's page did not load");
    await wait(200);
  }
  log(`FRIDAY is open after ${((Date.now() - startedAt) / 1000).toFixed(1)} s`);
  const friday = {
    child,
    page,
    run: page.run,
    /** What happened since `from` (an index into the page's own record). */
    events: (from = 0) => page.run(`return window.__proof.events.slice(${from})`),
    count: () => page.run("return window.__proof.events.length"),
    say: (clips, options = {}) =>
      page.run(`return window.__proof.say(${JSON.stringify(clips)}, ${JSON.stringify(options)})`),
    bed: (clip, gain = 1) =>
      page.run(`return window.__proof.bed(${JSON.stringify(clip)}, ${gain})`),
    echo: (gain) => page.run(`window.__proof.echo(${gain})`),
    state: () =>
      page.run(
        "const s = window.__proof.assistantMode.getSnapshot(); return { voiceState: s.voiceState, status: s.status, awake: s.awake, speaking: s.speaking, listening: s.listening, error: s.error, ear: s.ear, stt: s.stt, tts: s.tts, sounding: window.__proof.sounding() };",
      ),
    /** End one of her helper processes, as a crash would. */
    crash: (pattern) => {
      const hit = processesBelow(child.pid).filter((row) => pattern.test(row.command));
      for (const row of hit) {
        try {
          process.kill(row.pid, "SIGKILL");
        } catch {
          /* it is gone already */
        }
      }
      return hit.length;
    },
    helpers: () => processesBelow(child.pid),
    /** What FRIDAY reads as free memory; null is the real figure again. */
    freeMb: (mb) =>
      mb === null
        ? fs.rmSync(env.FRIDAY_PROOF_FREE_MB, { force: true })
        : fs.writeFileSync(env.FRIDAY_PROOF_FREE_MB, String(mb)),
    close: async () => {
      page.close();
      const below = processesBelow(child.pid);
      child.kill();
      for (let i = 0; i < 40 && child.exitCode === null && child.signalCode === null; i += 1)
        await wait(250);
      for (const row of below)
        try {
          process.kill(row.pid, "SIGKILL");
        } catch {
          /* it ended with her */
        }
    },
  };
  return friday;
}

/* ------------------------------------------------------------------ one turn */

const kinds = (events, kind) => events.filter((row) => row.kind === kind);

/** Say a line and follow it to the end of her answer. The figures are milliseconds from the end of the speech. */
async function turn(friday, clip, { gapMs = 0, limitMs = 45_000, expectSilence = false } = {}) {
  const from = await friday.count();
  const { end } = await friday.say(clip, { gapMs });
  const until = Date.now() + limitMs;
  let events = [];
  let calm = 0;
  while (Date.now() < until) {
    await wait(150);
    events = await friday.events(from);
    const now = await friday.run("return performance.now()");
    if (now < end + 300) continue;
    const state = await friday.state();
    const spoke = kinds(events, "sound-on").some((row) => row.t > end - 200);
    const idle =
      !state.speaking &&
      !state.sounding &&
      /^(LISTENING|IDLE|WAKE_WAIT|READY)/.test(state.voiceState);
    calm = idle ? calm + 150 : 0;
    if (spoke && calm >= 1500) break;
    if (expectSilence && calm >= 4000) break;
    if (!spoke && calm >= 12_000) break;
  }
  const heard = kinds(events, "caption").filter((row) => row.who === "user");
  const said = kinds(events, "caption").filter((row) => row.who === "friday");
  const after = (row) => (row ? Math.round(row.t - end) : null);
  const answered = events.find((row) => row.kind === "sound-on" && row.t > end - 200);
  const lit = kinds(events, "lit").find((row) => row.t > end - 200 && row.text);
  return {
    heard: heard.map((row) => row.text).join(" / "),
    tags: heard.map((row) => row.tag),
    said: said.map((row) => row.text).join(" / "),
    turns: heard.length,
    heardMs: after(heard[0]),
    soundMs: after(answered),
    captionLagMs: answered && lit ? Math.round(lit.t - answered.t) : null,
    stages: kinds(events, "stages").at(-1)?.turn ?? null,
    end,
    events,
  };
}

/* ------------------------------------------------------------------ the scenarios */

const median = (values) => {
  const rows = values.filter(Number.isFinite).sort((a, b) => a - b);
  return rows.length ? rows[Math.floor((rows.length - 1) / 2)] : null;
};
const slow = (values) => {
  const rows = values.filter(Number.isFinite).sort((a, b) => a - b);
  return rows.length ? rows[Math.min(rows.length - 1, Math.ceil(rows.length * 0.95) - 1)] : null;
};

/** Every scenario gets `lab` (below) and answers with rows for the report and the faults it found. */
const SCENARIOS = {
  cold: {
    about: "the first words after a start, while every model is still cold",
    run: async (lab) => {
      const r = await lab.hear("wake-hi", { limitMs: 90_000, talking: false });
      const faults = [];
      if (!r.turns) faults.push("the first words were lost");
      if (r.soundMs === null) faults.push("no answer to the first words");
      return { rows: [lab.row("wake-hi", r)], faults };
    },
  },
  lines: {
    about: "every line: what is heard, and the time to her first sound",
    run: async (lab) => {
      const rows = [];
      const faults = [];
      const said = lab.lines.filter((l) => !/^(wake|stop|aside|television)$/.test(l.kind));
      for (const line of said.filter((l) => !lab.wanted || lab.wanted.includes(l.id))) {
        let r;
        try {
          r = await lab.hear(line.id);
        } catch (error) {
          // What was measured until here stays in the report.
          faults.push(`${line.id}: ${error?.message || error}`);
          break;
        }
        rows.push(lab.row(line.id, r));
        lab.log(
          `  ${line.id}: ${r.heard || "(nothing)"} | ${r.soundMs ?? "-"} ms | ${r.tags.join(",")}`,
        );
        if (!r.turns) faults.push(`${line.id}: not heard`);
        else if (r.turns > 1) faults.push(`${line.id}: one sentence became ${r.turns} turns`);
        // A line the ear got wrong in a bad room, and that she then left alone, is a miss of the ear (the table counts it).
        else if (
          r.soundMs === null &&
          line.kind !== "short" &&
          !(line.room && !rows.at(-1).understood && !r.tags.includes("addressed"))
        )
          faults.push(`${line.id}: no answer`);
      }
      return { rows, faults };
    },
  },
  follow: {
    about: "her name wakes her, a follow-up needs no name, later talk is not for her",
    run: async (lab) => {
      await lab.handsFree(false);
      await wait(1500);
      const { rows, faults, step } = lab.steps();
      await step("wake-en", true);
      await step("q-you", true);
      await wait(lab.awayMs);
      await step("tv-news", false);
      await step("q-time", true);
      return { rows, faults };
    },
  },
  "hands-free": {
    about:
      "long after her last word a request needs no name; a television and other people get no answer",
    run: async (lab) => {
      await lab.handsFree(true);
      const { rows, faults, step } = lab.steps();
      await wait(lab.awayMs);
      await step("q-capital", true);
      await wait(lab.awayMs);
      await step("tv-news", false);
      await step("a-mummy", false);
      await step("c-volume", true);
      await wait(lab.awayMs);
      await step("a-call", false);
      await step("q-sum-en", true);
      return { rows, faults };
    },
  },
  interrupt: {
    about: "stop words while she speaks: how long until she is silent",
    run: async (lab) => {
      const rows = [];
      const faults = [];
      for (const id of ["x-ruko", "x-stop", "x-chup"]) {
        const r = await lab.whileSpeaking(id);
        rows.push({ id, heard: r.heard, stopMs: r.stopMs, lastWord: r.lastWord, again: r.again });
        if (r.stopMs === null) faults.push(`${id}: she did not stop`);
        else if (r.stopMs > lab.stopLimitMs) faults.push(`${id}: she stopped after ${r.stopMs} ms`);
        if (r.again) faults.push(`${id}: she spoke on after the stop`);
      }
      return { rows, faults };
    },
  },
  talkover: {
    about: "a new question while she speaks, and a small yes that is no interruption",
    run: async (lab) => {
      const rows = [];
      const faults = [];
      const asked = await lab.whileSpeaking("q-capital", { answer: true });
      rows.push({ id: "q-capital", heard: asked.heard, stopMs: asked.stopMs, said: asked.said });
      if (!asked.answered) faults.push("the question asked over her voice got no answer");
      const nod = await lab.whileSpeaking("s-haan");
      rows.push({ id: "s-haan", heard: nod.heard, stopMs: nod.stopMs });
      if (nod.stopMs !== null && !nod.again) faults.push("a small yes ended her answer");
      return { rows, faults };
    },
  },
  echo: {
    about: "her own voice comes back into the microphone",
    run: async (lab) => {
      const faults = [];
      await lab.friday.echo(0.12);
      try {
        const rows = [];
        for (let time = 1; time <= 3; time += 1) {
          const r = await lab.story();
          const own = r.heard.split(" / ").slice(1).join(" / ");
          rows.push({ id: `story ${time}`, heard: r.heard, finished: r.finished });
          if (r.asked > 1) faults.push(`she answered herself: ${own}`);
          if (!r.finished) faults.push(`her own voice stopped her: ${own || "(no words)"}`);
          await wait(2000);
        }
        return { rows, faults };
      } finally {
        await lab.friday.echo(0);
      }
    },
  },
  quiet: {
    about: "half a minute of silence, a fan and a television: nothing is taken as a turn",
    run: async (lab) => {
      await lab.handsFree(false);
      await wait(lab.awayMs);
      const from = await lab.friday.count();
      await wait(10_000);
      await lab.friday.bed(wavBase64(fan(5, 0.012)));
      await wait(10_000);
      await lab.friday.bed(lab.clips("tv-news")[0], 0.5);
      await wait(15_000);
      await lab.friday.bed(null);
      await wait(2500);
      const events = await lab.friday.events(from);
      const turns = kinds(events, "caption").filter(
        (e) => e.who === "user" && e.tag === "addressed",
      );
      return {
        rows: [{ id: "quiet", heard: turns.map((e) => e.text).join(" / ") }],
        faults: [
          ...turns.map((e) => `a turn nobody made: ${e.text}`),
          ...(kinds(events, "sound-on").length ? ["she spoke without being asked"] : []),
        ],
      };
    },
  },
  "ear-crash": {
    about: "the speech worker dies while a sentence is said",
    run: (lab) => lab.crashDuring("ear", /stt\.py/),
  },
  "voice-crash": {
    about: "the voice worker dies while she speaks",
    run: async (lab) => {
      const story = lab.story();
      await lab.untilSound();
      await wait(1200);
      const killed = lab.friday.crash(/voice_runtime\.py/);
      const r = await story;
      const after = await lab.hear("q-you");
      const faults = [];
      if (!killed) faults.push("no voice worker was running");
      if (!r.finished) faults.push(`the answer was not finished: ${r.said}`);
      if (after.soundMs === null) faults.push("she did not speak in the next turn");
      return { rows: [{ id: "story", said: r.said }, lab.row("q-you", after)], faults };
    },
  },
  "brain-crash": {
    about: "the model server dies in the middle of an answer and comes back",
    needs: "script",
    run: async (lab) => {
      const story = lab.story();
      await lab.untilSound();
      await lab.brain.kill();
      const broken = await story;
      const without = await lab.hear("q-you", { limitMs: 60_000 });
      await lab.brain.listen(lab.brainPort);
      await wait(6000);
      const again = await lab.hear("q-sky", { limitMs: 60_000 });
      const faults = [];
      if (without.soundMs === null) faults.push("without a brain she said nothing at all");
      if (again.soundMs === null) faults.push("she did not answer after the brain came back");
      return {
        rows: [
          { id: "story", said: broken.said },
          lab.row("q-you", without),
          lab.row("q-sky", again),
        ],
        faults,
      };
    },
  },
  "no-model": {
    about: "no model at all: she says what is missing",
    needs: "script",
    run: async (lab) => {
      lab.brain.state.models = false;
      try {
        await wait(6000);
        const r = await lab.hear("q-sky", { limitMs: 60_000 });
        return {
          rows: [lab.row("q-sky", r)],
          faults: r.soundMs === null ? ["she said nothing about the missing model"] : [],
        };
      } finally {
        lab.brain.state.models = true;
        await wait(3000);
      }
    },
  },
  "full-memory": {
    about:
      "almost no memory is free: she still hears, answers and speaks, and so she does afterwards",
    run: async (lab) => {
      const faults = [];
      const rows = [];
      const ask = async (id, when) => {
        const r = await lab.hear(id, { limitMs: 60_000 });
        rows.push(lab.row(id, r));
        if (!r.turns) faults.push(`${when}: ${id} was not heard`);
        else if (r.soundMs === null) faults.push(`${when}: no answer to ${id}`);
      };
      lab.friday.freeMb(500);
      try {
        await wait(25_000); // the governor looks every few seconds and lets go of what it can
        await ask("q-sky", "full");
        await ask("q-capital-en", "full");
      } finally {
        lab.friday.freeMb(null);
      }
      await wait(12_000);
      await ask("q-chai", "afterwards");
      return { rows, faults };
    },
  },
  cloud: {
    about: "the cloud road with a stand-in for Google: a live talk, then a key that is refused",
    needs: "script",
    run: async (lab) => {
      const google = lab.google.state;
      await lab.friday.run(
        `const kept = await window.friday.setProviderKey("gemini", "AIza-made-up-key-of-the-proof"); if (!kept?.ok) throw new Error("the key was not kept: " + JSON.stringify(kept)); return true`,
      );
      const cloud = `
        const { applyVoiceSetup } = await import("${LIB}voice-engine/voice-setup.ts");
        const P = window.__proof;
        const setup = applyVoiceSetup(P.preferences.getSnapshot().voice, { mode: "cloud" }, { consent: true, keys: { gemini: true } });
        if (!setup.ok) throw new Error("no cloud mode");
        P.preferences.setVoice(setup.patch);`;
      return withVoice(lab, cloud, async () => {
        const faults = [];
        await lab.handsFree(true);
        await wait(4000);
        const asked = lab.brain.state.asked.length;
        const live = await lab.hear("q-capital");
        if (!google.talks) faults.push("no talk was opened");
        else if (!google.turns) faults.push("Google heard no whole sentence");
        if (live.soundMs === null) faults.push("she said nothing in the cloud");
        if (!/Dilli|दिल्ली/.test(live.said))
          faults.push(`her words are not on the screen: ${live.said}`);
        if (lab.brain.state.asked.length > asked)
          faults.push("the brain of this PC was asked as well");
        google.refuse = true;
        await lab.friday.run("window.__proof.assistantMode.retryLive?.(); return true");
        await wait(1500);
        await lab.google.drop();
        await wait(1500);
        const local = await lab.hear("q-sky", { limitMs: 60_000 });
        if (local.soundMs === null) faults.push("with a refused key nobody answered");
        const line = await lab.friday.run(
          "return window.__proof.assistantMode.getSnapshot().live?.line ?? ''",
        );
        if (!line) faults.push("the refused key is not said on the screen");
        google.refuse = false;
        return {
          rows: [
            { ...lab.row("q-capital", live), said: live.said, talks: google.talks },
            { ...lab.row("q-sky", local), said: local.said, line },
          ],
          faults,
        };
      });
    },
  },
  "slow-brain": {
    about: "the first word of the brain takes six seconds",
    needs: "script",
    run: async (lab) => {
      const before = lab.brain.state.firstMs;
      lab.brain.state.firstMs = 6000;
      try {
        const r = await lab.hear("q-sky", { limitMs: 60_000 });
        return {
          rows: [lab.row("q-sky", r)],
          faults:
            r.soundMs === null
              ? ["no answer"]
              : r.soundMs > 4500
                ? [`silence for ${r.soundMs} ms while she thinks`]
                : [],
        };
      } finally {
        lab.brain.state.firstMs = before;
      }
    },
  },
};

/** The voice settings a scenario changes are put back when it ends. */
async function withVoice(lab, code, work) {
  await lab.friday.run(
    `window.__proof.voiceBefore = structuredClone(window.__proof.preferences.getSnapshot().voice); ${code} return true`,
  );
  try {
    return await work();
  } finally {
    await lab.friday.run(
      "window.__proof.preferences.setVoice(window.__proof.voiceBefore); return true",
    );
    await wait(1500);
  }
}

/** What a scenario may do: say lines, make her talk, look at the result. */
function makeLab({
  friday,
  brain,
  brainPort,
  google = null,
  lines,
  wanted = null,
  dir,
  work,
  scorer,
  log = () => undefined,
}) {
  const byId = new Map(lines.map((line) => [line.id, line]));
  const clips = (id) => {
    const line = byId.get(id);
    return line.say
      .split("|")
      .map((_, part) =>
        wavBase64(inRoom(trimmed(readWav(path.join(dir, `${id}-${part}.wav`))), line.room)),
      );
  };
  /** What the ear got of a line (its last clips) and what happened, for the line that went wrong. */
  const keep = async (id, r) => {
    const to = path.join(work, "heard");
    fs.mkdirSync(to, { recursive: true });
    const run = await friday.run(
      "const at = (run) => run.trace?.[0]?.startedAt ?? 0; const r = [...window.__proof.brain.getSnapshot().runs].sort((a, b) => at(b) - at(a))[0]; return r ? { prompt: r.prompt, trace: r.trace } : null",
    );
    fs.writeFileSync(
      path.join(to, `${id}.json`),
      JSON.stringify({ end: r.end, events: r.events, run }),
    );
    const clips = await friday.run("return window.__proof.clips()");
    clips.forEach((clip, at) =>
      fs.writeFileSync(path.join(to, `${id}-${at}.wav`), Buffer.from(clip, "base64")),
    );
  };
  let told = 0;
  const lab = {
    log,
    wanted,
    friday,
    brain,
    brainPort,
    google,
    lines,
    clips,
    /** Lines outside a talk, each with whether she should answer it. */
    steps: () => {
      const rows = [];
      const faults = [];
      const step = async (id, want) => {
        const r = await lab.hear(id, { talking: false, expectSilence: !want });
        rows.push(lab.row(id, r));
        if ((r.soundMs !== null) !== want)
          faults.push(`${id}: ${want ? "no answer" : "she answered what was not said to her"}`);
      };
      return { rows, faults, step };
    },
    /** Longer than the follow-up window and the awake time. */
    awayMs: 50_000,
    stopLimitMs: 1500,
    handsFree: (on) =>
      friday.run(`window.__proof.assistantMode.setHandsFree(${on}, false); return true`),
    hear: async (id, { talking = true, ...options } = {}) => {
      const line = byId.get(id);
      // The room was there before he spoke.
      if (line.room === "noise") await friday.bed(wavBase64(fan(5, 0.012)));
      if (line.room === "tv") await friday.bed(clips("tv-news")[0], 0.2);
      if (line.room === "noise" || line.room === "tv") await wait(ROOM_MS);
      // Inside a talk: the window that her last words opened, as if she had spoken a moment ago.
      if (talking) await friday.run("window.__proof.assistantMode.openFollowUp(); return true");
      const r = await turn(friday, clips(id), { gapMs: line.gapMs, ...options });
      await keep(id, r);
      if (line.room === "noise" || line.room === "tv") {
        await friday.bed(null);
        // What it began ends, and is answered or not, before the next line: a question may wait for a yes that never
        // comes and is answered half a minute later, over which a voice across the room is not heard.
        await wait(ROOM_MS);
        await lab.calm();
      }
      await friday.run(
        "const m = window.__proof.assistantMode; if (m.getSnapshot().pending) m.confirmPending(false); return true",
      );
      return r;
    },
    /** Nothing of hers is on its way any more: no run, no sound, for two seconds. */
    calm: async (limitMs = 60_000) => {
      const until = Date.now() + limitMs;
      for (let quiet = 0; quiet < 2000 && Date.now() < until; await wait(250)) {
        const busy = await friday.run(
          "const P = window.__proof; return Boolean(P.assistantMode.getSnapshot().speaking || P.sounding() || P.brain.getSnapshot().activeRunId)",
        );
        quiet = busy ? 0 : quiet + 250;
      }
    },
    row: (id, r) => {
      const line = byId.get(id);
      const say = line.say.replace(/\s*\|\s*/g, " ");
      const low = r.heard.toLowerCase();
      return {
        id,
        kind: line.kind,
        room: line.room || "near",
        say,
        heard: r.heard,
        wer: r.heard ? Math.round(scorer.twerWordErrorRate(say, r.heard) * 100) / 100 : 1,
        understood: Boolean(r.heard) && line.must.every((any) => any.some((w) => low.includes(w))),
        turns: r.turns,
        heardMs: r.heardMs,
        soundMs: r.soundMs,
        captionLagMs: r.captionLagMs,
        stages: r.stages,
      };
    },
    untilSound: async (limitMs = 30_000) => {
      const from = await friday.count();
      for (const until = Date.now() + limitMs; Date.now() < until; await wait(60))
        if (kinds(await friday.events(from), "sound-on").length) return true;
      return false;
    },
    /** A long answer, asked in writing so that only the speaking side is tried. */
    ask: () =>
      friday.run(
        `await window.__proof.brain.send("Ek lambi kahani sunao", { spoken: true }); return true`,
      ),
    story: async () => {
      const from = await friday.count();
      await lab.handsFree(true);
      const asked = lab.brain?.state.asked.length ?? 0;
      await friday.run("window.__proof.assistantMode.openFollowUp(); return true");
      const { end } = await friday.say(clips("t-story"));
      const until = Date.now() + 70_000;
      let events = [];
      let calm = 0;
      while (Date.now() < until && calm < 3000) {
        await wait(150);
        events = await friday.events(from);
        const state = await friday.state();
        const spoke = kinds(events, "sound-on").length > 0;
        calm = spoke && !state.speaking && !state.sounding ? calm + 150 : 0;
      }
      const lit = kinds(events, "lit").at(-1)?.text ?? "";
      told += 1;
      await keep(`story-${told}`, { end, events });
      return {
        heard: kinds(events, "caption")
          .filter((e) => e.who === "user")
          .map((e) => e.text)
          .join(" / "),
        said: lit,
        finished: /aane lage/.test(lit) || !lab.brain,
        asked: (lab.brain?.state.asked.length ?? 0) - asked,
        events,
      };
    },
    /** Make her tell a story and say something into it. */
    whileSpeaking: async (id, { answer = false } = {}) => {
      const story = lab.story();
      story.catch(() => undefined); // told where it is waited for, also when the window is lost before that
      if (!(await lab.untilSound())) {
        await story;
        return { heard: "", stopMs: null, again: false, answered: false, said: "" };
      }
      await wait(2500);
      const from = await friday.count();
      const { end } = await friday.say(clips(id));
      const r = await story;
      const events = await friday.events(from);
      await keep(id, { end, events });
      const heard = kinds(events, "caption")
        .filter((e) => e.who === "user")
        .map((e) => e.text)
        .join(" / ");
      const lastOff = kinds(events, "sound-off").filter((e) => e.t > end - 1500);
      const first = lastOff.find((off) => {
        const next = events.find((e) => e.kind === "sound-on" && e.t > off.t);
        return !next || next.t - off.t > 1500;
      });
      const again = Boolean(first && events.some((e) => e.kind === "sound-on" && e.t > first.t));
      // A real brain may still be thinking when he speaks: then she is silent already, and has to stay so.
      const silent = !events.some((e) => e.kind === "sound-on" && e.t > end);
      const stopped = first ? Math.max(0, Math.round(first.t - end)) : silent ? 0 : null;
      return {
        heard,
        said: r.said,
        lastWord: r.said.split(" ").at(-1) ?? "",
        stopMs: lab.brain && r.finished && !answer ? null : stopped,
        again,
        answered: answer && /Dilli/.test(r.said),
        events,
      };
    },
    crashDuring: async (what, pattern) => {
      await lab.handsFree(true);
      const saying = lab.hear("q-sky", { limitMs: 90_000 });
      await wait(900);
      const killed = friday.crash(pattern);
      const during = await saying;
      const after = await lab.hear("q-you", { limitMs: 60_000 });
      const faults = [];
      if (!killed) faults.push(`no ${what} worker was running`);
      if (!during.turns) faults.push(`the sentence said while the ${what} died was lost`);
      if (after.soundMs === null) faults.push(`no answer after the ${what} died`);
      return { rows: [lab.row("q-sky", during), lab.row("q-you", after)], faults };
    },
  };
  return lab;
}

/* ------------------------------------------------------------------ the command */

function parse(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const name = argv[i].replace(/^--/, "");
    if (name === "keep") flags.keep = true;
    else if (argv[i].startsWith("--")) flags[name] = argv[(i += 1)] ?? "";
    else flags.command = argv[i];
  }
  return flags;
}

async function startPage(port) {
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: path.join(REPO, "vite.electron.config.ts"),
    logLevel: "error",
    // One copy of every module: a reload in the middle would give the page two of the voice controller.
    server: { host: "127.0.0.1", port, strictPort: true, hmr: false, watch: null },
  });
  await server.listen();
  return server;
}

function report(results, log) {
  const lines = results.flatMap((r) => (r.name === "lines" ? r.rows : []));
  if (lines.length) {
    log("");
    for (const row of lines)
      log(
        `${row.understood ? "ok  " : "MISS"} ${row.id.padEnd(13)} ${String(row.soundMs ?? "-").padStart(6)} ms  ${row.heard || "(nothing)"}   <- ${row.say}`,
      );
    const near = lines.filter((row) => row.room === "near");
    const share = (rows) => `${rows.filter((row) => row.understood).length} of ${rows.length}`;
    log(
      `understood ${share(near)} at the desk, ${share(lines.filter((r) => r.room !== "near"))} in a bad room; word error ${(
        (100 * lines.reduce((sum, row) => sum + row.wer, 0)) /
        lines.length
      ).toFixed(0)} %`,
    );
    const of = (pick) => lines.map(pick);
    log(
      `end of speech to her first sound: ${median(of((r) => r.soundMs))} ms typical, ${slow(of((r) => r.soundMs))} ms slow`,
    );
    for (const stage of ["eou", "finalAsr", "llmFirstToken", "ttsFirstByte"])
      log(
        `  ${stage.padEnd(14)} ${median(of((r) => r.stages?.[stage]))} ms typical, ${slow(of((r) => r.stages?.[stage]))} ms slow`,
      );
  }
  log("");
  for (const r of results)
    log(
      `${r.faults.length ? "FAILED" : "passed"}  ${r.name.padEnd(12)} ${r.faults.join("; ") || r.about}`,
    );
}

async function main(argv, log = console.log) {
  const flags = parse(argv);
  const { lines } = JSON.parse(fs.readFileSync(LINES_FILE, "utf8"));
  if (flags.command === "list") {
    for (const [name, s] of Object.entries(SCENARIOS)) log(`${name.padEnd(12)} ${s.about}`);
    log("");
    for (const line of lines) log(`${line.id.padEnd(13)} ${line.kind.padEnd(10)} ${line.say}`);
    return EXIT.OK;
  }
  if (flags.command !== "run") {
    log("node scripts/voice-loop-proof.cjs list | run   (the head of this file says more)");
    return EXIT.FAILED;
  }
  const modelsRoot = path.resolve(
    flags.root ||
      process.env.FRIDAY_ROOT ||
      require("./friday-root.cjs").findWorkspaceRoot() ||
      REPO,
  );
  const missing = ["models/friday-live-voice", "models/silero-vad", "cache/stt"].filter(
    (place) => !fs.existsSync(path.join(modelsRoot, place)),
  );
  if (missing.length)
    throw new Refused(
      `${modelsRoot} has no ${missing.join(", ")}: name the FRIDAY folder with --root`,
    );
  const work = flags.work
    ? path.resolve(flags.work)
    : fs.mkdtempSync(path.join(os.tmpdir(), "friday-voice-proof-"));
  fs.mkdirSync(work, { recursive: true });
  const chosen = (flags.only || Object.keys(SCENARIOS).join(",")).split(",");
  const unknown = chosen.find((name) => !SCENARIOS[name]);
  if (unknown) throw new Refused(`there is no scenario ${unknown}`);
  const wanted = flags.lines ? flags.lines.split(",") : null;
  const clipDir = path.join(work, "clips");
  await record(lines, clipDir, modelsRoot, log);
  const scorer = await loadTs("src/lib/friday/voice-engine/transcript-scorer.ts");
  const own = (flags.brain || "script") === "ollama";
  const brain = own ? null : scriptedBrain();
  const brainPort = own ? 0 : await freePort();
  if (brain) await brain.listen(brainPort);
  const google = brain && chosen.includes("cloud") ? require(SURROUNDINGS_FILE).fakeGoogle() : null;
  const googlePort = google ? await freePort() : 0;
  if (google) await google.listen(googlePort);
  const vitePort = await freePort();
  const page = await startPage(vitePort);
  const results = [];
  let friday = null;
  try {
    friday = await startFriday({
      work,
      root: proofRoot(work, modelsRoot),
      modelsRoot,
      ollama: own ? flags.ollama || "http://127.0.0.1:11434" : `http://127.0.0.1:${brainPort}`,
      vitePort,
      google: google ? `http://127.0.0.1:${googlePort}` : "",
      log,
    });
    const lab = makeLab({
      friday,
      brain,
      brainPort,
      google,
      lines,
      wanted,
      dir: clipDir,
      work,
      scorer,
      log,
    });
    if (flags.ear)
      await friday.run(
        `window.__proof.preferences.setVoice({ streamEngine: ${JSON.stringify(flags.ear)} }); return true`,
      );
    await friday.run("window.__proof.assistantMode.setMode('auto'); return true");
    if (!chosen.includes("cold")) await wait(20_000);
    for (const name of chosen) {
      const scenario = SCENARIOS[name];
      if (scenario.needs === "script" && !brain) continue;
      log(`${name}: ${scenario.about}`);
      let result;
      try {
        result = await scenario.run(lab);
      } catch (error) {
        result = { rows: [], faults: [String(error?.message || error)] };
      }
      const { exitCode, signalCode } = friday.child;
      const ended = exitCode !== null || signalCode !== null;
      if (ended) result.faults.push(`FRIDAY herself ended (${signalCode ?? exitCode})`);
      // A window that was lost (this PC ran out of memory) comes back without what this proof put into it.
      const lost =
        !ended &&
        !(await friday.run("return Boolean(window.__proof?.assistantMode)").catch(() => false));
      if (lost) result.faults.push("FRIDAY's window was lost; the rest was not tried");
      results.push({ name, about: scenario.about, ...result });
      for (const fault of result.faults) log(`  FAULT ${fault}`);
      if (ended || lost) break;
    }
  } finally {
    await friday?.close();
    await page.close();
    await brain?.kill();
    await google?.close();
    if (!flags.keep && !flags.work) fs.rmSync(work, { recursive: true, force: true });
  }
  report(results, log);
  if (flags.out) fs.writeFileSync(flags.out, `${JSON.stringify(results, null, 2)}\n`);
  return results.some((r) => r.faults.length) ? EXIT.FAILED : EXIT.OK;
}

if (require.main === module)
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      console.error(error instanceof Refused ? `refused: ${error.message}` : error);
      process.exit(error instanceof Refused ? EXIT.REFUSED : EXIT.FAILED);
    },
  );

module.exports = {
  readWav,
  wavBase64,
  trimmed,
  levelTo,
  fan,
  inRoom,
  scriptedBrain,
  startFriday,
  proofRoot,
  record,
  turn,
  kinds,
  median,
  slow,
  freePort,
  makeLab,
  SCENARIOS,
  LINES_FILE,
};
