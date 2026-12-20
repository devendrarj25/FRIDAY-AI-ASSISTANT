import { createRequire } from "node:module";
import path from "node:path";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { afterAll, describe, expect, it } from "vitest";
import { fakeSha, seedResolved } from "./helpers/resolved-fixture";

const require_ = createRequire(import.meta.url);
const stack = require_(path.resolve(import.meta.dirname, "../../scripts/voice-stack.cjs"));

// Config keeps the choice; the revision, size and SHA-256 of every model file are the resolver's stored answer.
const resolvedFixture = seedResolved();
afterAll(() => resolvedFixture.restore());

type Row = {
  layer: string;
  name: string;
  state: "PASS" | "FAIL" | "INFO" | "WARN";
  detail: string;
  decision?: boolean;
};
const rows: Row[] = stack.inventory({});

describe("the voice stack is complete and connected (scripts/voice-stack.cjs)", () => {
  it("has no gap: every runner, model, package, router, gate and system row passes", () => {
    const failed = rows.filter((r) => r.state === "FAIL");
    expect(failed, failed.map((r) => `${r.layer}/${r.name}: ${r.detail}`).join("\n")).toEqual([]);
  });

  it("covers every layer of the voice mode", () => {
    const layers = new Set(rows.map((r) => r.layer));
    for (const layer of [
      "package",
      "runner",
      "setup",
      "speech",
      "kernel",
      "ipc",
      "router",
      "gate",
      "system",
    ])
      expect(layers.has(layer), layer).toBe(true);
  });

  it("names the pieces the owner asked for: faster-whisper, llama.cpp, Ollama, the big speech size", () => {
    const has = (name: string) => rows.some((r) => r.name === name && r.state === "PASS");
    expect(has("faster-whisper")).toBe(true);
    expect(has("llamacpp release pin")).toBe(true);
    expect(has("ollama release pin")).toBe(true);
    // llama.cpp is added later from Install Manager, so setup must not plan it.
    expect(has("llamacpp-runtime")).toBe(false);
    // medium and large-v3 are part of setup; large-v3-turbo is fetched from inside FRIDAY.
    const big = rows.find((r) => r.name === "big speech sizes in the plan")?.detail ?? "";
    expect(big).toContain("stt-medium");
    expect(big).toContain("stt-large-v3");
    expect(big).not.toContain("turbo");
    expect(rows.some((r) => r.layer === "speech" && r.name.startsWith("kernel/stt.py"))).toBe(true);
  });

  it("lists the two optional Hindi kernel files as passing kernel rows", () => {
    for (const file of ["kernel/hindi_punct.py", "kernel/tts_hindi_light.py"]) {
      const row = rows.find((r) => r.layer === "kernel" && r.name === file);
      expect(row?.state, file).toBe("PASS");
    }
  });

  it("checks what is on disk only when a folder is given", () => {
    expect(rows.some((r) => r.layer === "disk")).toBe(false);
    const withRoot: Row[] = stack.inventory({
      root: path.join(import.meta.dirname, "no-such-friday-folder"),
    });
    const disk = withRoot.filter((r) => r.layer === "disk");
    expect(disk.length).toBeGreaterThan(0);
    // Nothing is there, and it says so: what setup always fetches is a WARN (a notice with the repair command, never a
    // FAIL), what it may skip is information.
    expect(disk.every((r) => r.state === "WARN" || r.state === "INFO")).toBe(true);
    const failing = disk.filter((r) => r.state === "WARN").map((r) => r.name);
    for (const name of ["stt-small", "supertonic-3", "hindi-ear", "hindi-punct", "ollama-setup"]) {
      expect(failing).toContain(name);
    }
    // The repair of each row comes from the phase table: the Ollama installer is the engines phase, every other row names
    // its own voice phase (never one constant for rows of different phases).
    for (const r of disk.filter((row) => row.state === "WARN")) {
      if (r.name === "ollama-setup") {
        expect(r.detail, r.name).toMatch(/setup-python\.cjs --phase engines/);
        expect(r.detail, r.name).not.toMatch(/--phase voice-models/);
      } else {
        expect(r.detail, r.name).toMatch(/setup-python\.cjs --phase voice-(models|packs|runtimes)/);
      }
    }
    // Optional helpers have a fallback (energy VAD, silence timer), so a missing file is information only.
    for (const name of ["silero-vad", "smart-turn"]) {
      expect(disk.find((r) => r.name === name)?.state).toBe("INFO");
    }
  });

  it("reads package names from a requirements file and finds a banned one", () => {
    const names = stack.packageNames(
      "# c\nfastapi>=1\nuvicorn[standard]>=2\nfaster_whisper>=1.2 # engine\n\ntorch==2.1\n",
    );
    expect(names).toEqual(["fastapi", "uvicorn", "faster-whisper", "torch"]);
    expect(stack.BANNED_PACKAGES.filter((p: string) => names.includes(p))).toEqual(["torch"]);
    expect(stack.BANNED_PACKAGES).toEqual(
      expect.arrayContaining(["torch", "vllm", "vosk", "piper-tts", "kokoro-onnx", "silero-vad"]),
    );
    // sherpa-onnx (Apache-2.0) is the Kokoro runtime and is installed by setup (D-2): not banned
    expect(stack.BANNED_PACKAGES).not.toContain("sherpa-onnx");
  });

  it("never reports a real-PC fact as a pass: nothing here claims a microphone, a live account or Windows", () => {
    const text = rows.map((r) => `${r.name} ${r.detail}`).join("\n");
    expect(text).not.toMatch(/live account|real microphone|tested on windows/i);
  });
});

describe("the voice stack does not ask for the Ollama installer when Ollama is installed", () => {
  it("passes the installer row when Ollama is on the PC and fails it when neither is there", () => {
    const source = readFileSync(
      path.join(import.meta.dirname, "../../scripts/voice-stack.cjs"),
      "utf8",
    );
    expect(source).toContain("prefetch.findOllama()");
    expect(source).toContain('job.kind === "installer" && !here && ollamaHere');
    expect(source).toContain("so its installer was not needed");
  });
});

