/**
 * The CUDA 12 ONNX Runtime is not typed anywhere: its newest FINAL wheel is read at run time from the official feed (a PEP 691
 * index), planned under its own pin key, installed with that feed as the index, and rolled back from the index it came from.
 * A fake network and a fake pip; nothing leaves the test, and no Windows PC or GPU ran (unverified).
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const engines = require_(path.join(root, "electron/engine-install.cjs"));
const toolchain = require_(path.join(root, "electron/toolchain.cjs"));
const vendor = require_(path.join(root, "electron/vendor-sources.cjs"));

const FEED = engines.WHEEL_FEEDS["onnxruntime-gpu-cu12"].indexes as string[];
const INDEX_URL = `${FEED[0]}onnxruntime-gpu/`;
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const file = (name: string, text: string, over: Record<string, unknown> = {}) => ({
  filename: name,
  url: `https://aiinfra.pkgs.visualstudio.com/2692857e-05ef-43b4-ba9c-ccf1c22c437c/_packaging/f/pypi/download/onnxruntime-gpu/1.29/${name}`,
  hashes: { sha256: sha(text) },
  size: 349_000_000,
  yanked: false,
  ...over,
});
const WHEEL = "onnxruntime_gpu-1.29.0-cp312-cp312-win_amd64.whl";
const index = JSON.stringify({
  name: "onnxruntime-gpu",
  files: [
    file(WHEEL, "feed-wheel"),
    file("onnxruntime_gpu-1.29.0-cp313-cp313-win_amd64.whl", "feed-wheel-313"),
    file("onnxruntime_gpu-1.30.0.dev20260812001-cp312-cp312-win_amd64.whl", "dev"),
  ],
});
const net = (routes: Record<string, string>) => async (url: string) => {
  const body = routes[url];
  return {
    ok: body !== undefined,
    status: body !== undefined ? 200 : 404,
    url,
    headers: { get: () => null },
    text: async () => body ?? "",
  };
};

describe("the cu12 bundle plans from the feed answer stored under its pin key", () => {
  it("resolveWheelAnswers keys the answer by the pin and reads the feed, never PyPI's CUDA 13 build", async () => {
    const asked: string[] = [];
    const bundle = engines.PIP_BUNDLES["ort-gpu-cu12"];
    const fetchImpl = async (url: string) => {
      asked.push(url);
      return net({ [INDEX_URL]: index })(url);
    };
    const resolved = await toolchain.resolveWheelAnswers(bundle, { tag: "cp312", fetchImpl });
    expect(Object.keys(resolved)).toEqual(["onnxruntime-gpu-cu12"]);
    expect(asked).toEqual([INDEX_URL]);
    expect(resolved["onnxruntime-gpu-cu12"]).toMatchObject({ ok: true, version: "1.29.0" });
    const plan = engines.planWheels(bundle, resolved, { pyTag: "cp312" });
    expect(plan).toMatchObject({ ok: true });
    expect(plan.lines).toEqual([`onnxruntime-gpu==1.29.0 --hash=sha256:${sha("feed-wheel")}`]);
    expect(plan.wheels[0]).toMatchObject({ dist: "onnxruntime-gpu", name: WHEEL });
  });

  it("falls to the second official host when the first does not answer", async () => {
    const second = `${FEED[1]}onnxruntime-gpu/`;
    const got = await vendor.resolveLatest("k", engines.wheelSources("onnxruntime-gpu-cu12"), {
      fetchImpl: net({ [second]: index }),
    });
    expect(got).toMatchObject({ ok: true, version: "1.29.0" });
    expect(got.attempts[0]).toMatchObject({ ok: false });
  });

  it("the resolver stores wheel:onnxruntime-gpu-cu12 and PINNED_WHEELS reads it back with its pip name", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-cu12-feed-"));
    try {
      const out = await engines.resolveRunner("wheel:onnxruntime-gpu-cu12", {
        root: dir,
        python: "cp312",
        fetchImpl: net({ [INDEX_URL]: index }),
      });
      expect(out).toMatchObject({ ok: true, version: "1.29.0", sha256: sha("feed-wheel") });
      expect(engines.wheelRecord("onnxruntime-gpu-cu12", { root: dir })).toEqual({
        version: "1.29.0",
        assets: [{ name: WHEEL, bytes: 349_000_000, sha256: sha("feed-wheel") }],
      });
      expect(engines.wheelRecord("onnxruntime-gpu", { root: dir }).version).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("installPinnedWheels with the feed bundle", () => {
  let dir = "";
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "friday-cu12-install-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const python = { exe: "python", prefix: [] as string[] };
  const plan = (bundleId: string, key: string) => {
    const bundle = engines.PIP_BUNDLES[bundleId];
    const answer = {
      ok: true,
      version: "1.29.0",
      assets: [{ name: WHEEL, bytes: 5, sha256: sha("feed-wheel") }],
    };
    return { bundle, plan: engines.planWheels(bundle, { [key]: answer }, { pyTag: "cp312" }) };
  };
  /** A pip that records its calls, writes the wheels it is asked for, and reports the installed ORT's metadata. */
  const fake = (installedMeta: string, installedVersion = "1.29.0") => {
    const calls: string[][] = [];
    const exec = async (_exe: string, args: string[]) => {
      calls.push(args);
      if (args.includes("-c")) return { code: 0, output: installedMeta };
      const verb = args[args.indexOf("pip") + 1] ?? args[2]!;
      const after = (flag: string) => args[args.indexOf(flag) + 1]!;
      if (verb === "download") {
        const dest = after("-d");
        mkdirSync(dest, { recursive: true });
        const specs = args.includes("-r")
          ? readFileSync(after("-r"), "utf8")
              .split("\n")
              .filter(Boolean)
              .map((l) => l.split(" ")[0]!)
          : args.filter((a) => /==/.test(a));
        for (const spec of specs) {
          const [, version] = spec.split("==") as [string, string];
          writeFileSync(
            path.join(dest, `onnxruntime_gpu-${version}-cp312-cp312-win_amd64.whl`),
            "x",
          );
        }
        return { code: 0, output: "" };
      }
      return { code: 0, output: "" };
    };
    return {
      exec,
      calls,
      freeze: async () => new Map([["onnxruntime-gpu", installedVersion]]),
    };
  };
  const downloads = (f: ReturnType<typeof fake>) => f.calls.filter((a) => a.includes("download"));

  it("downloads the new wheel from the feed index only, and never names an index for the PyPI bundle", async () => {
    const feed = plan("ort-gpu-cu12", "onnxruntime-gpu-cu12");
    const a = fake("numpy");
    await engines.installPinnedWheels(dir, feed.bundle, feed.plan, python, {
      exec: a.exec,
      freeze: a.freeze,
    });
    const first = downloads(a).find((c) => c.includes("-r"))!;
    expect(first[first.indexOf("--index-url") + 1]).toBe(FEED[0]);

    const pypi = plan("ort-gpu", "onnxruntime-gpu");
    const b = fake("numpy");
    await engines.installPinnedWheels(dir, pypi.bundle, pypi.plan, python, {
      exec: b.exec,
      freeze: b.freeze,
    });
    for (const call of downloads(b)) expect(call).not.toContain("--index-url");
  });

  it("a PyPI build with the same version number is not mistaken for the feed build when kept for a rollback", async () => {
    const feed = plan("ort-gpu-cu12", "onnxruntime-gpu-cu12");
    // The installed 1.29.0 is PyPI's CUDA 13 build: its metadata names no -cu12 libraries.
    const a = fake("nvidia-cuda-runtime~=13.0; extra == 'cuda'");
    await engines.installPinnedWheels(dir, feed.bundle, feed.plan, python, {
      exec: a.exec,
      freeze: a.freeze,
    });
    const prev = downloads(a).filter((c) => !c.includes("-r"));
    expect(prev).toHaveLength(1);
    expect(prev[0]).toContain("onnxruntime-gpu==1.29.0");
    expect(prev[0]).not.toContain("--index-url");
  });

  it("the feed build kept for a rollback is fetched from the feed, and a repair reuses the verified copy", async () => {
    const feed = plan("ort-gpu-cu12", "onnxruntime-gpu-cu12");
    const meta = "nvidia-cuda-runtime-cu12~=12.0; extra == 'cuda'";
    // Installed 1.28.0 (feed build) while 1.29.0 goes in: the copy comes from the feed.
    const a = fake(meta, "1.28.0");
    await engines.installPinnedWheels(dir, feed.bundle, feed.plan, python, {
      exec: a.exec,
      freeze: a.freeze,
    });
    const prev = downloads(a).filter((c) => !c.includes("-r"));
    expect(prev).toHaveLength(1);
    expect(prev[0]![prev[0]!.indexOf("--index-url") + 1]).toBe(FEED[0]);
    // The same feed build is already there (a repair): the verified wheel is the copy, nothing else is fetched.
    const b = fake(meta, "1.29.0");
    await engines.installPinnedWheels(dir, feed.bundle, feed.plan, python, {
      exec: b.exec,
      freeze: b.freeze,
      force: true,
    });
    expect(downloads(b).filter((c) => !c.includes("-r"))).toHaveLength(0);
  });
});

