/**
 * FRIDAY Ear Hinglish Pro installs from its pinned community conversion only: the pin of the Oriserve repository is a
 * 1.6 GB source checkpoint FRIDAY never downloads, so the downloader fetches the five files of the community
 * CTranslate2 int8 conversion at its pinned commit (every file held to its SHA-256 and size), certifies the folder
 * with the marker the kernel reads, and offers no install button while no conversion is pinned. A fake fetch stands in
 * for Hugging Face (no network).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const download = require_("../../electron/model-download.cjs");
const weights = require_("../../electron/voice-weights.cjs");
const pins = require_("../../electron/voice-pins.cjs");
const catalog = require_("../../electron/installer-catalog.cjs");
const verify = require_("../../electron/voice-verify.cjs");

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const SOURCE = "Oriserve/Whisper-Hindi2Hinglish-Apex";
const COMMUNITY = "abhayhadez/anchor-hinglish-apex-ct2";
const ID = "hinglish-ear-pro";
const COMMIT = "e".repeat(40);

/** What the folder holds: the five files the ear opens, as the community conversion serves them. */
const EAR_FILES: Record<string, string> = {
  "model.bin": "CT2-INT8-WEIGHTS",
  "config.json": '{"a":1}',
  "tokenizer.json": '{"tok":1}',
  "vocabulary.json": '{"voc":1}',
  "preprocessor_config.json": '{"pre":1}',
};
/** The community pin the way the resolver would settle it, for this test's bytes. */
const COMMUNITY_PIN = {
  revision: COMMIT,
  license: "Apache-2.0",
  files: Object.fromEntries(
    Object.entries(EAR_FILES).map(([name, text]) => [
      name,
      { sha256: sha(text), bytes: text.length },
    ]),
  ),
};
const deps = (extra: Record<string, unknown> = {}) => ({
  communityPinForRepo: (name: string) => (name === COMMUNITY ? COMMUNITY_PIN : null),
  localBundles: [],
  hub: { engineMode: () => "own", isBroken: () => false },
  env: {},
  ...extra,
});
/** A conversion that is not pinned: the ear then has no road at all. */
const noCommunity = { communityPinForRepo: () => null };
const urlOf = (name: string) => `https://huggingface.co/${COMMUNITY}/resolve/${COMMIT}/${name}`;

/** What the fake Hugging Face holds for the community commit, by file name; `null` answers 404 for everything. */
function network(held: Record<string, string> | null) {
  const urls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init: { method?: string } = {}) => {
      const url = String(input);
      urls.push(url);
      const name = url.startsWith(urlOf("")) ? decodeURIComponent(url.slice(urlOf("").length)) : "";
      const text = held && name ? held[name] : undefined;
      if (text === undefined) return new Response(null, { status: 404 });
      return new Response(init.method === "HEAD" ? null : text, {
        status: 200,
        headers: { "content-length": String(Buffer.byteLength(text)) },
      });
    }),
  );
  return { urls, elsewhere: () => urls.filter((url) => !url.startsWith(urlOf(""))) };
}

