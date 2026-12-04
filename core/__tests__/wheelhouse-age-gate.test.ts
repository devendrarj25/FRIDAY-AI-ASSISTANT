/**
 * The wheelhouse lock is a generated cache of today's PyPI answer (no age rule) with PyPI mirror roads.
 *
 * The lock generator takes the newest release the requirements floors allow, records each file's upload time as
 * information only, and still checks the digest against PyPI's. The build tries the pinned mirrors after
 * files.pythonhosted.org, and every candidate is still checked against the pinned SHA-256 and size.
 * A fixed clock and injected fetch and spawn make it independent of today's date and of the network.
 */
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, "../..");

type Wheel = {
  name: string;
  version: string;
  filename: string;
  url: string;
  sha256: string;
  bytes: number;
  uploaded?: string;
  allowYoung?: boolean;
  tags: string[];
};
type Lock = {
  schema: number;
  checked: string;
  platform: string;
  index: string;
  requirements: string;
  pythonTags: string[];
  wheels: Wheel[];
};
type Mirror = { id: string; packages: string; simple: string };
const wheelhouse = require_("../../scripts/wheelhouse.cjs") as {
  buildLock: (input: Record<string, unknown>) => Lock;
  planWheelhouse: (lock: unknown) => { errors: string[] };
  resolveReport: (input: Record<string, unknown>) => unknown;
  pypiMirrors: (file?: string) => Mirror[];
  mirrorUrls: (url: string, mirrors: Mirror[]) => string[];
  stageWheelhouse: (options: Record<string, unknown>) => Promise<{ wheels: number }>;
  readLock: () => Lock;
};
const freshness = require_("../../scripts/pin-freshness.cjs") as Record<string, unknown>;

const NOW = new Date("2026-12-01T12:00:00Z");
const DAY = 86_400_000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString();
const sha = (body: Buffer) => createHash("sha256").update(body).digest("hex");
const made: string[] = [];
afterEach(() => {
  while (made.length) rmSync(made.pop()!, { recursive: true, force: true });
});

const A = "a".repeat(64);
const B = "b".repeat(64);
const HOST = "https://files.pythonhosted.org/packages/aa/bb/";
const report = (rows: Array<[string, string, string, string]>) => ({
  install: rows.map(([name, version, filename, digest]) => ({
    metadata: { name, version },
    download_info: { url: `${HOST}${filename}`, archive_info: { hashes: { sha256: digest } } },
  })),
});
const pypiRow = (filename: string, digest: string, uploaded?: string) => ({
  urls: [
    {
      filename,
      size: 10,
      digests: { sha256: digest },
      ...(uploaded ? { upload_time_iso_8601: uploaded } : {}),
    },
  ],
});
const young = {
  reports: { cp312: report([["ctranslate2", "4.9.1", "ctranslate2-4.9.1-py3-none-any.whl", A]]) },
  pypi: {
    "ctranslate2==4.9.1": pypiRow("ctranslate2-4.9.1-py3-none-any.whl", A, ago(5)),
  },
};

describe("no age rule: the lock takes today's newest release", () => {
  it("exports no cutoff helper and no shared age number", () => {
    expect((wheelhouse as Record<string, unknown>)["uploadedCutoff"]).toBeUndefined();
    expect((freshness as Record<string, unknown>)["MIN_PIN_AGE_DAYS"]).toBeUndefined();
  });

  it("gives the resolver no --uploaded-prior-to cutoff", () => {
    const seen: string[][] = [];
    const spawn = (_python: string, args: string[]) => {
      seen.push(args);
      return { status: 1 };
    };
    expect(() =>
      wheelhouse.resolveReport({
        python: "python",
        tag: "cp312",
        requirementsFile: "r.txt",
        spawn,
      }),
    ).toThrow(/could not resolve/);
    expect(seen[0]).not.toContain("--uploaded-prior-to");
    expect(seen[0]).toContain("--only-binary=:all:");
  });

  it("keeps the generator source free of the old gate", () => {
    const source = readFileSync(path.join(ROOT, "scripts/wheelhouse.cjs"), "utf8");
    for (const gone of [
      "MIN_PIN_AGE_DAYS",
      "uploadedCutoff",
      "uploaded-prior-to",
      "allow-young",
      "allowYoung",
    ]) {
      expect(source, gone).not.toContain(gone);
    }
  });
});

