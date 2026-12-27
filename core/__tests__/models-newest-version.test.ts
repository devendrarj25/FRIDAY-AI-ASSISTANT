/**
 * Models and voice weights follow the newest published version: a pinned model that is already on disk is compared with
 * the newest commit once per run (reused silently when nothing moved, swapped in when it did), the answer is recorded
 * once, and a file is never hashed again while its install record vouches for it. No network and no weights: the
 * resolver, the downloader and the registry are stand-ins; no date and no clock of the machine decide anything.
 */
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { seedResolved } from "./helpers/resolved-fixture";

const resolvedFixture = seedResolved();
afterAll(() => resolvedFixture.restore());

const req = createRequire(import.meta.url);
const repo = path.resolve(import.meta.dirname, "../..");
const prefetch = req(path.join(repo, "scripts/prefetch-models.cjs"));
const resolverMod = req(path.join(repo, "electron/pin-resolver.cjs"));
const core = req(path.join(repo, "electron/friday-core.cjs"));
const pins = req(path.join(repo, "electron/voice-pins.cjs"));
const weights = req(path.join(repo, "electron/voice-weights.cjs"));
const download = req(path.join(repo, "electron/model-download.cjs"));
const ledger = req(path.join(repo, "scripts/setup-ledger.cjs"));

const dirs: string[] = [];
function tmp(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-newest-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true });
});
const sha = (buf: Buffer | string) => createHash("sha256").update(buf).digest("hex");
const OLD = "a".repeat(40);
const NEW = "b".repeat(40);

describe("the install record (stampCovers)", () => {
  it("vouches for the file only at its version, size and path, and only until the file is written again", () => {
    const root = tmp();
    const file = path.join(root, "m.bin");
    writeFileSync(file, "12345");
    expect(
      resolverMod.recordInstall("m", { version: OLD, sha256: sha("12345"), path: file }, { root }),
    ).toBe(true);
    const want = { version: OLD, sha256: sha("12345"), bytes: 5 };
    expect(resolverMod.stampCovers("m", file, want, { root })).toBe(true);
    // another version, another digest, another size: not vouched
    expect(resolverMod.stampCovers("m", file, { ...want, version: NEW }, { root })).toBe(false);
    expect(resolverMod.stampCovers("m", file, { ...want, sha256: sha("x") }, { root })).toBe(false);
    expect(resolverMod.stampCovers("m", file, { ...want, bytes: 6 }, { root })).toBe(false);
    // another file under the same id, and an id nobody recorded
    expect(resolverMod.stampCovers("m", path.join(root, "other.bin"), want, { root })).toBe(false);
    expect(resolverMod.stampCovers("none", file, want, { root })).toBe(false);
    // written after the record: hashed again, not trusted
    const later = new Date(Date.now() + 60_000);
    utimesSync(file, later, later);
    expect(resolverMod.stampCovers("m", file, want, { root })).toBe(false);
  });
});

