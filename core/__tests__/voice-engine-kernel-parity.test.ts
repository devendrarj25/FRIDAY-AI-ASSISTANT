/**
 * The hand-typed engine lists of the speech worker (Python) and the one registry (TypeScript) cannot drift apart
 * silently: every ear the worker routes for a manual pick is a registry row the Settings list offers for the same
 * languages, every voice of the worker's chain is a registry row, and the speaking ids of the app are registry
 * ladder ids. The Python files are read as text (no interpreter, no model, no network).
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  VOICE_ENGINES,
  isDefaultEligible,
  isUsable,
  voiceEngineById,
  type VoiceLang,
} from "../../src/lib/friday/voice-engine/voice-engine-registry";
import { SPEAKING_ENGINE_IDS } from "../../src/lib/friday/voice-engine/identity-prefs";

const ROOT = path.resolve(__dirname, "..", "..");
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), "utf8");

/** The `{ "id": "name", ... }` literal that follows `NAME = {` in a Python file. */
function pyDict(source: string, name: string): Record<string, string> {
  const match = new RegExp(`^${name}\\s*=\\s*\\{([\\s\\S]*?)^\\}`, "m").exec(source);
  expect(match, `${name} is a dict literal`).toBeTruthy();
  const out: Record<string, string> = {};
  for (const [, key, value] of match![1]!.matchAll(/"([^"]+)":\s*"([^"]+)"/g)) out[key!] = value!;
  return out;
}

/** The `("mode", "ear")` keys of the `_TABLE` literal of kernel/ear_pick.py. */
function earTable(source: string): [string, string][] {
  const match = /^_TABLE\s*=\s*\{([\s\S]*?)^\}/m.exec(source);
  expect(match, "_TABLE is a dict literal").toBeTruthy();
  return [...match![1]!.matchAll(/\("([a-z]+)",\s*"([^"]+)"\)\s*:/g)].map(
    (m) => [m[1]!, m[2]!] as [string, string],
  );
}

const MODE_LANG: Record<string, VoiceLang> = { hi: "hi", en: "en", roman: "hinglish" };

