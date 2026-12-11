/**
 * The training kit fetches each distinct large wheel once into one shared folder of the PC and installs every
 * environment from it: same Python tag and CUDA tag, one download; another ABI, its own file; a file with a wrong
 * SHA-256 is never accepted. Injected runners and local files only: no network, no Windows.
 */
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const kit = require_("../../scripts/setup-training.cjs") as {
  preloadLargeWheels: (c: Record<string, unknown>) => number;
  preloadOverlayWheels: (c: Record<string, unknown>) => number;
  sharedWheelDir: (root: string) => string;
};
const ff = require_("../../scripts/fetch-file.cjs") as {
  fetchList: (rows: Array<Record<string, string>>) => Promise<number>;
};

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const temp = () => {
  const d = mkdtempSync(path.join(tmpdir(), "friday-shared-"));
  dirs.push(d);
  return d;
};
const sha = (t: string) => createHash("sha256").update(t).digest("hex");
const HASH = "a".repeat(64);

type Call = { label: string; args: string[] };
function ctxFor(root: string, name: string, minor: string, calls: Call[], logs: string[]) {
  return {
    uv: "uv",
    platform: "win32",
    probeTags: () => ({ stdout: `cp${minor.replace(".", "")} win_amd64 0\n` }),
    env: { name, python: minor, indexUrl: ["https://download.pytorch.org/whl/cu130"] },
    dir: "/env",
    lockFile: "/lock.txt",
    python: "/env/python",
    root,
    uvEnv: {},
    log: (m: string) => logs.push(m),
    exists: (f: string) => existsSync(f),
    readFile: (f: string) => readFileSync(f, "utf8"),
    exec: (label: string, args: string[]) => {
      calls.push({ label, args });
      if (args.includes("--lock-wheels")) {
        const list = args[args.indexOf("--list") + 1]!;
        mkdirSync(path.dirname(list), { recursive: true });
        writeFileSync(list, `torch==2.15.0+cu130 --hash=sha256:${HASH}\n`);
      }
      return { status: 0 };
    },
  };
}

describe("one shared wheel folder for the training environments", () => {
  it("two environments with the same tag fetch into the same folder; another ABI shares it too", () => {
    const root = temp();
    const calls: Call[] = [];
    const logs: string[] = [];
    const shared = kit.sharedWheelDir(root);
    expect(kit.preloadLargeWheels(ctxFor(root, "friday-train-brain", "3.14", calls, logs))).toBe(1);
    expect(kit.preloadLargeWheels(ctxFor(root, "friday-train-voice", "3.14", calls, logs))).toBe(1);
    expect(kit.preloadLargeWheels(ctxFor(root, "friday-train-memory", "3.13", calls, logs))).toBe(
      1,
    );
    const fetches = calls.filter((c) => c.args.includes("--lock-wheels"));
    expect(fetches).toHaveLength(3);
    for (const f of fetches) expect(f.args[f.args.indexOf("--out-dir") + 1]).toBe(shared);
    // Each environment keeps its own list, so one never overwrites the other's.
    expect(new Set(fetches.map((f) => f.args[f.args.indexOf("--list") + 1])).size).toBe(3);
    // The python tags differ per environment, so the 3.13 wheel is its own file in the same folder.
    expect(fetches.map((f) => f.args[f.args.indexOf("--python-tag") + 1])).toEqual([
      "cp314",
      "cp314",
      "cp313",
    ]);
    const installs = calls.filter((c) => c.args.includes("--find-links"));
    for (const i of installs) expect(i.args[i.args.indexOf("--find-links") + 1]).toBe(shared);
  });

  it("a wheel an earlier run left in an environment folder is linked in, not downloaded again", () => {
    const root = temp();
    const own = path.join(root, "cache", "wheels", "friday-train-brain");
    mkdirSync(own, { recursive: true });
    const name = "torch-2.15.0+cu130-cp314-cp314-win_amd64.whl";
    writeFileSync(path.join(own, name), "wheel");
    kit.preloadLargeWheels(ctxFor(root, "friday-train-brain", "3.14", [], []));
    expect(readdirSync(kit.sharedWheelDir(root))).toContain(name);
  });

  it("says plainly when a lock has nothing large to fetch ahead", () => {
    const root = temp();
    const logs: string[] = [];
    const c = ctxFor(root, "friday-train-lite", "3.14", [], logs);
    c.exec = (_l: string, args: string[]) => {
      const list = args[args.indexOf("--list") + 1]!;
      mkdirSync(path.dirname(list), { recursive: true });
      writeFileSync(list, "");
      return { status: 0 };
    };
    expect(kit.preloadLargeWheels(c)).toBe(0);
    expect(logs.join("\n")).toContain("nothing in its lock is large enough to fetch ahead");
    expect(logs.join("\n")).not.toContain("no wheel was fetched ahead");
  });

  it("the pool skips a wheel already in the folder with the right SHA-256 and refuses a wrong one", async () => {
    const dir = temp();
    const good = path.join(dir, "good.whl");
    const bad = path.join(dir, "bad.whl");
    writeFileSync(good, "real wheel");
    writeFileSync(bad, "tampered");
    // Unreachable URLs: only a file the folder already holds correctly can pass.
    const url = "https://127.0.0.1:9/x.whl";
    expect(await ff.fetchList([{ url, out: good, sha256: sha("real wheel") }])).toBe(0);
    expect(await ff.fetchList([{ url, out: bad, sha256: sha("real wheel") }])).toBe(1);
    expect(existsSync(bad)).toBe(false);
  });
});