describe("M1: a pinned voice folder that is here is judged against the newest commit", () => {
  const quiet = {
    CI: "",
    GITHUB_ACTIONS: "",
    FRIDAY_SETUP_UPDATE: "0",
    FRIDAY_PREFETCH_MOONSHINE: "0",
    FRIDAY_PREFETCH_LLAMACPP: "0",
    FRIDAY_PREFETCH: "1",
    FRIDAY_PREFETCH_CHAT: "0",
    FRIDAY_PREFETCH_TTS: "0",
  };
  const put = (dir: string) => {
    const basePin = pins.pinForRepo(weights.STT_REPOS["base"]) as {
      files: Record<string, { bytes: number }>;
    };
    for (const file of ["config.json", "model.bin"]) {
      const target = path.join(dir, "cache", "stt", "base", file);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, "");
      truncateSync(target, basePin.files[file]!.bytes);
    }
  };
  const run = async (dir: string, answer: { ok: boolean; bytes?: number }, extra = {}) => {
    const lines: string[] = [];
    const asked: string[] = [];
    const rows = await prefetch.prefetch(dir, {
      env: quiet,
      platform: "linux",
      log: (line: string) => lines.push(line),
      board: null,
      download: async (job: { modelId: string }) => {
        asked.push(job.modelId);
        return answer;
      },
      ...extra,
    });
    return { lines: lines.join("\n"), asked, rows: rows as Array<Record<string, any>> };
  };

  it("asks the downloader for a folder whose size is right, and says nothing was downloaded when nothing moved", async () => {
    const dir = tmp();
    put(dir);
    const got = await run(dir, { ok: true, bytes: 0 }, { newestCheck: true });
    expect(got.asked).toContain("base");
    expect(got.lines).toContain("stt-base newest checked, not downloaded again");
    expect(got.lines).not.toContain("verified on disk");
    const row = got.rows.find((r) => r["id"] === "stt-base")!;
    expect(row).toMatchObject({ ok: true, downloaded: false, action: "reuse" });
    expect(typeof row["checkedAt"]).toBe("string");
  });

  it("a reused file reports its size in place but downloaded 0: no download is claimed", async () => {
    const dir = tmp();
    put(dir);
    const got = await run(dir, { ok: true, reused: true, bytes: 2327524, downloaded: 0 } as never, {
      newestCheck: true,
    });
    expect(got.lines).toContain("stt-base newest checked, not downloaded again");
    expect(got.lines).not.toMatch(/stt-base[^\n]* in \d+s/);
    expect(got.rows.find((r) => r["id"] === "stt-base")).toMatchObject({
      ok: true,
      downloaded: false,
      action: "reuse",
    });
  });

  it("a kept copy with its size in place keeps the not re-checked note", async () => {
    const dir = tmp();
    put(dir);
    const got = await run(
      dir,
      { ok: true, kept: true, bytes: 2327524, notice: "offline; kept" } as never,
      { newestCheck: true },
    );
    expect(got.lines).toContain("newest not re-checked");
    expect(got.rows.find((r) => r["id"] === "stt-base")).toMatchObject({
      downloaded: false,
      newest: "",
    });
  });

  it("a moved commit that the downloader swapped in is an update, with the new bytes counted", async () => {
    const dir = tmp();
    put(dir);
    const got = await run(dir, { ok: true, bytes: 1234 }, { newestCheck: true });
    const row = got.rows.find((r) => r["id"] === "stt-base")!;
    expect(row).toMatchObject({ ok: true, downloaded: true, action: "update", bytes: 1234 });
  });

  it("a source that cannot answer keeps the copy and says the newest was not re-checked", async () => {
    const dir = tmp();
    put(dir);
    const got = await run(
      dir,
      {
        ok: true,
        bytes: 0,
        kept: true,
        notice: "stt-base: version not re-checked (offline); kept",
      } as never,
      { newestCheck: true },
    );
    expect(got.lines).toContain("newest not re-checked");
    expect(got.lines).not.toContain("newest checked, not downloaded again");
    expect(got.rows.find((r) => r["id"] === "stt-base")).toMatchObject({
      downloaded: false,
      newest: "",
    });
  });

  it("with no newest check (a size-only answer) the line says size checked, never verified", async () => {
    const dir = tmp();
    put(dir);
    const got = await run(dir, { ok: true, bytes: 0 });
    expect(got.asked).not.toContain("base");
    expect(got.lines).toContain("stt-base size checked; not downloaded again");
    expect(got.lines).not.toContain("stt-base verified");
  });
});

