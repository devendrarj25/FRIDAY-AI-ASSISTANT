/** The owner's own voices: from the file he hands over to a voice FRIDAY can speak with, and away again. */
import { createRequire } from "node:module";
import {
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
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { preferences } from "../../src/lib/friday/preferences";
import { cleanOwnStyle, makeOwnVoice } from "../../src/lib/friday/own-voices";

const require = createRequire(import.meta.url);
type Reply = Record<string, unknown> & { ok?: boolean; code?: string; reason?: string };
type Own = {
  list: () => Array<Record<string, unknown>>;
  check: (payload: unknown) => Promise<Reply>;
  make: (payload: unknown) => Promise<Reply>;
  makeDesigned: (payload: unknown) => Promise<Reply>;
  exportable: (id: string) => Reply;
  rename: (id: string, label: string) => Reply;
  remove: (id: unknown) => Reply;
  sample: (id: string) => Reply;
};
const { createOwnVoices, MAX_BYTES } = require("../../electron/own-voices.cjs") as {
  createOwnVoices: (deps: Record<string, unknown>) => Own;
  MAX_BYTES: number;
};

describe("own voices in the main process", () => {
  let root: string;
  let voices: string;
  let asked: Array<Record<string, unknown>>;
  let own: Own;
  let answer: ((payload: Record<string, unknown>) => unknown) | null;
  const sound = new Uint8Array([82, 73, 70, 70, 1, 2, 3]);

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "friday-own-"));
    voices = join(root, "voices");
    mkdirSync(voices);
    asked = [];
    answer = null;
    own = createOwnVoices({
      dir: () => voices,
      temp: () => root,
      now: () => "2026-01-02T03:04:05Z",
      tail: () => "abc123",
      ask: async (payload: Record<string, unknown>) => {
        asked.push(payload);
        expect(readFileSync(String(payload["in"]))).toEqual(Buffer.from(sound)); // the bytes he handed over
        if (answer) return answer(payload);
        if (payload["op"] === "voice-make") {
          const folder = join(voices, String(payload["voice"]));
          mkdirSync(folder);
          writeFileSync(join(folder, "voice.wav"), "wav");
          writeFileSync(join(folder, "voice.npy"), "npy");
          writeFileSync(
            join(folder, "voice.json"),
            JSON.stringify({
              label: payload["label"],
              consent: payload["consent"],
              seconds: 9,
              createdAt: "2026-01-02",
            }),
          );
        }
        return { ok: true };
      },
    });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));
  const left = () => readdirSync(root).filter((name) => name !== "voices");

  it("makes a voice with his consent on record, lists, renames, plays back and removes it", async () => {
    const made = await own.make({
      name: "Meri Awaaz.wav",
      data: sound.buffer,
      label: "Meri Awaaz!",
      consent: "own-voice",
    });
    expect(made).toMatchObject({
      ok: true,
      voice: {
        id: "meri-awaaz-abc123",
        style: "own:meri-awaaz-abc123",
        label: "Meri Awaaz!",
        consent: "own-voice",
      },
    });
    expect(asked[0]).toMatchObject({
      op: "voice-make",
      consent: { kind: "own-voice", given: true, givenAt: "2026-01-02T03:04:05Z" },
    });
    expect(left()).toEqual([]); // the upload is gone
    expect(own.list()).toHaveLength(1);
    expect(own.rename("meri-awaaz-abc123", "  Nayi <b> awaaz ")).toMatchObject({
      ok: true,
      voice: { label: "Nayi b awaaz" },
    });
    expect(own.list()[0]!["label"]).toBe("Nayi b awaaz");
    expect(own.sample("meri-awaaz-abc123")).toMatchObject({ ok: true, mime: "audio/wav" });
    expect(own.remove("meri-awaaz-abc123")).toEqual({ ok: true, id: "meri-awaaz-abc123" });
    expect(own.list()).toEqual([]);
  });

  it("a voice made from words comes only from FRIDAY's own designer, never from what the page says", async () => {
    const file = join(root, "clip.wav");
    writeFileSync(file, Buffer.from(sound));
    const claimed = await own.make({ name: "a.wav", data: sound, label: "x", consent: "made" });
    expect(claimed).toMatchObject({ ok: false, code: "consent-required" });
    const made = await own.makeDesigned({
      file,
      label: "Nayi",
      made: { description: "a soft voice", seed: 41 },
    });
    expect(made).toMatchObject({ ok: true, voice: { style: "own:nayi-abc123" } });
    expect(asked.at(-1)).toMatchObject({
      consent: { kind: "made", given: true },
      made: { description: "a soft voice", seed: 41 },
    });
    expect((await own.makeDesigned({ file, label: " " })).code).toBe("label");
    // To keep or to carry to another PC: the clip, under the name he gave it.
    expect(own.exportable("nayi-abc123")).toMatchObject({ ok: true, name: "Nayi.wav" });
    expect(own.exportable("../../x")).toMatchObject({ ok: false, code: "gone" });
  });

  it("a label with no Latin letter still gets a folder name", async () => {
    const made = await own.make({
      name: "a.mp3",
      data: sound,
      label: "मेरी आवाज़",
      consent: "permission",
    });
    expect(made).toMatchObject({ ok: true, voice: { id: "voice-abc123", label: "मेरी आवाज़" } });
  });

  it("refuses before anything is made: no consent, no name, a wrong or empty or huge file", async () => {
    const base = { name: "a.wav", data: sound, label: "x", consent: "own-voice" };
    expect((await own.make({ ...base, consent: undefined })).code).toBe("consent-required");
    expect((await own.make({ ...base, consent: "someone famous" })).code).toBe("consent-required");
    expect((await own.make({ ...base, label: "  " })).code).toBe("label");
    expect((await own.make({ ...base, name: "model.onnx" })).code).toBe("type");
    expect((await own.make({ ...base, data: new Uint8Array(0) })).code).toBe("empty");
    expect((await own.make({ ...base, data: new Uint8Array(MAX_BYTES + 1) })).code).toBe("too-big");
    expect((await own.make({ ...base, data: "https://example.org/voice.wav" })).code).toBe("empty");
    expect(asked).toEqual([]);
  });

  it("passes the engine's reason on, keeps nothing of a failed try, and says so when the engine is silent", async () => {
    const base = { name: "a.wav", data: sound, label: "x", consent: "own-voice" };
    answer = () => ({
      ok: false,
      code: "noisy",
      reason: "There is too much noise behind the voice.",
    });
    expect(await own.make(base)).toEqual({
      ok: false,
      code: "noisy",
      reason: "There is too much noise behind the voice.",
    });
    expect(await own.check(base)).toMatchObject({ code: "noisy" });
    answer = () => null;
    expect((await own.make(base)).reason).toMatch(/Open Models to repair/);
    expect(own.list()).toEqual([]);
    expect(left()).toEqual([]);
  });

  it("only ever touches the folder of a real voice", () => {
    mkdirSync(join(voices, "keep"));
    writeFileSync(join(voices, "keep", "mine.txt"), "his");
    for (const id of ["keep", "../voices", "", ".", null, "a/b"])
      expect(own.remove(id)).toMatchObject({ ok: false, code: "gone" });
    expect(existsSync(join(voices, "keep", "mine.txt"))).toBe(true);
    expect(own.list()).toEqual([]);
  });
});

