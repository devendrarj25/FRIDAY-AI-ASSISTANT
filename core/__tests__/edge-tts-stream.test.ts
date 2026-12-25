/**
 * The online voice streamer (electron/neural-voice.cjs createEdgeStreamer): one long-lived edge-tts process takes a
 * JSON line per clause on stdin and answers MP3 chunks in order, then done or an error. Each chunk is handed on as it
 * arrives, the whole clip comes back for the cache, a stuck or crashed process fails only the clauses in flight, and
 * the process stops when idle. speakCloud uses it first, keeps every gate in front of it and the one-shot run as the
 * fallback. A stand-in process only: no Python, no network.
 */
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const req = createRequire(import.meta.url);
const neural = req("../../electron/neural-voice.cjs");

class FakeProc extends EventEmitter {
  stdout = new EventEmitter() as EventEmitter & { setEncoding?: (e: string) => void };
  stderr = new EventEmitter();
  lines: Record<string, unknown>[] = [];
  killed = false;
  ended = false;
  stdin = Object.assign(new EventEmitter(), {
    write: (text: string) => {
      for (const line of text.split("\n").filter(Boolean)) this.lines.push(JSON.parse(line));
      return true;
    },
    end: () => void (this.ended = true),
  });
  kill() {
    this.killed = true;
    this.emit("exit", null);
  }
  say(row: Record<string, unknown>) {
    this.stdout.emit("data", `${JSON.stringify(row)}\n`);
  }
}

function makeStreamer(idleMs = 60_000) {
  const procs: FakeProc[] = [];
  const spawned: { exe: string; args: string[] }[] = [];
  const streamer = neural.createEdgeStreamer({
    spawnImpl: (exe: string, args: string[]) => {
      spawned.push({ exe, args });
      const proc = new FakeProc();
      procs.push(proc);
      return proc;
    },
    python: async () => ["python-test", []],
    idleMs,
  });
  return { streamer, procs, spawned };
}

const wait = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
const REQUEST = {
  text: "Namaste",
  voice: "hi-IN-SwaraNeural",
  rate: "+0%",
  volume: "+0%",
  pitch: "+0Hz",
};

describe("the edge-tts streamer", () => {
  it("runs the embedded streamer script, hands each chunk on in order and returns the whole clip", async () => {
    const { streamer, procs, spawned } = makeStreamer();
    const chunks: string[] = [];
    const pending = streamer.speak(REQUEST, { onChunk: (b64: string) => chunks.push(b64) });
    await wait();
    expect(spawned[0]!.args).toEqual(["-u", "-c", neural.EDGE_STREAMER_SOURCE]);
    expect(neural.EDGE_STREAMER_SOURCE).toMatch(/import edge_tts/);
    expect(neural.EDGE_STREAMER_SOURCE).toMatch(/com\.stream\(\)/);
    const proc = procs[0]!;
    const sent = proc.lines[0]!;
    expect(sent).toMatchObject(REQUEST);
    const a = Buffer.from("ID3a").toString("base64");
    const b = Buffer.from("bbbb").toString("base64");
    proc.say({ id: sent["id"], chunk: a });
    proc.say({ id: sent["id"], chunk: b });
    proc.say({ id: "someone-else", chunk: a });
    proc.say({ id: sent["id"], done: true });
    const out = await pending;
    expect(out.ok).toBe(true);
    expect(out.audio.toString()).toBe("ID3abbbb");
    expect(chunks).toEqual([a, b]);
    expect(streamer.pending()).toBe(0);
    streamer.stop();
  });

  it("keeps one process for many clauses and answers each by its own id", async () => {
    const { streamer, procs } = makeStreamer();
    const first = streamer.speak({ ...REQUEST, text: "one" });
    const second = streamer.speak({ ...REQUEST, text: "two" });
    await wait();
    expect(procs).toHaveLength(1);
    const [l1, l2] = procs[0]!.lines;
    procs[0]!.say({ id: l2!["id"], chunk: Buffer.from("2").toString("base64") });
    procs[0]!.say({ id: l2!["id"], done: true });
    procs[0]!.say({ id: l1!["id"], error: "No audio was received from C:\\Users\\owner\\x" });
    expect((await second).audio.toString()).toBe("2");
    const failed = await first;
    expect(failed.ok).toBe(false);
    expect(failed.error).not.toMatch(/Users\\owner/);
    streamer.stop();
  });

  it("a crash fails only the clauses in flight, and the next clause starts a fresh process", async () => {
    const { streamer, procs } = makeStreamer();
    const inFlight = streamer.speak(REQUEST);
    await wait();
    procs[0]!.emit("exit", 1);
    expect(await inFlight).toMatchObject({ ok: false, error: "the online voice process ended" });
    expect(streamer.running()).toBe(false);
    const again = streamer.speak(REQUEST);
    await wait();
    expect(procs).toHaveLength(2);
    procs[1]!.say({ id: procs[1]!.lines[0]!["id"], chunk: "QQ==" });
    procs[1]!.say({ id: procs[1]!.lines[0]!["id"], done: true });
    expect((await again).ok).toBe(true);
    streamer.stop();
  });

  it("a stuck clause times out and the process is stopped", async () => {
    const { streamer, procs } = makeStreamer();
    const out = await streamer.speak(REQUEST, { timeoutMs: 20 });
    expect(out).toMatchObject({ ok: false, error: "the online voice did not answer in time" });
    expect(procs[0]!.killed).toBe(true);
    expect(streamer.running()).toBe(false);
  });

  it("stops by itself after the idle time", async () => {
    const { streamer, procs } = makeStreamer(15);
    const out = streamer.speak(REQUEST);
    await wait();
    procs[0]!.say({ id: procs[0]!.lines[0]!["id"], done: true });
    await out;
    expect(streamer.running()).toBe(true);
    await wait(40);
    expect(streamer.running()).toBe(false);
    expect(procs[0]!.ended).toBe(true);
  });

  it("a stopped process that exits late never fails the clause its replacement is speaking", async () => {
    const { streamer, procs } = makeStreamer();
    const first = streamer.speak(REQUEST);
    await wait();
    // The old process is killed but its exit arrives only after the next clause started a new one.
    procs[0]!.kill = function () {
      this.killed = true;
    };
    streamer.stop();
    expect(await first).toMatchObject({ ok: false });
    const second = streamer.speak(REQUEST);
    await wait();
    expect(procs).toHaveLength(2);
    procs[0]!.emit("exit", null);
    const id = procs[1]!.lines[0]!["id"];
    procs[1]!.say({ id, chunk: Buffer.from("ID3x").toString("base64") });
    procs[1]!.say({ id, done: true });
    const out = await second;
    expect(out.ok).toBe(true);
    expect(streamer.running()).toBe(true);
    streamer.stop();
  });

  it("a stdin write error on a dying process is absorbed, never thrown in main", async () => {
    const { streamer, procs } = makeStreamer();
    const out = streamer.speak(REQUEST);
    await wait();
    const stdin = procs[0]!.stdin as unknown as EventEmitter;
    expect(typeof (stdin as unknown as { on?: unknown }).on).toBe("function");
    expect(() => stdin.emit("error", new Error("EPIPE"))).not.toThrow();
    procs[0]!.emit("exit", 1);
    expect(await out).toMatchObject({ ok: false });
  });

  it("no Python is a plain failure, never a throw", async () => {
    const streamer = neural.createEdgeStreamer({
      python: async () => null,
      spawnImpl: () => new FakeProc(),
    });
    expect(await streamer.speak(REQUEST)).toMatchObject({ ok: false });
  });
});

