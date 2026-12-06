/**
 * The voice packs of setup (Step 9) when a source does not answer as expected. No network: the fetch, the resolver and the
 * downloader are fakes.
 *   - a renamed Hugging Face repository (`denoise-gtcrn`) is read through its redirect, not refused as "another project";
 *   - "offline" is printed only when no source answered at all, and the reason keeps its cause and is cut at a word;
 *   - a plan pack with no stored answer (`lekhani-hi` on a first setup) is resolved before it is fetched;
 *   - a failed optional pack names the exact command that retries it.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { writeStore } from "./helpers/resolved-fixture";

const require_ = createRequire(import.meta.url);
const repo = path.resolve(import.meta.dirname, "../..");
const pinResolver = require_(path.join(repo, "electron/pin-resolver.cjs"));
const vendor = require_(path.join(repo, "electron/vendor-sources.cjs"));
const voicePins = require_(path.join(repo, "electron/voice-pins.cjs"));
const voiceWeights = require_(path.join(repo, "electron/voice-weights.cjs"));
const prefetch = require_(path.join(repo, "scripts/prefetch-models.cjs"));
const doctor = require_(path.join(repo, "scripts/doctor-probes.cjs"));

const made: string[] = [];
const savedRoot = process.env["FRIDAY_ROOT"];
const temp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-pack-errors-"));
  made.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
  if (savedRoot === undefined) delete process.env["FRIDAY_ROOT"];
  else process.env["FRIDAY_ROOT"] = savedRoot;
  voicePins.refreshResolved();
});

const COMMIT = "eeba5e96d15c3b0eaf1a2f9b7a1c8a5d2e3f4a5b";
const NEW_NAME = "AudioSRonnx/gtcrn";
const OLD_NAME = "TigreGotico/audiosronnx-gtcrn";

/** A fetch that answers the Hugging Face API of `OLD_NAME` with a redirect to `NEW_NAME`, as the real host does. */
const renamedHost = async (url: string) => {
  const landed = url.replace(OLD_NAME, NEW_NAME);
  const body = JSON.stringify({
    sha: COMMIT,
    siblings: [
      {
        rfilename: "gtcrn_simple.onnx",
        size: 535638,
        lfs: { sha256: "a".repeat(64), size: 535638 },
      },
    ],
  });
  return {
    ok: true,
    status: 200,
    url: landed,
    headers: { get: () => null },
    text: async () => body,
  };
};

describe("clipWords and isNetworkFailure", () => {
  it("cuts at a word boundary with an ellipsis and leaves a short text alone", () => {
    const text =
      "huggingface.co sent the request on to another project and then went quiet for a while";
    const out = vendor.clipWords(text, 40);
    expect(out.length).toBeLessThanOrEqual(40);
    expect(out.endsWith("...")).toBe(true);
    expect(text.startsWith(out.slice(0, -3))).toBe(true);
    // the cut falls between words: the character after the kept text in the original is a space
    expect(text[out.length - 3]).toBe(" ");
    expect(vendor.clipWords("short  text", 40)).toBe("short text");
  });

  it("tells a missing answer (offline) from an answer that is a refusal", () => {
    expect(vendor.isNetworkFailure(new TypeError("fetch failed"))).toBe(true);
    expect(vendor.isNetworkFailure(new Error("huggingface.co timed out after 6000 ms"))).toBe(true);
    expect(vendor.isNetworkFailure(Object.assign(new Error("x"), { code: "ENOTFOUND" }))).toBe(
      true,
    );
    expect(vendor.isNetworkFailure(new Error("huggingface.co answered 404"))).toBe(false);
    expect(
      vendor.isNetworkFailure(
        new Error("huggingface.co sent the request on to another project (/api/models/x/y)"),
      ),
    ).toBe(false);
  });
});

