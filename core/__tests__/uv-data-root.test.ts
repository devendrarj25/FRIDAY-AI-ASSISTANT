/**
 * The kernel's uv install (setup-python uvForWheels) and the Python installer (python-runtime findUvForPython) look uv up
 * with the FRIDAY data root, where the toolkit records the newer uv it put first (<root>/runtime/managed-path.json), and
 * fall back to the checkout only when there is no data root. Linux evidence with stand-ins; no Windows PC.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const runtime = require_(path.join(root, "scripts/python-runtime.cjs"));
const training = require_(path.join(root, "scripts/setup-training.cjs"));
const setup = fs.readFileSync(path.join(root, "scripts/setup-python.cjs"), "utf8");

const fn = (signature: string) => {
  const start = setup.indexOf(signature);
  expect(start, signature).toBeGreaterThan(-1);
  return setup.slice(start, setup.indexOf("\n}\n", start) + 3);
};

const temps: string[] = [];
afterEach(() => {
  while (temps.length) fs.rmSync(temps.pop()!, { recursive: true, force: true });
});
const temp = () => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "friday-uv-root-"));
  temps.push(dir);
  return dir;
};

describe("python-runtime: uv is looked up with the FRIDAY data root", () => {
  it("FRIDAY_ROOT wins, then the recorded FRIDAY folder, then the checkout", () => {
    expect(runtime.uvLookupRoot({ FRIDAY_ROOT: "/data/friday" }, {})).toBe("/data/friday");
    expect(
      runtime.uvLookupRoot({}, { workspaceRootOrDev: () => ({ root: "/picked/friday" }) }),
    ).toBe("/picked/friday");
    expect(runtime.uvLookupRoot({}, { workspaceRootOrDev: () => ({ root: "" }) })).toBe(
      runtime.root,
    );
    expect(
      runtime.uvLookupRoot(
        {},
        {
          workspaceRootOrDev: () => {
            throw new Error("no pointer");
          },
        },
      ),
    ).toBe(runtime.root);
  });

  it("findUvForPython asks findUv with that root, never the checkout when a data root is set", () => {
    const seen: string[] = [];
    const was = process.env["FRIDAY_ROOT"];
    process.env["FRIDAY_ROOT"] = "/data/friday";
    try {
      const got = runtime.findUvForPython({
        findUv: (deps: { root: string }) => {
          seen.push(deps.root);
          return "/data/friday/tools/uv/uv";
        },
      });
      expect(got).toBe("/data/friday/tools/uv/uv");
      expect(seen).toEqual(["/data/friday"]);
    } finally {
      if (was === undefined) delete process.env["FRIDAY_ROOT"];
      else process.env["FRIDAY_ROOT"] = was;
    }
  });

  it("with the data root, the uv the toolkit put first wins over an older uv on PATH", () => {
    const data = temp();
    const newer = path.join(data, "tools", "uv-new");
    const older = path.join(data, "path-bin");
    // The real platform: its PATH separator and its uv name, so a drive letter (D:\...) is never split as a PATH entry.
    const platform = process.platform;
    const uv = platform === "win32" ? "uv.exe" : "uv";
    for (const dir of [newer, older]) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, uv), "");
    }
    fs.mkdirSync(path.join(data, "runtime"), { recursive: true });
    fs.writeFileSync(
      path.join(data, "runtime", "managed-path.json"),
      JSON.stringify({ dirs: [], first: [newer] }),
    );
    const env = { PATH: older };
    const lookup = runtime.uvLookupRoot({ FRIDAY_ROOT: data }, {});
    expect(training.findUv({ root: lookup, env, platform })).toBe(path.join(newer, uv));
    // The checkout holds no such record: there the older uv on PATH answers (the shadow this lookup removes).
    expect(training.findUv({ root: temp(), env, platform })).toBe(path.join(older, uv));
  });
});

describe("setup-python: uvForWheels looks uv up with the FRIDAY data root", () => {
  const build = (dataRoot: string) => {
    const seen: string[] = [];
    const uvForWheels = new Function(
      "noticeRoot",
      "root",
      "require",
      "process",
      `${fn("function uvForWheels(")}; return uvForWheels;`,
    )(
      () => dataRoot,
      "/checkout",
      () => ({
        findUv: (deps: { root: string }) => {
          seen.push(deps.root);
          return "uv";
        },
      }),
      { env: {} },
    ) as (deps?: unknown) => string;
    return { uvForWheels, seen };
  };

  it("passes the data root, and the checkout only when there is none", () => {
    const withRoot = build("/data/friday");
    expect(withRoot.uvForWheels()).toBe("uv");
    expect(withRoot.seen).toEqual(["/data/friday"]);
    const none = build("");
    expect(none.uvForWheels()).toBe("uv");
    expect(none.seen).toEqual(["/checkout"]);
  });

  it("FRIDAY_PIP_ONLY=1 still keeps pip", () => {
    const t = build("/data/friday");
    expect(t.uvForWheels({ env: { FRIDAY_PIP_ONLY: "1" } })).toBe("");
    expect(t.seen).toEqual([]);
  });
});
