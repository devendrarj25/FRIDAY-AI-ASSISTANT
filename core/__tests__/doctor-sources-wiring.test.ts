/**
 * The Doctor's source, language, Tesseract and onnxruntime rows, run for real where the OS allows (a fake `tesseract`
 * on PATH, the real scripts as child processes, no network: reachability probing is switched off) and pinned in the
 * source where it cannot be run here (the Windows branches). `npm run doctor` keeps its ten numbered steps and its
 * closing DOCTOR PASS / DOCTOR FAIL lines.
 */
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { linkerGuardPath } from "./helpers/linker-guard";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "..", "..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
const posix = process.platform !== "win32";

let bin = "";
const fakeTesseract = (langs: string[]) => {
  const list = `List of available languages in "/x/tessdata/" (${langs.length}):\\n${langs.join("\\n")}\\n`;
  fs.writeFileSync(
    path.join(bin, "tesseract"),
    `${"#!"}/bin/sh\nif [ "$1" = "--list-langs" ]; then printf '${list}'; else echo "tesseract 5.4.0"; fi\n`,
    { mode: 0o755 },
  );
};
const environment = (...args: string[]) =>
  spawnSync(process.execPath, [path.join(root, "scripts/check-environment.cjs"), ...args], {
    cwd: root,
    encoding: "utf8",
    timeout: 170000,
    env: {
      ...process.env,
      PATH: `${bin}${path.delimiter}${linkerGuardPath()}${path.delimiter}${process.env["PATH"] ?? ""}`,
      // A temp home: a Doctor run must never record this checkout as the FRIDAY home in the real registry.
      FRIDAY_WORKSPACE_ROOT: fs.mkdtempSync(path.join(os.tmpdir(), "friday-home-")),
      FRIDAY_REACH_PROBE: "0",
      FRIDAY_PREFETCH: "1",
      CI: "",
      GITHUB_ACTIONS: "",
    },
  });

type Row = { id: string; ok: boolean; required: boolean; skipped: string | null; found: string };
const rowsOf = (): Row[] => JSON.parse(environment("--json").stdout).rows;

beforeAll(() => {
  bin = fs.mkdtempSync(path.join(os.tmpdir(), "friday-tess-"));
  // A runner may have no ffmpeg; bin is first on PATH, so the row never depends on the host.
  fs.writeFileSync(path.join(bin, "ffmpeg"), `${"#!"}/bin/sh\necho "ffmpeg version 7.1.1"\n`, {
    mode: 0o755,
  });
});
afterAll(() => fs.rmSync(bin, { recursive: true, force: true }));

describe.skipIf(!posix)("check-environment: Tesseract languages", () => {
  it("requires nothing extra when eng and hin are installed: both rows pass", () => {
    fakeTesseract(["eng", "hin", "osd"]);
    const out = `${environment().stdout}`;
    expect(out).toMatch(/PASS\s+Tesseract language: English \(eng\)/);
    expect(out).toMatch(/PASS\s+Tesseract language pack: Hindi \(hin\)\s+hin/);
  }, 180_000);

  it("a missing Hindi pack is data (--json, with its fix and what it costs), never a printed row, MISSING or skipped line", () => {
    fakeTesseract(["eng", "osd"]);
    const out = `${environment().stdout}`;
    expect(out).toMatch(/PASS\s+Tesseract language: English \(eng\)/);
    expect(out).not.toMatch(/Tesseract language pack: Hindi/);
    expect(out).not.toMatch(/\bskipped\b/i);
    const hin = rowsOf().find((r) => r.id === "tesseract-hin");
    expect(hin).toMatchObject({ ok: false, required: false, found: "not installed" });
    expect(hin?.skipped).toContain("the Hindi pack is a language pack");
  }, 180_000);

  it("without eng the English row is not a pass and names what was found", () => {
    fakeTesseract(["osd"]);
    const out = `${environment().stdout}`;
    expect(out).not.toMatch(/PASS\s+Tesseract language: English/);
    expect(out).not.toMatch(/\bskipped\b/i);
    const eng = rowsOf().find((r) => r.id === "tesseract-eng");
    expect(eng).toMatchObject({ ok: false });
    expect(eng?.found).toBe("not installed (found: osd)");
  }, 180_000);
});

