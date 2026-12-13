/**
 * The voice pins keep the model CHOICE (repository and file list, licence, facts) and no digest: the commit, the
 * SHA-256 and the exact size of every file come from the resolver's record (electron/pin-resolver.cjs, filled from the
 * Hugging Face API at run time). Offline: fixtures only, an injected data root, no network.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

const req = createRequire(import.meta.url);
const pinsPath = path.join(__dirname, "../../electron/voice-pins.cjs");
const pins = req("../../electron/voice-pins.cjs") as any;

const REPO = "Systran/faster-whisper-base";
const COMMIT = "a".repeat(40);
const OTHER = "b".repeat(40);
const H = (c: string) => c.repeat(64);

/** Every export name of electron/voice-pins.cjs at the revision before this change (read once from git). */
const EXPORTS_BEFORE = [
  "communityPinForRepo",
  "PLAN_PINS",
  "planPinFor",
  "DATA_PINS",
  "dataPinFor",
  "dataPinComplete",
  "PINS",
  "CANDIDATES",
  "CANDIDATE_DIR_ROOT",
  "CANDIDATE_CHECKED_AT",
  "LICENCES",
  "LICENCE_CHECKED_AT",
  "bundleAllowed",
  "FACTS",
  "FILE_FACTS",
  "SELF_TESTS",
  "MARKER",
  "DISK_FACTOR",
  "manifestFor",
  "stateOf",
  "diskPreflight",
  "unexpectedFiles",
  "isOwnFile",
  "quarantineFiles",
  "moveVerified",
  "insideFolder",
  "writeMarker",
  "readMarker",
  "previousInfo",
  "discardPrevious",
  "beginRevisionSwap",
  "recoverSwap",
  "rollbackToPrevious",
  "sha256FileSync",
  "pinForRepo",
  "pinnedRepos",
  "pinnedBytes",
  "selectPinned",
  "auditDir",
  "removeBad",
];

let root = "";
const savedRoot = process.env["FRIDAY_ROOT"];

/** Write a resolver record the way `resolve` stores it: `<root>/cache/resolved.json`. */
function record(
  at: string,
  rows: Array<{ repo: string; file: string; commit: string; sha?: string | null; size: number }>,
) {
  const entries: Record<string, unknown> = {};
  for (const row of rows) {
    entries[`hf:${row.repo}:${row.file}`] = {
      resolvedAt: "2026-12-04T00:00:00.000Z",
      runId: "fixture",
      etag: null,
      lastModified: null,
      result: {
        id: `hf:${row.repo}:${row.file}`,
        ok: true,
        version: row.commit,
        tag: row.commit,
        url: `https://huggingface.co/${row.repo}/resolve/${row.commit}/${row.file}`,
        sha256: row.sha === undefined ? H("c") : row.sha,
        digestSource: row.sha === null ? "none" : "official",
        size: row.size,
        source: "hf-file",
      },
    };
  }
  fs.mkdirSync(path.join(at, "cache"), { recursive: true });
  fs.writeFileSync(path.join(at, "cache", "resolved.json"), JSON.stringify({ schema: 1, entries }));
}