describe("the lock generator", () => {
  it("takes a file uploaded yesterday and records its upload time as information", () => {
    const lock = wheelhouse.buildLock({ ...young, checked: "2026-12-01" });
    expect(lock.wheels[0]!.uploaded).toBe(ago(5));
    expect(lock.wheels[0]!.allowYoung).toBeUndefined();
    expect(lock.wheels[0]!.sha256).toBe(A);
    const fresh = wheelhouse.buildLock({
      reports: young.reports,
      pypi: { "ctranslate2==4.9.1": pypiRow("ctranslate2-4.9.1-py3-none-any.whl", A, ago(0)) },
      checked: "2026-12-01",
    });
    expect(fresh.wheels[0]!.uploaded).toBe(ago(0));
    expect(wheelhouse.planWheelhouse(fresh).errors.filter((e) => /young|days/.test(e))).toEqual([]);
  });

  it("takes a file with no upload time and keeps schema 1 (the hashes still gate the install)", () => {
    const bare = {
      reports: young.reports,
      pypi: { "ctranslate2==4.9.1": pypiRow("ctranslate2-4.9.1-py3-none-any.whl", A) },
    };
    const lock = wheelhouse.buildLock({ ...bare, checked: "2026-12-01" });
    expect(lock.schema).toBe(1);
    expect("uploaded" in lock.wheels[0]!).toBe(false);
    expect(lock.wheels[0]!.sha256).toBe(A);
    expect(wheelhouse.planWheelhouse(lock).errors.filter((e) => /upload|young/.test(e))).toEqual(
      [],
    );
  });

  it("still refuses a digest that differs from PyPI's and a file PyPI does not list", () => {
    expect(() =>
      wheelhouse.buildLock({
        reports: young.reports,
        pypi: { "ctranslate2==4.9.1": pypiRow("ctranslate2-4.9.1-py3-none-any.whl", B, ago(30)) },
        checked: "2026-12-01",
      }),
    ).toThrow(/differs from PyPI/);
    expect(() =>
      wheelhouse.buildLock({
        reports: young.reports,
        pypi: { "ctranslate2==4.9.1": pypiRow("other-1.0-py3-none-any.whl", A, ago(30)) },
        checked: "2026-12-01",
      }),
    ).toThrow(/is not listed on PyPI/);
  });
});

describe("the plan checks the recorded upload time only for its shape", () => {
  const base = (): Lock =>
    wheelhouse.buildLock({
      reports: young.reports,
      pypi: { "ctranslate2==4.9.1": pypiRow("ctranslate2-4.9.1-py3-none-any.whl", A, ago(30)) },
      checked: "2026-12-01",
    });

  it("accepts an entry uploaded the day the lock was written", () => {
    const lock = base();
    lock.wheels[0]!.uploaded = "2026-12-01T10:00:00.000Z";
    expect(wheelhouse.planWheelhouse(lock).errors.join("\n")).not.toMatch(/younger|days/);
  });

  it("rejects an upload time that is not a time", () => {
    const lock = base();
    lock.wheels[0]!.uploaded = "yesterday";
    expect(wheelhouse.planWheelhouse(lock).errors.join("\n")).toMatch(/uploaded/);
  });

  it("holds for the committed lock: a regenerated cache with a hash and a size on every wheel", () => {
    const lock = wheelhouse.readLock();
    expect(
      lock.wheels.filter((w) => !/^[0-9a-f]{64}$/.test(w.sha256)).map((w) => w.filename),
    ).toEqual([]);
    expect(lock.wheels.filter((w) => !(w.bytes > 0)).map((w) => w.filename)).toEqual([]);
    expect(lock.wheels.filter((w) => w.allowYoung !== undefined).map((w) => w.filename)).toEqual(
      [],
    );
    expect(wheelhouse.planWheelhouse(lock).errors).toEqual([]);
  });

  it("holds the newest releases of the requirements floors (av on 19, no cap)", () => {
    const lock = wheelhouse.readLock();
    const versions = (name: string) => [
      ...new Set(lock.wheels.filter((w) => w.name === name).map((w) => w.version)),
    ];
    expect(versions("av")).toHaveLength(1);
    expect(Number(versions("av")[0]!.split(".")[0])).toBeGreaterThanOrEqual(19);
    for (const name of ["fastapi", "httpx", "uvicorn", "pydantic", "ctranslate2"]) {
      expect(versions(name).length, name).toBe(1);
    }
  });
});