describe("importing a voice file in the page", () => {
  const g = globalThis as unknown as { window?: unknown };
  const saved = g.window;
  afterEach(() => {
    g.window = saved;
    preferences.setVoice({ models: [], activeId: "" });
  });
  const file = new File([new Uint8Array([1, 2, 3])], "Priya.wav", { type: "audio/wav" });

  it("a good file becomes the voice in use; a refused one keeps the voice there was", async () => {
    const lib = await import("../../src/lib/friday/voice-library");
    const sent: Array<Record<string, unknown>> = [];
    let reply: Record<string, unknown> = {
      ok: true,
      voice: {
        id: "priya-1",
        style: "own:priya-1",
        label: "Priya",
        seconds: 9,
        createdAt: "",
        consent: "permission",
      },
    };
    g.window = {
      friday: {
        ownVoiceMake: async (payload: Record<string, unknown>) => (sent.push(payload), reply),
      },
    };
    const model = await lib.importVoiceFile(file, "permission");
    expect(sent[0]).toMatchObject({ name: "Priya.wav", label: "Priya", consent: "permission" });
    expect((sent[0]!["data"] as ArrayBuffer).byteLength).toBe(3);
    expect(model).toMatchObject({ kind: "file", style: "own:priya-1", label: "Priya" });
    expect(preferences.getSnapshot().voice.activeId).toBe(model.id);
    reply = {
      ok: false,
      code: "short",
      reason: "The recording is too short. Speak for at least 6 seconds.",
    };
    await expect(lib.importVoiceFile(file, "own-voice")).rejects.toThrow(/too short/);
    expect(preferences.getSnapshot().voice.activeId).toBe(model.id);
    expect(preferences.getSnapshot().voice.models).toHaveLength(1);
    lib.dropOwnVoice("own:priya-1");
    expect(preferences.getSnapshot().voice).toMatchObject({ activeId: "", models: [] });
  });

  it("without the desktop app it says so, and only a real style is a style", async () => {
    g.window = {};
    expect(await makeOwnVoice({ file, label: "x", consent: "own-voice" })).toMatchObject({
      ok: false,
      code: "no-desktop",
    });
    expect(cleanOwnStyle("own:priya-1")).toBe("own:priya-1");
    for (const bad of ["own:", "own:A", "priya", "own:../x", 3, null])
      expect(cleanOwnStyle(bad)).toBe("");
  });
});
