/**
 * The world around FRIDAY's main process in the voice loop proof (scripts/voice-loop-proof.cjs), in two halves.
 *
 * Loaded into the main process with `--require`, it turns the addresses of Google into the address of the stand-in, so
 * every real part of the cloud road runs and no byte leaves this PC, and it says how much memory is free (the figure of
 * a file, while there is one), so a full PC is tried without filling this one. Called from the proof, `fakeGoogle` is
 * the stand-in: the list of models, and a live talk that hears when he stops speaking and then answers with sound and
 * the words of it. On Linux the native question box, which needs a desktop, is left unanswered.
 */
"use strict";

const childProcess = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const HOST = "generativelanguage.googleapis.com";
const RATE_IN = 16_000;
const RATE_OUT = 24_000;

/** Called inside FRIDAY's main process: free memory as the file says, here and in the speech workers. */
function memoryFrom(file) {
  const real = os.freemem;
  os.freemem = () => {
    try {
      return Number(fs.readFileSync(file, "utf8")) * 1024 * 1024 || real();
    } catch {
      return real();
    }
  };
  const spawn = childProcess.spawn;
  childProcess.spawn = (command, args, options) => {
    if (!Array.isArray(args) || !args.some((arg) => /(?:stt|voice_runtime)\.py$/.test(String(arg))))
      return spawn(command, args, options);
    const env = {
      ...(options?.env ?? process.env),
      // The folder of python/sitecustomize.py, which Python imports by itself.
      PYTHONPATH: path.join(__dirname, "python"),
      FRIDAY_PROOF_FREE_MB: file,
    };
    return spawn(command, args, { ...options, env });
  };
}

/** Called inside FRIDAY's main process: what goes to Google goes to the stand-in. */
function redirect(to) {
  const { host } = new URL(to);
  const turn = (address) => {
    const text = String(address?.url ?? address);
    if (!text.includes(HOST)) return address;
    return text
      .replace(HOST, host)
      .replace(/^https:/, "http:")
      .replace(/^wss:/, "ws:");
  };
  const { fetch: realFetch, WebSocket: RealSocket } = globalThis;
  globalThis.fetch = (address, options) => realFetch(turn(address), options);
  globalThis.WebSocket = class extends RealSocket {
    constructor(address, options) {
      super(turn(address), options);
    }
  };
  // A PC without a keyring (a Linux build machine) keeps the made-up key of the proof in its own throwaway folder.
  const { app, safeStorage } = require("electron");
  if (process.platform === "linux")
    app.once("ready", () => safeStorage.setUsePlainTextEncryption?.(true));
}

/**
 * Called inside FRIDAY's main process on a Linux build machine without a desktop: the native question box ends the whole
 * process there. The question stays open instead and nobody answers it, until FRIDAY gives it up as a no.
 */
function unansweredQuestions() {
  const { dialog } = require("electron");
  dialog.showMessageBox = (...args) => {
    const options = args.at(-1) ?? {};
    return new Promise((done) => {
      const no = () => done({ response: options.cancelId ?? 0, checkboxChecked: false });
      if (options.signal?.aborted) no();
      else options.signal?.addEventListener("abort", no, { once: true });
    });
  };
}

const WORDS = "Wo Dilli hai. Ek bada aur purana sheher, aur wahan ka khana bahut accha hai.";

/** One WebSocket talk: `send` a JSON message, `close` with a code. */
function talkOn(socket, onMessage) {
  const frame = (opcode, body) => {
    const head = Buffer.alloc(body.length < 126 ? 2 : 10);
    head[0] = 0x80 | opcode;
    if (body.length < 126) head[1] = body.length;
    else {
      head[1] = 127;
      head.writeBigUInt64BE(BigInt(body.length), 2);
    }
    if (!socket.destroyed) socket.write(Buffer.concat([head, body]));
  };
  let rest = Buffer.alloc(0);
  socket.on("data", (chunk) => {
    rest = Buffer.concat([rest, chunk]);
    for (;;) {
      if (rest.length < 2) return;
      const short = rest[1] & 127;
      const at = short === 126 ? 4 : short === 127 ? 10 : 2;
      if (rest.length < at) return;
      const length =
        short === 126
          ? rest.readUInt16BE(2)
          : short === 127
            ? Number(rest.readBigUInt64BE(2))
            : short;
      if (rest.length < at + 4 + length) return;
      const mask = rest.subarray(at, at + 4);
      const body = Buffer.from(rest.subarray(at + 4, at + 4 + length));
      for (let i = 0; i < body.length; i += 1) body[i] ^= mask[i % 4];
      const opcode = rest[0] & 15;
      rest = rest.subarray(at + 4 + length);
      if (opcode === 1) onMessage(JSON.parse(body.toString("utf8")));
      if (opcode === 8) socket.end();
    }
  });
  return {
    send: (value) => frame(2, Buffer.from(JSON.stringify(value))),
    close: (code, why) => {
      const body = Buffer.alloc(2 + Buffer.byteLength(why));
      body.writeUInt16BE(code, 0);
      body.write(why, 2);
      frame(8, body);
      socket.end();
    },
  };
}

