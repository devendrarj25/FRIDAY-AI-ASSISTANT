/**
 * The parts of the voice loop proof that run on any PC (scripts/voice-loop-proof.cjs): its lines, its sound, and the two
 * stand-ins it answers with. The proof itself starts FRIDAY and needs the models, so it is run by hand.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "../..");
const proof = createRequire(import.meta.url)(path.join(root, "scripts/voice-loop-proof.cjs"));
const { lines } = JSON.parse(readFileSync(proof.LINES_FILE, "utf8")) as {
  lines: Array<{
    id: string;
    kind: string;
    say: string;
    must: string[][];
    voice: string;
    room?: string;
    gapMs?: number;
  }>;
};

describe("what is said to her", () => {
  it("is at least forty lines, Hindi, Hinglish and English, near and in bad rooms", () => {
    expect(lines.length).toBeGreaterThanOrEqual(40);
    expect(new Set(lines.map((l) => l.id)).size).toBe(lines.length);
    const hindi = lines.filter((l) => /[\u0900-\u097f]/.test(l.say));
    expect(hindi.length).toBeGreaterThan(20);
    expect(lines.length - hindi.length).toBeGreaterThan(10);
    expect(new Set(lines.map((l) => l.room).filter(Boolean))).toEqual(
      new Set(["noise", "tv", "far", "low"]),
    );
  });

  it("says of every line which words have to be found, and speaks it with a shipped voice", () => {
    const voices = new Set(
      readFileSync(path.join(root, "kernel/voices/voices.json"), "utf8").match(/"[a-z-]+"/g),
    );
    for (const line of lines) {
      expect(voices.has(`"${line.voice}"`), line.voice).toBe(true);
      if (line.kind !== "television") expect(line.must.length, line.id).toBeGreaterThan(0);
      if (line.say.includes("|")) expect(line.gapMs, line.id).toBeGreaterThan(0);
    }
  });

  it("the list and every scenario are shown without starting anything", () => {
    const out = spawnSync(
      process.execPath,
      [path.join(root, "scripts/voice-loop-proof.cjs"), "list"],
      {
        encoding: "utf8",
      },
    );
    expect(out.status).toBe(0);
    for (const name of Object.keys(proof.SCENARIOS)) expect(out.stdout).toContain(name);
    expect(out.stdout).toContain("wake-hi");
  });
});

describe("its sound", () => {
  it("cuts the quiet around the words and keeps the soft first letter", () => {
    const rate = 48_000;
    const clip = new Float32Array(rate * 3);
    for (let i = rate; i < rate * 2; i += 1) clip[i] = 0.1 * Math.sin(i / 20);
    const words = proof.trimmed(clip) as Float32Array;
    expect(words.length / rate).toBeCloseTo(1.1, 1);
  });

  it("a bad room is quieter than a desk, and the fan is the same on every run", () => {
    const loud = (x: Float32Array) => Math.sqrt(x.reduce((sum, v) => sum + v * v, 0) / x.length);
    const clip = new Float32Array(48_000).map((_, i) => 0.3 * Math.sin(i / 15));
    expect(loud(proof.inRoom(clip))).toBeCloseTo(0.06, 2);
    expect(loud(proof.inRoom(clip, "low"))).toBeCloseTo(0.006, 3);
    expect(loud(proof.inRoom(clip, "far"))).toBeLessThan(0.02);
    expect(proof.fan(0.1, 0.012)).toEqual(proof.fan(0.1, 0.012));
  });
});

describe("the stand-in brain", () => {
  it("lists its model, waits as a real one does, streams word by word, and can lose the model", async () => {
    const brain = proof.scriptedBrain();
    const port = await proof.freePort();
    await brain.listen(port);
    try {
      const url = `http://127.0.0.1:${port}`;
      const tags = await (await fetch(`${url}/api/tags`)).json();
      expect(tags.models).toHaveLength(1);
      brain.state.firstMs = 30;
      brain.state.wordsPerS = 500;
      const ask = () =>
        fetch(`${url}/api/chat`, {
          method: "POST",
          body: JSON.stringify({ messages: [{ role: "user", content: "भारत की राजधानी" }] }),
        });
      const rows = (await (await ask()).text())
        .trim()
        .split("\n")
        .map((row) => JSON.parse(row));
      expect(rows.length).toBeGreaterThan(5);
      expect(rows.map((row) => row.message.content).join("")).toContain("Dilli");
      expect(rows.at(-1).done).toBe(true);
      brain.state.models = false;
      expect((await ask()).status).toBe(404);
    } finally {
      await brain.kill();
    }
  });
});