describe("the PyPI mirrors", () => {
  const mirrors = wheelhouse.pypiMirrors();
  const hosts = JSON.parse(readFileSync(path.join(ROOT, "config/download-hosts.json"), "utf8")) as {
    families: Array<{ id: string; hosts?: string[] }>;
    pathPrefixes: Record<string, string[]>;
  };

  it("are the five listed roads, in order, over https, each with a package base and a simple index", () => {
    expect(mirrors.map((m) => m.id)).toEqual(["tuna", "aliyun", "huaweicloud", "ustc", "tencent"]);
    for (const m of mirrors) {
      expect(new URL(m.packages).protocol).toBe("https:");
      expect(m.packages.endsWith("/packages")).toBe(true);
      expect(new URL(m.simple).protocol).toBe("https:");
      expect(m.simple.endsWith("/simple")).toBe(true);
    }
  });

  it("are allowlisted by host and confined to the package and index paths", () => {
    const family = hosts.families.find((f) => f.id === "pypimirrors");
    expect(family).toBeTruthy();
    for (const m of mirrors) {
      for (const base of [m.packages, m.simple]) {
        const url = new URL(base);
        expect(family!.hosts).toContain(url.hostname);
        const list = hosts.pathPrefixes[url.hostname] ?? [];
        expect(
          list.some((prefix) => `${url.pathname}/`.startsWith(prefix)),
          `${url.hostname}${url.pathname}`,
        ).toBe(true);
      }
    }
    // Only package and index folders, plus the named tool-download folders of the same mirror, never a whole host.
    const toolFolders = new Set(["/git-for-windows/", "/nodejs/", "/python/"]);
    for (const m of mirrors) {
      for (const prefix of hosts.pathPrefixes[new URL(m.packages).hostname] ?? []) {
        expect(
          /\/(packages|simple)\/$/.test(prefix) || toolFolders.has(prefix),
          `${m.id} ${prefix}`,
        ).toBe(true);
      }
    }
  });

  it("derive each mirror file url from the pinned PyPI one, keeping the content-addressed path", () => {
    const url = `${HOST}cc/dd/yarl-1.25.1-cp313-cp313-win_amd64.whl`;
    const urls = wheelhouse.mirrorUrls(url, mirrors);
    expect(urls.length).toBe(5);
    expect(urls[0]).toBe(
      "https://pypi.tuna.tsinghua.edu.cn/packages/aa/bb/cc/dd/yarl-1.25.1-cp313-cp313-win_amd64.whl",
    );
    expect(
      urls.every((u) => u.endsWith("/aa/bb/cc/dd/yarl-1.25.1-cp313-cp313-win_amd64.whl")),
    ).toBe(true);
    expect(wheelhouse.mirrorUrls("https://example.invalid/x.whl", mirrors)).toEqual([]);
  });
});

describe("staging falls back to a mirror and still checks every byte", () => {
  const filename = "fastapi-0.165.0-py3-none-any.whl";
  const body = Buffer.from("fastapi wheel body");
  const lock = (): Lock => ({
    schema: 1,
    checked: "2026-12-01",
    platform: "win_amd64",
    index: "https://pypi.org/simple",
    requirements: "kernel/requirements.txt",
    pythonTags: ["cp312"],
    wheels: [
      {
        name: "fastapi",
        version: "0.165.0",
        filename,
        url: `${HOST}${filename}`,
        sha256: sha(body),
        bytes: body.length,
        tags: ["cp312"],
      },
    ],
  });
  const dirs = () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-wheel-age-"));
    made.push(dir);
    return { cacheDir: path.join(dir, "cache"), stageDir: path.join(dir, "out") };
  };

  it("hands the downloader the mirrors in pack.mirrors and takes the first road that answers", async () => {
    const seen: Array<{ url: string; mirrors: string[] | undefined }> = [];
    const fetchImpl = async (url: string, opts: { pack: { mirrors?: string[] } }) => {
      seen.push({ url, mirrors: opts.pack.mirrors });
      if (url.startsWith("https://files.pythonhosted.org/")) throw new Error("ECONNRESET");
      return { body };
    };
    const staged = await wheelhouse.stageWheelhouse({ lock: lock(), ...dirs(), fetchImpl });
    expect(staged.wheels).toBe(1);
    expect(seen.map((s) => new URL(s.url).hostname)).toEqual([
      "files.pythonhosted.org",
      "pypi.tuna.tsinghua.edu.cn",
    ]);
    expect(seen[0]!.mirrors!.length).toBe(5);
  });

  it("rejects a mirror that serves other bytes and moves on to the next", async () => {
    const fetchImpl = async (url: string) => {
      if (url.startsWith("https://files.pythonhosted.org/")) throw new Error("down");
      if (url.includes("tsinghua")) return { body: Buffer.from("tampered bytes!!!!!") };
      return { body };
    };
    const staged = await wheelhouse.stageWheelhouse({ lock: lock(), ...dirs(), fetchImpl });
    expect(staged.wheels).toBe(1);
  });

  it("fails with the hash error when every road served the wrong bytes, and with a download error when none answered", async () => {
    const wrong = async () => ({ body: Buffer.from("not the pinned bytes") });
    await expect(
      wheelhouse.stageWheelhouse({ lock: lock(), ...dirs(), fetchImpl: wrong }),
    ).rejects.toMatchObject({ errors: ["sha256"] });
    const dead = async () => {
      throw new Error("offline");
    };
    await expect(
      wheelhouse.stageWheelhouse({ lock: lock(), ...dirs(), fetchImpl: dead }),
    ).rejects.toMatchObject({ errors: ["download"] });
  });
});
