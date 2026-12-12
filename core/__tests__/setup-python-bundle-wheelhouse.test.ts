/**
 * The pinned CUDA library bundles are fetched through the parallel pool (scripts/fetch-file.cjs --files, SHA-256 checked)
 * before pip installs them from that folder, instead of one wheel at a time over one pip connection. scripts/setup-python.cjs
 * runs on load, so the function is cut out of its source and run with stand-ins: no network, no pip, a temp folder.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import * as fsReal from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "../..");
const source = readFileSync(path.join(root, "scripts/setup-python.cjs"), "utf8");
const cut = source.slice(
  source.indexOf("function prefetchBundleWheels("),
  source.indexOf("/** Removes the wheels a bundle install used"),
);

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

type Wheel = { name: string; sha256: string; url?: string; bytes?: number };
function harness(plan: Record<string, { wheels: Wheel[] } | null>, status = 0) {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-bundle-"));
  dirs.push(dir);
  const spawned: { args: string[]; list: unknown }[] = [];
  const make = new Function(
    "fs",
    "path",
    "root",
    "spawnSync",
    "pinnedBundleLines",
    "console",
    "__dirname",
    `${cut}\nreturn prefetchBundleWheels;`,
  );
  const fn = make(
    fsReal,
    path,
    dir,
    () => undefined,
    () => null,
    { error: () => undefined },
    path.join(root, "scripts"),
  );
  const spawn = (_exe: string, args: string[]) => {
    spawned.push({ args, list: JSON.parse(readFileSync(args[2]!, "utf8")) });
    return { status };
  };
  return { fn, dir, spawned, spawn, planOf: (name: string) => plan[name] };
}

const wheel = (name: string, extra: Partial<Wheel> = {}): Wheel => ({
  name,
  sha256: "a".repeat(64),
  url: `https://files.pythonhosted.org/${name}`,
  ...extra,
});

describe("prefetchBundleWheels", () => {
  it("fetches every wheel of every bundle in ONE pool call, each with its SHA-256, into the wheelhouse", () => {
    const h = harness({
      "cuda-libs": { wheels: [wheel("nvidia_cublas_cu12-12.9-py3-none-win_amd64.whl")] },
      "cuda13-libs": { wheels: [wheel("nvidia_cudnn_cu13-9.1-py3-none-win_amd64.whl")] },
    });
    const out = h.fn(["cuda-libs", "cuda13-libs"], { spawn: h.spawn, planOf: h.planOf, env: {} });
    expect(h.spawned).toHaveLength(1);
    expect(h.spawned[0]!.args[0]).toMatch(/fetch-file\.cjs$/);
    expect(h.spawned[0]!.args[1]).toBe("--files");
    const rows = h.spawned[0]!.list as { url: string; out: string; sha256: string }[];
    expect(rows.map((r) => path.basename(r.out)).sort()).toEqual([
      "nvidia_cublas_cu12-12.9-py3-none-win_amd64.whl",
      "nvidia_cudnn_cu13-9.1-py3-none-win_amd64.whl",
    ]);
    expect(rows.every((r) => r.sha256 === "a".repeat(64) && r.url.startsWith("https://"))).toBe(
      true,
    );
    expect(out.dir).toBe(path.join(h.dir, "temporary", "downloads", "wheelhouse"));
  });

  it("skips a wheel with no address or no digest, and returns null when nothing can be fetched or the pool fails", () => {
    const none = harness({
      "cuda-libs": { wheels: [wheel("x.whl", { url: "" }), wheel("y.whl", { sha256: "" })] },
    });
    expect(none.fn(["cuda-libs"], { spawn: none.spawn, planOf: none.planOf, env: {} })).toBeNull();
    expect(none.spawned).toHaveLength(0);
    const failed = harness({ "cuda-libs": { wheels: [wheel("z.whl")] } }, 1);
    expect(
      failed.fn(["cuda-libs"], { spawn: failed.spawn, planOf: failed.planOf, env: {} }),
    ).toBeNull();
    const nothing = harness({ "cuda-libs": null });
    expect(
      nothing.fn(["cuda-libs"], { spawn: nothing.spawn, planOf: nothing.planOf, env: {} }),
    ).toBeNull();
  });

  it("FRIDAY_PIP_ONLY=1 keeps pip alone", () => {
    const h = harness({ "cuda-libs": { wheels: [wheel("z.whl")] } });
    expect(
      h.fn(["cuda-libs"], { spawn: h.spawn, planOf: h.planOf, env: { FRIDAY_PIP_ONLY: "1" } }),
    ).toBeNull();
    expect(h.spawned).toHaveLength(0);
  });
});

describe("a wheel with no address (the CUDA 12 'from versions: none' failure)", () => {
  it("fetches the others, reports the folder as incomplete, and a full plan reports complete", () => {
    const part = harness({
      "cuda-libs": {
        wheels: [
          wheel("nvidia_nvrtc_cu12-12.9-py3-none-win_amd64.whl"),
          wheel("nvidia_cublas_cu12-12.9-py3-none-win_amd64.whl", { url: "" }),
        ],
      },
    });
    const out = part.fn(["cuda-libs"], { spawn: part.spawn, planOf: part.planOf, env: {} });
    expect(out.complete).toBe(false);
    expect(part.spawned[0]!.list as unknown[]).toHaveLength(1);
    const full = harness({ "cuda-libs": { wheels: [wheel("a.whl"), wheel("b.whl")] } });
    expect(
      full.fn(["cuda-libs"], { spawn: full.spawn, planOf: full.planOf, env: {} }).complete,
    ).toBe(true);
  });

  it("the offline method runs only for a complete folder, and every pip method reuses the folder (no second download)", () => {
    const installer = source.slice(
      source.indexOf("function installWithMethods("),
      source.indexOf("// A requirement line may end"),
    );
    expect(installer).toMatch(/options\.wheelhouseComplete !== false/);
    expect(installer).toMatch(
      /method\.args = \[\.\.\.method\.args, "--find-links", options\.wheelhouse\]/,
    );
  });
});

describe("the installers use the wheelhouse first and keep pip as the fallback", () => {
  it("installWithMethods puts a --no-index --find-links method in front of pip's own, with the same pinned arguments", () => {
    const installer = source.slice(
      source.indexOf("function installWithMethods("),
      source.indexOf("// A requirement line may end"),
    );
    expect(installer).toMatch(/if \(options\.wheelhouse\)/);
    expect(installer).toMatch(/methods\.unshift\(\{\s*label: "wheels fetched in parallel/);
    expect(installer).toMatch(/"--no-index",\s*"--find-links",\s*options\.wheelhouse/);
    expect(installer).toMatch(/\.\.\.extra,\s*\],/);
  });

  it("both the CUDA 12 libraries and the tier libraries (CUDA 13 and others) fetch first and clean up after", () => {
    expect(source).toMatch(/bundle: "cuda-libs"/);
    expect(source).toMatch(/bundle: name,/);
    expect(source).toMatch(/prefetchBundleWheels\(\[options\.bundle\]\)/);
    expect(source).toMatch(/finally \{\s*dropBundleWheels\(house\);/);
    expect(source).toMatch(
      /\.\.\.\(house \? \{ wheelhouse: house\.dir, wheelhouseComplete: house\.complete \} : \{\}\)/,
    );
    // Never unpinned: the hash arguments of both installs are unchanged.
    expect(
      source.match(/\["--require-hashes", "--no-deps", "-r", file\]/g)?.length,
    ).toBeGreaterThanOrEqual(2);
  });
});
