/**
 * The container image of an isolated Python run follows the one Python series FRIDAY takes (the python-fit answer through
 * electron/toolchain-pack.cjs), never a typed minor. Fixed policies; nothing leaves the test.
 */
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const sandbox = require_(path.join(root, "electron/sandbox.cjs"));
const pack = require_(path.join(root, "electron/toolchain-pack.cjs"));
const fs = require_("node:fs");

const prefer = { pythonPrefer: ["3.14", "3.13", "3.12"], pythonFallback: "3.14" };

describe("the Python container image", () => {
  it("is the series the python-fit answer chose, for 3.13 and for 3.14", () => {
    for (const fit of ["3.13", "3.14"]) {
      const policy = pack.versionPolicy(prefer, { fit });
      expect(sandbox.pythonContainerImage(policy)).toBe(`python:${fit}-alpine`);
    }
  });

  it("agrees with pythonSeries for the policy it is given and has a series when none is passed", () => {
    const policy = pack.versionPolicy(prefer, { fit: "3.13" });
    expect(sandbox.pythonContainerImage(policy)).toBe(
      `python:${pack.pythonNames(pack.pythonSeries(policy)).series}-alpine`,
    );
    expect(sandbox.pythonContainerImage()).toMatch(/^python:3\.\d+-alpine$/);
  });

  it("no Python minor is typed in the sandbox runner", () => {
    const text = fs.readFileSync(path.join(root, "electron/sandbox.cjs"), "utf8");
    expect(text).not.toMatch(/python:3\.\d+/);
  });
});