describe("a CUDA 12 copy that PyPI itself published (1.20 to 1.26) is kept for a rollback from PyPI", () => {
  let dir = "";
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "friday-cu12-pypi-prev-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const python = { exe: "python", prefix: [] as string[] };
  const meta = "nvidia-cuda-runtime-cu12~=12.0; extra == 'cuda'";
  const bundle = engines.PIP_BUNDLES["ort-gpu-cu12"];
  const answer = {
    ok: true,
    version: "1.29.0",
    assets: [{ name: WHEEL, bytes: 5, sha256: sha("feed-wheel") }],
  };
  const plan = engines.planWheels(bundle, { "onnxruntime-gpu-cu12": answer }, { pyTag: "cp312" });
  /** A pip whose feed has only the versions in `feedHas`; PyPI (no --index-url) has every version. */
  const fakePip = (installed: string, feedHas: string[], feedDown = false) => {
    const calls: string[][] = [];
    const exec = async (_exe: string, args: string[]) => {
      calls.push(args);
      if (args.includes("-c")) return { code: 0, output: meta };
      const verb = args[args.indexOf("pip") + 1] ?? args[2]!;
      if (verb !== "download") return { code: 0, output: "" };
      const after = (flag: string) => args[args.indexOf(flag) + 1]!;
      const dest = after("-d");
      mkdirSync(dest, { recursive: true });
      const onFeed = args.includes("--index-url");
      const specs = args.includes("-r")
        ? readFileSync(after("-r"), "utf8")
            .split("\n")
            .filter(Boolean)
            .map((l) => l.split(" ")[0]!)
        : args.filter((a) => /==/.test(a));
      for (const spec of specs) {
        const [, version] = spec.split("==") as [string, string];
        if (onFeed && !args.includes("-r") && (feedDown || !feedHas.includes(version))) {
          return {
            code: 1,
            output: feedDown
              ? "ERROR: connection timed out"
              : `ERROR: No matching distribution found for onnxruntime-gpu==${version}`,
          };
        }
        writeFileSync(path.join(dest, `onnxruntime_gpu-${version}-cp312-cp312-win_amd64.whl`), "x");
      }
      return { code: 0, output: "" };
    };
    return { exec, calls, freeze: async () => new Map([["onnxruntime-gpu", installed]]) };
  };
  const copies = (f: ReturnType<typeof fakePip>) =>
    f.calls.filter((a) => a.includes("download") && !a.includes("-r"));

  it("PyPI 1.26.0 (CUDA 12, not on the feed) is fetched from PyPI after the feed has no such version, so the update goes on", async () => {
    const a = fakePip("1.26.0", ["1.19.2", "1.28.0"]);
    const out = await engines.installPinnedWheels(dir, bundle, plan, python, {
      exec: a.exec,
      freeze: a.freeze,
    });
    expect(out.error || "").not.toMatch(/could not be made for a rollback/);
    const tries = copies(a);
    expect(tries[0]).toContain("--index-url");
    expect(tries[0]).toContain("onnxruntime-gpu==1.26.0");
    const last = tries[tries.length - 1]!;
    expect(last).toContain("onnxruntime-gpu==1.26.0");
    expect(last).not.toContain("--index-url");
  });

  it("a feed that cannot be reached is not a reason to keep PyPI's other build as the copy: the update is refused", async () => {
    const a = fakePip("1.28.0", [], true);
    const out = await engines.installPinnedWheels(dir, bundle, plan, python, {
      exec: a.exec,
      freeze: a.freeze,
    });
    expect(out.ok).toBe(false);
    expect(out.error).toMatch(/could not be made for a rollback/);
    for (const call of copies(a)) expect(call).toContain("--index-url");
  });
});