describe("speakCloud with the streamer", () => {
  const prefs = { speakerMode: "auto" };
  const deps = (
    streamer: unknown,
    dir: string,
    runner: (...a: unknown[]) => unknown = async () => ({ code: 1 }),
  ) => ({
    prefs: () => prefs,
    runner,
    statusOf: async () => ({ available: true }),
    python: async () => ["python-test", []],
    cacheDir: () => dir,
    streamer,
  });

  it("speaks through the streamer, writes the cache and marks the answer streamed", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-edge-stream-"));
    try {
      neural.edgeHealth.clear();
      const chunks: string[] = [];
      const streamer = {
        speak: async (
          request: Record<string, unknown>,
          options: { onChunk?: (b: string) => void },
        ) => {
          expect(request).toMatchObject({ text: "ek line", voice: "hi-IN-SwaraNeural" });
          options.onChunk?.("QUJD");
          return { ok: true, audio: Buffer.from("ABC") };
        },
      };
      const out = await neural.speakCloud(
        { text: "ek line", voice: "hi-IN-SwaraNeural" },
        { ...deps(streamer, dir), onChunk: (b: string) => chunks.push(b) },
      );
      expect(out).toMatchObject({
        ok: true,
        engine: "edge-tts",
        streamed: true,
        mime: "audio/mpeg",
      });
      expect(Buffer.from(out.audioBase64, "base64").toString()).toBe("ABC");
      expect(fs.readFileSync(out.path).toString()).toBe("ABC");
      expect(chunks).toEqual(["QUJD"]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      neural.edgeHealth.clear();
    }
  });

  it("a failed stream falls to the one-shot run", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-edge-fall-"));
    let ran = 0;
    try {
      neural.edgeHealth.clear();
      const streamer = {
        speak: async () => ({ ok: false, error: "the online voice process ended" }),
      };
      await neural.speakCloud(
        { text: "ek line", voice: "hi-IN-SwaraNeural" },
        deps(streamer, dir, async () => {
          ran += 1;
          return { code: 1, stderr: "" };
        }),
      );
      expect(ran).toBe(1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      neural.edgeHealth.clear();
    }
  });

  it("a SENSITIVE line, privacy mode and Local mode never reach the streamer", async () => {
    let asked = 0;
    const streamer = {
      speak: async () => {
        asked += 1;
        return { ok: true, audio: Buffer.from("x") };
      },
    };
    const dir = os.tmpdir();
    expect(
      await neural.speakCloud(
        { text: "my password is hunter2", voice: "hi-IN-SwaraNeural" },
        deps(streamer, dir),
      ),
    ).toMatchObject({ ok: false, sensitive: true });
    for (const voice of [{ speakerMode: "local" }, { speakerMode: "cloud", privacyMode: true }]) {
      const out = await neural.speakCloud(
        { text: "ek line", voice: "hi-IN-SwaraNeural" },
        { ...deps(streamer, dir), prefs: () => voice },
      );
      expect(out).toMatchObject({ ok: false, refused: true });
    }
    expect(asked).toBe(0);
  });
});