const namesOf = (repo: string): string[] => Object.keys(pins.PINS[repo].files);

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "voice-pins-"));
  process.env["FRIDAY_ROOT"] = root;
  pins.refreshResolved();
});
afterEach(() => {
  if (savedRoot === undefined) delete process.env["FRIDAY_ROOT"];
  else process.env["FRIDAY_ROOT"] = savedRoot;
  pins.refreshResolved();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("the pin table is a choice, not a digest list", () => {
  it("holds no 40-hex commit and no 64-hex digest literal", () => {
    const text = fs.readFileSync(pinsPath, "utf8");
    expect(text.match(/[0-9a-f]{40}/g) || []).toEqual([]);
    expect(text.match(/[0-9a-f]{64}/g) || []).toEqual([]);
  });

  it("every PINS entry names its repository and at least one file with a size hint", () => {
    const repos = Object.keys(pins.PINS);
    expect(repos.length).toBeGreaterThanOrEqual(20);
    for (const repo of repos) {
      const pin = pins.PINS[repo];
      expect(pin.repo, repo).toBe(repo);
      const rows = Object.entries<any>(pin.files);
      expect(rows.length, repo).toBeGreaterThan(0);
      for (const [name, row] of rows) {
        expect(Number.isSafeInteger(row.sizeHint) && row.sizeHint > 0, `${repo}/${name}`).toBe(
          true,
        );
      }
    }
  });

  it("with nothing resolved a pin has a null commit and null digests, and nothing throws", () => {
    const pin = pins.PINS[REPO];
    expect(pin.revision).toBeNull();
    for (const row of Object.values<any>(pin.files)) {
      expect(row.sha256).toBeNull();
      expect(row.bytes).toBeNull();
    }
    expect(pins.resolvedPin(REPO, { root })).toBeNull();
    expect(pins.manifestFor(REPO)?.revision).toBeNull();
    expect(pins.pinnedBytes(pin)).toBeGreaterThan(0);
  });

  it("every export that existed before still exists, and the new ones are added", () => {
    for (const name of EXPORTS_BEFORE) expect(pins[name], name).toBeDefined();
    for (const name of ["ALIASES", "MIRROR_REPOS", "pinSpec", "resolvedPin", "refreshResolved"]) {
      expect(pins[name], name).toBeDefined();
    }
    expect(typeof pins.pinSpec).toBe("function");
    expect(typeof pins.resolvedPin).toBe("function");
  });
});

describe("pinSpec: one hf-file spec per file, always at the branch head to be resolved", () => {
  it("returns an hf-file spec per file with the main branch and a commit comparison", () => {
    const specs = pins.pinSpec(REPO);
    expect(specs.map((s: any) => s.id)).toEqual(namesOf(REPO).map((n) => `hf:${REPO}:${n}`));
    for (const spec of specs) {
      expect(spec.compare).toBe("commit");
      expect(spec.sources).toHaveLength(1);
      expect(spec.sources[0]).toMatchObject({ kind: "hf-file", repo: REPO, branch: "main" });
      expect(spec.id).toBe(`hf:${spec.sources[0].repo}:${spec.sources[0].file}`);
    }
  });

  it("a renamed repository and a mirror repository answer with their own specs, an unknown id with none", () => {
    expect(pins.pinSpec("AudioSRonnx/gtcrn").length).toBeGreaterThan(0);
    // a renamed owner: the old name stays the filing name, the new names resolve to the same specs
    for (const [name, filedAs] of [
      [
        "OpenVoiceOS-Model-Exports/ai4bharat-indicconformer-hi-onnx",
        "OpenVoiceOS/ai4bharat-indicconformer-hi-onnx",
      ],
      ["OpenVoiceOS-Model-Exports/gtcrn", "TigreGotico/audiosronnx-gtcrn"],
    ] as const) {
      expect(pins.ALIASES[name]).toBe(filedAs);
      expect(pins.pinSpec(name).map((s: any) => s.id)).toEqual(
        pins.pinSpec(filedAs).map((s: any) => s.id),
      );
      expect(pins.pinSpec(name).length).toBeGreaterThan(0);
    }
    const mirror = Object.keys(pins.MIRROR_REPOS)[0] as string;
    const specs = pins.pinSpec(mirror);
    expect(specs.length).toBe(namesOf(pins.MIRROR_REPOS[mirror].of).length);
    for (const spec of specs) expect(spec.sources[0].repo).toBe(mirror);
    expect(pins.pinSpec("nobody/nothing")).toEqual([]);
  });

  it("the plan, candidate and community pins have specs too; the data pin reads a release asset", () => {
    expect(
      pins.pinSpec("kokoro-82m-q8f16").every((s: any) => s.sources[0].kind === "hf-file"),
    ).toBe(true);
    expect(pins.pinSpec("lekhani-hi").length).toBe(
      Object.keys(pins.PLAN_PINS["lekhani-hi"].files).length,
    );
    expect(pins.pinSpec("qwen3-asr-0.6b").length).toBeGreaterThan(0);
    expect(pins.pinSpec("abhayhadez/anchor-hinglish-apex-ct2").length).toBe(5);
    const data = pins.pinSpec("espeak-ng-data");
    expect(data).toHaveLength(1);
    expect(data[0].sources[0]).toMatchObject({
      kind: "github-releases",
      repo: "k2-fsa/sherpa-onnx",
    });
  });
});

describe("resolvedPin and the overlay read the resolver record, never the network", () => {
  const rowsFor = (commit: string, skip = "") =>
    namesOf(REPO)
      .filter((name) => name !== skip)
      .map((file, i) => ({
        repo: REPO,
        file,
        commit,
        sha: H("abcdef"[i % 6] as string),
        size: 100 + i,
      }));

  it("returns the commit and every file's sha256 and exact bytes from a fixture record", () => {
    record(root, rowsFor(COMMIT));
    const got = pins.resolvedPin(REPO, { root });
    expect(got.revision).toBe(COMMIT);
    expect(got.files.map((f: any) => f.name)).toEqual(namesOf(REPO));
    expect(got.files[0]).toEqual({ name: namesOf(REPO)[0], sha256: H("a"), bytes: 100 });
    expect(got.files[1]).toEqual({ name: namesOf(REPO)[1], sha256: H("b"), bytes: 101 });
  });

  it("is null when one file is not resolved, or the files sit at two different commits", () => {
    record(root, rowsFor(COMMIT, namesOf(REPO)[1]));
    expect(pins.resolvedPin(REPO, { root })).toBeNull();
    const mixed = rowsFor(COMMIT);
    (mixed[0] as { commit: string }).commit = OTHER;
    record(root, mixed);
    expect(pins.resolvedPin(REPO, { root })).toBeNull();
  });

  it("a small file without an LFS digest is resolved: its sha256 is null, its size and commit are kept", () => {
    record(root, [
      ...rowsFor(COMMIT).slice(1),
      { repo: REPO, file: namesOf(REPO)[0] as string, commit: COMMIT, sha: null, size: 2309 },
    ]);
    const got = pins.resolvedPin(REPO, { root });
    expect(got.files[0]).toEqual({ name: namesOf(REPO)[0], sha256: null, bytes: 2309 });
  });

  it("PINS reads the same record through the data root, so the 20 consumers keep their shapes", () => {
    record(root, rowsFor(COMMIT));
    pins.refreshResolved();
    const pin = pins.PINS[REPO];
    expect(pin.revision).toBe(COMMIT);
    const first = namesOf(REPO)[0] as string;
    expect(pin.files[first].sha256).toBe(H("a"));
    expect(pin.files[first].bytes).toBe(100);
    expect(pins.manifestFor(REPO).revision).toBe(COMMIT);
    expect(pins.pinnedBytes(pin)).toBe(100 + 101 + 102 + 103);
    expect(JSON.parse(JSON.stringify(pin)).revision).toBe(COMMIT);
  });

  it("a mirror repository takes the commit of its own record and the files of the pinned model", () => {
    const mirror = Object.keys(pins.MIRROR_REPOS)[0] as string;
    const of = pins.MIRROR_REPOS[mirror].of as string;
    expect(pins.pinForRepo(mirror).revision).toBeNull();
    record(
      root,
      namesOf(of).map((file) => ({ repo: mirror, file, commit: OTHER, sha: H("d"), size: 5 })),
    );
    pins.refreshResolved();
    expect(pins.MIRROR_REPOS[mirror].revision).toBe(OTHER);
    expect(pins.pinForRepo(mirror).revision).toBe(OTHER);
    expect(pins.pinForRepo(mirror).files).toBe(pins.PINS[of].files);
  });
});

describe("the helpers meet a null and keep working", () => {
  it("selectPinned lists every pinned file and refuses a listing that lacks one", () => {
    const pin = pins.PINS[REPO];
    const names = namesOf(REPO);
    const ok = pins.selectPinned({ files: names, meta: {} }, pin);
    expect(ok.ok).toBe(true);
    expect(ok.files).toEqual(names);
    expect(pins.selectPinned({ files: names.slice(1) }, pin).ok).toBe(false);
  });

  it("selectPinned holds a listing digest against the resolved one when there is one", () => {
    record(
      root,
      namesOf(REPO).map((file) => ({ repo: REPO, file, commit: COMMIT, sha: H("c"), size: 9 })),
    );
    pins.refreshResolved();
    const names = namesOf(REPO);
    const bad = pins.selectPinned(
      { files: names, meta: { [names[0] as string]: { sha256: H("e") } } },
      pins.PINS[REPO],
    );
    expect(bad.ok).toBe(false);
    const good = pins.selectPinned(
      { files: names, meta: { [names[0] as string]: { sha256: H("c") } } },
      pins.PINS[REPO],
    );
    expect(good.ok).toBe(true);
  });

  it("auditDir reports a present file as unverified, not as wrong, while the size is unknown", async () => {
    const dir = path.join(root, "audit");
    const names = namesOf(REPO);
    fs.mkdirSync(dir, { recursive: true });
    for (const name of names) fs.writeFileSync(path.join(dir, name), "x");
    const audit = await pins.auditDir(dir, pins.PINS[REPO], { hash: true });
    expect(audit.missing).toEqual([]);
    expect(audit.wrongSize).toEqual([]);
    expect(audit.wrongDigest).toEqual([]);
    expect(audit.unverified).toEqual(names);
    expect(audit.ok).toBe(false);
  });
});

describe("nothing is certified or planned from an unresolved pin", () => {
  it("a plan pin has no download base while its commit is unknown, never the moving branch", () => {
    for (const pin of Object.values<any>(pins.PLAN_PINS)) {
      expect(pin.revision).toBeNull();
      expect(pin.sources.length).toBeGreaterThan(0);
      for (const source of pin.sources) expect(source.base).toBeNull();
    }
    record(
      root,
      Object.keys(pins.PLAN_PINS["lekhani-hi"].files).map((file) => ({
        repo: "udgamlabs/Lekhani",
        file,
        commit: COMMIT,
        sha: H("e"),
        size: 7,
      })),
    );
    pins.refreshResolved();
    for (const source of pins.PLAN_PINS["lekhani-hi"].sources) {
      expect(source.base).toBe(`https://${source.host}/udgamlabs/Lekhani/resolve/${COMMIT}/`);
    }
  });

  it("writeMarker writes nothing for a pin with no resolved commit, and beginRevisionSwap does not swap on it", () => {
    const dir = path.join(root, "model");
    fs.mkdirSync(dir, { recursive: true });
    expect(pins.writeMarker(dir, REPO, pins.PINS[REPO])).toBe(false);
    expect(fs.existsSync(path.join(dir, pins.MARKER))).toBe(false);
    expect(
      pins.beginRevisionSwap(dir, REPO, { revision: null, files: pins.PINS[REPO].files }).swapped,
    ).toBe(false);
  });

  it("stateOf calls a present folder unverified, not damaged, while the pin has no sizes or digests", async () => {
    const dir = path.join(root, "state");
    fs.mkdirSync(dir, { recursive: true });
    for (const name of namesOf(REPO)) fs.writeFileSync(path.join(dir, name), "x");
    expect(await pins.stateOf(dir, pins.PINS[REPO])).toEqual({
      installState: "installed",
      verifyState: "unverified",
    });
    expect((await pins.stateOf(path.join(root, "empty"), pins.PINS[REPO])).installState).toBe(
      "missing",
    );
  });

  it("the data pin resolves through its release asset and reads its digest from the same record", () => {
    const [spec] = pins.pinSpec("espeak-ng-data");
    expect(spec.id).toBe("gh:k2-fsa/sherpa-onnx:espeak-ng-data.tar.bz2");
    expect(spec.sources[0].asset).toBe("^espeak-ng-data\\.tar\\.bz2$");
    expect(pins.DATA_PINS["espeak-ng-data"].files["espeak-ng-data.tar.bz2"].sha256).toBeNull();
    const entries = {
      [spec.id]: {
        resolvedAt: "2026-12-04T00:00:00.000Z",
        runId: "fixture",
        etag: null,
        lastModified: null,
        result: {
          id: spec.id,
          ok: true,
          version: "tts-models",
          tag: "tts-models",
          url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/espeak-ng-data.tar.bz2",
          sha256: H("9"),
          digestSource: "official",
          size: 7252012,
          source: "github-releases",
        },
      },
    };
    fs.mkdirSync(path.join(root, "cache"), { recursive: true });
    fs.writeFileSync(
      path.join(root, "cache", "resolved.json"),
      JSON.stringify({ schema: 1, entries }),
    );
    pins.refreshResolved();
    const file = pins.DATA_PINS["espeak-ng-data"].files["espeak-ng-data.tar.bz2"];
    expect(file.sha256).toBe(H("9"));
    expect(file.bytes).toBe(7252012);
    expect(pins.resolvedPin("espeak-ng-data", { root })).toEqual({
      revision: "tts-models",
      files: [{ name: "espeak-ng-data.tar.bz2", sha256: H("9"), bytes: 7252012 }],
    });
  });
});

describe("the specs are what the real resolver reads (injected fetch, no network)", () => {
  it("resolves every file of a pin from the model API tree, then PINS and resolvedPin show the answer", async () => {
    const resolver = req("../../electron/pin-resolver.cjs") as {
      resolve: (spec: unknown, opts: Record<string, unknown>) => Promise<{ ok: boolean }>;
    };
    const names = namesOf(REPO);
    const listing = {
      sha: COMMIT,
      siblings: names.map((rfilename, i) =>
        i === 0
          ? { rfilename, size: 2309, blobId: "f".repeat(40) }
          : { rfilename, size: 1000 + i, lfs: { sha256: H("d"), size: 1000 + i } },
      ),
    };
    const fetchImpl = async (url: string) => {
      const ok = url === `https://huggingface.co/api/models/${REPO}?blobs=true`;
      return {
        ok,
        status: ok ? 200 : 404,
        url,
        headers: { get: () => null },
        text: async () => (ok ? JSON.stringify(listing) : ""),
      };
    };
    for (const spec of pins.pinSpec(REPO)) {
      const got = await resolver.resolve(spec, { root, fetchImpl, runId: "t" });
      expect(got.ok, spec.id).toBe(true);
    }
    pins.refreshResolved();
    const got = pins.resolvedPin(REPO, { root });
    expect(got.revision).toBe(COMMIT);
    expect(got.files[1]).toEqual({ name: names[1], sha256: H("d"), bytes: 1001 });
    expect(got.files[0]).toEqual({ name: names[0], sha256: null, bytes: 2309 });
    expect(pins.PINS[REPO].revision).toBe(COMMIT);
    expect(pins.PINS[REPO].files[names[1] as string].bytes).toBe(1001);
  });
});

describe("the overlay is safe to read and to edit", () => {
  it("a commit that is not a plain name (a path, a query) is never taken from the record", () => {
    for (const bad of ["../x", "a/b", "abc?x=1", "", "a b"]) {
      record(
        root,
        namesOf(REPO).map((file) => ({ repo: REPO, file, commit: bad, sha: H("a"), size: 5 })),
      );
      pins.refreshResolved();
      expect(pins.resolvedPin(REPO, { root }), bad).toBeNull();
      expect(pins.PINS[REPO].revision, bad).toBeNull();
    }
  });

  it("a digest that is not 64 hex and a size that is not a positive integer read as null", () => {
    record(
      root,
      namesOf(REPO).map((file, i) => ({
        repo: REPO,
        file,
        commit: COMMIT,
        sha: i === 0 ? "not-a-digest" : H("a"),
        size: i === 0 ? -5 : 5,
      })),
    );
    pins.refreshResolved();
    const got = pins.resolvedPin(REPO, { root });
    expect(got.files[0]).toEqual({ name: namesOf(REPO)[0], sha256: null, bytes: null });
  });

  it("a value a test assigns to a row or a pin wins over the record and does not throw", () => {
    const pin = pins.PINS[REPO];
    const first = namesOf(REPO)[0] as string;
    const copy = { ...pin, files: { ...pin.files } };
    copy.files[first] = { ...pin.files[first] };
    copy.files[first].bytes = 7;
    copy.files[first].sha256 = H("1");
    copy.revision = OTHER;
    expect(copy.files[first].bytes).toBe(7);
    expect(copy.revision).toBe(OTHER);
    expect(pin.files[first].bytes).toBeNull();
    expect(() => {
      pin.files[first].bytes = 9;
    }).not.toThrow();
    expect(pin.files[first].bytes).toBe(9);
    pin.files[first].bytes = null;
  });
});

describe("a resolve makes the overlay forget its memo", () => {
  const rows = () =>
    namesOf(REPO).map((file, i) => ({
      repo: REPO,
      file,
      commit: COMMIT,
      sha: H("a"),
      size: 100 + i,
    }));

  it("resolveHelper: a record written by the resolver shows in the pins at once, not after the 2 s memo", async () => {
    const weights = req("../../electron/voice-weights.cjs") as any;
    expect(pins.pinForRepo(REPO).revision).toBeNull();
    const resolver = {
      resolve: async () => {
        record(root, rows());
        return { ok: true };
      },
    };
    await weights.resolveHelper("silero-vad", { resolver });
    expect(pins.pinForRepo(REPO).revision).toBe(COMMIT);
  });

  it("resolvePinnedRepo: the same, for a certified folder's files", async () => {
    const weights = req("../../electron/voice-weights.cjs") as any;
    expect(pins.pinForRepo(REPO).revision).toBeNull();
    const resolver = {
      resolve: async () => {
        record(root, rows());
        return { ok: false, reason: "offline" };
      },
    };
    await weights.resolvePinnedRepo(REPO, { resolver });
    expect(pins.pinForRepo(REPO).revision).toBe(COMMIT);
  });
});