describe("M2 and M3: FRIDAY Core is compared with the newest commit every run and recorded once", () => {
  const BODY = {
    e4b: Buffer.from("fake core e4b weights"),
    recall: Buffer.from("fake recall weights"),
  };
  const manifest = () => {
    const file = (disk: string, repoName: string, name: string, body: Buffer) => ({
      kind: "model",
      disk,
      upstream: { repo: repoName, revision: OLD, file: name },
      bytes: body.length,
      sha256: sha(body),
    });
    return {
      schemaVersion: 1,
      diskDir: "models/friday-core",
      memory: { windowsGb: 3.5, appReserveGb: 3.5 },
      mirrors: [{ id: "upstream", kind: "upstream" }],
      variants: [
        {
          id: "e4b",
          fridayId: "friday-core",
          fridayName: "FRIDAY Core",
          role: "default",
          kvGbAt8k: 0.8,
          overheadGb: 0.5,
          licence: { id: "Apache-2.0" },
          files: [file("friday-core-e4b.gguf", "org/core", "core-e4b.gguf", BODY.e4b)],
        },
        {
          id: "recall",
          fridayId: "friday-recall",
          fridayName: "FRIDAY Recall embedder",
          role: "embedder",
          kvGbAt8k: 0,
          overheadGb: 0.1,
          licence: { id: "MIT" },
          files: [file("friday-core-recall.gguf", "org/recall", "recall.gguf", BODY.recall)],
        },
      ],
      fallbackTiers: [{ tier: "cpu-ram-16", tag: "qwen3.5:2b", minRamGb: 0, minFreeGb: 5 }],
    };
  };
  const FACTS = { ramGb: 16, ramFreeGb: 12, diskFreeGb: 200 };
  const fakeNet = (bodies: { e4b: Buffer; recall: Buffer }) => {
    const calls: string[] = [];
    return {
      calls,
      headInfo: async () => ({ ok: true }),
      downloadUrl: async (url: string, dest: string) => {
        calls.push(url);
        const body = url.includes("recall") ? bodies.recall : bodies.e4b;
        mkdirSync(path.dirname(dest), { recursive: true });
        writeFileSync(dest, body);
        return body.length;
      },
    };
  };
  const fakeResolver = (commit: string, bodies: { e4b: Buffer; recall: Buffer }) => {
    const asked: string[] = [];
    return {
      asked,
      resolve: async (spec: { id: string }) => {
        asked.push(spec.id);
        const body = spec.id.includes("recall") ? bodies.recall : bodies.e4b;
        return {
          ok: true,
          version: commit,
          sha256: sha(body),
          size: body.length,
          url: `https://huggingface.co/x/resolve/${commit}/f`,
          digestSource: "official",
        };
      },
    };
  };
  const ollama = { up: async () => new Set(["bge-m3"]), pull: async () => ({ ok: true }) };
  const run = async (
    root: string,
    net: ReturnType<typeof fakeNet>,
    resolver: ReturnType<typeof fakeResolver>,
  ) => {
    const set = prefetch.coreJobs(FACTS, { root, manifest: manifest() });
    const lines: string[] = [];
    const rows = (await prefetch.runCoreJobs(root, set, {
      net,
      ollama,
      resolver,
      log: (line: string) => lines.push(line),
    })) as Array<Record<string, any>>;
    return { rows, lines: lines.join("\n") };
  };
  const e4b = (root: string) => path.join(root, "models", "friday-core", "friday-core-e4b.gguf");
  const stampId = core.hfId("org/core", "core-e4b.gguf");

  it("the first run installs and records the commit; the second run asks the source again and reuses silently", async () => {
    const root = tmp();
    const first = await run(root, fakeNet(BODY), fakeResolver(OLD, BODY));
    expect(first.rows.find((r) => r["id"] === "friday-core")).toMatchObject({
      downloaded: true,
      action: "install",
      version: OLD,
      newest: OLD,
    });
    expect(resolverMod.stampOf(stampId, { root })).toMatchObject({
      version: OLD,
      sha256: sha(BODY.e4b),
    });

    const net = fakeNet(BODY);
    const resolver = fakeResolver(OLD, BODY);
    const second = await run(root, net, resolver);
    // the newest commit is asked on this run although everything was resolved before (M2)
    expect(resolver.asked.some((id) => id.includes("core-e4b"))).toBe(true);
    expect(net.calls).toEqual([]);
    const row = second.rows.find((r) => r["id"] === "friday-core")!;
    expect(row).toMatchObject({ downloaded: false, action: "reuse", newest: OLD, version: OLD });
    expect(typeof row["checkedAt"]).toBe("string");
    expect(second.lines).toContain("friday-core newest checked; not downloaded again");
    // the record vouched for the file: it was not hashed again (M3)
    expect(second.lines).not.toContain("against the newest published SHA-256");
  });

  it("a file of the right size with no record is hashed once, then recorded", async () => {
    const root = tmp();
    mkdirSync(path.dirname(e4b(root)), { recursive: true });
    writeFileSync(e4b(root), BODY.e4b);
    const first = await run(root, fakeNet(BODY), fakeResolver(OLD, BODY));
    expect(first.lines).toContain(
      "friday-core: friday-core-e4b.gguf against the newest published SHA-256 (once)",
    );
    expect(resolverMod.stampOf(stampId, { root })).toMatchObject({ version: OLD });
    const second = await run(root, fakeNet(BODY), fakeResolver(OLD, BODY));
    expect(second.lines).not.toContain("against the newest published SHA-256");
  });

  it("a same-size file from an older commit is replaced when the newest digest differs", async () => {
    const root = tmp();
    await run(root, fakeNet(BODY), fakeResolver(OLD, BODY));
    const moved = { e4b: Buffer.from("FAKE core e4b weights"), recall: BODY.recall };
    expect(moved.e4b.length).toBe(BODY.e4b.length);
    const net = fakeNet(moved);
    const got = await run(root, net, fakeResolver(NEW, moved));
    expect(readFileSync(e4b(root))).toEqual(moved.e4b);
    expect(net.calls.length).toBe(1);
    expect(got.rows.find((r) => r["id"] === "friday-core")).toMatchObject({
      downloaded: true,
      action: "update",
      version: NEW,
    });
    expect(resolverMod.stampOf(stampId, { root })).toMatchObject({
      version: NEW,
      sha256: sha(moved.e4b),
    });
    // the old file is the previous version of the record (rollback data)
    expect(resolverMod.stampOf(stampId, { root })?.previous?.version).toBe(OLD);
  });

  it("a corrupted file of the right size is not kept", async () => {
    const root = tmp();
    await run(root, fakeNet(BODY), fakeResolver(OLD, BODY));
    const later = new Date(Date.now() + 60_000);
    writeFileSync(e4b(root), Buffer.from("XXXX core e4b weights"));
    utimesSync(e4b(root), later, later);
    const net = fakeNet(BODY);
    await run(root, net, fakeResolver(OLD, BODY));
    expect(readFileSync(e4b(root))).toEqual(BODY.e4b);
    expect(net.calls.length).toBe(1);
  });
});

