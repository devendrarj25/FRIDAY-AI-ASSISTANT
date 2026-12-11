/**
 * Every long process of Doctor, setup and the build runs under a live line, and the false-offline causes stay closed.
 * Source contracts plus injected runners: no network, no child process, nothing depends on today's date.
 */
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const repo = path.resolve(__dirname, "..", "..");
const read = (file: string) => readFileSync(path.join(repo, file), "utf8");

describe("Doctor steps are never silent", () => {
  const doctor = read("scripts/doctor.cjs");

  it("every script step runs through the live line with a label of its own", () => {
    expect(doctor).toMatch(
      /function node\(script, args = \[\], label = "", \{ reason = true, hardMs = 0 \} = \{\}\)/,
    );
    // Every step carries a time limit (its own or the table's) and the live line gets it as `hardMs`.
    expect(doctor).toContain("const limit = hardMs || HARD_LIMITS[script] || 0;");
    expect(doctor).toContain("limit > 0 ? { hardMs: limit } : {}");
    expect(doctor).toMatch(/label \|\| script\.replace/);
    expect(doctor).toContain('require("./with-activity.cjs").withActivityCommand');
    expect(doctor).not.toMatch(
      /spawnSync\(process\.execPath, \[path\.join\(ROOT, "scripts", script\)/,
    );
    for (const call of doctor.match(/run: node\("[^"]+"[^)]*\)/g) || [])
      expect(call, call).toMatch(/, "[a-z][^"]+"(, \{\s*reason: true,?\s*\})?\)$/);
  });

  it("the model repair names its step and keeps the model-download kind (no idle limit)", () => {
    expect(doctor).toContain('"fetching the speech, voice and chat models"');
    expect(doctor).toContain('limit: "model-download"');
  });
});

describe("voice smoke names each phase on the live row", () => {
  const smoke = require_(path.join(repo, "scripts/voice-smoke.cjs"));
  it("labels the runtime check, each language line and the Hindi ear", () => {
    expect(smoke.phaseLabel(["x/voice_runtime.py", "--check"])).toBe("checking the voice runtime");
    expect(smoke.phaseLabel(["v.py", "--speak", "--text", "FRIDAY voice check."])).toMatch(
      /English/,
    );
    for (const row of smoke.LANGUAGE_LINES)
      expect(
        smoke.phaseLabel(["v.py", "--speak", "--text", row.text, "--lang", row.lang]),
      ).toContain(row.label);
    expect(smoke.phaseLabel(["k/stt.py", "--audio", "a.wav"])).toMatch(/Hindi ear/);
  });
  it("runs its children through the ticker wrapper", () => {
    expect(read("scripts/voice-smoke.cjs")).toContain("run: captureLive");
  });
});

describe("the pinned-file proxy fallback shows size, speed and stops stalls", () => {
  const kit = require_(path.join(repo, "scripts/setup-training.cjs"));
  it("passes curl a stall limit, the file label and the folder of the .part to watch", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-curl-"));
    try {
      const dest = path.join(dir, "a.bin");
      let seen: { args: string[]; meta: any } | null = null;
      kit.downloadViaCurl("https://e.invalid/a", dest, "0".repeat(64), {
        label: "converter download",
        curlRun: (args: string[], meta: any) => {
          seen = { args, meta };
          return { status: 22 };
        },
      });
      expect(seen!.args).toEqual(
        expect.arrayContaining(["--speed-limit", "1024", "--speed-time", "60"]),
      );
      expect(seen!.meta).toMatchObject({ label: "converter download", watch: [dir] });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("no blocking 30-minute spawnSync is left in the curl runner", () => {
    const src = read("scripts/setup-training.cjs");
    expect(src).not.toMatch(/timeout: 30 \* 60 \* 1000/);
    expect(src).toContain("checking which CUDA build of torch fits this PC");
  });
});

describe("setup-python resolvers and the build are not silent", () => {
  it("reads PyPI in one child under a ticker and says the true cause on failure", () => {
    const src = read("scripts/setup-python.cjs");
    expect(src).toContain("function runResolver(label, call, timeout)");
    expect(src).toContain("reading the newest wheels from PyPI");
    expect(src).not.toMatch(/stdio: "ignore" \}\s*\);\s*\}\s*for \(const id of todo\)/);
    expect(src).toContain("could not read PyPI for the GPU wheels");
  });
  it("the pack step watches the electron-builder cache folders so a download shows size and speed", () => {
    const src = read("scripts/build-pipeline.cjs");
    expect(src).toContain("builderCacheFolders");
    expect(require_(path.join(repo, "scripts/electron-pack.cjs")).builderCacheFolders).toBeTypeOf(
      "function",
    );
  });
  it("the packaged self-check and the installer smoke run under the live line", () => {
    const src = read("scripts/build-pipeline.cjs");
    expect(src).toContain("unpacking the packaged Python, whisper and Node, then probing them");
    expect(src).toContain("installing, starting and uninstalling FRIDAY to prove the installer");
  });
});

describe("a working connection is never called offline", () => {
  it("setup-windows asks four hosts and counts any HTTP answer", () => {
    const ps1 = read("scripts/setup-windows.ps1");
    for (const host of ["nodejs.org", "github.com", "pypi.org", "registry.npmjs.org"])
      expect(ps1).toContain(`https://${host}/`);
    expect(ps1).toMatch(/if \(\$_\.Exception\.Response\) \{ \$reachable = \$true; break \}/);
  });
  it("the toolchain reachability counts any status and keeps the service ping strict", () => {
    const tc = read("electron/toolchain.cjs");
    expect(tc).toContain("anyAnswer ? res.status > 0 : res.ok");
    expect(tc).toContain("ping(url, timeout, { anyAnswer: true })");
  });
});