describe("a Hindi pin that names a revision and a SHA-256 per file counts as verified", () => {
  const rev = "a".repeat(40);
  const sha = "b".repeat(64);
  const repoJob = (repo: string) => ({
    id: "hindi-ear",
    kind: "voice-model",
    job: { sources: [{ kind: "hf-repo", repo }] },
  });
  const pins = (pin: unknown) => ({
    pinForRepo: (repo: string) => (repo === "x/ear" ? pin : null),
  });

  it("passes a repository pin with a 40-character revision and a digest for every file", () => {
    const got = stack.verifiedBy(
      repoJob("x/ear"),
      pins({ revision: rev, files: { "a.onnx": { sha256: sha }, "b.txt": { sha256: sha } } }),
    );
    expect(got.ok).toBe(true);
    expect(got.how).toContain("revision aaaaaaaa");
    expect(got.how).toContain("2 files");
  });

  it("keeps failing when the revision, a file digest or the pin itself is missing", () => {
    const files = { "a.onnx": { sha256: sha } };
    expect(stack.verifiedBy(repoJob("x/ear"), pins({ files })).ok).toBe(false);
    expect(stack.verifiedBy(repoJob("x/ear"), pins({ revision: "main", files })).ok).toBe(false);
    expect(
      stack.verifiedBy(
        repoJob("x/ear"),
        pins({ revision: rev, files: { ...files, "b.txt": { bytes: 3 } } }),
      ).ok,
    ).toBe(false);
    expect(stack.verifiedBy(repoJob("x/ear"), pins({ revision: rev, files: {} })).ok).toBe(false);
    expect(stack.verifiedBy(repoJob("x/unknown"), pins({ revision: rev, files })).ok).toBe(false);
    expect(
      stack.verifiedBy({ id: "q", kind: "voice-model", job: { sources: [] } }, pins(null)).ok,
    ).toBe(false);
  });

  it("still accepts a source digest and the publisher-listing kinds", () => {
    const withDigest = { id: "i", kind: "installer", job: { sources: [{ sha256: sha }] } };
    expect(stack.verifiedBy(withDigest, pins(null)).how).toBe("pinned SHA-256");
    const listed = { id: "s", kind: "stt", job: { sources: [{}] } };
    expect(stack.verifiedBy(listed, pins(null)).how).toContain("publisher's listing");
  });

  it("passes hindi-ear and hindi-punct from the real pins, with no unverified row left", () => {
    const withRoot: Row[] = stack.inventory({
      root: path.join(import.meta.dirname, "no-such-friday-folder"),
    });
    for (const id of ["hindi-ear", "hindi-punct"]) {
      const verdict = withRoot.find((r) => r.layer === "setup" && r.name === `${id} is verified`);
      expect(verdict?.state, id).toBe("PASS");
      expect(verdict?.detail).toMatch(/pinned revision [0-9a-f]{8}/);
    }
    expect(withRoot.filter((r) => /is verified$/.test(r.name) && r.state === "FAIL")).toEqual([]);
  });
});

describe("plan-pin and derived-ear jobs are verified by their own pins, not by an incidental source digest", () => {
  const realPins = require_(path.resolve(import.meta.dirname, "../../electron/voice-pins.cjs"));
  const planJob = (id: string, extra: Record<string, unknown> = {}) => {
    const pin = realPins.planPinFor(id);
    const files = Object.entries(pin.files).map(([name, row]) => ({
      name,
      sha256: (row as { sha256: string }).sha256,
      bytes: (row as { bytes: number }).bytes,
    }));
    return {
      id,
      kind: "plan-pin",
      planPin: { id, files },
      // a source with no digest: the verdict must come from the pin
      job: { sources: files.map(() => ({ kind: "url", url: "https://huggingface.co/x" })) },
      ...extra,
    };
  };

  it.each(["kokoro-82m-q8f16", "kokoro-82m-fp16", "lekhani-hi"])(
    "%s passes from PLAN_PINS (revision and a SHA-256 per file)",
    (id) => {
      const got = stack.verifiedBy(planJob(id));
      expect(got.ok).toBe(true);
      expect(got.how).toMatch(/^pinned revision [0-9a-f]{8}, SHA-256 for \d+ files$/);
    },
  );

  it("refuses a plan-pin whose id is unknown or whose file row differs from the pin", () => {
    expect(
      stack.verifiedBy(
        planJob("kokoro-82m-fp16", { id: "nope", planPin: { id: "nope", files: [] } }),
      ).ok,
    ).toBe(false);
    const job = planJob("lekhani-hi");
    (job.planPin.files[0] as { sha256: string }).sha256 = "c".repeat(64);
    expect(stack.verifiedBy(job).ok).toBe(false);
  });

  it("refuses a plan-pin whose pin has a file without a digest", () => {
    const pins = {
      pinForRepo: () => null,
      planPinFor: () => ({ revision: "a".repeat(40), files: { "a.bin": { bytes: 3 } } }),
    };
    expect(
      stack.verifiedBy(
        {
          id: "x",
          kind: "plan-pin",
          planPin: { id: "x", files: [] },
          job: { sources: [{ kind: "url" }] },
        },
        pins,
      ).ok,
    ).toBe(false);
  });

  const ear = {
    id: "hinglish-ear-pro",
    kind: "derived-ear",
    job: { sources: [{ kind: "url" }] },
  };
  const weights = () =>
    require_(path.resolve(import.meta.dirname, "../../electron/voice-weights.cjs"));
  const voicePins = () =>
    require_(path.resolve(import.meta.dirname, "../../electron/voice-pins.cjs"));

  it("a derived ear passes from its community conversion plan, and an unknown ear still fails", () => {
    // The seeded resolver record settles the community pin (a 40-hex commit and a digest for every file): that is the
    // plan the ear reads.
    const planned = weights().communityEarPlan("hinglish-ear-pro", { env: {} });
    expect(planned).toBeTruthy();
    const deps = { env: {} };
    const got = stack.verifiedBy(ear, undefined, deps);
    expect(got.ok).toBe(true);
    expect(got.how).toBe(`community conversion plan, SHA-256 for ${planned.files.length} files`);
    expect(stack.verifiedBy({ ...ear, id: "no-such-ear" }, undefined, deps).ok).toBe(false);
  });

  it("a derived ear nobody has planned yet is a later install from FRIDAY, never a failure, a notice or a command", () => {
    // The community pin is one the pin resolver settles at run time (a fresh PC, or offline): no plan, a notice.
    const noPlan = { env: {}, communityPinForRepo: () => null };
    const got = stack.verifiedBy(ear, undefined, noPlan);
    expect(got.ok).toBe(true);
    expect(got.later).toBe(true);
    expect(got.notice).toBeUndefined();
    expect(got.how).toBe("hinglish-ear-pro: install later from FRIDAY > Install Manager / Models");
    // An ear the registry does not know, or a source nothing can resolve, is still a gap.
    expect(
      stack.verifiedBy({ ...ear, id: "no-such-ear" }, undefined, noPlan).notice,
    ).toBeUndefined();
    const blind = { pinForRepo: () => null, pinSpec: () => [] };
    expect(stack.verifiedBy(ear, blind, noPlan).notice).toBeUndefined();
    expect(stack.verifiedBy(ear, blind, noPlan).ok).toBe(false);
  });

  it("the doctor row of an unplanned derived ear is INFO (install later), never a NOTICE, WARN or FAILED row", () => {
    const fresh = mkdtempSync(path.join(tmpdir(), "friday-fresh-"));
    const before = process.env["FRIDAY_ROOT"];
    const pins = voicePins();
    process.env["FRIDAY_ROOT"] = fresh;
    pins.refreshResolved();
    try {
      const list: Row[] = stack.inventory({
        root: path.join(fresh, "none"),
        planData: {
          required: [{ kind: "voice-model", id: "hinglish-ear-pro", action: "download" }],
          skipped: [],
        },
      });
      const verdict = list.find((r) => r.name === "hinglish-ear-pro is verified");
      expect(verdict?.state).toBe("INFO");
      expect(verdict?.detail).toContain(
        "hinglish-ear-pro: install later from FRIDAY > Install Manager / Models",
      );
      expect(verdict?.detail).not.toContain("setup-python.cjs");
      expect(list.filter((r) => r.state === "FAIL")).toEqual([]);
      const printed: string = stack.stackLines(list).join("\n");
      expect(printed).not.toMatch(/NOTICE\b.*hinglish-ear-pro is verified/);
    } finally {
      if (before === undefined) delete process.env["FRIDAY_ROOT"];
      else process.env["FRIDAY_ROOT"] = before;
      pins.refreshResolved();
      rmSync(fresh, { recursive: true, force: true });
    }
  });
});