describe("a renamed Hugging Face repository (denoise-gtcrn)", () => {
  const spec = (alias?: string) => ({
    id: "t:gtcrn",
    compare: "commit",
    sources: [
      {
        kind: "hf-file",
        repo: OLD_NAME,
        file: "gtcrn_simple.onnx",
        branch: "main",
        ...(alias ? { alias } : {}),
      },
    ],
  });

  it("the pin spec names the other name, and only for a repository that was renamed", () => {
    expect(voicePins.pinSpec(OLD_NAME)[0].sources[0].alias).toBe(NEW_NAME);
    // the spec is filed under the pinned name; the new name asks the same file
    expect(voicePins.pinSpec(NEW_NAME)[0].sources[0].alias).toBe(NEW_NAME);
    expect(voicePins.pinSpec("Ceva-IP/DPDFNet")[0].sources[0]).not.toHaveProperty("alias");
  });

  it("is resolved through the redirect when the spec names the alias", async () => {
    const got = await pinResolver.resolve(spec(NEW_NAME), {
      root: temp(),
      fetchImpl: renamedHost,
    });
    expect(got.ok).toBe(true);
    expect(got.version).toBe(COMMIT);
    expect(got.sha256).toBe("a".repeat(64));
  });

  it("without the alias the redirect is refused, and that is not called offline", async () => {
    const got = await pinResolver.resolve(spec(), { root: temp(), fetchImpl: renamedHost });
    expect(got.ok).toBe(false);
    expect(got.offline).toBe(false);
    expect(got.reason).toContain("sent the request on to another project");
    expect(got.reason).toContain(NEW_NAME);
  });

  it("an unreachable host is offline, an HTTP answer is not", async () => {
    const down = await pinResolver.resolve(spec(), {
      root: temp(),
      fetchImpl: async () => {
        throw new TypeError("fetch failed");
      },
    });
    expect(down.offline).toBe(true);
    const refused = await pinResolver.resolve(spec(), {
      root: temp(),
      fetchImpl: async (url: string) => ({
        ok: false,
        status: 503,
        url,
        headers: { get: () => null },
        text: async () => "",
      }),
    });
    expect(refused.offline).toBe(false);
    expect(refused.reason).toContain("answered 503");
    // a rate limit keeps the installed copy as before, but the PC did get an answer
    const limited = await pinResolver.resolve(spec(), {
      root: temp(),
      installed: { version: "1.0.0" },
      fetchImpl: async (url: string) => ({
        ok: false,
        status: 429,
        url,
        headers: { get: () => null },
        text: async () => "",
      }),
    });
    expect(limited.action).toBe("reuse");
    expect(limited.down).toBe(false);
    expect(down.down).toBe(true);
  });
});

describe("resolvePinnedRepo says what happened", () => {
  const run = (answer: Record<string, unknown>) =>
    voiceWeights.resolvePinnedRepo(OLD_NAME, {
      modelId: "denoise-gtcrn",
      resolver: { resolve: async () => ({ ok: false, ...answer }) },
    });

  it("keeps the HTTP cause when the PC is online, and prints no 'offline'", async () => {
    const long = `no official source gave an answer that fits (hf-file: huggingface.co sent the request on to another project (/api/models/${NEW_NAME}); modelscope: huggingface.co answered 404)`;
    const got = await run({ offline: false, reason: long });
    expect(got.state).toBe("unresolved");
    expect(got.error).not.toMatch(/offline/i);
    expect(got.error).toContain("sent the request on to another project");
    // never cut inside a word: the text ends at a word or with an ellipsis
    expect(got.error).toMatch(/(\.\.\.|\)|\w)$/);
    expect(got.error).not.toContain("sent the re ");
  });

  it("says offline only when the resolver found no answer at all", async () => {
    const got = await run({ offline: true, reason: "offline and nothing is stored" });
    expect(got.error).toContain("version not re-checked (offline)");
  });
});

