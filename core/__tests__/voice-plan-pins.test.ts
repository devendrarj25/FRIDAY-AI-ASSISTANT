/**
 * The pins the voice plan names (electron/voice-pins.cjs): the Kokoro-82M ONNX fallback voice and the Lekhani Hindi
 * transliteration data (`PLAN_PINS`), and the pins of the ears the tiers choose (`PINS`, `COMMUNITY_PINS`). Every pin has
 * explicit files with bytes and a 64-hex SHA-256 at a 40-hex revision, a licence record, ordered sources where it lists
 * them, and no script or pickle. The byte counts and digests below were read from the Hugging Face API
 * (`?blobs=true`) on 2026-12-04. No network, no weights.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const pins = require_(path.join(root, "electron/voice-pins.cjs"));
const hosts = JSON.parse(readFileSync(path.join(root, "config/download-hosts.json"), "utf8"));

type FileRow = { sha256: string; bytes: number };
type Pin = {
  revision: string;
  license: string;
  licenseRecord: { id: string; url: string; redistribution: string };
  files: Record<string, FileRow>;
};

/** A script or a pickle is code, never weights: none of these may be listed in any pin. */
const FORBIDDEN = /\.(py|pyc|js|mjs|cjs|pkl|pickle|pt|pth|ckpt|exe|dll|bat|cmd|ps1)$/i;