/** `state.refuse` closes every new talk with Google's words for a bad key; `state.heardMs` is what it heard of him. */
function fakeGoogle() {
  const state = { refuse: false, talks: 0, turns: 0, heardMs: 0, setup: null };
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    const live = ["gemini-live-1", "gemini-4-live"].map((name) => ({
      name: `models/${name}`,
      supportedGenerationMethods: ["bidiGenerateContent"],
    }));
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ models: live }));
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  server.on("upgrade", (req, socket) => {
    socket.on("error", () => undefined);
    const accept = crypto
      .createHash("sha1")
      .update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    state.talks += 1;
    let spoke = 0;
    let quiet = 0;
    let answering = null;
    const answer = () => {
      state.turns += 1;
      talk.send({ serverContent: { inputTranscription: { text: "भारत की राजधानी क्या है" } } });
      const words = WORDS.split(" ");
      let at = 0;
      let phase = 0;
      answering = setInterval(() => {
        if (at >= words.length || socket.destroyed) {
          clearInterval(answering);
          answering = null;
          talk.send({ serverContent: { generationComplete: true } });
          talk.send({ serverContent: { turnComplete: true } });
          return;
        }
        const pcm = Buffer.alloc((RATE_OUT / 4) * 2);
        for (let i = 0; i < pcm.length / 2; i += 1) {
          phase += (2 * Math.PI * 220) / RATE_OUT;
          pcm.writeInt16LE(
            Math.round(6000 * Math.sin(phase) * Math.sin((Math.PI * i * 2) / pcm.length)),
            i * 2,
          );
        }
        talk.send({
          serverContent: {
            outputTranscription: { text: `${words[at]} ` },
            modelTurn: {
              parts: [
                {
                  inlineData: {
                    mimeType: `audio/pcm;rate=${RATE_OUT}`,
                    data: pcm.toString("base64"),
                  },
                },
              ],
            },
          },
        });
        at += 1;
      }, 60);
    };
    const talk = talkOn(socket, (message) => {
      if (message.setup) {
        state.setup = message.setup;
        if (state.refuse) talk.close(1007, "API key not valid. Please pass a valid API key.");
        else talk.send({ setupComplete: {} });
        return;
      }
      const data = message.realtimeInput?.audio?.data;
      if (data) {
        const pcm = Buffer.from(data, "base64");
        let sum = 0;
        for (let i = 0; i + 1 < pcm.length; i += 2) sum += (pcm.readInt16LE(i) / 32768) ** 2;
        const ms = (pcm.length / 2 / RATE_IN) * 1000;
        if (Math.sqrt((2 * sum) / Math.max(2, pcm.length)) > 0.006) {
          spoke += ms;
          quiet = 0;
          state.heardMs += ms;
        } else quiet += ms;
      } else if (message.realtimeInput?.audioStreamEnd) quiet = Number.POSITIVE_INFINITY;
      else return;
      if (spoke > 300 && quiet >= 400 && !answering) {
        spoke = 0;
        answer();
      }
    });
  });
  return {
    state,
    listen: (port) => new Promise((done) => server.listen(port, "127.0.0.1", done)),
    /** Every open talk breaks, as when the net is gone for a moment. */
    drop: () => {
      for (const socket of sockets) socket.destroy();
    },
    close: () => {
      const closed = new Promise((done) => server.close(done));
      for (const socket of sockets) socket.destroy();
      return closed;
    },
  };
}

if (process.versions.electron && process.type === "browser") {
  if (process.platform === "linux") unansweredQuestions();
  if (process.env.FRIDAY_PROOF_GOOGLE) redirect(process.env.FRIDAY_PROOF_GOOGLE);
  if (process.env.FRIDAY_PROOF_FREE_MB) memoryFrom(process.env.FRIDAY_PROOF_FREE_MB);
}

module.exports = { fakeGoogle };