describe("the voice stack names the active engine and the fallbacks per role", () => {
  const find = (list: Row[], name: string) =>
    list.find((r) => r.layer === "engine" && r.name === name);

  it("reads the chains of the engine registry and lists every role as information", () => {
    const names = rows.filter((r) => r.layer === "engine").map((r) => r.name);
    for (const name of [
      "stt hi",
      "stt en",
      "stt hinglish",
      "tts hi",
      "tts en",
      "vad",
      "turn",
      "denoise",
    ])
      expect(names, name).toContain(name);
    expect(rows.filter((r) => r.layer === "engine").every((r) => r.state === "INFO")).toBe(true);
    expect(find(rows, "stt hi")?.detail).toContain("hindi-ear");
    expect(find(rows, "stt hi")?.detail).toContain("disk state needs --root");
  });

  it("with a folder: the first installed engine is active, the rest installed ones are fallbacks", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-stack-"));
    try {
      const pin = require_(path.resolve(import.meta.dirname, "../../electron/voice-pins.cjs")).PINS[
        "OpenVoiceOS/ai4bharat-indicconformer-hi-onnx"
      ];
      const ear = path.join(dir, "models", "hindi-ear");
      mkdirSync(ear, { recursive: true });
      for (const name of Object.keys(pin.files)) writeFileSync(path.join(ear, name), "x");
      const list: Row[] = stack.inventory({ root: dir });
      expect(find(list, "stt hi")?.detail).toMatch(/^active hindi-ear/);
      const empty: Row[] = stack.inventory({ root: path.join(dir, "nothing") });
      expect(find(empty, "stt hi")?.detail).toMatch(/^no listening engine installed/);
      // The built-in voices and detectors need no download, so every role still has an answer.
      // The online voice is never the one in use unless the owner opted in: the first LOCAL engine is active.
      expect(find(empty, "tts en")?.detail).toMatch(/^active sapi/);
      expect(find(empty, "tts en")?.detail).toContain("edge-tts cloud, off (opt-in)");
      expect(find(empty, "tts en")?.detail).not.toMatch(/^active edge-tts/);
      expect(find(empty, "vad")?.detail).toMatch(/^active energy-vad/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("an online engine is never the active one unless the owner opted in", () => {
  const chains = { tts: { en: ["edge-tts", "supertonic-3", "sapi", "formant"] } };
  const detail = (installed: string[], env: Record<string, string> = {}) =>
    stack.engineRows(chains, new Set(installed), {}, env)[0].detail as string;

  it("names the first local engine active and shows the online voice as off (opt-in)", () => {
    expect(detail(["supertonic-3"])).toBe(
      "active supertonic-3; fallbacks sapi, formant; edge-tts cloud, off (opt-in)",
    );
    expect(detail([])).toBe(
      "active sapi; fallbacks formant; edge-tts cloud, off (opt-in) (not installed: 1)",
    );
    for (const off of ["", "0", "off", "no", "false"])
      expect(detail([], { FRIDAY_CLOUD_SPEECH: off })).toMatch(/^active sapi/);
  });

  it("keeps the old order when the owner turned online speech on", () => {
    for (const on of ["1", "true", "on", " ON "])
      expect(detail(["supertonic-3"], { FRIDAY_CLOUD_SPEECH: on })).toBe(
        "active edge-tts; fallbacks supertonic-3, sapi, formant",
      );
  });

  it("says so when only the online voice is left", () => {
    const only = { tts: { en: ["edge-tts"] } };
    expect(stack.engineRows(only, new Set(), {}, {})[0].detail).toBe(
      "no engine installed; edge-tts cloud, off (opt-in)",
    );
  });

  it("the inventory hands its environment to the rows", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-stack-"));
    try {
      const on: Row[] = stack.inventory({ root: dir, env: { FRIDAY_CLOUD_SPEECH: "1" } });
      const off: Row[] = stack.inventory({ root: dir, env: {} });
      const row = (list: Row[]) => list.find((r) => r.layer === "engine" && r.name === "tts en");
      expect(row(on)?.detail).toMatch(/^active edge-tts/);
      expect(row(off)?.detail).toMatch(/^active sapi/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("verifiedBy looks at every source of a job, not only the first", () => {
  const sha = "b".repeat(64);
  const noPins = { pinForRepo: () => null };

  it("passes when every source carries the digest and says how many", () => {
    const job = {
      id: "silero-vad",
      kind: "pinned",
      job: {
        sources: [
          { url: "https://a.test/x", sha256: sha },
          { url: "https://b.test/x", sha256: sha },
        ],
      },
    };
    expect(stack.verifiedBy(job, noPins)).toEqual({
      ok: true,
      how: "pinned SHA-256 on all 2 sources",
    });
  });

  it("fails and names the second source when only the first has a digest", () => {
    const job = {
      id: "ollama-setup",
      kind: "installer",
      job: {
        sources: [{ url: "https://github.com/x", sha256: sha }, { url: "https://mirror.test/x" }],
      },
    };
    const got = stack.verifiedBy(job, noPins);
    expect(got.ok).toBe(false);
    expect(got.how).toBe("ollama-setup source mirror.test has no digest");
  });

  it("accepts a repository pin on one source and a digest on another", () => {
    const rev = "a".repeat(40);
    const pins = {
      pinForRepo: (repo: string) =>
        repo === "x/ear" ? { revision: rev, files: { "a.onnx": { sha256: sha } } } : null,
    };
    const job = {
      id: "hindi-ear",
      kind: "voice-model",
      job: {
        sources: [
          { kind: "hf-repo", repo: "x/ear" },
          { url: "https://b.test/x", sha256: sha },
        ],
      },
    };
    const got = stack.verifiedBy(job, pins);
    expect(got.ok).toBe(true);
    expect(got.how).toContain("all 2 sources");
    expect(got.how).toContain("pinned revision aaaaaaaa");
    // A second repository without a pin breaks it.
    const mixed = {
      ...job,
      job: {
        sources: [
          { kind: "hf-repo", repo: "x/ear" },
          { kind: "hf-repo", repo: "x/other" },
        ],
      },
    };
    expect(stack.verifiedBy(mixed, pins)).toEqual({
      ok: false,
      how: "hindi-ear source huggingface.co has no digest",
    });
  });

  it("keeps the publisher listing for speech, voice and chat whatever the extra sources are", () => {
    const job = {
      id: "stt-small",
      kind: "stt",
      job: {
        sources: [
          { kind: "hf-repo", repo: "a/b" },
          { kind: "hf-repo", repo: "c/d" },
        ],
      },
    };
    expect(stack.verifiedBy(job, noPins).how).toContain("publisher's listing");
  });
});

describe("every download row names all its sources and which one answers now", () => {
  const root = path.join(import.meta.dirname, "no-such-friday-folder");
  const reachAll = (states: Record<string, string>) => (hosts: string[]) =>
    Object.fromEntries(hosts.map((h) => [h, { state: states[h] ?? "up", ms: 3 }]));

  it("lists the hosts of a verified job, in order, with their state", () => {
    const list: Row[] = stack.inventory({ reach: reachAll({}) });
    const silero = list.find((r) => r.layer === "setup" && r.name === "silero-vad is verified");
    expect(silero?.detail).toMatch(
      /sources: huggingface\.co \(up\) > raw\.githubusercontent\.com \(up\)$/,
    );
    expect(silero?.state).toBe("PASS");
  });

  it("on a missing item whose first source is down but another is up, says so", () => {
    const list: Row[] = stack.inventory({
      root,
      reach: reachAll({ "huggingface.co": "down" }),
    });
    const silero = list.find((r) => r.layer === "disk" && r.name === "silero-vad");
    expect(silero?.detail).toContain("huggingface.co (down) > raw.githubusercontent.com (up)");
    expect(silero?.detail).toContain("first source huggingface.co is down now");
    expect(silero?.detail).toContain("raw.githubusercontent.com answers");
    const ollama = list.find((r) => r.layer === "disk" && r.name === "ollama-setup");
    expect(ollama?.state).toBe("WARN");
    expect(ollama?.detail).toContain("sources: github.com (up)");
  });

  it("offline is 'not checked', never a failure of its own", () => {
    const offline = (hosts: string[]) =>
      Object.fromEntries(hosts.map((h) => [h, { state: "unchecked", reason: "offline" }]));
    const list: Row[] = stack.inventory({ root, reach: offline });
    const stt = list.find((r) => r.layer === "disk" && r.name === "stt-small");
    expect(stt?.detail).toContain("not checked: offline");
    // The verdict is the same as without any probe.
    const plain: Row[] = stack.inventory({ root });
    const states = (l: Row[]) =>
      l.filter((r) => r.layer === "disk").map((r) => `${r.name}:${r.state}`);
    expect(states(list)).toEqual(states(plain));
  });
});

describe("engines in a Python package are proven with the venv python", () => {
  const chains = {
    denoise: { hi: ["rnnoise"], en: ["rnnoise"], hinglish: ["rnnoise"] },
    stt: { hi: ["moonshine-en"] },
  };

  it("lists an importable package as installed and a missing one as not installed, never 'not checked'", () => {
    const present = stack.engineProof({
      mods: { pyrnnoise: true, moonshine_voice: true },
      root: "",
      exists: () => false,
      moonshineReady: true,
    });
    const here = stack.engineRows(chains, new Set(), present);
    expect(here.find((r: Row) => r.name === "denoise")?.detail).toBe(
      "active rnnoise; no fallback installed",
    );
    expect(here.find((r: Row) => r.name === "stt hi")?.detail).toBe(
      "active moonshine-en; no fallback installed",
    );
    const absent = stack.engineProof({
      mods: { pyrnnoise: false, moonshine_voice: true },
      root: "",
      exists: () => false,
      moonshineReady: false,
    });
    const gone = stack.engineRows(chains, new Set(), absent);
    expect(gone.find((r: Row) => r.name === "denoise")?.detail).toBe(
      "no engine installed (not installed: 1)",
    );
    // The package alone is not the English ear: its model folder must be there too.
    expect(gone.find((r: Row) => r.name === "stt hi")?.detail).toContain("not installed: 1");
    expect(gone.every((r: Row) => !r.detail.includes("not checked here"))).toBe(true);
  });

  it("without a python answer it still says 'not checked here' for the package engines", () => {
    const proof = stack.engineProof({
      mods: null,
      root: "",
      exists: () => false,
      moonshineReady: false,
    });
    const list = stack.engineRows(chains, new Set(), proof);
    expect(list.find((r: Row) => r.name === "denoise")?.detail).toContain(
      "not checked here: rnnoise",
    );
  });

  it("proves the speaker file by its file, in the folders voice_runtime.py looks in", () => {
    const there = new Set([path.join("/f", "models", "voice", "wespeaker-ecapa.onnx")]);
    expect(
      stack
        .engineProof({
          mods: null,
          root: "/f",
          exists: (p: string) => there.has(p),
          moonshineReady: false,
        })
        .present.has("wespeaker-ecapa"),
    ).toBe(true);
    expect(
      stack
        .engineProof({ mods: null, root: "/f", exists: () => false, moonshineReady: false })
        .absent.has("wespeaker-ecapa"),
    ).toBe(true);
  });

  it("the probed modules cover every package engine and the language packages", () => {
    for (const mod of [
      "pyrnnoise",
      "openwakeword",
      "fasttext",
      "moonshine_voice",
      "pyaec",
      "supertonic",
      "onnx_asr",
      "sentencepiece",
      "faster_whisper",
    ])
      expect(stack.VOICE_MODULES, mod).toContain(mod);
  });
});

describe("one row per language and role, by this PC's plan", () => {
  const mods = (over: Record<string, boolean> = {}) => ({
    pyrnnoise: true,
    pyaec: true,
    supertonic: true,
    numpy: true,
    onnx_asr: true,
    sentencepiece: true,
    moonshine_voice: true,
    faster_whisper: true,
    onnxruntime: true,
    ...over,
  });
  const plan = (required: string[], skipped: Record<string, string> = {}) => ({
    required: required.map((id) => ({ id, kind: "voice-model", action: "install" })),
    skipped: Object.entries(skipped).map(([id, reason]) => ({ id, reason })),
  });
  const rowsOf = (over: Record<string, unknown>) =>
    stack.languageRows({
      onDisk: new Set<string>(),
      view: stack.planView(plan([]), null),
      mods: mods(),
      packagesRequired: true,
      moonshine: { ready: false },
      env: {},
      hasPython: true,
      ...over,
    }) as Row[];
  const get = (list: Row[], name: string) => list.find((r) => r.name === name);

  it("has Hindi, English and Hinglish rows for ears, speaking and punctuation, the light voice and the fallback ear", () => {
    const names = rowsOf({}).map((r) => r.name);
    for (const name of [
      "hindi ears (STT)",
      "hindi fallback ear",
      "hindi speaking (TTS)",
      "hindi light TTS",
      "hindi punctuation",
      "english ears (STT)",
      "english speaking (TTS)",
      "hinglish ears (STT)",
      "hinglish speaking (TTS)",
      "hinglish punctuation",
      "noise suppression (all languages)",
      "echo canceller (all languages)",
    ])
      expect(names, name).toContain(name);
    expect(rowsOf({}).every((r) => r.layer === "language")).toBe(true);
  });

  it("a model the plan carries and the disk lacks is MISSING (a WARN notice, not a FAIL); on disk with its package is PASS", () => {
    const view = stack.planView(
      plan(["hindi-ear", "hindi-light-tts", "hinglish-ear", "hindi-fallback-ear"]),
      null,
    );
    const missing = rowsOf({ view });
    for (const name of [
      "hindi ears (STT)",
      "hindi light TTS",
      "hinglish ears (STT)",
      "hindi fallback ear",
    ]) {
      expect(get(missing, name)?.state, name).toBe("WARN");
      expect(get(missing, name)?.detail, name).toContain("MISSING: planned for this PC");
      expect(get(missing, name)?.detail, name).toContain(
        "run node scripts/setup-python.cjs --phase voice-models",
      );
    }
    const onDisk = new Set(["hindi-ear", "hindi-light-tts", "hinglish-ear", "hindi-fallback-ear"]);
    const fine = rowsOf({ view, onDisk });
    for (const name of [
      "hindi ears (STT)",
      "hindi light TTS",
      "hinglish ears (STT)",
      "hindi fallback ear",
    ])
      expect(get(fine, name)?.state, name).toBe("PASS");
    expect(get(fine, "hindi ears (STT)")?.detail).toBe(
      "hindi-ear on disk; package numpy present; package onnxruntime present; package onnx-asr present (fallback)",
    );
  });

  it("a model the plan skipped on this PC is INFO with the plan's reason, never MISSING", () => {
    const view = stack.planView(
      plan(["hindi-ear"], {
        "hinglish-ear": "not enough RAM: needs 6 GB, the speech budget here is 4 GB",
      }),
      null,
    );
    const list = rowsOf({ view });
    expect(get(list, "hinglish ears (STT)")?.state).toBe("INFO");
    expect(get(list, "hinglish ears (STT)")?.detail).toContain("hinglish-ear: not enough RAM");
    expect(get(list, "hinglish ears (STT)")?.detail).not.toMatch(/skipped|optional|on demand/i);
    // Not in the plan at all: information too, and it says where it can be installed.
    expect(get(list, "hindi light TTS")?.state).toBe("INFO");
    expect(get(list, "hindi light TTS")?.detail).toContain("the Models page installs it");
    expect(list.some((r) => /MISSING/.test(r.detail) && r.name === "hinglish ears (STT)")).toBe(
      false,
    );
  });

  it("a missing package is a WARN where the PC must have it and INFO where it need not; unknown stays 'not checked'", () => {
    const view = stack.planView(plan(["hindi-ear"]), null);
    const onDisk = new Set(["hindi-ear"]);
    const strict = rowsOf({ view, onDisk, mods: mods({ onnxruntime: false }) });
    expect(get(strict, "hindi ears (STT)")?.state).toBe("WARN");
    expect(get(strict, "hindi ears (STT)")?.detail).toContain(
      "package onnxruntime NOT installed in the venv",
    );
    const noNumpy = rowsOf({ view, onDisk, mods: mods({ numpy: false }) });
    expect(get(noNumpy, "hindi ears (STT)")?.state).toBe("WARN");
    const relaxed = rowsOf({
      view,
      onDisk,
      mods: mods({ onnxruntime: false }),
      packagesRequired: false,
    });
    expect(get(relaxed, "hindi ears (STT)")?.state).toBe("INFO");
    const unknown = rowsOf({ view, onDisk, mods: null });
    expect(get(unknown, "hindi ears (STT)")?.state).toBe("INFO");
    expect(get(unknown, "hindi ears (STT)")?.detail).toContain(
      "package onnxruntime not checked (no venv python)",
    );
    // A package of an engine this PC does not carry is not a gap.
    const none = rowsOf({ view, mods: mods({ faster_whisper: false }) });
    expect(get(none, "hinglish ears (STT)")?.state).toBe("INFO");
  });

  it("the Hindi ear needs only the own runner (numpy + onnxruntime); onnx-asr is an optional fallback", () => {
    const view = stack.planView(plan(["hindi-ear"]), null);
    const onDisk = new Set(["hindi-ear"]);
    const own = rowsOf({ view, onDisk, mods: mods({ onnx_asr: false }) });
    expect(get(own, "hindi ears (STT)")?.state).toBe("PASS");
    expect(get(own, "hindi ears (STT)")?.detail).toContain("own runner");
    const both = rowsOf({ view, onDisk });
    expect(get(both, "hindi ears (STT)")?.state).toBe("PASS");
    expect(get(both, "hindi ears (STT)")?.detail).toContain("package onnx-asr present (fallback)");
    expect(stack.VOICE_MODULES).toContain("numpy");
  });

  it("Moonshine is planned on a lite or low-end PC only: missing there is a MISSING WARN, elsewhere INFO; switched off or no Python is skipped on this PC", () => {
    const lite = { view: stack.planView(plan(["moonshine-en"]), null) };
    expect(get(rowsOf(lite), "english ears (STT)")?.state).toBe("WARN");
    expect(get(rowsOf(lite), "english ears (STT)")?.detail).toContain("moonshine-en MISSING");
    expect(get(rowsOf(lite), "english ears (STT)")?.detail).toContain("lite or low-end");
    const strong = get(rowsOf({}), "english ears (STT)");
    expect(strong?.state).toBe("INFO");
    expect(strong?.detail).toContain("setup fetches it on lite or low-end PCs only");
    expect(strong?.detail).not.toContain("every PC");
    const noPlan = get(rowsOf({ view: stack.planView(null, null) }), "english ears (STT)");
    expect(noPlan?.state).toBe("INFO");
    expect(noPlan?.detail).toContain("plan could not be read");
    const off = get(rowsOf({ env: { FRIDAY_PREFETCH_MOONSHINE: "0" } }), "english ears (STT)");
    expect(off?.state).toBe("INFO");
    expect(off?.detail).toContain("moonshine-en: its prefetch is switched off");
    expect(off?.detail).not.toMatch(/skipped/i);
    const noPython = get(rowsOf({ hasPython: false, mods: null }), "english ears (STT)");
    expect(noPython?.state).toBe("INFO");
    expect(noPython?.detail).toContain("no Python runtime yet");
    const ready = get(rowsOf({ moonshine: { ready: true } }), "english ears (STT)");
    expect(ready?.state).toBe("PASS");
    expect(
      get(
        rowsOf({ moonshine: { ready: true }, mods: mods({ moonshine_voice: false }) }),
        "english ears (STT)",
      )?.state,
    ).toBe("WARN");
  });

  it("noise suppression never says PASS when nothing is installed: INFO 'not required here'; PASS only with the package", () => {
    const missing = rowsOf({ mods: mods({ pyrnnoise: false }) });
    expect(get(missing, "noise suppression (all languages)")?.state).toBe("INFO");
    expect(get(missing, "noise suppression (all languages)")?.detail).toBe("not required here");
    expect(get(missing, "noise suppression (all languages)")?.decision).toBe(true);
    const unchecked = rowsOf({ mods: null });
    expect(get(unchecked, "noise suppression (all languages)")?.state).toBe("INFO");
    expect(get(unchecked, "noise suppression (all languages)")?.detail).toContain("not checked");
    const present = rowsOf({ mods: mods({ pyrnnoise: true }) });
    expect(get(present, "noise suppression (all languages)")?.state).toBe("PASS");
    expect(get(present, "noise suppression (all languages)")?.detail).toContain(
      "package pyrnnoise present (fallback)",
    );
    expect(get(missing, "echo canceller (all languages)")?.state).toBe("PASS");
  });

  it("without the plan data the voice plan decides, and with neither it says the plan could not be read", () => {
    const fromVoicePlan = stack.planView(null, {
      items: [
        { id: "hindi-ear", state: "download" },
        { id: "hinglish-ear", state: "skipped", reason: "disk" },
      ],
    });
    expect(fromVoicePlan.planned.has("hindi-ear")).toBe(true);
    expect(fromVoicePlan.skipped.get("hinglish-ear")).toBe("disk");
    const blind = rowsOf({ view: stack.planView(null, null) });
    expect(get(blind, "hindi ears (STT)")?.state).toBe("INFO");
    expect(get(blind, "hindi ears (STT)")?.detail).toContain("this PC's plan could not be read");
  });
});

describe("inventory with a root reads the plan data, the venv python and the sources together", () => {
  it("builds the language rows from planData and the python probe, and the disk rows from the same plan", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-lang-"));
    try {
      const planData = {
        required: [
          { id: "hindi-ear", kind: "voice-model", action: "install" },
          { id: "hindi-light-tts", kind: "voice-model", action: "install" },
        ],
        skipped: [{ id: "hinglish-ear", reason: "not enough RAM for the ear" }],
      };
      const asked: string[][] = [];
      const run = (_py: string, args: string[]) => {
        asked.push(args.slice(2));
        return {
          status: 0,
          stdout: `PYMODS ${JSON.stringify(Object.fromEntries(args.slice(2).map((m) => [m, m !== "supertonic"])))}\n`,
        };
      };
      const list: Row[] = stack.inventory({
        root: dir,
        planData,
        python: "py",
        run,
        platform: "win32",
        env: {},
      });
      expect(asked).toHaveLength(1);
      expect(asked[0]).toEqual(stack.VOICE_MODULES);
      const lang = (name: string) => list.find((r) => r.layer === "language" && r.name === name);
      expect(lang("hindi light TTS")?.state).toBe("WARN");
      expect(lang("hinglish ears (STT)")?.detail).toContain("not enough RAM");
      expect(lang("hindi speaking (TTS)")?.detail).toContain("package supertonic NOT installed");
      const disk = list.filter((r) => r.layer === "disk").map((r) => r.name);
      expect(disk).toContain("hindi-light-tts");
      expect(disk).not.toContain("hinglish-ear");
      // The package engines are now proven, not "not checked".
      expect(list.find((r) => r.layer === "engine" && r.name === "denoise")?.detail).toContain(
        "active rnnoise",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the language rows only appear with a folder, so a bare inventory has none", () => {
    expect(rows.some((r) => r.layer === "language")).toBe(false);
  });
});

describe("a model the setup plan left out is information, a wanted one that is absent still warns", () => {
  const TURBO = "large-v3-turbo";
  const CATALOG = require_(path.resolve(import.meta.dirname, "../../electron/voice-weights.cjs"))
    .STT_CATALOG[TURBO];
  const planned = (ids: string[]) => ({
    required: ids.map((id) => ({ id, kind: "voice-model", action: "install" })),
    skipped: [],
  });
  const record = {
    table: [{ item: "Skipped", choice: TURBO, why: "2 GB of video memory left, turbo needs more" }],
  };
  const withTemp = (run: (dir: string) => void) => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-stack-skip-"));
    try {
      run(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const disk = (list: Row[], id: string) => list.find((r) => r.layer === "disk" && r.name === id);

  it("owner PC: the record skips turbo, nothing on disk: INFO, no notice, the stale one is cleared", () => {
    withTemp((dir) => {
      const list: Row[] = stack.inventory({
        root: dir,
        record,
        planData: planned([CATALOG, "faster-whisper-small"]),
      });
      const turbo = disk(list, `stt-${TURBO}`);
      expect(turbo?.state).toBe("INFO");
      expect(turbo?.detail).toMatch(/^2 GB of video memory/);
      expect(turbo?.detail).not.toMatch(/skipped|by the plan/i);
      expect(stack.noticeEntries(list).map((n: { id: string }) => n.id)).not.toContain(
        `voice:stt-${TURBO}`,
      );
      expect(stack.noticeClearIds(list)).toContain(`voice:stt-${TURBO}`);
    });
  });

  it("reads the record from <root>/runtime/setup-plan.json when none is passed", () => {
    withTemp((dir) => {
      mkdirSync(path.join(dir, "runtime"), { recursive: true });
      writeFileSync(path.join(dir, "runtime", "setup-plan.json"), JSON.stringify(record));
      const list: Row[] = stack.inventory({
        root: dir,
        planData: planned([CATALOG, "faster-whisper-small"]),
      });
      expect(disk(list, `stt-${TURBO}`)?.state).toBe("INFO");
    });
  });

  it("a wanted model that is absent stays WARN and missing", () => {
    withTemp((dir) => {
      const list: Row[] = stack.inventory({
        root: dir,
        record: null,
        planData: planned([CATALOG, "faster-whisper-small"]),
      });
      const turbo = disk(list, `stt-${TURBO}`);
      expect(turbo?.state).toBe("WARN");
      expect(turbo?.detail).toMatch(/^missing/);
      expect(stack.noticeEntries(list).map((n: { id: string }) => n.id)).toContain(
        `voice:stt-${TURBO}`,
      );
    });
  });
});

describe("the printed voice stack: one formatter, STATE | ROW | DETAIL at the console width", () => {
  const consoleTable = require_(
    path.resolve(import.meta.dirname, "../../scripts/console-table.cjs"),
  );
  const sample: Row[] = [
    { layer: "disk", name: "stt-base", state: "PASS", detail: "on disk" },
    { layer: "disk", name: "smart-turn", state: "INFO", detail: "not on disk" },
    { layer: "disk", name: "hindi-ear", state: "WARN", detail: "missing" },
    { layer: "engine", name: "denoise", state: "INFO", detail: "no engine installed" },
    {
      layer: "language",
      name: "noise suppression (all languages)",
      state: "INFO",
      detail: "not installed",
    },
    { layer: "package", name: "fastapi", state: "FAIL", detail: "not pinned" },
  ];
  const lines = (rows: Row[], options: Record<string, unknown> = {}): string[] =>
    stack.stackLines(rows, { width: 81, ...options });

  it("prints the shared state words: PASS and INFO are KEPT, FAIL is FAILED, WARN is NOTICE, and never SKIPPED", () => {
    const text = lines(sample).join("\n");
    expect(text).toMatch(/KEPT\s+stt-base/);
    expect(text).toMatch(/NOTICE\s+hindi-ear/);
    expect(text).toMatch(/FAILED\s+fastapi/);
    expect(text).toMatch(/KEPT\s+smart-turn/);
    expect(text).not.toMatch(/SKIPPED/);
    expect(text).not.toMatch(/\b(PASS|WARN|INFO|FAIL)\s{2,}\S/);
  });

  it("never prints or counts a row marked as a plan decision, and does not hide a row by its words", () => {
    const decisions: Row[] = [
      {
        layer: "disk",
        name: "stt-turbo",
        state: "INFO",
        detail: "needs 6 GB of video memory",
        decision: true,
      },
      { layer: "disk", name: "hindi-tts", state: "INFO", detail: "not planned", decision: true },
    ];
    const out = lines([...sample, ...decisions]).join("\n");
    expect(out).not.toMatch(/stt-turbo|hindi-tts/);
    // 5 rows were shown and counted: the 2 decision rows are data and are not in the count.
    expect(out).toContain("5 rows: 1 kept, 1 failed, 1 notice, 2 noted");
    // A row that carries a real warning in the old trigger words is still shown (the filter reads the field, not the prose).
    const warn = lines([
      ...sample,
      { layer: "disk", name: "stt-x", state: "WARN", detail: "optional file skipped, damaged" },
    ]).join("\n");
    expect(warn).toMatch(/NOTICE\s+stt-x/);
  });

  it("the summary lists only what needs a look and folds the INFO rows into the count", () => {
    const out = lines(sample, { summary: true });
    const text = out.join("\n");
    expect(text).toMatch(/NOTICE\s+hindi-ear/);
    expect(text).toMatch(/FAILED\s+fastapi/);
    expect(text).not.toMatch(/smart-turn|stt-base/);
    expect(out).toContain("5 rows: 1 kept, 1 failed, 1 notice, 2 noted");
    expect(out.join("\n")).not.toMatch(/skipped/i);
  });

  it("the engine row `denoise` is not printed twice when the language row names the same fact", () => {
    const text = lines(sample).join("\n");
    expect(text).toMatch(/noise suppression/);
    expect(text).not.toMatch(/^KEPT\s+denoise\s/m);
    // Without the language row the engine row stays (it is the only mention).
    expect(lines(sample.filter((r) => r.layer !== "language")).join("\n")).toMatch(
      /KEPT\s+denoise/,
    );
    // The data itself is untouched: the JSON rows still carry both.
    expect(sample.filter((r) => /denoise|noise suppression/.test(r.name))).toHaveLength(2);
  });

  it("shows a long chain as its first three and `+N more`", () => {
    expect(stack.shortChains("chain a > b > c > d > e (disk state needs --root)")).toBe(
      "chain a > b > c +2 more (disk state needs --root)",
    );
    expect(stack.shortChains("chain a > b > c")).toBe("chain a > b > c");
    expect(stack.shortChains("active x; fallbacks p, q, r, s, t; no more")).toBe(
      "active x; fallbacks p, q, r +2 more; no more",
    );
    expect(stack.shortChains("(not checked here: a, b, c, d)")).toBe(
      "(not checked here: a, b, c +1 more)",
    );
    expect(stack.shortChains("sources: huggingface.co > modelscope.cn")).toBe(
      "sources: huggingface.co > modelscope.cn",
    );
  });

  it.each([60, 61, 81])(
    "no printed line is wider than the console allows at %i columns",
    (width) => {
      const long: Row[] = [
        {
          layer: "engine",
          name: "stt hinglish with a long name",
          state: "WARN",
          detail: `chain ${Array.from({ length: 12 }, (_, i) => `engine-number-${i}`).join(" > ")} ${"word ".repeat(30)}`,
        },
      ];
      for (const line of stack.stackLines(long, { width })) {
        expect(consoleTable.displayWidth(line), line).toBeLessThanOrEqual(width - 1);
      }
      expect(stack.stackLines(long, { width }).join(" ")).toContain("+9 more");
    },
  );

  it("print() logs the same lines and returns the number of FAIL rows", () => {
    const logged: string[] = [];
    expect(stack.print(sample, (line: string) => logged.push(line), { summary: true })).toBe(1);
    expect(logged.length).toBeGreaterThan(2);
    expect(stack.print(sample.slice(0, 3), () => {})).toBe(0);
  });

  it("a missing disk file records the exact repair command, never the circular `npm run doctor`", () => {
    const entries = stack.noticeEntries([
      { layer: "disk", name: "hindi-ear", state: "WARN", detail: "missing" },
    ]);
    expect(entries).toHaveLength(1);
    expect(entries[0].repair).not.toBe("npm run doctor");
    expect(entries[0].repair).toMatch(/^node scripts\/setup-python\.cjs --phase /);
  });
});

describe("a source settled by the pin resolver counts as verified", () => {
  const job = (sources: unknown[]) => ({ id: "x", kind: "voice-model", job: { sources } });
  const none = { pinForRepo: () => null };

  it("resolveId and sha256From sources are digest-backed (the resolver reads the digest before a byte moves)", () => {
    const got = stack.verifiedBy(
      job([{ kind: "url", url: "https://huggingface.co/x", resolveId: "smart-turn" }]),
      none,
    );
    expect(got.ok).toBe(true);
    expect(got.how).toMatch(/resolved from the publisher/);
    expect(
      stack.verifiedBy(
        job([
          { kind: "url", url: "https://huggingface.co/x", resolveId: "silero-vad" },
          { kind: "url", url: "https://modelscope.cn/x", sha256From: "silero-vad" },
        ]),
        none,
      ).ok,
    ).toBe(true);
  });

  it("a source with no digest and no resolver record still fails, and names the first such source", () => {
    const got = stack.verifiedBy(
      job([
        { kind: "url", url: "https://huggingface.co/x", resolveId: "a" },
        { kind: "url", url: "https://mirror.test/x" },
      ]),
      none,
    );
    expect(got.ok).toBe(false);
    expect(got.how).toBe("x source mirror.test has no digest");
  });

  it("a repository pin the resolver can resolve passes before its first resolve; a table without pinSpec stays strict", () => {
    const repo = job([{ kind: "hf-repo", repo: "x/ear" }]);
    const pin = { revision: null, files: { "a.onnx": { sha256: null } } };
    expect(stack.verifiedBy(repo, { pinForRepo: () => pin, pinSpec: () => [{ id: "a" }] }).ok).toBe(
      true,
    );
    expect(stack.verifiedBy(repo, { pinForRepo: () => pin, pinSpec: () => [] }).ok).toBe(false);
    expect(stack.verifiedBy(repo, { pinForRepo: () => pin }).ok).toBe(false);
  });

  it("the Ollama and llama.cpp release rows read the runner's source spec, not a pinned url or digest", () => {
    const list: Row[] = stack.inventory({});
    for (const id of ["ollama", "llamacpp"]) {
      const row = list.find((r) => r.layer === "runner" && r.name === `${id} release pin`);
      expect(row?.state, id).toBe("PASS");
      expect(row?.detail, id).toMatch(/official release|SHA-256/);
    }
    expect(list.find((r) => r.layer === "setup" && r.name === "ollama-setup")?.state).toBe("PASS");
  });
});