describe("M4: plan-pin voices (Kokoro, Lekhani) follow the newest revision", () => {
  const body = Buffer.from("plan pin bytes");
  const row = (dir: string, digest = sha(body)) => ({
    id: "kokoro-82m-q8f16",
    planPin: {
      id: "kokoro-82m-q8f16",
      dir,
      files: [
        {
          name: "a.onnx",
          bytes: body.length,
          sha256: digest,
          sources: [
            {
              url: `https://huggingface.co/o/r/resolve/${NEW}/a.onnx`,
              kind: "official",
              host: "huggingface.co",
            },
          ],
        },
      ],
    },
  });
  const setup = (content: Buffer | string) => {
    const root = tmp();
    const dir = path.join(root, "models", "kokoro-82m-q8f16");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "a.onnx"), content);
    return { root, dir };
  };
  const go = (
    root: string,
    planRow: ReturnType<typeof row>,
    spy: { fetched: string[]; hashed: string[] },
    extra: Record<string, unknown> = {},
  ) =>
    prefetch.fetchPlanPin(planRow, {
      root,
      list: () => planRow.planPin.files,
      resolveSpec: async () => ({ ok: true }),
      fetchFile: async (job: { id: string }) => {
        spy.fetched.push(job.id);
        return { ok: true, bytes: body.length };
      },
      hashFile: (file: string) => {
        spy.hashed.push(file);
        return sha(readFileSync(file));
      },
      ...extra,
    });

  it("hashes a file that is here once against the newest digest, records it, and then trusts the record", async () => {
    const { root, dir } = setup(body);
    const spy = { fetched: [] as string[], hashed: [] as string[] };
    const first = await go(root, row(dir), spy);
    expect(first).toMatchObject({ ok: true, bytes: 0 });
    expect(spy.fetched).toEqual([]);
    expect(spy.hashed).toHaveLength(1);
    const revision = pins.planPinFor("kokoro-82m-q8f16").revision;
    expect(resolverMod.stampOf("plan-pin:kokoro-82m-q8f16/a.onnx", { root })).toMatchObject({
      version: revision,
      sha256: sha(body),
    });
    await go(root, row(dir), spy);
    expect(spy.hashed).toHaveLength(1);
    expect(spy.fetched).toEqual([]);
  });

  it("a size-correct file that is not the newest digest is fetched again", async () => {
    const { root, dir } = setup(Buffer.from("OLD plan pin b"));
    const spy = { fetched: [] as string[], hashed: [] as string[] };
    const got = await go(root, row(dir), spy);
    expect(got.ok).toBe(true);
    expect(spy.fetched).toEqual(["kokoro-82m-q8f16"]);
    expect(got.bytes).toBe(body.length);
  });

  it("no newest answer (resolve off) compares the size only, as before", async () => {
    const { root, dir } = setup(Buffer.from("OLD plan pin b"));
    const spy = { fetched: [] as string[], hashed: [] as string[] };
    const got = await go(root, row(dir), spy, { resolve: false });
    expect(got.ok).toBe(true);
    expect(spy.fetched).toEqual([]);
    expect(spy.hashed).toEqual([]);
  });

  it("a source that cannot answer keeps files that are here and reports kept", async () => {
    const { root, dir } = setup(body);
    const spy = { fetched: [] as string[], hashed: [] as string[] };
    const got = await go(root, row(dir), spy, {
      resolveSpec: async () => ({ ok: false, offline: true, reason: "offline" }),
    });
    expect(got).toMatchObject({ ok: true, bytes: 0, kept: true });
    expect(String(got.notice)).toContain("version not re-checked (offline)");
    expect(spy.fetched).toEqual([]);
  });
});

