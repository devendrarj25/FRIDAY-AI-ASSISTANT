/**
 * What keeps "always the latest, no pin" safe (SU5 mitigations M1-M7): the digest of the same official source is
 * compared after the download, every hop of a download is on the host allow-list over https, a first-seen hash
 * holds a version, an installer must carry the expected publisher's valid signature, a token goes to one host only,
 * and a `latest` alias or a prerelease is never what comes back. Fixtures only: no network, no real PowerShell.
 */
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
  mkdirSync,
  utimesSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
type Json = Record<string, unknown>;
type Download = {
  ok: boolean;
  path: string | null;
  sha256: string | null;
  digestSource: string;
  firstSeen: boolean;
  signer: string;
  reason: string | null;
};
const pr = require_("../../electron/pin-resolver.cjs") as {
  resolve: (spec: unknown, o?: Json) => Promise<Json & { ok: boolean; url: string | null }>;
  download: (resolved: Json, o?: Json) => Promise<Download>;
  recordInstall: (id: string, rec: Json, o?: Json) => boolean;
  verifyAuthenticode: (
    file: string,
    o?: Json,
  ) => Promise<{ ok: boolean; status: string; signer: string; reason: string }>;
  hostAllowed: (url: string, o?: Json) => boolean;
  audit: (event: Json, o?: Json) => boolean;
};

const roots: string[] = [];
const fresh = () => {
  const dir = mkdtempSync(join(tmpdir(), "pin-security-"));
  roots.push(dir);
  return dir;
};
afterEach(() => {
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
});
const sha = (buf: Buffer | string) => createHash("sha256").update(buf).digest("hex");
const H = (c: string) => c.repeat(64);

type Seen = { url: string; headers: Record<string, string> }[];
type Hop = { status?: number; location?: string; body?: Buffer; headers?: Record<string, string> };
/** A fetch that serves bytes per address, redirects included; it records every address it was asked for. */
function files(table: Record<string, Hop>, seen: Seen = []) {
  return async (url: string, init: { headers?: Record<string, string> } = {}) => {
    seen.push({ url, headers: { ...(init.headers || {}) } });
    const hop = table[url];
    if (!hop)
      return {
        ok: false,
        status: 404,
        url,
        headers: { get: () => null },
        arrayBuffer: async () => new ArrayBuffer(0),
      };
    const status = hop.status ?? 200;
    const headers: Record<string, string> = { ...(hop.headers || {}) };
    if (hop.location) headers["location"] = hop.location;
    if (hop.body) headers["content-length"] = String(hop.body.length);
    return {
      ok: status >= 200 && status < 300,
      status,
      url,
      headers: { get: (n: string) => headers[n.toLowerCase()] ?? null },
      arrayBuffer: async () => {
        const b = hop.body ?? Buffer.alloc(0);
        return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
      },
    };
  };
}

const URL_OK = "https://github.com/o/r/releases/download/v1.0.0/tool-1.0.0.zip";
const BYTES = Buffer.from("the bytes of tool 1.0.0");
const resolved = (over: Json = {}): Json => ({
  id: "Tool",
  ok: true,
  version: "1.0.0",
  tag: "v1.0.0",
  url: URL_OK,
  sha256: sha(BYTES),
  digestSource: "official",
  size: BYTES.length,
  ...over,
});

describe("the digest of the official source is compared after the download (M1)", () => {
  it("a matching file is kept and reports its digest source", async () => {
    const dest = join(fresh(), "tool.zip");
    const got = await pr.download(resolved(), {
      dest,
      root: fresh(),
      fetchImpl: files({ [URL_OK]: { body: BYTES } }),
    });
    expect(got.ok).toBe(true);
    expect(got.path).toBe(dest);
    expect(got.sha256).toBe(sha(BYTES));
    expect(got.digestSource).toBe("official");
    expect(got.firstSeen).toBe(false);
    expect(existsSync(dest)).toBe(true);
  });

  it("a digest mismatch deletes the file and fails", async () => {
    const dest = join(fresh(), "tool.zip");
    const got = await pr.download(resolved({ sha256: H("e"), size: 0 }), {
      dest,
      root: fresh(),
      fetchImpl: files({ [URL_OK]: { body: BYTES } }),
    });
    expect(got.ok).toBe(false);
    expect(got.reason).toMatch(/mismatch/i);
    expect(existsSync(dest)).toBe(false);
    expect(existsSync(`${dest}.part`)).toBe(false);
  });

  it("a size different from the one seen at resolve time is refused and deleted", async () => {
    const dest = join(fresh(), "tool.zip");
    const got = await pr.download(resolved({ size: BYTES.length + 5 }), {
      dest,
      root: fresh(),
      fetchImpl: files({ [URL_OK]: { body: BYTES } }),
    });
    expect(got.ok).toBe(false);
    expect(got.reason).toMatch(/size/i);
    expect(existsSync(dest)).toBe(false);
  });

  it("a git blob recorded at resolve time is checked as well", async () => {
    const blob = createHash("sha1")
      .update(Buffer.concat([Buffer.from(`blob ${BYTES.length}\0`), BYTES]))
      .digest("hex");
    const ok = await pr.download(resolved({ sha256: null, digestSource: "none", gitBlob: blob }), {
      dest: join(fresh(), "a.bin"),
      root: fresh(),
      fetchImpl: files({ [URL_OK]: { body: BYTES } }),
    });
    expect(ok.ok).toBe(true);
    const dest = join(fresh(), "b.bin");
    const bad = await pr.download(
      resolved({ sha256: null, digestSource: "none", gitBlob: "0".repeat(40) }),
      { dest, root: fresh(), fetchImpl: files({ [URL_OK]: { body: BYTES } }) },
    );
    expect(bad.ok).toBe(false);
    expect(bad.reason).toMatch(/git blob/i);
    expect(existsSync(dest)).toBe(false);
  });
});