let dir = "";
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-derived-ear-"));
});
afterEach(() => {
  vi.unstubAllGlobals();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** The page sends the Hugging Face source of the source checkpoint, as it would for any other pinned repository. */
const job = (extra: Record<string, unknown> = {}) => ({
  modelId: ID,
  dir,
  sources: [{ kind: "hf-repo", repo: SOURCE, label: `Hugging Face · ${SOURCE}` }],
  ...extra,
});
const folder = () => path.join(dir, ID);
const read = (name: string) => fs.readFileSync(path.join(folder(), name), "utf8");

describe("the community conversion holds the files", () => {
  it("installs every file, certifies the folder and writes the marker the kernel reads", async () => {
    const net = network(EAR_FILES);
    const result = await download.downloadModel(job(), undefined, undefined, deps());
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(result.via).toBe("community-conversion");
    expect(result.servedFrom).toBe(weights.COMMUNITY_LABEL);
    for (const [name, text] of Object.entries(EAR_FILES)) expect(read(name)).toBe(text);
    // The source checkpoint was never asked for: not by a file, not by a repository listing, not from any other host.
    expect(net.elsewhere()).toEqual([]);
    expect(net.urls.some((url) => /oriserve|safetensors/i.test(url))).toBe(false);
    expect(fs.existsSync(path.join(folder(), "model.safetensors"))).toBe(false);
    // The marker names the SOURCE repository (what the kernel looks for) and holds the community hashes.
    const marker = pins.readMarker(folder());
    expect(marker?.repo.toLowerCase()).toBe(SOURCE.toLowerCase());
    expect(marker?.revision).toBe(COMMIT);
    expect(marker?.files["model.bin"]).toEqual({
      sha256: sha(EAR_FILES["model.bin"]!),
      bytes: EAR_FILES["model.bin"]!.length,
    });
    expect(Object.keys(marker!.files).sort()).toEqual(Object.keys(EAR_FILES).sort());
    const pin = weights.communityEarPin(ID, deps());
    expect((await pins.auditDir(folder(), pin, { hash: true })).ok).toBe(true);
    expect(pins.unexpectedFiles(folder(), pin)).toEqual([]);
  });

  it("refuses a file whose hash is wrong, keeps nothing of it and never reaches for the source", async () => {
    const net = network({ ...EAR_FILES, "model.bin": "CT2-INT8-WEIGHTX" });
    const result = await download.downloadModel(job(), undefined, undefined, deps());
    expect(result.ok).toBe(false);
    expect(result.attempts.map((attempt: { source: string }) => attempt.source)).toEqual([
      weights.COMMUNITY_LABEL,
    ]);
    expect(result.attempts[0].cause).toBe("checksum");
    expect(fs.existsSync(path.join(folder(), "model.bin"))).toBe(false);
    expect(pins.readMarker(folder())).toBeNull();
    expect(net.elsewhere()).toEqual([]);
    expect(net.urls.some((url) => /oriserve|safetensors/i.test(url))).toBe(false);
  });

  it("never uses a source or a plan the caller sent: the pinned conversion decides every URL", async () => {
    const net = network(EAR_FILES);
    const evil = {
      kind: "community-conversion",
      repo: SOURCE,
      derived: true,
      catalogId: ID,
      label: weights.COMMUNITY_LABEL,
      plan: {
        files: [
          {
            name: "model.bin",
            file: "x",
            sha256: sha("evil"),
            bytes: 4,
            parts: [{ file: "x", url: "https://evil.example/model.bin", bytes: 4 }],
          },
        ],
      },
    };
    const result = await download.downloadModel(
      job({ sources: [evil, { kind: "url", url: "https://evil.example/a.bin" }] }),
      undefined,
      undefined,
      deps(),
    );
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(net.elsewhere()).toEqual([]);
    expect(read("model.bin")).toBe(EAR_FILES["model.bin"]);
  });

  it("never writes through a link left where a file goes", async () => {
    network(EAR_FILES);
    const victim = path.join(dir, "victim.txt");
    fs.writeFileSync(victim, "keep me");
    fs.mkdirSync(folder(), { recursive: true });
    try {
      fs.symlinkSync(victim, path.join(folder(), "model.bin"));
    } catch {
      return; // a PC that may not create links has nothing to follow
    }
    const result = await download.downloadModel(job(), undefined, undefined, deps());
    expect(fs.readFileSync(victim, "utf8")).toBe("keep me");
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(fs.lstatSync(path.join(folder(), "model.bin")).isSymbolicLink()).toBe(false);
  });

  it("is a no-op fetch for a folder that is already whole, and still certifies it", async () => {
    network(EAR_FILES);
    await download.downloadModel(job(), undefined, undefined, deps());
    fs.rmSync(path.join(folder(), ".friday-pin.json"));
    const again = network(EAR_FILES);
    const result = await download.downloadModel(job(), undefined, undefined, deps());
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(again.urls).toEqual([]);
    expect(pins.readMarker(folder())?.repo.toLowerCase()).toBe(SOURCE.toLowerCase());
  });
});

describe("no conversion is pinned or the host holds nothing", () => {
  it("asks for the pinned commit once and never reaches the source when the host answers 404", async () => {
    const net = network(null);
    const result = await download.downloadModel(job(), undefined, undefined, deps());
    expect(result.ok).toBe(false);
    expect(result.attempts.map((attempt: { source: string }) => attempt.source)).toEqual([
      weights.COMMUNITY_LABEL,
    ]);
    expect(net.urls).toEqual([urlOf("model.bin")]);
    expect(net.urls.some((url) => /oriserve|safetensors/i.test(url))).toBe(false);
    expect(fs.existsSync(path.join(folder(), "model.bin"))).toBe(false);
  });

  it("makes no request at all and fetches nothing from the source without a pinned conversion", async () => {
    const net = network(EAR_FILES);
    const result = await download.downloadModel(job(), undefined, undefined, deps(noCommunity));
    expect(result).toMatchObject({ ok: false, cause: "unavailable" });
    expect(net.urls).toEqual([]);
    expect(fs.existsSync(folder())).toBe(false);
  });
});

describe("the Install Manager, the Doctor and the Models page", () => {
  const rowOf = (root: string, extra: Record<string, unknown> = {}) =>
    catalog
      .voiceRows(root, { earDeps: deps(extra) })
      .find((row: { id: string }) => row.id === `voice:${ID}`);

  it("shows a row with no Download button and no chain while no conversion is pinned", () => {
    const row = rowOf(dir, noCommunity);
    expect(row.installed).toBeNull();
    expect(row.needsRelease).toBe(true);
    expect(row.note).toBe("no pinned conversion is known for it");
    expect(row.chain).toBeNull();
  });

  it("offers the install once a conversion is pinned, with no source repository to ask for a newer revision", () => {
    const row = rowOf(dir);
    expect(row.installed).toBe(false);
    expect(row.needsRelease).toBeUndefined();
    expect(row.chain.sources.map((source: { kind: string }) => source.kind)).toEqual(["pinned"]);
    expect(row.chain.pinnedVersion).toBe(COMMIT);
  });

  it("reads installed from the files on disk and the marker's revision", async () => {
    network(EAR_FILES);
    await download.downloadModel(job(), undefined, undefined, deps());
    // The folder of the catalog row is <root>/models/<id>; this test installed straight into <dir>/<id>.
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-derived-root-"));
    try {
      fs.mkdirSync(path.join(root, "models"));
      fs.cpSync(folder(), path.join(root, "models", ID), { recursive: true });
      // The served-source note lives beside the folder (<folder>.source.json), so a real install carries both.
      fs.cpSync(
        weights.sourceNotePath(folder()),
        weights.sourceNotePath(path.join(root, "models", ID)),
      );
      const row = rowOf(root);
      expect(row.installed).toBe(true);
      expect(row.installedVersion).toBe(COMMIT);
      expect(row.servedFrom).toBe(weights.COMMUNITY_LABEL);
      // Without the note the row no longer claims a source it cannot show.
      fs.rmSync(weights.sourceNotePath(path.join(root, "models", ID)));
      expect(rowOf(root).servedFrom).toBeNull();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("gives the Doctor row the plain text and no install id while nothing is pinned, the id when it is", () => {
    const missing = { hinglishPro: { status: "missing", label: "FRIDAY Ear Hinglish Pro", ms: 0 } };
    const none = verify.hinglishProRow(missing, { root: dir, earDeps: deps(noCommunity) });
    expect(none).toMatchObject({
      id: "friday-ear-hinglish-pro",
      ok: false,
      required: false,
      installId: "",
      detail: "no pinned conversion is known for it",
    });
    const ready = verify.hinglishProRow(missing, { root: dir, earDeps: deps() });
    expect(ready.installId).toBe(ID);
    expect(ready.detail).toContain("community conversion");
    const ok = verify.hinglishProRow(
      { hinglishPro: { status: "ok", ms: 7 } },
      { root: dir, earDeps: deps(noCommunity) },
    );
    expect(ok).toMatchObject({ ok: true, detail: "heard the probe clip in 7ms" });
    expect(verify.hinglishProRow({}, {}).detail).toContain("did not list");
  });

  it("adds the row to ownEarsRows only when asked, so the three own ears keep their rows", async () => {
    const answer = async () => ({
      ok: true,
      stdout: `${JSON.stringify({ ok: true, ears: [], hinglishPro: { status: "failed", reason: "bad graph" } })}\n`,
      stderr: "",
    });
    const three = await verify.ownEarsRows("py", [], answer);
    expect(three).toHaveLength(3);
    const four = await verify.ownEarsRows("py", [], answer, { hinglishPro: true, root: dir });
    expect(four).toHaveLength(4);
    expect(four[3]).toMatchObject({ id: "friday-ear-hinglish-pro", ok: false });
    expect(four[3].detail).toContain("bad graph");
    const down = await verify.ownEarsRows("py", [], async () => ({ timedOut: true }), {
      hinglishPro: true,
    });
    expect(down).toHaveLength(4);
  });

  it("has a Models-page row that never links the Oriserve source checkpoint", () => {
    const text = fs.readFileSync(
      path.resolve(import.meta.dirname, "../../src/lib/friday/model-catalog.ts"),
      "utf8",
    );
    const at = text.indexOf('"hinglish-ear-pro",\n    "FRIDAY Ear Hinglish Pro"');
    expect(at).toBeGreaterThan(0);
    const row = text.slice(at, text.indexOf("),", at));
    expect(row).not.toMatch(/oriserve/i);
  });
});
