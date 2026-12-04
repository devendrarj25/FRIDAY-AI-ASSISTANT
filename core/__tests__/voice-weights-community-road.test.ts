/**
 * FRIDAY Ear Hinglish Pro, second road (decision E-5). The ear installs from the FRIDAY release first. Only when the
 * release has no files (a 404, no network, a wrong hash) does the downloader try the community CTranslate2 int8
 * conversion `abhayhadez/anchor-hinglish-apex-ct2`, pinned to one commit with the SHA-256 and size of every file. Every
 * byte is held to that pin. No network, no real clock: a stub `fetch` stands in for the hosts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const weights = require_("../../electron/voice-weights.cjs");
const pins = require_("../../electron/voice-pins.cjs");
const download = require_("../../electron/model-download.cjs");

/** Store resolver answers the way `resolve` writes them, so the pin tables show resolved facts (the digests live in the record, never in the code). */
function seedResolved(
  at: string,
  repo: string,
  commit: string,
  names: string[],
  facts: Record<string, { sha256?: string; bytes?: number }> = {},
) {
  const file = path.join(at, "cache", "resolved.json");
  let doc: { schema: number; entries: Record<string, unknown> } = { schema: 1, entries: {} };
  try {
    doc = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    /* a fresh record */
  }
  names.forEach((name, index) => {
    const fact = facts[name] ?? {};
    doc.entries[`hf:${repo}:${name}`] = {
      resolvedAt: "2026-12-04T00:00:00.000Z",
      runId: "fixture",
      etag: null,
      lastModified: null,
      result: {
        id: `hf:${repo}:${name}`,
        ok: true,
        version: commit,
        tag: commit,
        url: `https://huggingface.co/${repo}/resolve/${commit}/${name}`,
        sha256: fact.sha256 ?? String(index + 1).repeat(64),
        digestSource: "official",
        size: fact.bytes ?? 1000 + index,
        source: "hf-file",
      },
    };
  });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(doc));
}

const savedRoot = process.env["FRIDAY_ROOT"];
let dataRoot = "";
function seedFixtures() {
  dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "community-road-"));
  process.env["FRIDAY_ROOT"] = dataRoot;
  const communityFacts = {
    "model.bin": {
      sha256: "834c6a9417cfab2417752dfc160998e3c77dad7f1f77f65f4a31ec8f3c13c472",
      bytes: 814054531,
    },
  };
  // The source repository: the files the FRIDAY release copies carry the release manifest's own digest and size, the
  // two files both repositories hold are the same bytes.
  const manifest = JSON.parse(
    fs.readFileSync(path.join(__dirname, "../../config/friday-models.json"), "utf8"),
  ) as {
    assets: Array<{
      sha256: string;
      bytes: number;
      from: { pin: string; file: string; recipe: string };
    }>;
  };
  const sourceFacts: Record<string, { sha256: string; bytes: number }> = {};
  for (const asset of manifest.assets)
    if (asset.from?.pin === ORISERVE && asset.from.recipe === "copy")
      sourceFacts[asset.from.file] = { sha256: asset.sha256, bytes: asset.bytes };
  seedResolved(
    dataRoot,
    ORISERVE,
    "5".repeat(40),
    Object.keys(pins.pinForRepo(ORISERVE).files),
    sourceFacts,
  );
  seedResolved(dataRoot, COMMUNITY, COMMIT, NEEDS, {
    ...communityFacts,
    "preprocessor_config.json": sourceFacts["preprocessor_config.json"]!,
    "tokenizer.json": sourceFacts["tokenizer.json"]!,
  });
  pins.refreshResolved();
}
function dropFixtures() {
  if (savedRoot === undefined) delete process.env["FRIDAY_ROOT"];
  else process.env["FRIDAY_ROOT"] = savedRoot;
  pins.refreshResolved();
  fs.rmSync(dataRoot, { recursive: true, force: true });
}

beforeEach(seedFixtures);
afterEach(dropFixtures);

const ID = "hinglish-ear-pro";
const COMMUNITY = "abhayhadez/anchor-hinglish-apex-ct2";
const ORISERVE = "Oriserve/Whisper-Hindi2Hinglish-Apex";
const COMMIT = "e41e8d4018b2db4455e5945ea2384913c6c82029";
const NEEDS = [
  "model.bin",
  "config.json",
  "tokenizer.json",
  "vocabulary.json",
  "preprocessor_config.json",
];