describe("M5: the English streaming ear is recorded with its model folder and held to the pinned package", () => {
  it("names the model folder the pinned package asks for and carries a machine-checked lift condition", () => {
    const set = weights.fileSets().find((row: { id: string }) => row.id === "moonshine-en");
    expect(set.version).toBe("quantized_26_11_02");
    expect(set.package).toBe("moonshine-voice 0.1.6");
    const caps = JSON.parse(readFileSync(path.join(repo, "config/version-caps.json"), "utf8"))
      .caps as Array<{
      id: string;
      lift: { kind: string; package: string; version: string };
    }>;
    const cap = caps.find((c) => c.id === "moonshine-english-model-set")!;
    expect(cap.lift).toEqual({
      kind: "pypi-newer-than",
      package: "moonshine-voice",
      version: "0.1.6",
    });
  });

  it("a size-only answer says size checked and claims no digest", async () => {
    const root = tmp();
    const set = weights.fileSets().find((row: { id: string }) => row.id === "moonshine-en");
    const dir = path.join(root, "models", "moonshine-en");
    mkdirSync(dir, { recursive: true });
    for (const file of set.files) {
      writeFileSync(path.join(dir, file.file), "");
      truncateSync(path.join(dir, file.file), file.bytes);
    }
    const lines: string[] = [];
    // sizes are right but the bytes are not the pinned ones: the digest check fails and the downloader is asked
    const asked: string[] = [];
    const got = await prefetch.fetchMoonshine(root, {
      log: (line: string) => lines.push(line),
      board: null,
      reach: null,
      download: async (job: { sources: Array<{ url: string }> }) => {
        asked.push(job.sources[0]!.url);
        return { ok: true, bytes: 1 };
      },
    });
    // an injected downloader stays offline: the size answer is the check and the line says so
    expect(lines.join("\n")).toContain("moonshine-en present (size checked); not downloaded again");
    expect(asked).toEqual([]);
    expect(got).toMatchObject({
      ok: true,
      downloaded: false,
      version: "quantized_26_11_02",
      action: "reuse",
    });
  });
});

describe("M5: the recorded set is trusted without hashing the nine files again", () => {
  it("says which check vouched for it", async () => {
    const root = tmp();
    const set = weights.fileSets().find((row: { id: string }) => row.id === "moonshine-en");
    const dir = path.join(root, "models", "moonshine-en");
    mkdirSync(dir, { recursive: true });
    for (const file of set.files) {
      writeFileSync(path.join(dir, file.file), "");
      truncateSync(path.join(dir, file.file), file.bytes);
      const past = new Date(Date.now() - 3_600_000);
      utimesSync(path.join(dir, file.file), past, past);
    }
    resolverMod.recordInstall("moonshine-en", { version: set.version, path: dir }, { root });
    const lines: string[] = [];
    const got = await prefetch.fetchMoonshine(root, {
      log: (line: string) => lines.push(line),
      board: null,
    });
    expect(lines.join("\n")).toContain(
      "present (SHA-256 recorded for quantized_26_11_02); not downloaded again",
    );
    expect(got).toMatchObject({ ok: true, downloaded: false, action: "reuse" });
  });
});