describe("a plan pack with no stored answer is resolved before it is fetched (lekhani-hi)", () => {
  const unresolvedRoot = () => {
    const root = temp();
    process.env["FRIDAY_ROOT"] = root;
    voicePins.refreshResolved();
    return root;
  };

  it("on a first setup the files have no address, so setup asks the source and then fetches", async () => {
    const root = unresolvedRoot();
    const job = prefetch.planPinJob(root, "lekhani-hi", "voice-packs");
    expect(
      job.planPin.files.every((file: { sources: unknown[] }) => file.sources.length === 0),
    ).toBe(true);
    const asked: string[] = [];
    const fetched: { name: string; urls: string[] }[] = [];
    const res = await prefetch.fetchPlanPin(job, {
      root,
      resolveSpec: async (spec: { id: string }) => {
        asked.push(spec.id);
        if (asked.length === 1) {
          writeStore(root);
          voicePins.refreshResolved();
        }
        return { ok: true };
      },
      fetchFile: async (o: { fileName: string; sources: { url: string }[]; bytes: number }) => {
        fetched.push({ name: o.fileName, urls: o.sources.map((s) => s.url) });
        return { ok: true, bytes: o.bytes, source: "huggingface.co" };
      },
    });
    expect(res.ok).toBe(true);
    expect(asked.length).toBeGreaterThan(0);
    const license = fetched.find((row) => row.name === "LICENSE");
    expect(license?.urls[0]).toMatch(
      /^https:\/\/huggingface\.co\/udgamlabs\/Lekhani\/resolve\/[0-9a-f]{40}\/LICENSE$/,
    );
  });

  it("when the source cannot be asked the error names the file and the cause, never 'no usable source'", async () => {
    const root = unresolvedRoot();
    const job = prefetch.planPinJob(root, "lekhani-hi", "voice-packs");
    let fetches = 0;
    const online = await prefetch.fetchPlanPin(job, {
      root,
      resolveSpec: async () => ({
        ok: false,
        offline: false,
        reason: "huggingface.co answered 404",
      }),
      fetchFile: async () => {
        fetches += 1;
        return { ok: true, bytes: 1 };
      },
    });
    expect(online.ok).toBe(false);
    expect(online.error).toContain("the source could not be read: huggingface.co answered 404");
    expect(online.error).not.toMatch(/offline|no usable source/);
    const offline = await prefetch.fetchPlanPin(job, {
      root,
      resolveSpec: async () => ({ ok: false, offline: true, reason: "fetch failed" }),
      fetchFile: async () => ({ ok: true, bytes: 1 }),
    });
    expect(offline.error).toContain("version not re-checked (offline)");
    expect(fetches).toBe(0);
  });
});

describe("a failed optional voice pack names its retry command", () => {
  it("the Doctor places every small pack row in the voice-packs phase and prints its exact command", () => {
    for (const id of [
      "voice:lekhani-hi",
      "voice:denoise-gtcrn",
      "voice:denoise-dpdfnet",
      "voice:wake-embed",
      "voice:smart-turn",
      "voice:silero-vad",
      "voice:hindi-punct",
    ]) {
      expect(doctor.repairPhaseOf({ noticeId: id })).toBe("voice-packs");
    }
    expect(doctor.repairPhaseOf({ noticeId: "voice:hindi-ear" })).toBe("voice-models");
    expect(doctor.phaseCommand("voice-packs")).toBe(
      "node scripts/setup-python.cjs --phase voice-packs",
    );
  });

  it("an optional pack stays a NOTE (never a required failure) and carries the retry command", async () => {
    const root = temp();
    process.env["FRIDAY_ROOT"] = root;
    writeStore(root);
    voicePins.refreshResolved();
    const logs: string[] = [];
    const tier = voiceWeights.speechTierPlan(15.8, 0, {}, {});
    const rows = await prefetch.prefetch(root, {
      env: { FRIDAY_PREFETCH: "1", FRIDAY_MODEL_FRESHNESS: "0" },
      log: (line: string) => logs.push(String(line)),
      download: async () => ({ ok: false, error: "huggingface.co answered 503" }),
      fetchFile: async () => ({ ok: false, error: "huggingface.co answered 503" }),
      platform: "win32",
      thisPc: {
        plan: { chat: null, llama: null, pc: null, download: { totalBytes: 0 } },
        voicePlan: { items: [], speechTier: tier, lines: [], blocked: [], skipped: [] },
        facts: {},
      },
      phases: new Set(["voice-packs"]),
      board: null,
      candidates: false,
      latest: async () => null,
    });
    const pack = rows.find((row: { id: string }) => row.id === "lekhani-hi");
    expect(pack).toBeTruthy();
    expect(pack.ok).toBe(false);
    expect(pack.optional).toBe(true);
    expect(pack.repair).toBe("node scripts/setup-python.cjs --phase voice-packs");
    const text = logs.join("\n");
    expect(text).toMatch(/NOTE\s+lekhani-hi did not download/);
    expect(text).not.toMatch(/FAIL\s+lekhani-hi/);
  });
});