describe("kernel/ear_pick.py and the registry", () => {
  const source = read("kernel/ear_pick.py");
  const engineOf = pyDict(source, "ENGINE_OF");
  const sizes = pyDict(source, "SIZE_PICKS");

  it("every ear the worker routes for a manual pick is a usable registry ear that is not an automatic default", () => {
    expect(Object.keys(engineOf).length).toBeGreaterThanOrEqual(8);
    for (const id of Object.keys(engineOf)) {
      const engine = voiceEngineById.get(id);
      expect(engine, id).toBeTruthy();
      expect(engine!.role, id).toBe("stt");
      expect(isUsable(engine!), `${id} can be picked`).toBe(true);
    }
    // The four own ears were registered as "not usable" while the worker already ran them: they are picks, never defaults.
    for (const id of ["shruti-ear", "parakeet-ear", "moonshine-ear", "hinglish-ear-pro"]) {
      const engine = voiceEngineById.get(id)!;
      expect(isUsable(engine), id).toBe(true);
      expect(isDefaultEligible(engine), id).toBe(false);
      // The worker reads these on its own for their language, so the row never calls them manual-only.
      expect(engine.blockedBy, id).toMatch(/not manual-only/);
      expect(engine.blockedBy, id).toMatch(/manual pick/);
      expect(engine.blockedBy, id).not.toMatch(/a manual pick, not an automatic default/);
    }
  });

  it("the worker reads the four own ears without a pick: the declared mode of each is in kernel/stt.py", () => {
    const stt = read("kernel/stt.py");
    const pick = read("kernel/ear_pick.py");
    // Every one of them runs on the usual path, behind its own certified-weights gate and the language of the turn.
    expect(stt).toMatch(/hinglish_pro_final\(samples, language, speech_pref/);
    expect(stt).toMatch(/not \(extras or \{\}\)\.get\("pro_done"\)/);
    expect(stt).toMatch(/english_final_allowed\(language, speech_pref, route\)/);
    expect(stt).toMatch(/swift_final\(samples, mode,/);
    expect(earTable(pick)).toContainEqual(["roman", "hinglish-ear-pro"]);
    expect(pick).toMatch(/\("roman", "hinglish-ear-pro"\): DEFAULT/);
  });

  it("the worker's size rows are registry speech sizes", () => {
    for (const id of Object.keys(sizes)) {
      const engine = voiceEngineById.get(id);
      expect(engine, id).toBeTruthy();
      expect(engine!.sizeRank, id).not.toBeUndefined();
    }
  });

  it("each (language, ear) the worker honours is offered for that language, and no other", () => {
    const honoured = new Map<string, Set<VoiceLang>>();
    for (const [mode, id] of earTable(source)) {
      const lang = MODE_LANG[mode];
      expect(lang, `the mode ${mode}`).toBeTruthy();
      honoured.set(id, new Set([...(honoured.get(id) ?? []), lang!]));
    }
    for (const [id, langs] of honoured) {
      const engine = voiceEngineById.get(id)!;
      expect(engine.pickLangs, id).toBeTruthy();
      expect(new Set(engine.pickLangs), id).toEqual(langs);
      for (const lang of langs) expect(engine.languages[lang], `${id} ${lang}`).not.toBe("no");
    }
    for (const engine of VOICE_ENGINES.filter((row) => row.pickLangs)) {
      expect(honoured.has(engine.id), `${engine.id} has a worker route`).toBe(true);
    }
  });

  it("an ear chosen by another setting (Trelis, the live ear) is not a manual-pick route", () => {
    for (const id of ["hinglish-ear-trelis", "stream-ear-nemotron"]) {
      expect(engineOf[id], id).toBeUndefined();
      expect(isUsable(voiceEngineById.get(id)!), id).toBe(false);
    }
  });
});

describe("the voice chain and the large ears of the worker", () => {
  it("kernel/tts_chain.py names engines the registry knows, by the ladder ids the app uses", () => {
    const source = read("kernel/tts_chain.py");
    const match = /^CHAIN\s*=\s*\(([^)]*)\)/m.exec(source);
    expect(match, "CHAIN is a tuple").toBeTruthy();
    const chain = [...match![1]!.matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
    const ladderOf = (id: string) =>
      VOICE_ENGINES.find((row) => row.id === id || row.ladderId === id);
    expect(chain).toEqual(["friday-live-voice", "supertonic-3", "kokoro", "windows-sapi"]);
    expect(ladderOf("friday-live-voice")).toMatchObject({ role: "tts", ladderId: "supertonic" });
    expect(ladderOf("supertonic-3")?.role).toBe("tts");
    expect(ladderOf("kokoro")?.ladderId).toBe("kokoro");
    // The system voice is the registry's `sapi` row, named windows-sapi by the worker.
    expect(voiceEngineById.get("sapi")?.ladderId).toBe("sapi");
  });

  it("the English Kokoro row says it does not work, so no pick promises it", () => {
    const kokoro = voiceEngineById.get("kokoro-82m")!;
    expect(kokoro.status).toBe("candidate-runtime-missing");
    expect(isUsable(kokoro)).toBe(false);
    expect(kokoro.wrapper).toBe("kernel/tts_kokoro.py");
    expect(kokoro.blockedBy).toMatch(/no working runner/);
    expect(kokoro.blockedBy).toMatch(/no in-app install path/);
  });

  it("stt.LARGE_EAR_NAMES are registry ears", () => {
    const source = read("kernel/stt.py");
    const match = /^LARGE_EAR_NAMES\s*=\s*frozenset\(\{([^}]*)\}\)/m.exec(source);
    expect(match, "LARGE_EAR_NAMES is a frozenset").toBeTruthy();
    const names = [...match![1]!.matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
    expect(names.length).toBeGreaterThan(1);
    for (const id of names) expect(voiceEngineById.get(id)?.role, id).toBe("stt");
  });

  it("every speaking id of the app is the ladder id of a registry voice", () => {
    for (const id of SPEAKING_ENGINE_IDS) {
      const row = VOICE_ENGINES.find((engine) => engine.ladderId === id);
      expect(row, id).toBeTruthy();
      expect(row!.role, id).toBe("tts");
    }
  });
});