function expectPinShape(name: string, pin: Pin) {
  expect(pin.revision, `${name} revision`).toMatch(/^[0-9a-f]{40}$/);
  expect(pin.license, `${name} licence`).toBeTruthy();
  expect(pin.licenseRecord.id, `${name} licence record`).toBe(pin.license);
  expect(pin.licenseRecord.url).toMatch(/^https:\/\//);
  expect(pins.LICENCES[pin.license], `${name} licence is on the allowlist`).toBeTruthy();
  const names = Object.keys(pin.files);
  expect(names.length, `${name} files`).toBeGreaterThan(0);
  for (const file of names) {
    const row = pin.files[file]!;
    expect(row.sha256, `${name}/${file} sha256`).toMatch(/^[0-9a-f]{64}$/);
    expect(Number.isInteger(row.bytes) && row.bytes > 0, `${name}/${file} bytes`).toBe(true);
    expect(file, `${name}/${file} is code`).not.toMatch(FORBIDDEN);
    expect(file, `${name}/${file} is a glob`).not.toMatch(/[*?]/);
  }
}

describe("PLAN_PINS: Kokoro-82M ONNX and the Lekhani Hindi data", () => {
  const ids = ["kokoro-82m-q8f16", "kokoro-82m-fp16", "lekhani-hi"];

  it("lists exactly the three planned pins", () => {
    expect(Object.keys(pins.PLAN_PINS).sort()).toEqual([...ids].sort());
    for (const id of ids) expect(pins.planPinFor(id)).toBe(pins.PLAN_PINS[id]);
    expect(pins.planPinFor("nope")).toBeNull();
    expect(pins.planPinFor("__proto__")).toBeNull();
  });

  it.each(ids)("%s: bytes, SHA-256, a 40-hex revision, a licence and no script or pickle", (id) => {
    expectPinShape(id, pins.PLAN_PINS[id]);
  });

  it("Kokoro: q8f16 (86,033,585 B) for 8 to 15 GB of RAM, fp16 (163,234,740 B) from 16 GB, same revision and voices", () => {
    const q8 = pins.PLAN_PINS["kokoro-82m-q8f16"];
    const fp = pins.PLAN_PINS["kokoro-82m-fp16"];
    expect(q8.revision).toBe("1939ad2a8e416c0acfeecc08a694d14ef25f2231");
    expect(fp.revision).toBe(q8.revision);
    expect(q8.license).toBe("Apache-2.0");
    expect(q8.files["onnx/model_q8f16.onnx"]).toEqual({
      sha256: "04c658aec1b6008857c2ad10f8c589d4180d0ec427e7e6118ceb487e215c3cd0",
      bytes: 86033585,
    });
    expect(fp.files["onnx/model_fp16.onnx"]).toEqual({
      sha256: "ba4527a874b42b21e35f468c10d326fdff3c7fc8cac1f85e9eb6c0dfc35c334a",
      bytes: 163234740,
    });
    expect(Object.keys(q8.files)).not.toContain("onnx/model_fp16.onnx");
    expect(Object.keys(fp.files)).not.toContain("onnx/model_q8f16.onnx");
    for (const pin of [q8, fp]) {
      expect(pin.voices).toEqual(["hf_alpha", "hf_beta", "af_heart"]);
      for (const voice of pin.voices) {
        // a voice is a 510 x 256 float32 style table: the only `.bin` a plan pin may hold
        expect(pin.files[`voices/${voice}.bin`]?.bytes).toBe(522240);
      }
      expect(pin.runner).toBe("sherpa-onnx");
      expect(pin.wired).toBe(false);
      // on demand: setup never fetches Kokoro until a Windows A/B proves it speaks (prefetch skips onDemand pins)
      expect(pin.onDemand).toBe(true);
    }
    expect(pins.pinnedBytes(q8)).toBe(87603959);
  });

  it("Lekhani: the Hindi data at a revision 17 days older than the check, with its licence files", () => {
    const pin = pins.PLAN_PINS["lekhani-hi"];
    expect(pin.revision).toBe("9502919d0cd9e202dc1a63cb684dd2efa9e403b6");
    expect(Object.keys(pin.files).sort()).toEqual([
      "LICENSE",
      "NOTICE",
      "model.json.gz",
      "model.q4.gz",
      "rerank.json",
      "words.bin.gz",
    ]);
    const data = ["model.json.gz", "model.q4.gz", "rerank.json", "words.bin.gz"].reduce(
      (sum, file) => sum + pin.files[file].bytes,
      0,
    );
    expect(data).toBe(865940);
    expect(pins.pinnedBytes(pin)).toBe(878692);
    expect(pin.files["words.bin.gz"].sha256).toBe(
      "d92e2f3b48cfe742c4579fffa351e6135dcdcdf6922144acb7de9db203b43f7c",
    );
    // the upstream JavaScript runner is code and is not fetched
    expect(Object.keys(pin.files)).not.toContain("translit.js");
  });

  it("sources are ordered Hugging Face then hf-mirror, at the pinned revision, on the download allowlist", () => {
    const allowed = new Set<string>([
      ...hosts.hosts,
      ...hosts.families.flatMap((f: { hosts: string[] }) => f.hosts),
      ...(hosts.optInHosts ?? []),
    ]);
    for (const id of ids) {
      const pin = pins.PLAN_PINS[id];
      expect(pin.sources.map((s: { family: string }) => s.family)).toEqual([
        "huggingface",
        "hf-mirror",
      ]);
      for (const source of pin.sources) {
        expect(source.base).toBe(`https://${source.host}/${pin.repo}/resolve/${pin.revision}/`);
        expect(allowed.has(source.host), `${source.host} is allowed`).toBe(true);
      }
      // no ModelScope copy of these two repositories is verified, so none is listed
      expect(JSON.stringify(pin.sources)).not.toMatch(/modelscope/);
    }
  });
});

describe("DATA_PINS: the espeak-ng-data folder of the sherpa-onnx Kokoro path", () => {
  const pin = () => pins.dataPinFor("espeak-ng-data");

  it("pins the official release archive by bytes and SHA-256, optional, never bundled, GPL data read as data", () => {
    expect(Object.keys(pins.DATA_PINS)).toEqual(["espeak-ng-data"]);
    expect(pins.dataPinFor("nope")).toBeNull();
    expect(pins.dataPinFor("__proto__")).toBeNull();
    expect(pin().files).toEqual({
      "espeak-ng-data.tar.bz2": {
        sha256: "4135ccf82e1f40613491c0874d4945ae9e9c7840933d8e25a6f9e003d9ebf533",
        bytes: 7252012,
      },
    });
    expect(pin()).toMatchObject({ optional: true, bundled: false, wired: false, onDemand: true });
    expect(pin().unpack).toEqual({ archive: "tar.bz2", folder: "espeak-ng-data" });
    expect(pin().usedBy).toEqual(["kokoro-82m-q8f16", "kokoro-82m-fp16"]);
    // GPL: on the allowlist, refused for bundling
    expect(pin().license).toBe("GPL-3.0-or-later");
    expect(pins.LICENCES[pin().license].redistribution).toBe("refused");
    expect(pins.bundleAllowed(pin())).toBe(false);
  });

  it("is fetched from the official k2-fsa release host, which the download allowlist knows", () => {
    const [source] = pin().sources;
    expect(source.base).toBe("https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/");
    expect(hosts.hosts).toContain(source.host);
  });

  it("is the folder name the Kokoro runner looks for next to the weights", () => {
    const runner = readFileSync(path.join(root, "kernel/tts_kokoro.py"), "utf8");
    expect(runner).toContain(`ESPEAK_DIR = "${pin().unpack.folder}"`);
  });

  it("lists the files that make the folder whole, the same names the Kokoro runner checks", () => {
    const runner = readFileSync(path.join(root, "kernel/tts_kokoro.py"), "utf8");
    const listed = /ESPEAK_NEEDS = \(([^)]*)\)/.exec(runner)?.[1] ?? "";
    const names = [...listed.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
    expect(pin().needs).toEqual(names);
    expect(names.length).toBeGreaterThanOrEqual(6);
    const sizes: Record<string, number> = {};
    for (const name of pin().needs) sizes[`/models/espeak-ng-data/${name}`] = 10;
    const sizeOf = (file: string) => sizes[file] ?? 0;
    expect(pins.dataPinComplete("espeak-ng-data", "/models/espeak-ng-data", sizeOf)).toBe(true);
    delete sizes["/models/espeak-ng-data/hi_dict"];
    expect(pins.dataPinComplete("espeak-ng-data", "/models/espeak-ng-data", sizeOf)).toBe(false);
    expect(pins.dataPinComplete("nope", "/x", () => 1)).toBe(false);
  });

  it("wired follows the kernel: Lekhani feeds the Supertonic front-end; sherpa-onnx 2.x reads neither espeak nor the onnx-community Kokoro graph", () => {
    expect(pin().wired).toBe(false);
    expect(pins.planPinFor("lekhani-hi").wired).toBe(true);
    expect(pins.planPinFor("lekhani-hi").onDemand).toBeUndefined(); // a default setup download: the first voice uses it
    for (const id of ["kokoro-82m-q8f16", "kokoro-82m-fp16"])
      expect(pins.planPinFor(id).wired).toBe(false);
    const chain = readFileSync(path.join(root, "kernel/tts_chain.py"), "utf8");
    expect(chain).toContain("voice_text_frontend.prepare(text, lang)");
    const runtime = readFileSync(path.join(root, "kernel/voice_runtime.py"), "utf8");
    expect(runtime).toContain("tts_chain.supertonic_text(");
    const kokoro = readFileSync(path.join(root, "kernel/tts_kokoro.py"), "utf8");
    expect(kokoro).not.toContain("data_dir=");
    expect(kokoro).toContain('"--probe"');
  });
});

describe("the pins of the ears and voices the tiers choose", () => {
  const named = [
    "bjollans/whisper-large-v3-vaani-hindi-ct2",
    "nikh360pro/capsbro-hinglish-ct2",
    "istupakov/parakeet-tdt-0.6b-v2-onnx",
    "soniqo/Nemotron-3.5-ASR-Streaming-Multilingual-0.6B-ONNX-INT8",
    "onnx-community/wespeaker-voxceleb-resnet34-LM",
    "TigreGotico/audiosronnx-gtcrn",
    "Ceva-IP/DPDFNet",
    "collabora/faster-whisper-small-hindi",
    "MSpider3/whisper-hindi2hinglish-swift-ct2",
    "OpenVoiceOS/ai4bharat-indicconformer-hi-onnx",
    "Supertone/supertonic-3",
  ];

  it.each(named)("%s is pinned with bytes, SHA-256, a revision and a licence", (repo) => {
    const pin = pins.pinForRepo(repo) as Pin | null;
    expect(pin, repo).toBeTruthy();
    expectPinShape(repo, pin as Pin);
  });

  it("the Roman Hinglish best ear (anchor-hinglish-apex-ct2 int8, 814 MB) is the community pin with the SHA-256 of the plan", () => {
    const pin = pins.communityPinForRepo("abhayhadez/anchor-hinglish-apex-ct2") as Pin;
    expectPinShape("anchor-hinglish-apex-ct2", pin);
    expect(pin.revision).toBe("e41e8d4018b2db4455e5945ea2384913c6c82029");
    expect(pin.files["model.bin"]).toEqual({
      sha256: "834c6a9417cfab2417752dfc160998e3c77dad7f1f77f65f4a31ec8f3c13c472",
      bytes: 814054531,
    });
    expect(pin.license).toBe("Apache-2.0");
  });

  it("the Nemotron streaming pin keeps its licence note (the upstream card names OpenMDW-1.1)", () => {
    const pin = pins.pinForRepo("soniqo/Nemotron-3.5-ASR-Streaming-Multilingual-0.6B-ONNX-INT8");
    expect(pin.license).toBe("NVIDIA-Open-Model-License");
    expect(pin.licenseRecord.upstream.id).toBe("OpenMDW-1.1");
  });

  it("Smart Turn v3.2 keeps its pinned file, Hugging Face first and the verified ModelScope copy behind it", () => {
    const src = readFileSync(path.join(root, "electron/voice-weights.cjs"), "utf8");
    expect(src).toContain(
      'const SMART_TURN_SHA256 = "2bb026316b14a660486a75b1733cd3fbab8c2fd0314dc9af7be49f8cca967e4f";',
    );
    expect(src).toContain("const SMART_TURN_BYTES = 8679182;");
    const block = src.slice(
      src.indexOf('id: "smart-turn"'),
      src.indexOf('id: "smart-turn"') + 1800,
    );
    expect(
      block.indexOf("huggingface.co/pipecat-ai/smart-turn-v3/resolve/f766f81d"),
    ).toBeGreaterThan(-1);
    expect(block.indexOf("modelscope.cn")).toBeGreaterThan(block.indexOf("huggingface.co"));
  });
});