describe("the runtime CUDA torch overlay uses the same folder", () => {
  const compiled = `torch==2.15.0+cu130 \\\n    --hash=sha256:${HASH}\n`;
  const policy = {
    indexBase: "https://download.pytorch.org/whl",
    defaultIndex: "https://pypi.org/simple",
  };
  it("lists the exact wheels with hashes, fetches into the shared folder and installs from it", () => {
    const root = temp();
    const calls: Call[] = [];
    const c = {
      ...ctxFor(root, "friday-train-voice", "3.14", calls, []),
      run: (args: string[]) => {
        calls.push({ label: "compile", args });
        return { status: 0, stdout: compiled };
      },
      packages: ["torch"],
      tag: "cu130",
      policy,
    };
    expect(kit.preloadOverlayWheels(c)).toBe(1);
    const compile = calls.find((x) => x.label === "compile")!;
    expect(compile.args).toContain("--generate-hashes");
    const fetch = calls.find((x) => x.args.includes("--lock-wheels"))!;
    expect(fetch.args[fetch.args.indexOf("--out-dir") + 1]).toBe(kit.sharedWheelDir(root));
    const put = calls.find((x) => x.args.includes("--require-hashes"))!;
    for (const flag of ["--no-index", "--no-deps", "--find-links"])
      expect(put.args).toContain(flag);
    expect(put.args).toContain("--reinstall-package");
  });

  it("any failure lists nothing ahead and leaves uv to download", () => {
    const root = temp();
    const calls: Call[] = [];
    const logs: string[] = [];
    const c = {
      ...ctxFor(root, "friday-train-voice", "3.14", calls, logs),
      run: () => ({ status: 1, stdout: "" }),
      packages: ["torch"],
      tag: "cu130",
      policy,
    };
    expect(kit.preloadOverlayWheels(c)).toBe(0);
    expect(calls).toEqual([]);
    expect(logs.join("\n")).toContain("uv downloads them itself");
  });

  it("the pool writes its list where --list says, also when the interpreter tag is unknown", async () => {
    const root = temp();
    const lock = path.join(root, "lock.txt");
    writeFileSync(lock, `torch==2.14.1 \\\n    --hash=sha256:${sha("x")}\n`);
    const shared = kit.sharedWheelDir(root);
    const list = path.join(root, "env", "prefetched.txt");
    const code = await (
      ff as unknown as { lockWheels: (a: string[]) => Promise<number> }
    ).lockWheels([
      "--lock-wheels",
      lock,
      "--out-dir",
      shared,
      "--list",
      list,
      "--index",
      "https://127.0.0.1:9/whl/cu126",
    ]);
    expect(code).toBe(0);
    expect(readFileSync(list, "utf8")).toBe("");
    expect(existsSync(path.join(shared, "prefetched.txt"))).toBe(false);
  });
});
