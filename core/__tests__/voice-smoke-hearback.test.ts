/**
 * The voice smoke test hears its own English line back, runs the installed denoiser and Silero on it, and says exactly
 * what was proven. Every run here is a stand-in: no model, no microphone, no GPU, no Windows.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it } from "vitest";

const smoke = createRequire(import.meta.url)("../../scripts/voice-smoke.cjs");

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});
const temp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-smoke-"));
  temps.push(dir);
  return dir;
};

const CHECK =
  "PASS boot\nPASS local-tts engine=supertonic-3 voice=F1\nPASS vad-silero probability=0.1\n" +
  "PASS echo-canceller backend speexdsp-aec is measure-only in the kernel (it gates nothing); live echo control is the browser's AEC3 and the renderer's own canceller\n";

type Replies = {
  ear?: unknown;
  denoise?: unknown;
  vad?: unknown;
  check?: string;
  throwOn?: string;
};

function stand(replies: Replies, calls: string[][] = []) {
  return (_exe: string, args: string[]) => {
    calls.push(args);
    const has = (word: string) => args.includes(word);
    if (replies.throwOn && has(replies.throwOn)) throw new Error("boom");
    if (has("--check")) return { status: 0, stdout: replies.check ?? CHECK };
    if (has("--selftest-denoise")) return { status: 0, stdout: JSON.stringify(replies.denoise) };
    if (has("--selftest-vad")) return { status: 0, stdout: JSON.stringify(replies.vad) };
    if (has("--speak")) {
      writeFileSync(String(args[args.indexOf("--out") + 1]), Buffer.alloc(5000));
      return { status: 0, stdout: JSON.stringify({ ok: true, reason: "" }) };
    }
    if (args.some((arg) => arg.endsWith("stt.py")))
      return { status: 0, stdout: JSON.stringify(replies.ear) };
    return { status: 1, stdout: "" };
  };
}

const onDisk =
  (...names: string[]) =>
  (file: string) =>
    names.some((name) => file.split(path.sep).includes(name));

const GOOD_DENOISE = {
  ok: true,
  ran: true,
  engine: "gtcrn",
  rtf: 0.08,
  lengthOk: true,
  reason: "",
};
const GOOD_VAD = { ok: true, ran: true, speechProbability: 0.97, silenceProbability: 0.02 };

function run(replies: Replies, files: string[]) {
  const seen: string[] = [];
  const calls: string[][] = [];
  const result = smoke.voiceSmoke({
    python: "py",
    fridayRoot: temp(),
    run: stand(replies, calls),
    log: (line: string) => seen.push(line),
    langs: false,
    exists: onDisk(...files),
  });
  return { result, seen, calls, text: seen.join("\n") };
}

describe("the English line is heard back", () => {
  it("passes when the ear returns the spoken words, and the summary says it was heard back", () => {
    const { result, text, calls } = run({ ear: { ok: true, text: "Friday voice check." } }, [
      "faster-whisper-small",
    ]);
    expect(result).toEqual({ ok: true, problems: [], notes: [] });
    expect(text).toContain("English ear round trip: the spoken test line was heard back");
    expect(text).toContain("the English test line was heard back by the speech ear");
    const decode = calls.find((a) => a.some((arg) => arg.endsWith("stt.py")))!;
    expect(decode).toEqual(expect.arrayContaining(["--audio", "--language", "en"]));
    expect(decode.slice(decode.indexOf("--model"))).toEqual(["--model", "small"]);
  });

  it("asks for the size that is on disk, not the default one, so a light PC proves its own ear", () => {
    const { calls } = run({ ear: { ok: true, text: "Friday voice check." } }, [
      "faster-whisper-tiny",
    ]);
    const decode = calls.find((a) => a.some((arg) => arg.endsWith("stt.py")))!;
    expect(decode[decode.indexOf("--model") + 1]).toBe("tiny");
    const moonshine = run({ ear: { ok: true, text: "Friday voice check." } }, ["moonshine-en"]);
    const other = moonshine.calls.find((a) => a.some((arg) => arg.endsWith("stt.py")))!;
    expect(other).not.toContain("--model");
  });

  it("is a problem only when an ear that loaded returns nothing", () => {
    const { result } = run({ ear: { ok: true, text: "  " } }, ["moonshine-en"]);
    expect(result.ok).toBe(false);
    expect(result.problems).toEqual([
      "the speech ear loaded but heard nothing from the spoken English test line",
    ]);
  });

  it("is a note, not a problem, when the words differ or the ear did not answer", () => {
    const different = run({ ear: { ok: true, text: "completely unrelated sentence" } }, [
      "faster-whisper-base",
    ]);
    expect(different.result.ok).toBe(true);
    expect(different.result.notes.join(" ")).toContain("is not the words spoken");
    expect(different.text).not.toContain("heard back by the speech ear");
    const dead = run({ ear: { ok: false, reason: "model-missing" } }, ["faster-whisper-base"]);
    expect(dead.result.ok).toBe(true);
    expect(dead.result.notes.join(" ")).toContain("did not answer (model-missing)");
  });

  it("with no ear on disk it is a log notice only: no stt run, no note, no problem", () => {
    const { result, text, calls } = run({}, []);
    expect(result).toEqual({ ok: true, problems: [], notes: [] });
    expect(text).toContain("NOTICE the English test line was not heard back: no speech ear");
    expect(calls.some((a) => a.some((arg) => arg.endsWith("stt.py")))).toBe(false);
    expect(text).not.toContain("heard back by the speech ear");
  });

  it("a stand-in that throws cannot break the run", () => {
    const { result } = run({ throwOn: "--audio" }, ["faster-whisper-small"]);
    expect(result.ok).toBe(true);
    expect(result.notes.join(" ")).toContain("did not answer (no reply)");
  });

  it("wordMatch counts each spoken word once, ignoring case and marks", () => {
    expect(smoke.wordMatch("FRIDAY voice check.", "friday, Voice check")).toBe(1);
    expect(smoke.wordMatch("FRIDAY voice check.", "friday voice chat")).toBeCloseTo(2 / 3);
    expect(smoke.wordMatch("FRIDAY voice check.", "")).toBe(0);
    expect(smoke.wordMatch("", "anything")).toBe(0);
  });
});

describe("the round trip listens with the ear setup really installed, and the plan decides what is INFO", () => {
  // Setup stores the speech sizes in <root>/cache/stt/<size> and records its plan in <root>/runtime/setup-plan.json.
  const sttOnDisk =
    (root: string, ...sizes: string[]) =>
    (file: string) =>
      sizes.some((size) =>
        ["config.json", "model.bin"].some(
          (name) => file === path.join(root, "cache", "stt", size, name),
        ),
      );
  const recordPlan = (root: string, ids: string[]) => {
    mkdirSync(path.join(root, "runtime"), { recursive: true });
    writeFileSync(
      path.join(root, "runtime", "setup-plan.json"),
      JSON.stringify({ schema: 2, planData: { required: ids.map((id) => ({ id })) } }),
    );
  };
  const runAt = (root: string, replies: Replies, exists: (file: string) => boolean) => {
    const seen: string[] = [];
    const calls: string[][] = [];
    const result = smoke.voiceSmoke({
      python: "py",
      fridayRoot: root,
      run: stand(replies, calls),
      log: (line: string) => seen.push(line),
      langs: false,
      exists,
    });
    return { result, calls, text: seen.join("\n") };
  };

  it("a GPU PC with large-v3-turbo in cache/stt and no Moonshine hears the line back with large-v3-turbo", () => {
    const root = temp();
    recordPlan(root, ["supertonic-3", "stt-small", "stt-large-v3-turbo", "hindi-ear"]);
    const { result, calls, text } = runAt(
      root,
      { ear: { ok: true, text: "Friday voice check." } },
      sttOnDisk(root, "small", "large-v3-turbo"),
    );
    const decode = calls.find((a) => a.some((arg) => arg.endsWith("stt.py")))!;
    expect(decode[decode.indexOf("--model") + 1]).toBe("large-v3-turbo");
    expect(text).toContain("English ear round trip: the spoken test line was heard back");
    expect(text).not.toContain("no speech ear is on disk yet");
    expect(result.notes).toEqual([]);
  });

  it("without a plan the lightest installed size answers; with none on disk the old no-ear line stays", () => {
    const root = temp();
    expect(smoke.englishEar(root, sttOnDisk(root, "large-v3-turbo", "small"), null)).toEqual({
      found: true,
      size: "small",
    });
    expect(
      smoke.englishEar(root, sttOnDisk(root, "large-v3-turbo"), new Set(["stt-tiny"])),
    ).toEqual({ found: true, size: "large-v3-turbo" });
    expect(smoke.englishEar(root, () => false, null)).toEqual({ found: false, size: "" });
    expect(smoke.plannedVoiceIds(root)).toBeNull();
  });

  it("an optional voice model the plan leaves out is an INFO line and no note; a planned one that is missing stays a NOTICE", () => {
    const lines = [
      "OPTIONAL hindi-light-tts optional - not installed",
      "OPTIONAL hindi-fallback-ear optional - not installed",
      "OPTIONAL hinglish-ear optional - not installed",
      "OPTIONAL vad-silero optional - not installed",
    ];
    const planned = new Set(["hinglish-ear"]);
    expect(smoke.plainRow(lines[0], planned)).toBe(
      "INFO hindi-light-tts not in this PC's voice plan; FRIDAY Voice (Supertonic) in Hindi is in use",
    );
    expect(smoke.plainRow(lines[1], planned)).toMatch(
      /^INFO hindi-fallback-ear not in this PC's voice plan/,
    );
    expect(smoke.plainRow(lines[2], planned)).toBe("NOTICE hinglish-ear not installed");
    expect(smoke.plainRow(lines[3], planned)).toBe("NOTICE vad-silero not installed");
    // No plan recorded: nothing says the optional model is wanted, so it is INFO as well.
    expect(smoke.plainRow(lines[0], null)).toMatch(/^INFO hindi-light-tts/);
    expect(smoke.notesIn(lines, planned)).toEqual([
      "hinglish-ear not installed",
      "vad-silero not installed",
    ]);
    for (const row of lines) expect(smoke.plainRow(row, planned)).not.toMatch(/optional/i);
  });

  it("the whole run prints the unplanned voice models as INFO and keeps them out of the voice notes", () => {
    const root = temp();
    recordPlan(root, ["stt-large-v3-turbo", "hindi-ear", "hinglish-ear"]);
    const check =
      CHECK +
      "OPTIONAL hindi-light-tts optional - not installed\nOPTIONAL hindi-fallback-ear optional - not installed\n";
    const { result, text } = runAt(
      root,
      { check, ear: { ok: true, text: "Friday voice check." } },
      sttOnDisk(root, "large-v3-turbo"),
    );
    expect(text).toContain("voice runtime: INFO hindi-light-tts not in this PC's voice plan");
    expect(text).toContain("voice runtime: INFO hindi-fallback-ear not in this PC's voice plan");
    expect(text).not.toMatch(/NOTICE hindi-(light-tts|fallback-ear)/);
    expect(result.notes).toEqual([]);
    expect(result.ok).toBe(true);
  });
});

describe("the denoiser and Silero run on what is installed", () => {
  it("run only when their folders are on disk, and prove it with numbers", () => {
    const { result, text, calls } = run(
      { ear: { ok: true, text: "friday voice check" }, denoise: GOOD_DENOISE, vad: GOOD_VAD },
      ["faster-whisper-small", "denoise-gtcrn", "silero-vad"],
    );
    expect(result).toEqual({ ok: true, problems: [], notes: [] });
    expect(text).toContain(
      "noise suppression self-test: gtcrn cleaned one noisy second, same length back, 0.08 times the length of the sound",
    );
    expect(text).toContain("Silero self-test: speech scored 0.97, silence scored 0.02");
    expect(text).toContain("noise suppression ran (gtcrn, 0.08 times the length of the sound)");
    expect(text).toContain("Silero told the spoken line from silence");
    expect(calls.some((a) => a.includes("--selftest-denoise"))).toBe(true);
    expect(calls.some((a) => a.includes("--selftest-vad"))).toBe(true);
  });

  it("do not run when nothing is installed", () => {
    const { calls } = run({ ear: { ok: true, text: "friday voice check" } }, [
      "faster-whisper-small",
    ]);
    expect(calls.some((a) => a.includes("--selftest-denoise"))).toBe(false);
    expect(calls.some((a) => a.includes("--selftest-vad"))).toBe(false);
  });

  it("a failed or slow denoiser and a weak Silero are notes, never problems", () => {
    const failed = run(
      {
        ear: { ok: true, text: "friday voice check" },
        denoise: { ok: true, ran: false, reason: "the model did not open" },
        vad: { ok: true, ran: true, speechProbability: 0.4, silenceProbability: 0.5 },
      },
      ["faster-whisper-small", "denoise-dpdfnet", "silero-vad"],
    );
    expect(failed.result.ok).toBe(true);
    expect(failed.result.notes.join("\n")).toContain(
      "did not run its self-test (the model did not open)",
    );
    expect(failed.result.notes.join("\n")).toContain("does not separate them well");
    const slow = run(
      {
        ear: { ok: true, text: "friday voice check" },
        denoise: { ...GOOD_DENOISE, rtf: 1.6 },
      },
      ["faster-whisper-small", "denoise-gtcrn"],
    );
    expect(slow.result.ok).toBe(true);
    expect(slow.result.notes.join("\n")).toContain("slower than the sound it cleans");
    expect(slow.text).not.toContain("noise suppression ran (");
    const wrong = run(
      {
        ear: { ok: true, text: "friday voice check" },
        denoise: { ...GOOD_DENOISE, lengthOk: false },
      },
      ["faster-whisper-small", "denoise-gtcrn"],
    );
    expect(wrong.result.notes.join("\n")).toContain("came back a different length");
  });
});

describe("what the summary and the echo row say", () => {
  it("always names what is not run here, and never claims a part that did not run", () => {
    const none = run({}, []);
    expect(none.text).toContain("Proven here: the offline voice spoke the English test line.");
    expect(none.text).not.toContain("heard back by");
    expect(none.text).toContain(
      "Not run here: microphone capture, echo cancellation, the wake word, GPU use",
    );
    expect(smoke.summaryLine([])).toContain("nothing beyond the file checks above");
  });

  it("drops 'GPU use' from the not-run list only when the GPU speech proof passed, and names that proof", () => {
    for (const when of ["this run", "today"] as const) {
      const line = smoke.summaryLine(["the offline voice spoke the English test line"], {
        gpuProof: { proven: true, when },
      });
      expect(line).toContain(`GPU: proven by the GPU speech proof (${when}).`);
      expect(line).toContain("Not run here: microphone capture, echo cancellation, the wake word");
      expect(line).not.toContain("GPU use");
    }
    // No proof, a failed one, or an unknown "when" keeps the fixed text: the GPU is never claimed without a passed proof.
    for (const gpuProof of [
      null,
      { proven: false, when: null },
      { proven: true, when: "yesterday" },
      { proven: "yes", when: "today" },
    ]) {
      const line = smoke.summaryLine([], { gpuProof });
      expect(line).toContain(
        "Not run here: microphone capture, echo cancellation, the wake word, GPU use",
      );
      expect(line).not.toContain("proven by the GPU speech proof");
    }
  });

  it("voiceSmoke passes the proof it was given to its summary line", () => {
    const seen: string[] = [];
    smoke.voiceSmoke({
      python: "py",
      fridayRoot: temp(),
      run: stand({}),
      log: (line: string) => seen.push(line),
      langs: false,
      exists: onDisk(),
      gpuProof: { proven: true, when: "today" },
    });
    const summary = seen.find((line) => line.startsWith("voice runtime: PASS."))!;
    expect(summary).toContain("GPU: proven by the GPU speech proof (today).");
    expect(summary).not.toContain("GPU use");
  });

  it("says the kernel echo canceller is measure-only and the live control is the browser's plus the renderer's", () => {
    const { text } = run({}, []);
    expect(text).toContain("echo: the kernel canceller is measure-only (it gates nothing)");
    expect(text).toContain("the browser's AEC3 and the renderer's own canceller");
    const absent = run(
      { check: "PASS boot\nOPTIONAL echo-canceller optional - pyaec is not installed\n" },
      [],
    );
    expect(absent.text).toContain("no kernel canceller is installed");
    // Only the runtime check's own OPTIONAL row is a note; the echo line adds none.
    expect(absent.result.notes).toEqual(["echo-canceller pyaec is not installed"]);
  });

  it("a failed speak line prints no PASS summary", () => {
    const seen: string[] = [];
    const result = smoke.voiceSmoke({
      python: "py",
      fridayRoot: temp(),
      run: (_exe: string, args: string[]) =>
        args.includes("--check")
          ? { status: 0, stdout: CHECK }
          : { status: 0, stdout: JSON.stringify({ ok: false, reason: "no voice" }) },
      log: (line: string) => seen.push(line),
      langs: false,
      exists: () => false,
    });
    expect(result.ok).toBe(false);
    expect(seen.join("\n")).not.toContain("voice runtime: PASS.");
  });
});