describe.skipIf(!posix)("check-environment: sources and the onnxruntime row", () => {
  it("names the sources of the model, runtime and tool rows, in order, 'not checked' when probing is off", () => {
    fakeTesseract(["eng"]);
    const out = `${environment().stdout}`;
    expect(out).toMatch(/sources: huggingface\.co[^\n]*\(not checked: probe off\)/);
    // A tool has no pinned installer address any more: winget's index is its source, then the newest release is read at run time.
    expect(out).toMatch(
      /PASS {6}FFmpeg[^\n]*\n {10}sources: cdn\.winget\.microsoft\.com \(not checked: probe off\)\n/,
    );
    expect(out).toMatch(
      /PASS {6}Tesseract OCR[^\n]*\n {10}sources: cdn\.winget\.microsoft\.com \(not checked: probe off\)\n/,
    );
    // The Moonshine row is printed, with its source, only when the model is on disk. Not wanted here (no Python to fetch
    // it with, its prefetch off, or this PC's voice plan leaves it out) it is an INFO row: it passes, says why in --json,
    // and is never a printed row. With a Python and no model on disk it is not required off Windows, so it is data in
    // --json and never a printed row either. Which of these this machine gets is read from the run, not assumed. Its
    // source is pinned in the script.
    const moonshine = rowsOf().find((r) => r.id === "voice:moonshine-en") as
      (Row & { intentional?: boolean }) | undefined;
    expect(moonshine).toBeDefined();
    if (moonshine?.found === "on disk") {
      expect(moonshine.ok).toBe(true);
      expect(out).toMatch(/sources: download\.moonshine\.ai \(not checked: probe off\)/);
    } else if (moonshine?.ok) {
      expect(moonshine.intentional).toBe(true);
      expect(moonshine.required).toBe(false);
      expect(moonshine.found).toMatch(/^not fetched here: \S/);
      expect(out).not.toMatch(/Speech model: English streaming/);
      expect(out).not.toMatch(/download\.moonshine\.ai/);
    } else {
      expect(out).not.toMatch(/Speech model: English streaming/);
      expect(moonshine?.skipped).toBeTruthy();
    }
    expect(read("scripts/check-environment.cjs")).toMatch(
      /noticeId: "moonshine-en",[\s\S]{0,160}hosts: \["download\.moonshine\.ai"\]/,
    );
    // The package and tool indexes are named once for the group, not under every row.
    expect(out).toMatch(
      /^package index: pypi\.org > files\.pythonhosted\.org \(not checked: probe off\)$/m,
    );
  }, 180_000);

  it("has an information row for the onnxruntime build that never fails the run", () => {
    fakeTesseract(["eng"]);
    const out = `${environment().stdout}`;
    expect(out).toMatch(/PASS\s+ONNX Runtime build \(cpu, gpu, directml\)/);
    expect(out).not.toMatch(/(MISSING|SKIPPED)\s+ONNX Runtime build/);
    expect(out).toMatch(
      /note:\s+setup installs the cpu build|note:\s+this PC's plan could not be read/,
    );
  }, 180_000);
});