describe("a wheel address that is not a URL never throws out of the mirror road", () => {
  it("is reported as no address to fetch it from", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-cu12-badurl-"));
    try {
      const bundle = engines.PIP_BUNDLES["ort-gpu-cu12"];
      const answer = {
        ok: true,
        version: "1.29.0",
        assets: [{ name: WHEEL, bytes: 5, sha256: sha("feed-wheel"), url: "not a url" }],
      };
      const plan = engines.planWheels(
        bundle,
        { "onnxruntime-gpu-cu12": answer },
        { pyTag: "cp312" },
      );
      const exec = async () => ({ code: 1, output: "ERROR: blocked" });
      const out = await engines.installPinnedWheels(
        dir,
        bundle,
        plan,
        { exe: "python", prefix: [] },
        { exec, freeze: async () => new Map(), download: async () => {} },
      );
      expect(out.ok).toBe(false);
      expect(out.error).toMatch(/pip refused the download/);
      expect(out.error).toMatch(/no address to fetch it from/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the Install Manager row of the CUDA 12 ONNX Runtime", () => {
  const row = toolchain.toolById("ONNX Runtime (GPU, CUDA 12)");

  it("reads the feed at run time: no typed version, a wheel-feed latest and the feed's own sources", () => {
    expect(row).toBeTruthy();
    expect(row.pipBundle).toBe("ort-gpu-cu12");
    expect(row.latest).toEqual({ kind: "wheel-feed", ref: "onnxruntime-gpu-cu12" });
    expect(row.pinnedLatest).toBeUndefined();
    expect(row.sources).toEqual(engines.wheelSources("onnxruntime-gpu-cu12"));
    expect(row.manual).not.toMatch(/\d+\.\d+\.\d+/);
  });
});