describe("the community pin", () => {
  it("is one commit with the five files the ear opens and an open licence", () => {
    const pin = pins.communityPinForRepo(COMMUNITY);
    expect(pin.revision).toBe(COMMIT);
    expect(pin.license).toBe("Apache-2.0");
    expect(Object.keys(pin.files).sort()).toEqual([...NEEDS].sort());
    expect(pin.files["model.bin"]).toMatchObject({
      sha256: "834c6a9417cfab2417752dfc160998e3c77dad7f1f77f65f4a31ec8f3c13c472",
      bytes: 814054531,
    });
    for (const row of Object.values(pin.files) as { sha256: string; bytes: number }[]) {
      expect(row.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(row.bytes).toBeGreaterThan(0);
    }
  });

  it("shares its small files with the source pin where the bytes are the same file", () => {
    const own = pins.communityPinForRepo(COMMUNITY).files;
    const source = pins.pinForRepo(ORISERVE).files;
    for (const name of ["preprocessor_config.json", "tokenizer.json"]) {
      expect(own[name]).toMatchObject({
        sha256: source[name].sha256,
        bytes: source[name].bytes,
      });
    }
  });
});

describe("the community plan", () => {
  it("names the pinned commit in every url, never a branch, and keeps the ear's own repository for the marker", () => {
    const plan = weights.communityEarPlan(ID);
    expect(plan.repo).toBe(ORISERVE);
    expect(plan.communityRepo).toBe(COMMUNITY);
    expect(plan.files.map((file: { name: string }) => file.name).sort()).toEqual([...NEEDS].sort());
    for (const file of plan.files) {
      expect(file.parts).toHaveLength(1);
      expect(file.parts[0].url).toBe(
        `https://huggingface.co/${COMMUNITY}/resolve/${COMMIT}/${file.name}`,
      );
    }
    expect(plan.bytes).toBe(
      Object.values(pins.communityPinForRepo(COMMUNITY).files).reduce(
        (sum: number, row) => sum + (row as { bytes: number }).bytes,
        0,
      ),
    );
  });

  it("is null for an id that is not a derived ear and for a pin that is not a commit", () => {
    expect(weights.communityEarPlan("shruti-ear")).toBeNull();
    expect(weights.communityEarPlan("nope")).toBeNull();
    const branch = (repo: string) => ({ ...pins.communityPinForRepo(repo), revision: "main" });
    expect(weights.communityEarPlan(ID, { communityPinForRepo: branch })).toBeNull();
    const short = (repo: string) => {
      const pin = pins.communityPinForRepo(repo);
      const files = { ...pin.files };
      delete files["vocabulary.json"];
      return { ...pin, files };
    };
    expect(weights.communityEarPlan(ID, { communityPinForRepo: short })).toBeNull();
  });

  it("puts the community conversion last, behind the release, and leaves other chains alone", () => {
    const release = weights.derivedEarSources(ID, { localBundles: [] });
    expect(release.map((row: { kind: string }) => row.kind)).toEqual(["friday-release"]);
    const chain = weights.withCommunityRoad(release, ID, { localBundles: [] });
    expect(chain).toHaveLength(2);
    expect(chain[0]).toBe(release[0]);
    expect(chain[1]).toMatchObject({
      kind: "friday-release",
      derived: true,
      community: true,
      catalogId: ID,
      label: weights.COMMUNITY_LABEL,
      repo: ORISERVE,
    });
    expect(weights.COMMUNITY_LABEL).toBe("community conversion, unmeasured");
    const other = [{ kind: "hf-repo", repo: "Systran/faster-whisper-tiny", label: "Hugging Face" }];
    expect(weights.withCommunityRoad(other, "faster-whisper-tiny")).toEqual(other);
  });

  it("is still offered when the release manifest is missing", () => {
    const chain = weights.withCommunityRoad([], ID, { localBundles: [], fridayModels: null });
    expect(chain.map((row: { community?: boolean }) => row.community)).toEqual([true]);
  });
});

describe("installing from the community road", () => {
  const body: Record<string, Buffer> = {};
  let root = "";
  let urls: string[] = [];
  const fakePin = (repo: string) => {
    const real = pins.communityPinForRepo(repo);
    return {
      ...real,
      files: Object.fromEntries(
        NEEDS.map((name) => [
          name,
          {
            sha256: createHash("sha256").update(body[name]!).digest("hex"),
            bytes: body[name]!.length,
          },
        ]),
      ),
    };
  };

  beforeEach(() => {
    for (const name of NEEDS) body[name] = Buffer.from(`fake ${name} bytes`);
    root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-community-"));
    urls = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown, init?: { method?: string }) => {
        const url = String((input as { url?: string })?.url ?? input);
        urls.push(`${init?.method || "GET"} ${url}`);
        const name = url.split("/").pop() || "";
        if (url.includes(`/resolve/${COMMIT}/`) && body[name]) {
          return new Response(init?.method === "HEAD" ? null : new Uint8Array(body[name]!), {
            status: 200,
            headers: { "content-length": String(body[name]!.length) },
          });
        }
        return new Response(null, { status: 404 });
      }),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("falls to the community files when the release answers 404, and certifies them under the ear's repository", async () => {
    const result = await download.downloadModel(
      { modelId: ID, dir: path.join(root, "models"), persist: false, sources: [] },
      undefined,
      undefined,
      {
        localBundles: [],
        env: {},
        hub: { engineMode: () => "own", isBroken: () => false },
        communityPinForRepo: fakePin,
      },
    );
    expect(result.error).toBeUndefined();
    expect(result.ok).toBe(true);
    expect(result.servedFrom).toBe(weights.COMMUNITY_LABEL);
    expect(result.attempts[0]).toMatchObject({ source: "FRIDAY release" });
    // The release was looked at first, then the pinned community commit.
    expect(urls[0]).toContain("github.com");
    expect(urls.some((line) => line.includes(`/${COMMUNITY}/resolve/${COMMIT}/`))).toBe(true);
    const dir = path.join(root, "models", ID);
    for (const name of NEEDS) expect(fs.readFileSync(path.join(dir, name))).toEqual(body[name]);
    const marker = JSON.parse(fs.readFileSync(path.join(dir, ".friday-pin.json"), "utf8"));
    expect(marker.repo).toBe(ORISERVE);
    expect(Object.keys(marker.files).sort()).toEqual([...NEEDS].sort());
  });

  it("refuses a community file whose bytes do not match the pin and installs nothing", async () => {
    body["config.json"] = Buffer.from("fake config.json bytes");
    const pin = fakePin(COMMUNITY);
    const wrong = (repo: string) =>
      repo === COMMUNITY
        ? {
            ...pin,
            files: {
              ...pin.files,
              "config.json": { ...pin.files["config.json"], sha256: "0".repeat(64) },
            },
          }
        : pins.communityPinForRepo(repo);
    const result = await download.downloadModel(
      { modelId: ID, dir: path.join(root, "models"), persist: false, sources: [] },
      undefined,
      undefined,
      {
        localBundles: [],
        env: {},
        hub: { engineMode: () => "own", isBroken: () => false },
        communityPinForRepo: wrong,
      },
    );
    expect(result.ok).toBe(false);
    expect(fs.existsSync(path.join(root, "models", ID, "config.json"))).toBe(false);
  });
});

describe("the Doctor row for a community folder", () => {
  it("passes against the community pin and still fails a changed file", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-community-audit-"));
    try {
      const dir = path.join(root, "models", ID);
      fs.mkdirSync(dir, { recursive: true });
      const bodies: Record<string, Buffer> = {};
      for (const name of NEEDS) {
        bodies[name] = Buffer.from(`community ${name}`);
        fs.writeFileSync(path.join(dir, name), bodies[name]!);
      }
      const communityPinForRepo = (repo: string) => {
        const real = pins.communityPinForRepo(repo);
        return repo !== COMMUNITY
          ? real
          : {
              ...real,
              files: Object.fromEntries(
                NEEDS.map((name) => [
                  name,
                  {
                    sha256: createHash("sha256").update(bodies[name]!).digest("hex"),
                    bytes: bodies[name]!.length,
                  },
                ]),
              ),
            };
      };
      const deps = { localBundles: [], communityPinForRepo, exists: fs.existsSync, hash: true };
      const row = (await weights.pinChecks(root, deps)).find(
        (item: { id: string }) => item.id === "hinglish-ear-pro-pin",
      );
      expect(row?.ok).toBe(true);
      fs.writeFileSync(path.join(dir, "config.json"), "tampered");
      const bad = (await weights.pinChecks(root, deps)).find(
        (item: { id: string }) => item.id === "hinglish-ear-pro-pin",
      );
      expect(bad?.ok).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("servedSource names a community-served folder", () => {
  const note = (dir: string, source: string, pinRevision: string) =>
    fs.writeFileSync(`${dir}.source.json`, JSON.stringify({ schema: 1, source, pinRevision }));
  const dirOf = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "friday-served-")), "ear");

  it("returns the community label for the community pin, the release label for a release folder, and nothing for a mismatch", () => {
    const community = weights.communityEarPin(ID);
    const release = weights.derivedEarPin(ID);
    const dir = dirOf();
    try {
      note(dir, weights.COMMUNITY_LABEL, community.revision);
      expect(weights.servedSource(dir, community)).toBe(weights.COMMUNITY_LABEL);
      expect(weights.servedSource(dir, release)).toBe("");
      note(dir, weights.COMMUNITY_LABEL, "0".repeat(40));
      expect(weights.servedSource(dir, community)).toBe("");
      note(dir, weights.RELEASE_LABEL, release.revision);
      expect(weights.servedSource(dir, release)).toBe(weights.RELEASE_LABEL);
    } finally {
      fs.rmSync(path.dirname(dir), { recursive: true, force: true });
    }
  });
});