describe("the wiring that only runs on Windows is in the source", () => {
  const src = read("scripts/check-environment.cjs");

  it("ends with exitCode, not process.exit: a long table must not be cut off in a pipe", () => {
    expect(src).not.toMatch(/process\.exit\(/);
    // One verdict (probes.environmentExitCode): 1 for a blocker only, or a notice under FRIDAY_SETUP_STRICT=1.
    expect(src).toContain("probes.environmentExitCode(checks, { strict, noticesFail })");
    expect(src.match(/process\.exitCode = verdict;/g)).toHaveLength(3);
    expect(src).not.toContain("process.exitCode = 1;");
  });

  it("asks tesseract for its languages and requires eng, with hin as a language pack", () => {
    expect(src).toContain('["--list-langs"]');
    expect(src).toMatch(/name: "Tesseract language: English \(eng\)",\s+required: toolsRequired/);
    expect(src).toMatch(/name: "Tesseract language pack: Hindi \(hin\)",\s+required: false/);
  });

  it("checks the onnxruntime build against the plan's onnxruntime row", () => {
    expect(src).toContain('setupPlanData?.required.find((row) => row.id === "onnxruntime")');
    expect(src).toContain("probes.probeOrt(pythonExecutable)");
  });

  it("shows the three optional voice models by name, each required only when this PC's plan carries it", () => {
    const probes = require_("../../scripts/doctor-probes.cjs");
    for (const id of ["hindi-light-tts", "hinglish-ear", "hindi-fallback-ear"])
      expect(probes.MODEL_LABELS[id], id).toMatch(/^Voice model:/);
    expect(src).toMatch(/required: planned && toolsRequired && !job\.optional/);
  });

  it("Moonshine is required only where this PC's voice plan carries it; anywhere else it is an INFO row, never open", () => {
    expect(src).toContain("required: toolsRequired && moonshinePlanned && !moonshineWhy");
    expect(src).toContain("FRIDAY_PREFETCH_MOONSHINE");
    // Planned on a lite or low-end PC only, as one of the voice plan's extras (the recorded plan does not carry the
    // extras): the row reads the same voice plan the model step fetches by, and no plan of this PC means not wanted.
    expect(src).toContain("thisPcVoicePlan()?.extras");
    expect(src).toContain('extras.find((extra) => extra.id === "moonshine-en")');
    expect(src).toMatch(
      /const moonshinePlanned = Boolean\(moonshineExtra\) && moonshineExtra\.state !== "skipped"/,
    );
    // The old rule read a voice profile the recorded plan never had, so every PC (and every fresh folder) required it.
    expect(src).not.toMatch(/!planVoice\?\.profile\s*\?\s*true/);
    expect(src).toContain("...(moonshineWhy ? { intentional: true, info: true } : {})");
    expect(src).toContain('"setup fetches it on lite or low-end PCs only"');
    expect(src).not.toMatch(/fetches the English streaming speech on every PC/);
  });

  it("the recorded setup plan carries no voice profile, so a row can never read one from it", () => {
    const setupPlan = require_(path.join(root, "electron/setup-plan.cjs"));
    const json = setupPlan.toJSON({
      voice: { planned: true, profile: "quality", install: ["stt-large-v3-turbo"], onDisk: [] },
    });
    expect(json.voice).toBeUndefined();
    expect(json.required.map((row: { id: string }) => row.id)).toEqual(["stt-large-v3-turbo"]);
  });

  it("every download row carries hosts: models, Ollama, FFmpeg, Tesseract, CUDA libraries, packages, toolkit", () => {
    for (const needle of [
      "hosts: probes.jobHosts(job)",
      'hosts: jobHostsOf("ollama-setup")',
      'hosts: toolHostsOf("FFmpeg")',
      'hosts: toolHostsOf("Tesseract OCR")',
      "hosts: toolHostsOf(entry.id)",
      "hosts: probes.PYPI_HOSTS",
      'hosts: ["download.moonshine.ai"]',
    ])
      expect(src, needle).toContain(needle);
  });
});

describe("Doctor keeps its shape and shares one reachability cache for the run", () => {
  const doctor = require_("../../scripts/doctor.cjs") as {
    STEPS: { name: string }[];
    runDoctor: (
      steps: unknown[],
      log: (line: string) => void,
      env?: Record<string, string>,
      deps?: Record<string, unknown>,
    ) => Promise<{ ok: boolean }>;
  };
  const quiet = { stamps: { fresh: () => null, record: () => true, clear: () => true } };

  it("has ten numbered steps and prints DOCTOR PASS / DOCTOR FAIL", async () => {
    expect(doctor.STEPS).toHaveLength(10);
    const lines: string[] = [];
    const failed = await doctor.runDoctor(
      [
        { name: "one", run: () => ({ status: 0 }) },
        { name: "two", run: () => ({ status: 3 }) },
      ],
      (line) => lines.push(line),
      {},
      quiet,
    );
    expect(failed.ok).toBe(false);
    expect(lines).toContain("[FRIDAY] doctor 1/2: one");
    expect(lines).toContain("[FRIDAY] doctor 2/2: two");
    expect(lines.some((line) => line.startsWith("DOCTOR FAIL - 1 blocker still broken: two"))).toBe(
      true,
    );
    const passed: string[] = [];
    const ok = await doctor.runDoctor(
      [{ name: "one", run: () => ({ status: 0 }) }],
      (line) => passed.push(line),
      {},
      quiet,
    );
    expect(ok.ok).toBe(true);
    expect(passed).toContain("DOCTOR PASS - FRIDAY is ready to test, build and run.");
  });

  it("sets FRIDAY_REACH_CACHE for the run and removes the file afterwards", () => {
    const src = read("scripts/doctor.cjs");
    expect(src).toContain("process.env.FRIDAY_REACH_CACHE = reachCache");
    expect(src).toMatch(
      /finally \{\s+if \(reachCache\) fs\.rmSync\(reachCache, \{ force: true \}\);/,
    );
  });

  it("voice-stack gets the plan, the venv python and the reachability probe from its command line", () => {
    const src = read("scripts/voice-stack.cjs");
    expect(src).toContain('require("./prefetch-models.cjs").readPlanSync(process.env, { root })');
    expect(src).toContain("probes.venvPython(process.env)");
    expect(src).toContain("probes.reachSync(hosts)");
  });
});

describe.skipIf(!posix)("voice-stack as a command prints the language rows", () => {
  it("--root names the language layer with one row per language and role", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-lang-cli-"));
    try {
      const run = spawnSync(
        process.execPath,
        [path.join(root, "scripts/voice-stack.cjs"), "--root", dir],
        {
          cwd: root,
          encoding: "utf8",
          timeout: 170000,
          env: {
            ...process.env,
            FRIDAY_REACH_PROBE: "0",
            FRIDAY_PREFETCH: "1",
            CI: "",
            GITHUB_ACTIONS: "",
          },
        },
      );
      const out = `${run.stdout}`;
      expect(out).toContain("[language]");
      expect(out).toMatch(/not checked: probe off/);
      // A PC with too little free disk leaves plan decision rows out of the printed table (the hinglish ear and
      // the fallback ear are such rows), so every language row is read from the JSON of the same command: on any
      // host they are all there.
      const json = spawnSync(
        process.execPath,
        [path.join(root, "scripts/voice-stack.cjs"), "--root", dir, "--json"],
        {
          cwd: root,
          encoding: "utf8",
          timeout: 170000,
          env: {
            ...process.env,
            FRIDAY_REACH_PROBE: "0",
            FRIDAY_PREFETCH: "1",
            CI: "",
            GITHUB_ACTIONS: "",
          },
        },
      );
      const rows = JSON.parse(`${json.stdout}`) as Array<{ layer: string; name: string }>;
      for (const name of [
        "hindi ears (STT)",
        "english ears (STT)",
        "hinglish ears (STT)",
        "hindi light TTS",
        "hindi fallback ear",
      ])
        expect(
          rows.some((r) => r.layer === "language" && r.name === name),
          name,
        ).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 180_000);
});