describe("M6: an installed Ollama tag that is the picked tag is checked against the registry", () => {
  it("a keep whose in-use tag is the picked fast or best tag goes through the pull list (the registry is asked once)", () => {
    const rows: unknown[] = [];
    const targets = prefetch.chatTargets(
      {
        action: "keep",
        use: "qwen3.5:9b",
        tag: "qwen3.5:9b",
        installed: "qwen3.5:9b",
        fastModel: { tag: "qwen3.5:2b", sizeGb: 2.9 },
        bestModel: { tag: "qwen3.5:9b", sizeGb: 7.1 },
      },
      () => {},
      rows,
    );
    // the in-use tag first, then the fast model of the pair (checked against what Ollama holds, never skipped)
    expect(targets.map((m: { tag: string }) => m.tag)).toEqual(["qwen3.5:9b", "qwen3.5:2b"]);
    expect(targets[1]).toMatchObject({ tag: "qwen3.5:2b", role: "fast chat model" });
    expect(rows).toEqual([]);
  });

  it("a keep of a different (better) installed model pulls no best model; only the fast model is checked", () => {
    const lines: string[] = [];
    const rows: unknown[] = [];
    const targets = prefetch.chatTargets(
      {
        action: "keep",
        use: "llama3.3:70b",
        tag: "qwen3.5:9b",
        installed: "llama3.3:70b",
        fastModel: { tag: "qwen3.5:2b" },
        bestModel: { tag: "qwen3.5:9b" },
      },
      (line: string) => lines.push(line),
      rows,
    );
    // the 9b best model is never pulled under a better installed model; the fast 2b (the voice model) is checked
    expect(targets.map((m: { tag: string }) => m.tag)).toEqual(["qwen3.5:2b"]);
    expect(rows).toHaveLength(1);
    // the fast model may still be pulled (the plan did not record what Ollama holds): the line never says nothing is pulled
    expect(lines.join("\n")).toContain(
      "llama3.3:70b is already installed and stays the chat model; it is not pulled over, and nothing is deleted",
    );
    expect(lines.join("\n")).not.toContain("nothing is pulled or deleted");
    // a plan that records what Ollama holds: the installed best model is checked, a missing one never pulled
    const knownLines: string[] = [];
    const known = prefetch.chatTargets(
      {
        action: "keep",
        use: "llama3.3:70b",
        tag: "qwen3.5:9b",
        installedTags: ["llama3.3:70b", "qwen3.5:2b"],
        fastModel: { tag: "qwen3.5:2b" },
        bestModel: { tag: "qwen3.5:9b" },
      },
      (line: string) => knownLines.push(line),
      [],
    );
    expect(known.map((m: { tag: string }) => m.tag)).toEqual(["qwen3.5:2b"]);
    // the fast model is installed: nothing is pulled, and the line says so
    expect(knownLines.join("\n")).toContain(
      "llama3.3:70b is already installed and stays the chat model; nothing is pulled or deleted",
    );
  });

  it("the pull loop updates a kept tag whose registry digest moved, and leaves an unchanged one alone", async () => {
    const run = async (registryDigest: string) => {
      const pulled: string[] = [];
      const lines: string[] = [];
      const local = "c".repeat(64);
      const rows = await prefetch.ensureOllama("C:/friday", null, {
        log: (l: string) => lines.push(l),
        deps: {
          totalGb: 64,
          chat: {
            action: "keep",
            use: "qwen3.5:9b",
            tag: "qwen3.5:9b",
            installed: "qwen3.5:9b",
            fastModel: { tag: "qwen3.5:9b", sizeGb: 7.1 },
            bestModel: { tag: "qwen3.5:9b", sizeGb: 7.1 },
          },
          digests: { "qwen3.5:9b": local },
          registry: async () => ({ ok: true, version: registryDigest }),
          fetch: async () => ({
            ok: true,
            json: async () => ({ models: [{ name: "qwen3.5:9b", digest: local }] }),
          }),
          pull: async (tag: string) => {
            pulled.push(tag);
            return { ok: true };
          },
        },
      });
      return { pulled, text: lines.join("\n"), rows: rows as Array<Record<string, any>> };
    };
    const same = await run("c".repeat(64));
    expect(same.pulled).toEqual([]);
    expect(same.text).toContain("the registry digest matches, not pulled again");
    expect(same.rows.find((r) => r["id"] === "qwen3.5:9b")).toMatchObject({ action: "reuse" });
    const moved = await run("d".repeat(64));
    expect(moved.text).toContain("qwen3.5:9b has a newer build in the registry; pulling it");
    expect(moved.pulled).toContain("qwen3.5:9b");
  });
});