describe("a host allow-list on every hop, https only (M2)", () => {
  it("a redirect to a host off the allow-list is refused before any request goes there", async () => {
    const seen: Seen = [];
    const dest = join(fresh(), "tool.zip");
    const got = await pr.download(resolved(), {
      dest,
      root: fresh(),
      fetchImpl: files(
        {
          [URL_OK]: { status: 302, location: "https://evil.example.net/tool-1.0.0.zip" },
          "https://evil.example.net/tool-1.0.0.zip": { body: BYTES },
        },
        seen,
      ),
    });
    expect(got.ok).toBe(false);
    expect(got.reason).toMatch(/allow|evil\.example\.net/i);
    expect(seen.map((r) => r.url)).toEqual([URL_OK]);
    expect(existsSync(dest)).toBe(false);
  });

  it("a redirect between allow-listed hosts (github.com to objects.githubusercontent.com) is followed", async () => {
    const cdn = "https://objects.githubusercontent.com/github-production-release-asset/1/tool.zip";
    const got = await pr.download(resolved(), {
      dest: join(fresh(), "tool.zip"),
      root: fresh(),
      fetchImpl: files({ [URL_OK]: { status: 302, location: cdn }, [cdn]: { body: BYTES } }),
    });
    expect(got.ok).toBe(true);
  });

  it("an https address that redirects to http is refused", async () => {
    const got = await pr.download(resolved(), {
      dest: join(fresh(), "tool.zip"),
      root: fresh(),
      fetchImpl: files({
        [URL_OK]: {
          status: 301,
          location: "http://github.com/o/r/releases/download/v1.0.0/tool-1.0.0.zip",
        },
      }),
    });
    expect(got.ok).toBe(false);
    expect(got.reason).toMatch(/https/i);
  });

  it("a plain http address, an address with credentials and an unlisted host are never fetched", async () => {
    const seen: Seen = [];
    const withCredentials = [
      "https://user:pass",
      "github.com/o/r/releases/download/v1.0.0/tool.zip",
    ];
    for (const url of [
      "http://github.com/o/r/releases/download/v1.0.0/tool-1.0.0.zip",
      withCredentials.join("@"),
      "https://unlisted.example.org/tool.zip",
    ]) {
      const got = await pr.download(resolved({ url }), {
        dest: join(fresh(), "t.zip"),
        root: fresh(),
        fetchImpl: files({ [url]: { body: BYTES } }, seen),
      });
      expect(got.ok, url).toBe(false);
    }
    expect(seen).toHaveLength(0);
  });

  it("a spec may allow one more host for its own downloads, nobody else", async () => {
    const url = "https://dl.vendor-extra.example/tool.zip";
    expect(pr.hostAllowed(url)).toBe(false);
    expect(pr.hostAllowed(url, { extraHosts: ["dl.vendor-extra.example"] })).toBe(true);
    const got = await pr.download(resolved({ url, hosts: ["dl.vendor-extra.example"] }), {
      dest: join(fresh(), "t.zip"),
      root: fresh(),
      fetchImpl: files({ [url]: { body: BYTES } }),
    });
    expect(got.ok).toBe(true);
  });

  it("hostAllowed knows the hosts the official sources send a download to", () => {
    for (const url of [
      "https://github.com/o/r/releases/download/v1/a.zip",
      "https://objects.githubusercontent.com/x",
      "https://release-assets.githubusercontent.com/x",
      "https://raw.githubusercontent.com/o/r/abc/x",
      "https://us.aws.cdn.hf.co/repos/aa/bb",
      "https://huggingface.co/o/r/resolve/abc/x",
      "https://download.visualstudio.microsoft.com/download/pr/x/vc_redist.x64.exe",
      "https://nodejs.org/dist/v22.23.5/node-v22.23.5-win-x64.zip",
      "https://www.python.org/ftp/python/3.14.10/python-3.14.10-amd64.zip",
      "https://api.adoptium.net/v3/assets/latest/21/hotspot",
      "https://sdk.lunarg.com/sdk/download/1.4.363.1/windows/vulkansdk-windows-X64-1.4.363.1.exe",
      "https://vulkan.lunarg.com/sdk/latest/windows.json",
      "https://download.documentfoundation.org/libreoffice/stable/",
      "https://www.gyan.dev/ffmpeg/builds/release-version",
      "https://developer.download.nvidia.com/compute/cuda/redist/redistrib_13.5.0.json",
      "https://pypi.org/pypi/foo/json",
      "https://files.pythonhosted.org/packages/aa/bb/x.whl",
      "https://registry.npmjs.org/electron",
    ])
      expect(pr.hostAllowed(url), url).toBe(true);
    for (const url of [
      "http://github.com/x",
      "https://github.com.evil.example/x",
      "ftp://nodejs.org/x",
      "not a url",
    ])
      expect(pr.hostAllowed(url), url).toBe(false);
  });
});

describe("no official digest: the first-seen hash holds a version (M4, D6)", () => {
  // Nothing published: only an installable row that names its signer may be taken, and only with a verified signature.
  const noDigest = (over: Json = {}) =>
    resolved({
      sha256: null,
      digestSource: "none",
      size: 0,
      installable: true,
      publisher: "Test Corp",
      ...over,
    });
  const signed = async () => ({
    ok: true,
    signer: "CN=Test Corp",
    status: "Valid",
    reason: "Valid",
  });

  it("the first download of a version is accepted and reported as first seen", async () => {
    const got = await pr.download(noDigest(), {
      dest: join(fresh(), "t.zip"),
      root: fresh(),
      verifySignature: signed,
      fetchImpl: files({ [URL_OK]: { body: BYTES } }),
    });
    expect(got.ok).toBe(true);
    expect(got.firstSeen).toBe(true);
    expect(got.digestSource).toBe("first-seen");
    expect(got.sha256).toBe(sha(BYTES));
  });

  it("the final rename is retried when the antivirus holds the staged file (EPERM twice, then it works)", async () => {
    const real = await import("node:fs");
    let failures = 0;
    const fsApi = {
      ...real,
      renameSync: (from: string, to: string) => {
        if (failures < 2) {
          failures += 1;
          throw Object.assign(new Error("held"), { code: "EPERM" });
        }
        return real.renameSync(from, to);
      },
    };
    const dest = join(fresh(), "t.zip");
    const got = await pr.download(noDigest(), {
      dest,
      root: fresh(),
      verifySignature: signed,
      fsApi,
      fetchImpl: files({ [URL_OK]: { body: BYTES } }),
    });
    expect(got.ok).toBe(true);
    expect(failures).toBe(2);
    expect(existsSync(dest)).toBe(true);
  });

  it("is refused when the row is not installable, names no signer, or the signature cannot be verified", async () => {
    const seen: Seen = [];
    for (const [label, row, extra] of [
      ["not installable", noDigest({ installable: false }), { verifySignature: signed }],
      ["no publisher", noDigest({ publisher: null }), { verifySignature: signed }],
      ["not verified here", noDigest(), { platform: "linux" }],
      [
        "wrong signer",
        noDigest(),
        { verifySignature: async () => ({ ok: false, signer: "CN=Other", reason: "wrong" }) },
      ],
    ] as [string, Json, Json][]) {
      const dest = join(fresh(), "t.zip");
      const got = await pr.download(row, {
        dest,
        root: fresh(),
        fetchImpl: files({ [URL_OK]: { body: BYTES } }, seen),
        ...extra,
      });
      expect(got.ok, label).toBe(false);
      expect(existsSync(dest), label).toBe(false);
    }
  });

  it("an exe row with no digest source is never installed from first-seen alone", async () => {
    const rows = {
      rows: {
        "Bare Exe": {
          home: "machine",
          sources: [
            { kind: "json-path", url: "https://nodejs.org/dist/index.json", path: "$[0].version" },
          ],
          download: {
            urlTemplate: "https://github.com/o/r/releases/download/v{version}/setup-{version}.exe",
            archive: "exe",
          },
          silentInstall: "setup.exe /S",
          signer: "Test Corp",
        },
      },
    };
    const fetchImpl = async (url: string) => ({
      ok: true,
      status: 200,
      url,
      headers: { get: () => null },
      text: async () => JSON.stringify([{ version: "v1.2.3" }]),
      arrayBuffer: async () => BYTES,
    });
    const got = await pr.resolve("Bare Exe", { root: fresh(), toolSources: rows, fetchImpl });
    expect(got.ok).toBe(true);
    expect(got["installable"]).toBe(false);
    const dest = join(fresh(), "setup.exe");
    const dl = await pr.download(got, { dest, root: fresh(), fetchImpl: files({}) });
    expect(dl.ok).toBe(false);
    expect(existsSync(dest)).toBe(false);
  });

  it("a different hash for the same version is deleted and fails", async () => {
    const root = fresh();
    pr.recordInstall("Tool", { version: "1.0.0", sha256: H("a"), path: "p" }, { root });
    const dest = join(fresh(), "t.zip");
    const got = await pr.download(noDigest(), {
      dest,
      root,
      fetchImpl: files({ [URL_OK]: { body: BYTES } }),
    });
    expect(got.ok).toBe(false);
    expect(got.reason).toMatch(/first-seen|differs|same version/i);
    expect(existsSync(dest)).toBe(false);
  });

  it("the same hash for the same version is fine, and a new version starts a new first-seen", async () => {
    const root = fresh();
    pr.recordInstall("Tool", { version: "1.0.0", sha256: sha(BYTES), path: "p" }, { root });
    const same = await pr.download(noDigest(), {
      dest: join(fresh(), "t.zip"),
      root,
      verifySignature: signed,
      fetchImpl: files({ [URL_OK]: { body: BYTES } }),
    });
    expect(same.ok).toBe(true);
    const next = "https://github.com/o/r/releases/download/v1.1.0/tool-1.1.0.zip";
    const newer = await pr.download(noDigest({ version: "1.1.0", tag: "v1.1.0", url: next }), {
      dest: join(fresh(), "t2.zip"),
      root,
      verifySignature: signed,
      fetchImpl: files({ [next]: { body: Buffer.from("other bytes") } }),
    });
    expect(newer.ok).toBe(true);
    expect(newer.firstSeen).toBe(true);
  });
});

