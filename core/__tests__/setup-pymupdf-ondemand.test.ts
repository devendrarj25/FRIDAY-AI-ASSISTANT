/**
 * Decision D-10: PyMuPDF (AGPL-3.0) is no default capability package. The default PDF path is pdfplumber with pypdfium2;
 * a missing PyMuPDF is an information line ("optional, on demand"), never a NOTICE, a WARN or an open Doctor row.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const runtime = createRequire(import.meta.url)(path.join(root, "scripts/python-runtime.cjs")) as {
  CAPABILITY_PACKAGES: string[];
};
const names = (file: string) =>
  read(file)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"))
    .map((line) => (/^[A-Za-z0-9_.-]+/.exec(line) || [""])[0]?.toLowerCase());

describe("PyMuPDF is on demand, pdfplumber and pypdfium2 are the default PDF path", () => {
  it("the capability package list names pdfplumber and pypdfium2 and not pymupdf", () => {
    const listed = runtime.CAPABILITY_PACKAGES.map((n) => n.toLowerCase());
    expect(listed).toEqual(expect.arrayContaining(["pdfplumber", "pypdfium2"]));
    expect(listed).not.toContain("pymupdf");
    const file = names("kernel/requirements-capabilities.txt");
    expect(file).toEqual(expect.arrayContaining(["pdfplumber", "pypdfium2"]));
    expect(file).not.toContain("pymupdf");
    expect(names("kernel/requirements-ondemand.txt")).toContain("pymupdf");
  });

  it("the environment check reports a missing PyMuPDF as an intentional information row, never a package row to repair", () => {
    const check = read("scripts/check-environment.cjs");
    const row = check.slice(check.indexOf('name: "Python package: pymupdf"'));
    expect(row.length).toBeGreaterThan(0);
    const body = row.slice(0, row.indexOf("});"));
    expect(body).toContain("required: false");
    expect(body).toContain("intentional: true");
    expect(body).toContain("info: true");
    expect(body).toContain("ok: true");
    expect(body).toContain('"not installed"');
    expect(body).not.toMatch(/optional|on demand/i);
    expect(check).not.toContain("import fitz");
    expect(check).not.toMatch(/pymupdf: "pymupdf"/);
  });

  it("setup-python no longer imports, requires or raises a notice for PyMuPDF", () => {
    const setup = read("scripts/setup-python.cjs");
    expect(setup).not.toContain('pin.name === "pymupdf"');
    expect(setup).not.toContain("import fitz");
    expect(setup).toContain(
      "info: pymupdf is not installed (PDF reading uses pdfplumber and pypdfium2)",
    );
    expect(setup).not.toContain("pymupdf is optional");
    const info = setup.slice(setup.indexOf('capture(python, ["-c", "import pymupdf"])'));
    expect(info.slice(0, info.indexOf("\n}\n"))).not.toContain("notice(");
  });
});