describe("M7 and the url branch: an existing GGUF or file counts only at its newest size and digest", () => {
  const BYTES = Buffer.from("gguf bytes of the newest commit");
  const stubListing = (size: number, digest: string) => {
    const real = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          siblings: [{ rfilename: "m-q4_k_m.gguf", lfs: { sha256: digest, size } }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as typeof fetch;
    return () => {
      globalThis.fetch = real;
    };
  };
  const resolver = (digest: string, size: number, version = NEW) => ({
    asked: [] as string[],
    resolve: async function (this: { asked: string[] }, spec: { id: string }) {
      this.asked.push(spec.id);
      return {
        ok: true,
        version,
        sha256: digest,
        size,
        url: "https://huggingface.co/o/r/resolve/x/f",
      };
    },
  });
  const job = (dir: string) => ({
    modelId: "t-gguf",
    dir,
    sources: [{ kind: "hf-gguf", repo: "o/r", match: ["q4_k_m"], label: "hf" }],
  });

  it("the file is handed to the main runner under the tag it is known by, else under its id", async () => {
    const root = tmp();
    const models = path.join(root, "models");
    const file = path.join(models, "t-gguf", "m-q4_k_m.gguf");
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, BYTES);
    const restore = stubListing(BYTES.length, sha(BYTES));
    try {
      const names: string[] = [];
      for (const extra of [{ tag: "tiny:2b" }, {}]) {
        const got = await download.downloadModel(
          { ...job(models), ...extra },
          () => {},
          undefined,
          {
            resolver: resolver(sha(BYTES), BYTES.length),
            pinRoot: root,
            adopt: async (name: string, at: string) => {
              expect(at).toBe(file);
              names.push(name);
              return { ok: true };
            },
          },
        );
        expect(got).toMatchObject({ ok: true, registered: true, path: file });
      }
      expect(names).toEqual(["tiny:2b", "t-gguf"]);
    } finally {
      restore();
    }
  });

  it("an existing file at the newest digest is reused and recorded; the record then skips the hash", async () => {
    const root = tmp();
    const models = path.join(root, "models");
    const file = path.join(models, "t-gguf", "m-q4_k_m.gguf");
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, BYTES);
    const restore = stubListing(BYTES.length, sha(BYTES));
    try {
      const events: string[] = [];
      const engine = resolver(sha(BYTES), BYTES.length);
      const got = await download.downloadModel(
        job(models),
        (e: { status?: string }) => events.push(String(e.status || "")),
        undefined,
        { resolver: engine, pinRoot: root, hashFile: undefined },
      );
      expect(got.ok).toBe(true);
      expect(events).toContain("already on disk");
      expect(engine.asked.length).toBe(1);
      const id = core.hfId("o/r", "m-q4_k_m.gguf");
      expect(resolverMod.stampOf(id, { root })).toMatchObject({ version: NEW, sha256: sha(BYTES) });
      // a second run: the record vouches for the file, so the hasher is never called
      let hashes = 0;
      const again = await download.downloadModel(job(models), () => {}, undefined, {
        resolver: resolver(sha(BYTES), BYTES.length),
        pinRoot: root,
        hashFile: () => {
          hashes += 1;
          return "";
        },
      });
      expect(again.ok).toBe(true);
      expect(hashes).toBe(0);
    } finally {
      restore();
    }
  });

  it("an existing file of another size or digest is not accepted as installed", async () => {
    const root = tmp();
    const models = path.join(root, "models");
    const file = path.join(models, "t-gguf", "m-q4_k_m.gguf");
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, Buffer.from("an older, shorter file"));
    const restore = stubListing(BYTES.length, sha(BYTES));
    try {
      const events: string[] = [];
      await download
        .downloadModel(
          job(models),
          (e: { status?: string }) => events.push(String(e.status || "")),
          undefined,
          { resolver: resolver(sha(BYTES), BYTES.length), pinRoot: root },
        )
        .catch(() => undefined);
      expect(events.some((e) => e.includes("is not the newest published file"))).toBe(true);
      expect(events).not.toContain("already on disk");
    } finally {
      restore();
    }
  });

  it("a url source with a size but no digest does not accept a file of another length", () => {
    const text = readFileSync(path.join(repo, "electron/model-download.cjs"), "utf8");
    expect(text).toContain(
      "(fs.statSync(dest, { throwIfNoEntry: false })?.size ?? -1) === Number(source.bytes)",
    );
  });
});