describe("the final path never holds unverified bytes, and a download is bounded", () => {
  it("a check that throws after the fetch leaves no file at dest and no staging file beside it", async () => {
    const dir = fresh();
    const dest = join(dir, "tool.exe");
    const got = await pr.download(resolved({ publisher: "Test Corp" }), {
      dest,
      root: fresh(),
      verifySignature: async () => {
        throw new Error("the verifier crashed");
      },
      fetchImpl: files({ [URL_OK]: { body: BYTES } }),
    });
    expect(got.ok).toBe(false);
    expect(existsSync(dest)).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("while the verifier runs the bytes are at a staging name, never at dest", async () => {
    const dir = fresh();
    const dest = join(dir, "tool.exe");
    let seenAtDest: boolean | null = null;
    let names: string[] = [];
    await pr.download(resolved({ publisher: "Test Corp" }), {
      dest,
      root: fresh(),
      verifySignature: async () => {
        seenAtDest = existsSync(dest);
        names = readdirSync(dir);
        return { ok: true, signer: "CN=Test Corp" };
      },
      fetchImpl: files({ [URL_OK]: { body: BYTES } }),
    });
    expect(seenAtDest).toBe(false);
    expect(names).toHaveLength(1);
    expect(names[0]).toMatch(/^\.pin-.*tool\.exe$/);
    expect(readdirSync(dir)).toEqual(["tool.exe"]);
  });

  it("without a known size the body is capped: a long announcement or a long body is refused", async () => {
    const dir = fresh();
    const small = { maxBytes: 10, size: 0, sha256: null, digestSource: "none" };
    const announced = await pr.download(resolved({ ...small, installable: true, publisher: "T" }), {
      dest: join(dir, "a.bin"),
      root: fresh(),
      verifySignature: async () => ({ ok: true, signer: "T" }),
      fetchImpl: files({ [URL_OK]: { body: BYTES } }),
    });
    expect(announced.ok).toBe(false);
    expect(announced.reason).toMatch(/limit|bytes/);
    const liar = await pr.download(resolved({ ...small, installable: true, publisher: "T" }), {
      dest: join(dir, "b.bin"),
      root: fresh(),
      verifySignature: async () => ({ ok: true, signer: "T" }),
      fetchImpl: async (url: string) => ({
        ok: true,
        status: 200,
        url,
        headers: { get: () => null },
        arrayBuffer: async () => new Uint8Array(500).buffer,
      }),
    });
    expect(liar.ok).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("a redirect may not leave the first host's family (github.com to another allow-listed host)", async () => {
    const other = "https://nodejs.org/dist/v1/tool.zip";
    const seen: Seen = [];
    const got = await pr.download(resolved(), {
      dest: join(fresh(), "t.zip"),
      root: fresh(),
      fetchImpl: files(
        { [URL_OK]: { status: 302, location: other }, [other]: { body: BYTES } },
        seen,
      ),
    });
    expect(got.ok).toBe(false);
    expect(got.reason).toMatch(/allow-list/);
    expect(seen.map((r) => r.url)).toEqual([URL_OK]);
  });
});

describe("Authenticode: the expected publisher's valid signature (M3)", () => {
  const script = (status: string, subject: string) => () =>
    `${status}|${subject}|${"A".repeat(40)}`;

  it("a Valid signature from the expected publisher passes", async () => {
    const got = await pr.verifyAuthenticode("C:/t/setup.exe", {
      publisher: "Python Software Foundation",
      platform: "win32",
      run: script("Valid", "CN=Python Software Foundation, O=Python Software Foundation, C=US"),
    });
    expect(got.ok).toBe(true);
    expect(got.status).toBe("Valid");
    expect(got.signer).toContain("Python Software Foundation");
  });

  it("the official OllamaSetup.exe signer (the owner's Windows run) is the publisher config/local-runners.json expects, by whole name", async () => {
    const runners = require_("../../config/local-runners.json") as {
      runners: Array<{
        id: string;
        source?: { verify?: { authenticode?: { publisher?: string } } };
      }>;
    };
    const publisher = String(
      runners.runners.find((r) => r.id === "ollama")?.source?.verify?.authenticode?.publisher,
    );
    // The subject Get-AuthenticodeSignature printed for the official installer on the owner's PC.
    const official =
      "CN=Ollama Inc., O=Ollama Inc., L=Toronto, S=Ontario, C=CA, SERIALNUMBER=2713355, OID.2.5.4.15=Private Organization, OID.1.3.6.1.4.1.311.60.2.1.2=Ontario, OID.1.3.6.1.4.1.311.60.2.1.3=CA";
    const good = await pr.verifyAuthenticode("C:/t/OllamaSetup.exe", {
      publisher,
      platform: "win32",
      run: script("Valid", official),
    });
    expect(good).toMatchObject({ ok: true, status: "Valid" });
    // Still strict: a part of the name, a longer name, a name only in another field, or an invalid signature is refused.
    for (const [status, subject] of [
      ["Valid", "CN=Ollama, O=Ollama"],
      ["Valid", "CN=Ollama Inc. Updates Ltd, O=Ollama Inc. Updates Ltd"],
      ["Valid", "CN=Someone, O=Someone, L=Ollama Inc."],
      ["HashMismatch", official],
      ["NotSigned", ""],
    ] as Array<[string, string]>) {
      const got = await pr.verifyAuthenticode("C:/t/OllamaSetup.exe", {
        publisher,
        platform: "win32",
        run: script(status, subject),
      });
      expect(got.ok, `${status} ${subject}`).toBe(false);
    }
  });

  it("a Valid signature from another publisher is refused", async () => {
    const got = await pr.verifyAuthenticode("C:/t/setup.exe", {
      publisher: "Python Software Foundation",
      platform: "win32",
      run: script("Valid", "CN=Totally Legit Software Ltd, C=XX"),
    });
    expect(got.ok).toBe(false);
    expect(got.reason).toMatch(/publisher|Totally Legit/i);
  });

  it("NotSigned, HashMismatch and a failing PowerShell are refused", async () => {
    for (const run of [
      script("NotSigned", ""),
      script("HashMismatch", "CN=Python Software Foundation"),
      () => {
        throw new Error("powershell is missing");
      },
    ]) {
      const got = await pr.verifyAuthenticode("C:/t/setup.exe", {
        publisher: "Python Software Foundation",
        platform: "win32",
        run,
      });
      expect(got.ok).toBe(false);
    }
  });

  it("off Windows nothing is run: the answer is unverified on this OS", async () => {
    let ran = false;
    const got = await pr.verifyAuthenticode("/tmp/setup.exe", {
      publisher: "Python Software Foundation",
      platform: "linux",
      run: () => {
        ran = true;
        return "Valid|CN=x|0";
      },
    });
    expect(ran).toBe(false);
    expect(got.ok).toBe(false);
    expect(got.reason).toBe("unverified on this OS");
  });

  it("download deletes an installer whose signer is wrong, and keeps one whose signer is right", async () => {
    const spec = { publisher: "Ollama Inc." };
    const run = (subject: string) => () => `Valid|${subject}|${"B".repeat(40)}`;
    const wrong = join(fresh(), "a.exe");
    const bad = await pr.download(resolved(spec), {
      dest: wrong,
      root: fresh(),
      platform: "win32",
      run: run("CN=Someone Else"),
      fetchImpl: files({ [URL_OK]: { body: BYTES } }),
    });
    expect(bad.ok).toBe(false);
    expect(bad.reason).toMatch(/publisher|signature/i);
    expect(existsSync(wrong)).toBe(false);
    const rightDest = join(fresh(), "b.exe");
    const good = await pr.download(resolved(spec), {
      dest: rightDest,
      root: fresh(),
      platform: "win32",
      run: run("CN=Ollama Inc., O=Ollama Inc."),
      fetchImpl: files({ [URL_OK]: { body: BYTES } }),
    });
    expect(good.ok).toBe(true);
    expect(good.signer).toContain("Ollama Inc.");
    expect(existsSync(rightDest)).toBe(true);
  });

  it("on Linux an installer is kept (it is never run) and its signer says unverified", async () => {
    const got = await pr.download(resolved({ publisher: "Ollama Inc." }), {
      dest: join(fresh(), "c.exe"),
      root: fresh(),
      platform: "linux",
      fetchImpl: files({ [URL_OK]: { body: BYTES } }),
    });
    expect(got.ok).toBe(true);
    expect(got.signer).toBe("unverified on this OS");
  });
});

describe("what a resolve may hand back (M5)", () => {
  const net = (routes: Record<string, unknown>) => async (url: string) => {
    const body = routes[url];
    return {
      ok: body !== undefined,
      status: body !== undefined ? 200 : 404,
      url,
      headers: { get: () => null },
      text: async () => (typeof body === "string" ? body : JSON.stringify(body ?? "")),
    };
  };
  const LIST = "https://api.github.com/repos/o/r/releases?per_page=30";
  const asset = (tag: string) => ({
    name: `tool-${tag}.zip`,
    state: "uploaded",
    size: 10,
    digest: `sha256:${H("1")}`,
    browser_download_url: `https://github.com/o/r/releases/download/${tag}/tool-${tag}.zip`,
  });
  const rel = (tag: string, extra: Json = {}) => ({
    tag_name: tag,
    draft: false,
    prerelease: false,
    assets: [asset(tag)],
    ...extra,
  });
  const spec = {
    id: "T",
    sources: [{ kind: "github-releases", repo: "o/r", asset: "^tool-{tag}\\.zip$" }],
  };

  it("drafts, prereleases and rc, alpha, beta, dev, nightly tags are skipped", async () => {
    const got = await pr.resolve(spec, {
      root: fresh(),
      fetchImpl: net({
        [LIST]: [
          rel("v9.0.0", { draft: true }),
          rel("v8.0.0", { prerelease: true }),
          rel("v7.0.0-rc1"),
          rel("v6.0.0-alpha.2"),
          rel("v5.0.0-beta"),
          rel("v4.0.0-dev"),
          rel("v3.0.0-nightly.20261204"),
          rel("v2.0.0"),
          rel("v1.0.0"),
        ],
      }),
    });
    expect(got.ok).toBe(true);
    expect(got["version"]).toBe("2.0.0");
  });

  it("only prereleases and drafts: no answer rather than a prerelease", async () => {
    const got = await pr.resolve(spec, {
      root: fresh(),
      fetchImpl: net({
        [LIST]: [rel("v2.0.0", { prerelease: true }), rel("v1.0.0", { draft: true })],
      }),
    });
    expect(got.ok).toBe(false);
  });

  it("a PyPI yanked file is never chosen", async () => {
    const got = await pr.resolve(
      { id: "foo", sources: [{ kind: "pypi-wheel", name: "foo" }] },
      {
        root: fresh(),
        fetchImpl: net({
          "https://pypi.org/pypi/foo/json": {
            info: { version: "2.0.0" },
            releases: {
              "2.0.0": [
                {
                  filename: "foo-2.0.0-py3-none-any.whl",
                  url: "https://files.pythonhosted.org/packages/a/foo-2.0.0-py3-none-any.whl",
                  yanked: true,
                  digests: { sha256: H("2") },
                },
              ],
            },
          },
        }),
      },
    );
    expect(got.ok).toBe(false);
  });

  it("a latest alias address is never returned, from a feed or from a template", async () => {
    const alias = "https://github.com/o/r/releases/latest/download/tool.zip";
    const feed = await pr.resolve(
      { id: "A", sources: [{ kind: "github-releases", repo: "o/r" }] },
      {
        root: fresh(),
        fetchImpl: net({
          [LIST]: [
            {
              tag_name: "v1.0.0",
              draft: false,
              prerelease: false,
              assets: [
                {
                  name: "tool.zip",
                  state: "uploaded",
                  size: 1,
                  digest: `sha256:${H("1")}`,
                  browser_download_url: alias,
                },
              ],
            },
          ],
        }),
      },
    );
    expect(feed.url).not.toBe(alias);
    expect(feed.url ?? "").not.toMatch(/\/latest\//);
    const templated = await pr.resolve(
      {
        id: "B",
        sources: [
          { kind: "json-path", url: "https://nodejs.org/dist/index.json", path: "$[0].version" },
        ],
        download: {
          urlTemplate: "https://github.com/o/r/releases/latest/download/tool-{version}.zip",
        },
      },
      {
        root: fresh(),
        fetchImpl: net({ "https://nodejs.org/dist/index.json": [{ version: "v1.2.3" }] }),
      },
    );
    expect(templated.url ?? "").not.toMatch(/\/latest\//);
    const moving = await pr.download(
      resolved({ url: "https://huggingface.co/o/r/resolve/main/model.bin" }),
      { dest: join(fresh(), "m.bin"), root: fresh(), fetchImpl: files({}) },
    );
    expect(moving.ok).toBe(false);
    expect(moving.reason).toMatch(/alias|latest|moving/i);
  });

  it("a source whose file lives on a host off the allow-list gives no answer", async () => {
    const got = await pr.resolve(
      {
        id: "C",
        sources: [{ kind: "github-releases", repo: "o/r", asset: "^tool\\.zip$" }],
      },
      {
        root: fresh(),
        fetchImpl: net({
          [LIST]: [
            {
              tag_name: "v1.0.0",
              draft: false,
              prerelease: false,
              assets: [
                {
                  name: "tool.zip",
                  state: "uploaded",
                  size: 1,
                  digest: `sha256:${H("1")}`,
                  browser_download_url: "https://evil.example.net/tool.zip",
                },
              ],
            },
          ],
        }),
      },
    );
    expect(got.ok).toBe(false);
  });
});

describe("the token and the audit trail (M7)", () => {
  // Built at run time so no secret scanner sees a token-shaped literal in the repository.
  const token = ["gh", "p_", "Z".repeat(36)].join("");
  const LIST = "https://api.github.com/repos/o/r/releases?per_page=30";
  const body = [
    {
      tag_name: "v1.0.0",
      draft: false,
      prerelease: false,
      assets: [
        {
          name: "tool-v1.0.0.zip",
          state: "uploaded",
          size: BYTES.length,
          digest: `sha256:${sha(BYTES)}`,
          browser_download_url: URL_OK.replace("tool-1.0.0.zip", "tool-v1.0.0.zip"),
        },
      ],
    },
  ];
  const spec = {
    id: "T",
    sources: [{ kind: "github-releases", repo: "o/r", asset: "^tool-{tag}\\.zip$" }],
  };

  it("no GITHUB_TOKEN is ever read or sent: every request is anonymous and nothing secret reaches a file", async () => {
    const root = fresh();
    const seen: Seen = [];
    const fetchImpl = async (url: string, init: { headers?: Record<string, string> } = {}) => {
      seen.push({ url, headers: { ...(init.headers || {}) } });
      const text =
        url === LIST
          ? JSON.stringify(body)
          : url.includes("pypi.org")
            ? JSON.stringify({ info: { version: "1.0.0" }, releases: {} })
            : "";
      return { ok: true, status: 200, url, headers: { get: () => null }, text: async () => text };
    };
    const got = await pr.resolve(spec, { root, fetchImpl, env: { GITHUB_TOKEN: token } });
    await pr.resolve(
      { id: "P", sources: [{ kind: "pypi-wheel", name: "foo" }] },
      { root, fetchImpl, env: { GITHUB_TOKEN: token } },
    );
    pr.recordInstall("T", { version: "1.0.0", sha256: sha(BYTES), path: "p" }, { root });
    await pr.download(got, {
      dest: join(fresh(), "t.zip"),
      root,
      env: { GITHUB_TOKEN: token },
      fetchImpl: files({ [got.url as string]: { body: BYTES } }, seen),
    });
    expect(seen.some((r) => r.url.startsWith("https://api.github.com/"))).toBe(true);
    for (const r of seen) {
      expect(JSON.stringify(r.headers), r.url).not.toContain(token);
      expect(
        Object.keys(r.headers).map((k) => k.toLowerCase()),
        r.url,
      ).not.toContain("authorization");
    }
    for (const rel of ["cache/resolved.json", "cache/pin-stamps.json", "logs/pin-resolver.jsonl"]) {
      const file = join(root, ...rel.split("/"));
      expect(existsSync(file), rel).toBe(true);
      expect(readFileSync(file, "utf8"), rel).not.toContain(token);
    }
  });

  it("every resolve and every download leaves one audit line with the url, digest, signer and result", async () => {
    const root = fresh();
    const got = await pr.resolve(spec, {
      root,
      fetchImpl: async (url: string) => ({
        ok: true,
        status: 200,
        url,
        headers: { get: () => null },
        text: async () => JSON.stringify(body),
      }),
    });
    await pr.download(got, {
      dest: join(fresh(), "t.zip"),
      root,
      fetchImpl: files({ [got.url as string]: { body: BYTES } }),
    });
    const lines = readFileSync(join(root, "logs", "pin-resolver.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(lines.map((l) => l.event)).toEqual(["resolve", "download"]);
    expect(lines[0]).toMatchObject({ id: "T", result: "ok" });
    expect(lines[1]).toMatchObject({ id: "T", result: "ok", sha256: sha(BYTES) });
    expect(lines[1].url).toBe(got.url);
  });

  it("the log rotates once at 2 MB and keeps writing", () => {
    const root = fresh();
    mkdirSync(join(root, "logs"), { recursive: true });
    writeFileSync(join(root, "logs", "pin-resolver.jsonl"), "x".repeat(2 * 1024 * 1024 + 10));
    expect(pr.audit({ event: "resolve", id: "T", result: "ok" }, { root })).toBe(true);
    expect(existsSync(join(root, "logs", "pin-resolver.1.jsonl"))).toBe(true);
    expect(readFileSync(join(root, "logs", "pin-resolver.jsonl"), "utf8")).toContain(
      '"event":"resolve"',
    );
  });

  it("an event that carries a token field or the token value is scrubbed", () => {
    const root = fresh();
    pr.audit(
      { event: "resolve", id: "T", authorization: `Bearer ${token}`, note: `with ${token}` },
      { root, env: { GITHUB_TOKEN: token } },
    );
    const text = readFileSync(join(root, "logs", "pin-resolver.jsonl"), "utf8");
    expect(text).not.toContain(token);
    expect(text).not.toMatch(/authorization/i);
  });
});

describe("a good file already at the destination survives a refused download", () => {
  it("a digest mismatch leaves the file that was there (a caller may pass the installed path)", async () => {
    const dir = fresh();
    const dest = join(dir, "tool.zip");
    writeFileSync(dest, "the installed copy that must survive");
    const got = await pr.download(resolved({ sha256: H("e"), size: 0 }), {
      dest,
      root: fresh(),
      fetchImpl: files({ [URL_OK]: { body: BYTES } }),
    });
    expect(got.ok).toBe(false);
    expect(readFileSync(dest, "utf8")).toBe("the installed copy that must survive");
    expect(existsSync(`${dest}.part`)).toBe(false);
  });

  it("a size or git blob refusal leaves it too, and a good download replaces it", async () => {
    const dest = join(fresh(), "tool.zip");
    writeFileSync(dest, "old");
    const bad = await pr.download(resolved({ size: BYTES.length + 1 }), {
      dest,
      root: fresh(),
      fetchImpl: files({ [URL_OK]: { body: BYTES } }),
    });
    expect(bad.ok).toBe(false);
    expect(readFileSync(dest, "utf8")).toBe("old");
    const good = await pr.download(resolved(), {
      dest,
      root: fresh(),
      fetchImpl: files({ [URL_OK]: { body: BYTES } }),
    });
    expect(good.ok).toBe(true);
    expect(readFileSync(dest)).toEqual(BYTES);
  });
});

describe("the publisher must be the certificate's CN or O, not a part of it", () => {
  const run = (subject: string) => () => `Valid|${subject}|${"C".repeat(40)}`;
  const check = (subject: string) =>
    pr.verifyAuthenticode("C:/t/a.exe", {
      publisher: "Python Software Foundation",
      platform: "win32",
      run: run(subject),
    });

  it("a look-alike that merely contains the name is refused", async () => {
    for (const subject of [
      "CN=Python Software Foundation Fake Ltd, C=XX",
      "CN=Not Python Software Foundation",
      "CN=Evil, O=Python Software Foundation Impostors",
    ])
      expect((await check(subject)).ok, subject).toBe(false);
  });

  it("the CN or the O equal to the publisher passes, in any case", async () => {
    expect((await check("CN=python software foundation, C=US")).ok).toBe(true);
    expect((await check("CN=Some Signing Key, O=Python Software Foundation, C=US")).ok).toBe(true);
    expect((await check('CN="Python Software Foundation", C=US')).ok).toBe(true);
  });
});

describe("Authenticode: a signer with an umlaut is read whatever code page the console used", () => {
  const publisher = "Universit\u00e4t Mannheim";
  const check = (subject: string, extra: { onScript?: (s: string) => void } = {}) =>
    pr.verifyAuthenticode("C:/t/tesseract.exe", {
      publisher,
      platform: "win32",
      run: (script: string) => {
        extra.onScript?.(script);
        return `Valid|${subject}|${"D".repeat(40)}`;
      },
    });

  it("PowerShell is told to write UTF-8 without a byte-order mark before it prints the subject", async () => {
    let script = "";
    await check("CN=Universit\u00e4t Mannheim, C=DE", { onScript: (s) => (script = s) });
    expect(script).toContain("[Console]::OutputEncoding");
    expect(script).toMatch(/UTF8Encoding\]::new\(\$false\)/);
    expect(script.indexOf("OutputEncoding")).toBeLessThan(
      script.indexOf("Get-AuthenticodeSignature"),
    );
  });

  it("the exact name, a decomposed umlaut and another case all match", async () => {
    expect((await check("CN=Universit\u00e4t Mannheim, C=DE")).ok).toBe(true);
    expect((await check("CN=Universita\u0308t Mannheim, C=DE")).ok).toBe(true);
    expect((await check('CN="UNIVERSIT\u00c4T MANNHEIM", C=DE')).ok).toBe(true);
    expect((await check("CN=Some Key, O=Universit\u00e4t Mannheim, C=DE")).ok).toBe(true);
  });

  it("a literal U+FFFD in the subject is refused: UTF-8 is forced, so a lost letter is no longer read as the umlaut", async () => {
    expect((await check("CN=Universit\ufffdt Mannheim, C=DE")).ok).toBe(false);
    expect((await check("CN=Some Key, O=Universit\ufffdt Mannheim, C=DE")).ok).toBe(false);
    expect((await check("CN=\ufffd, C=DE")).ok).toBe(false);
  });

  it("fakes, partial names and a lost character in the wrong place are refused", async () => {
    for (const subject of [
      "CN=Universitat Mannheim Fake, C=DE",
      "CN=Universit\u00e4t Mannheim Fake, C=DE",
      "CN=Universit\ufffdt Mannheim Fake, C=DE",
      "CN=Universit\ufffd\ufffdt Mannheim, C=DE",
      "CN=Univ\ufffdrsit\u00e4t Mannheim, C=DE",
      "CN=Universit, C=DE",
      "CN=Mannheim, C=DE",
      "CN=Universit\u00e4t, C=DE",
      // plain ASCII spelling is another name: it is not folded onto the umlaut one
      "CN=Universitat Mannheim, C=DE",
    ])
      expect((await check(subject)).ok, subject).toBe(false);
  });
});

describe("Authenticode path handling and the aliases that never pass", () => {
  it("the file name travels in an environment variable, so a quote that PowerShell honours cannot end the string", async () => {
    const file = "C:/t/it\u2019;x;\u2019s.exe";
    let script = "";
    let env: Record<string, string> = {};
    await pr.verifyAuthenticode(file, {
      publisher: "P",
      platform: "win32",
      run: (sc: string, e: Record<string, string>) => {
        script = sc;
        env = e;
        return "Valid|CN=P|AA";
      },
    });
    expect(script).toContain("$env:FRIDAY_SIG");
    expect(script).not.toContain("x;");
    expect(env["FRIDAY_SIG"]).toBe(file);
  });

  it("aka.ms and go.microsoft.com/fwlink are redirectors, not one version", () => {
    const alias = (
      require_("../../electron/pin-resolver.cjs") as { isAliasUrl: (u: string) => boolean }
    ).isAliasUrl;
    expect(alias("https://aka.ms/vs/17/release/vc_redist.x64.exe")).toBe(true);
    expect(alias("https://go.microsoft.com/fwlink/?linkid=1")).toBe(true);
    expect(
      alias("https://download.visualstudio.microsoft.com/download/pr/x/vc_redist.x64.exe"),
    ).toBe(false);
  });
});

describe("the stores take turns and say when a write failed", () => {
  it("four processes recording stamps at once lose none", () => {
    const root = fresh();
    const script = `const p=require(${JSON.stringify(join(process.cwd(), "electron", "pin-resolver.cjs"))});
      const n=process.argv[1]; let ok=true;
      for(let i=0;i<8;i++) ok=p.recordInstall('T'+n+'-'+i,{version:'1.0.'+i,sha256:'${H("a")}',path:'p'},{root:${JSON.stringify(root)}})&&ok;
      process.exit(ok?0:1)`;
    const children = [0, 1, 2, 3].map((n) =>
      spawnSync(process.execPath, ["-e", script, String(n)], { encoding: "utf8" }),
    );
    expect(children.map((c) => c.status)).toEqual([0, 0, 0, 0]);
    const doc = JSON.parse(readFileSync(join(root, "cache", "pin-stamps.json"), "utf8"));
    expect(Object.keys(doc.stamps)).toHaveLength(32);
  });

  it("a lock left by a dead run is taken over, a failed write returns false", () => {
    const root = fresh();
    mkdirSync(join(root, "cache"), { recursive: true });
    const lock = join(root, "cache", "pin-stamps.json.lock");
    writeFileSync(lock, "");
    const old = new Date(Date.now() - 120_000);
    utimesSync(lock, old, old);
    expect(pr.recordInstall("T", { version: "1.0.0", sha256: H("a"), path: "p" }, { root })).toBe(
      true,
    );
    const aFile = join(fresh(), "not-a-folder");
    writeFileSync(aFile, "x");
    expect(
      pr.recordInstall("T", { version: "1.0.0", sha256: H("a"), path: "p" }, { root: aFile }),
    ).toBe(false);
  });
});

describe("an npm integrity is a digest only for the file it describes (M1b)", () => {
  const sri = (b: Buffer | string) => `sha512-${createHash("sha512").update(b).digest("base64")}`;
  const withIntegrity = (integrity: string, over: Json = {}) =>
    resolved({
      sha256: null,
      integrity,
      integrityUrl: URL_OK,
      digestSource: "official",
      size: 0,
      ...over,
    });

  it("a SHA-512 integrity that the downloaded bytes do not match deletes the file and fails", async () => {
    const dir = fresh();
    const dest = join(dir, "tool.zip");
    const got = await pr.download(withIntegrity(sri(BYTES)), {
      dest,
      root: fresh(),
      fetchImpl: files({ [URL_OK]: { body: Buffer.from("other bytes, not the published ones") } }),
    });
    expect(got.ok).toBe(false);
    expect(got.reason).toMatch(/SHA-512|digest/i);
    expect(existsSync(dest)).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("a matching SHA-512 integrity is kept, reported official, and never labelled first-seen", async () => {
    const dest = join(fresh(), "tool.zip");
    const got = await pr.download(withIntegrity(sri(BYTES)), {
      dest,
      root: fresh(),
      fetchImpl: files({ [URL_OK]: { body: BYTES } }),
    });
    expect(got.ok).toBe(true);
    expect(got.digestSource).toBe("official");
    expect(got.firstSeen).toBe(false);
    expect(got.sha256).toBe(sha(BYTES));
    expect(existsSync(dest)).toBe(true);
  });

  it("an integrity recorded for a different address is ignored: no digest, so the digest-less rule applies", async () => {
    const dest = join(fresh(), "tool.zip");
    const foreign = withIntegrity(sri(BYTES), {
      integrityUrl: "https://registry.npmjs.org/tool/-/tool-1.0.0.tgz",
    });
    const got = await pr.download(foreign, {
      dest,
      root: fresh(),
      fetchImpl: files({ [URL_OK]: { body: BYTES } }),
    });
    expect(got.ok).toBe(false);
    expect(got.reason).toMatch(/no SHA-256 is published/i);
    expect(existsSync(dest)).toBe(false);
  });

  it("resolve never lets the npm tarball's integrity stand for the release zip of another source", async () => {
    const list = "https://api.github.com/repos/o/r/releases?per_page=30";
    const zip = "https://github.com/o/r/releases/download/v1.0.0/tool-v1.0.0.zip";
    const routes: Record<string, unknown> = {
      [list]: [
        {
          tag_name: "v1.0.0",
          draft: false,
          prerelease: false,
          assets: [
            { name: "tool-v1.0.0.zip", state: "uploaded", size: 10, browser_download_url: zip },
          ],
        },
      ],
      "https://registry.npmjs.org/tool": {
        "dist-tags": { latest: "1.0.0" },
        versions: { "1.0.0": { dist: { integrity: sri("the npm tarball") } } },
      },
    };
    const fetchImpl = async (url: string) => {
      const body = routes[url];
      return {
        ok: body !== undefined,
        status: body !== undefined ? 200 : 404,
        url,
        headers: { get: () => null },
        text: async () => JSON.stringify(body ?? ""),
      };
    };
    const got = await pr.resolve(
      {
        id: "T",
        sources: [
          { kind: "github-releases", repo: "o/r", asset: "^tool-{tag}\\.zip$" },
          { kind: "npm", pkg: "tool" },
        ],
      },
      { root: fresh(), fetchImpl },
    );
    expect(got.ok).toBe(true);
    expect(got.url).toBe(zip);
    expect(got["sha256"]).toBeNull();
    expect(got["integrity"]).toBeNull();
    expect(got["digestSource"]).toBe("none");
    const dest = join(fresh(), "t.zip");
    const dl = await pr.download(got, {
      dest,
      root: fresh(),
      fetchImpl: files({ [zip]: { body: BYTES } }),
    });
    expect(dl.ok).toBe(false);
    expect(existsSync(dest)).toBe(false);
  });

  it("an integrity with no recorded address is no digest: the stored npm answer downloads only as digest-less", async () => {
    const root = fresh();
    const routes: Record<string, unknown> = {
      "https://registry.npmjs.org/tool": {
        "dist-tags": { latest: "1.0.0" },
        versions: { "1.0.0": { dist: { integrity: sri("the npm tarball") } } },
      },
    };
    const fetchImpl = async (url: string) => {
      const body = routes[url];
      return {
        ok: body !== undefined,
        status: body !== undefined ? 200 : 404,
        url,
        headers: { get: () => null },
        text: async () => JSON.stringify(body ?? ""),
      };
    };
    const spec = {
      id: "T",
      sources: [{ kind: "npm", pkg: "tool" }],
      download: { urlTemplate: "https://github.com/o/r/releases/download/v{version}/tool.zip" },
    };
    await pr.resolve(spec, { root, fetchImpl });
    const stored = (
      pr as unknown as { readResolved: (id: string, o?: Json) => Json | null }
    ).readResolved("T", { root });
    expect(stored?.["integrity"]).toBeTruthy();
    const zip = "https://github.com/o/r/releases/download/v1.0.0/tool.zip";
    const dest = join(fresh(), "t.zip");
    const dl = await pr.download(stored!, {
      dest,
      root: fresh(),
      fetchImpl: files({ [zip]: { body: BYTES } }),
    });
    expect(dl.ok).toBe(false);
    expect(dl.reason).toMatch(/no SHA-256 is published/i);
    expect(existsSync(dest)).toBe(false);
  });

  it("an npm integrity for the tarball does not stop the chain: a later source's real sha256 is used", async () => {
    const list = "https://api.github.com/repos/o/r/releases?per_page=30";
    const zip = "https://github.com/o/r/releases/download/v1.0.0/tool-v1.0.0.zip";
    const realSha = sha(BYTES);
    const routes: Record<string, unknown> = {
      "https://registry.npmjs.org/tool": {
        "dist-tags": { latest: "1.0.0" },
        versions: { "1.0.0": { dist: { integrity: sri("the npm tarball") } } },
      },
      [list]: [
        {
          tag_name: "v1.0.0",
          draft: false,
          prerelease: false,
          assets: [
            {
              name: "tool-v1.0.0.zip",
              state: "uploaded",
              size: BYTES.length,
              digest: `sha256:${realSha}`,
              browser_download_url: zip,
            },
          ],
        },
      ],
    };
    const fetchImpl = async (url: string) => {
      const body = routes[url];
      return {
        ok: body !== undefined,
        status: body !== undefined ? 200 : 404,
        url,
        headers: { get: () => null },
        text: async () => JSON.stringify(body ?? ""),
      };
    };
    const got = await pr.resolve(
      {
        id: "T",
        sources: [
          { kind: "npm", pkg: "tool" },
          { kind: "github-releases", repo: "o/r", asset: "^tool-{tag}\\.zip$" },
        ],
        download: {
          urlTemplate: "https://github.com/o/r/releases/download/v{version}/tool-v{version}.zip",
        },
      },
      { root: fresh(), fetchImpl },
    );
    expect(got.ok).toBe(true);
    expect(got["sha256"]).toBe(realSha);
    expect(got["digestSource"]).toBe("official");
  });

  describe("a SHA-512 the vendor publishes (Maven Central style)", () => {
    const zip = "https://github.com/o/r/releases/download/v1.0.0/tool-1.0.0.zip";
    const sums = "https://github.com/o/r/releases/download/v1.0.0/tool-1.0.0.zip.sha512";
    const spec = {
      id: "Mv",
      sources: [
        { kind: "json-path", url: "https://nodejs.org/dist/index.json", path: "$[0].version" },
      ],
      download: {
        urlTemplate: "https://github.com/o/r/releases/download/v{version}/tool-{version}.zip",
        digestUrl: "https://github.com/o/r/releases/download/v{version}/tool-{version}.zip.sha512",
        digestAlgo: "sha512",
      },
    };
    const resolveWith = async (digestHex: string) =>
      pr.resolve(spec, {
        root: fresh(),
        fetchImpl: async (url: string) => ({
          ok: true,
          status: 200,
          url,
          headers: { get: () => null },
          text: async () =>
            url === sums
              ? `${digestHex}  tool-1.0.0.zip\n`
              : JSON.stringify([{ version: "v1.0.0" }]),
        }),
      });
    const hex512 = (b: Buffer | string) => createHash("sha512").update(b).digest("hex");

    it("keeps the vendor digest as an integrity bound to the address, and matching bytes install", async () => {
      const got = await resolveWith(hex512(BYTES));
      expect(got.ok).toBe(true);
      expect(got.url).toBe(zip);
      expect(got["integrity"]).toMatch(/^sha512-/);
      expect(got["integrityUrl"]).toBe(zip);
      expect(got["digestSource"]).not.toBe("none");
      const dest = join(fresh(), "t.zip");
      const dl = await pr.download(got, {
        dest,
        root: fresh(),
        fetchImpl: files({ [zip]: { body: BYTES } }),
      });
      expect(dl.ok).toBe(true);
      expect(dl.firstSeen).toBe(false);
      expect(existsSync(dest)).toBe(true);
    });

    it("bytes that differ from the vendor digest are refused and dest stays absent", async () => {
      const got = await resolveWith(hex512(BYTES));
      const dir = fresh();
      const dest = join(dir, "t.zip");
      const dl = await pr.download(got, {
        dest,
        root: fresh(),
        fetchImpl: files({ [zip]: { body: Buffer.from("tampered") } }),
      });
      expect(dl.ok).toBe(false);
      expect(dl.reason).toMatch(/SHA-512|digest/i);
      expect(existsSync(dest)).toBe(false);
      expect(readdirSync(dir)).toEqual([]);
    });
  });
});

describe("fetchToFile pulls a large file as parallel ranges", () => {
  it("serves a file over the pool size through several 8 MB ranges and keeps the hash right", async () => {
    const fetchToFile = (
      pr as unknown as {
        fetchToFile: (
          u: string,
          d: string,
          o: Record<string, unknown>,
        ) => Promise<{
          bytes: number;
          sha256: string;
        }>;
      }
    ).fetchToFile;
    const size = 24 * 1024 * 1024 + 4321;
    const body = Buffer.alloc(size);
    for (let i = 0; i < size; i += 1) body[i] = (i * 7 + (i >> 10)) & 255;
    const asked: string[] = [];
    const fetchImpl = async (_url: string, init: { headers: Record<string, string> }) => {
      const range = /^bytes=(\d+)-(\d+)$/.exec(init.headers["range"] || "");
      asked.push(init.headers["range"] || "");
      if (!range)
        return new Response(new Uint8Array(0), {
          status: 200,
          headers: { "accept-ranges": "bytes", "content-length": String(size) },
        });
      const part = body.subarray(Number(range[1]), Number(range[2]) + 1);
      return new Response(new Uint8Array(part), {
        status: 206,
        headers: { "content-range": `bytes ${range[1]}-${range[2]}/${size}` },
      });
    };
    const dest = join(fresh(), "big.bin");
    const got = await fetchToFile("https://github.com/o/r/releases/download/v1/big.bin", dest, {
      fetchImpl,
      expectedSize: size,
      extraHosts: ["github.com"],
    });
    expect(got.bytes).toBe(size);
    expect(readFileSync(dest).equals(body)).toBe(true);
    expect(got.sha256).toBe(createHash("sha256").update(body).digest("hex"));
    expect(asked.filter((r) => r.startsWith("bytes=")).length).toBe(4);
  });
});

describe("fetchToFile with no size known at resolve time (the cmake.org road)", () => {
  type Got = { bytes: number; sha256: string; extraDigest?: string };
  const fetchToFile = (
    pr as unknown as {
      fetchToFile: (u: string, d: string, o: Record<string, unknown>) => Promise<Got>;
    }
  ).fetchToFile;
  const size = 24 * 1024 * 1024 + 777;
  const body = Buffer.alloc(size);
  for (let i = 0; i < size; i += 1) body[i] = (i * 13 + (i >> 9)) & 255;
  const URL_ = "https://github.com/o/r/releases/download/v1/big.bin";
  const server = (asked: string[], headers: Record<string, string>) => {
    return async (_url: string, init: { headers: Record<string, string> }) => {
      const range = /^bytes=(\d+)-(\d+)$/.exec(init.headers["range"] || "");
      asked.push(init.headers["range"] || "");
      if (!range) return new Response(new Uint8Array(body), { status: 200, headers });
      const part = body.subarray(Number(range[1]), Number(range[2]) + 1);
      return new Response(new Uint8Array(part), {
        status: 206,
        headers: { "content-range": `bytes ${range[1]}-${range[2]}/${size}` },
      });
    };
  };

  it("takes the announced length as the pool size: 4 ranged requests and the hash right", async () => {
    const asked: string[] = [];
    const dest = join(fresh(), "big.bin");
    const got = await fetchToFile(URL_, dest, {
      fetchImpl: server(asked, { "accept-ranges": "bytes", "content-length": String(size) }),
      expectedSize: 0,
      extraHosts: ["github.com"],
    });
    expect(asked.filter((r) => r.startsWith("bytes=")).length).toBe(4);
    expect(got.bytes).toBe(size);
    expect(got.sha256).toBe(createHash("sha256").update(body).digest("hex"));
    expect(readFileSync(dest).equals(body)).toBe(true);
  });

  it("refuses an announced length over maxBytes before any range is asked", async () => {
    const asked: string[] = [];
    await expect(
      fetchToFile(URL_, join(fresh(), "big.bin"), {
        fetchImpl: server(asked, { "accept-ranges": "bytes", "content-length": String(size) }),
        expectedSize: 0,
        maxBytes: size - 1,
        extraHosts: ["github.com"],
      }),
    ).rejects.toThrow(/over the limit/);
    expect(asked.filter((r) => r.startsWith("bytes="))).toEqual([]);
  });

  it("streams once when the server does not do ranges, and a SHA3-256 is summed beside the SHA-256", async () => {
    const asked: string[] = [];
    const got = await fetchToFile(URL_, join(fresh(), "big.bin"), {
      fetchImpl: server(asked, { "content-length": String(size) }),
      expectedSize: 0,
      extraAlgo: "sha3-256",
      extraHosts: ["github.com"],
    });
    expect(asked).toEqual([""]);
    expect(got.sha256).toBe(createHash("sha256").update(body).digest("hex"));
    expect(got.extraDigest).toBe(createHash("sha3-256").update(body).digest("hex"));
  });

  it("createHasher knows sha256, sha512 and sha3-256 only", () => {
    const createHasher = (
      pr as unknown as { createHasher: (a: string) => { digest: (e: string) => string } }
    ).createHasher;
    expect(createHasher("sha3-256").digest("hex")).toBe(
      createHash("sha3-256").update("").digest("hex"),
    );
    expect(() => createHasher("md5")).toThrow(/not supported/);
  });
});