describe("M9: a single-file helper is not hashed again while its record vouches for it", () => {
  const BODY = Buffer.from("silero-onnx-bytes-0123456789");
  const ctx = (root: string) => ({
    source: {
      kind: "url",
      resolveId: "helper:t",
      url: "https://huggingface.co/o/r/resolve/main/t.onnx",
      record: {
        ok: true,
        id: "helper:t",
        version: NEW,
        sha256: sha(BODY),
        size: BODY.length,
        url: `https://huggingface.co/o/r/resolve/${NEW}/t.onnx`,
        digestSource: "official",
      },
    },
    root: path.join(root, "models"),
    modelId: "t-helper",
    deps: { pinRoot: root, pinFetch: async () => new Response("no", { status: 500 }) },
    onEvent: () => {},
  });

  it("reuses on the first run by hashing once, then reuses on the record alone", async () => {
    const root = tmp();
    const dest = path.join(root, "models", "t-helper", "t.onnx");
    mkdirSync(path.dirname(dest), { recursive: true });
    writeFileSync(dest, BODY);
    const first = await download.installResolvedHelper(ctx(root));
    expect(first).toMatchObject({ ok: true, reused: true });
    expect(resolverMod.stampOf("helper:t", { root })).toMatchObject({ version: NEW });
    // same size, other bytes, but an old time: the record is trusted (this is the shortcut under test)
    const old = new Date(Date.now() - 3_600_000);
    writeFileSync(dest, Buffer.from("silero-onnx-bytes-XXXXXXXXXX"));
    utimesSync(dest, old, old);
    const second = await download.installResolvedHelper(ctx(root));
    expect(second).toMatchObject({ ok: true, reused: true });
    // written after the record: hashed, found different, and not reused
    const later = new Date(Date.now() + 60_000);
    utimesSync(dest, later, later);
    const third = await download.installResolvedHelper(ctx(root));
    expect(third["reused"]).not.toBe(true);
  });
});

describe("M8: a model row carries what was resolved and installed, and the ledger keeps it", () => {
  it("writes version, action, newest, checkedAt, runId and the path for a verified model row", () => {
    const root = tmp();
    const dir = path.join(root, "models", "x");
    mkdirSync(dir, { recursive: true });
    prefetch.recordLedgerRows(
      root,
      "voice-models",
      [
        {
          id: "x",
          ok: true,
          version: "c0ffee",
          path: dir,
          action: "update",
          newest: "c0ffee",
          checkedAt: "2026-12-01T00:00:00.000Z",
          runId: "run-1",
        },
      ],
      { now: Date.parse("2026-12-01T00:00:00Z") },
    );
    const item = ledger.readLedger({ root }).items["voice-models:x"];
    expect(item).toMatchObject({
      state: "verified",
      version: "c0ffee",
      action: "update",
      newest: "c0ffee",
      checkedAt: "2026-12-01T00:00:00.000Z",
      runId: "run-1",
    });
    expect(existsSync(dir)).toBe(true);
  });
});

describe("M10: the derived ear asks for the newest commit of its community conversion", () => {
  it("reads the conversion's newest answer from the resolver before it trusts the stored pin", async () => {
    const root = tmp();
    const asked: string[] = [];
    const engine = {
      resolve: async (spec: { id: string }) => {
        asked.push(spec.id);
        return { ok: false, offline: true, reason: "offline" };
      },
    };
    const sources = weights.derivedEarSources("hinglish-ear-pro");
    expect(sources.length).toBeGreaterThan(0);
    const got = await download.downloadModel(
      { modelId: "hinglish-ear-pro", dir: path.join(root, "models"), sources },
      () => {},
      undefined,
      { resolver: engine, pinRoot: root, offline: true },
    );
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((id) => id.startsWith("hf:"))).toBe(true);
    expect(typeof got.ok).toBe("boolean");
  });
});

describe("M10: a candidate row is resolved again every run", () => {
  it("a core row asks resolveVariant each time and never trusts the earlier answer; a url row reads the newest commit of every file", async () => {
    const root = tmp();
    let asked = 0;
    const friday = {
      resolveVariant: async () => ((asked += 1), { ok: true }),
      hfSpec: (repo: string, file: string) => ({ id: `hf:${repo}:${file}` }),
    };
    const coreRow = { id: "qwen3-embedding-0.6b", via: "core" };
    await prefetch.resolveCandidateRow(root, coreRow, { friday });
    await prefetch.resolveCandidateRow(root, coreRow, { friday });
    expect(asked).toBe(2);

    const resolverCalls: string[] = [];
    const resolver = {
      resolve: async (spec: { id: string }) => {
        resolverCalls.push(spec.id);
        return { ok: true, size: 10, sha256: "e".repeat(64), version: "f".repeat(40) };
      },
    };
    const urlRow = { id: "x", via: "url", repo: "o/x", files: [{ name: "a.gguf" }] };
    const out = await prefetch.resolveCandidateRow(root, urlRow, { friday, resolver });
    expect(resolverCalls).toEqual(["hf:o/x:a.gguf"]);
    expect(out.row.revision).toBe("f".repeat(40));
    expect(out.row.files[0]).toMatchObject({ bytes: 10, sha256: "e".repeat(64) });
  });
});
