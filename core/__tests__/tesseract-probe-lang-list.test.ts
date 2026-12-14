/**
 * The Tesseract English probe names where Tesseract looked and why it found nothing (owner log 2026-12-13: "tesseract
 * --list-langs gave no list" with a TESSDATA_PREFIX that held no eng.traineddata), and asks once more with the engine's
 * own tessdata folder before it calls English missing. Pure functions of scripts/doctor-probes.cjs: every process and
 * file check is injected, nothing starts on this machine.
 */
import { describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const probes = require_(path.join(root, "scripts/doctor-probes.cjs"));

const EXE_DIR = "C:\\Program Files\\Tesseract-OCR";
const BAD = "D:\\old\\tessdata";
const EMPTY_LIST = [
  `Error opening data file ${BAD}\\eng.traineddata`,
  'Please make sure the TESSDATA_PREFIX environment variable is set to your "tessdata" directory.',
  "Failed loading language 'eng'",
  `List of available languages in "${BAD}" (0):`,
].join("\r\n");
const GOOD_LIST = `List of available languages in "${EXE_DIR}\\tessdata" (2):\r\neng\r\nosd\r\n`;

describe("the parser names the folder and the cause", () => {
  it("'(0):' plus stderr lines: folder, first cause, eng false, nothing listed", () => {
    const got = probes.tesseractLanguages(EMPTY_LIST);
    expect(got).toMatchObject({ listed: false, eng: false, hin: false, langs: [] });
    expect(got.folder).toBe(BAD);
    expect(got.cause).toBe(`Error opening data file ${BAD}\\eng.traineddata`);
  });

  it("a normal list keeps its answer and names the folder, with no cause", () => {
    const got = probes.tesseractLanguages(GOOD_LIST);
    expect(got).toMatchObject({ listed: true, eng: true, langs: ["eng", "osd"] });
    expect(got.folder).toBe(`${EXE_DIR}\\tessdata`);
    expect(got.cause).toBe("");
  });

  it("an older build that prints the list to stderr only (no folder in the header) still parses", () => {
    const got = probes.tesseractLanguages("List of available languages (2):\neng\nhin\n");
    expect(got).toMatchObject({ listed: true, eng: true, hin: true, folder: "" });
  });

  it("'Failed loading language' alone is a cause; empty or null text has neither", () => {
    expect(probes.tesseractLanguages("Failed loading language 'eng'").cause).toBe(
      "Failed loading language 'eng'",
    );
    expect(probes.tesseractLanguages("")).toMatchObject({ folder: "", cause: "" });
    expect(probes.tesseractLanguages(null)).toMatchObject({ folder: "", cause: "" });
  });
});

describe("tesseractEnglish asks once more with the engine's own tessdata folder", () => {
  const folders = [BAD, "C:\\Users\\me\\AppData\\Local\\FRIDAY\\tools\\tessdata"];

  it("lists on the first ask: no retry", () => {
    const ask = vi.fn(() => GOOD_LIST);
    const got = probes.tesseractEnglish({ ask, exeDir: EXE_DIR, folders: [], env: {} });
    expect(ask).toHaveBeenCalledTimes(1);
    expect(got).toMatchObject({ eng: true, retried: false });
  });

  it("no language listed: retries with TESSDATA_PREFIX of <exe dir>\\tessdata and passes, naming the old prefix", () => {
    const ask = vi.fn((prefix?: string) => (prefix ? GOOD_LIST : EMPTY_LIST));
    const got = probes.tesseractEnglish({
      ask,
      exeDir: EXE_DIR,
      folders,
      env: { TESSDATA_PREFIX: BAD },
      exists: (file: string) => file === `${EXE_DIR}\\tessdata\\eng.traineddata`,
    });
    expect(ask.mock.calls.map((call) => call[0])).toEqual([undefined, `${EXE_DIR}\\tessdata`]);
    expect(got).toMatchObject({
      eng: true,
      retried: true,
      usedFolder: `${EXE_DIR}\\tessdata`,
      badPrefix: BAD,
    });
    expect(got.found).toBe(
      `eng (in ${EXE_DIR}\\tessdata; TESSDATA_PREFIX=${BAD} holds no eng.traineddata)`,
    );
  });

  it("falls through to the FRIDAY tessdata folder when the engine's own holds no eng", () => {
    const friday = folders[1];
    const ask = vi.fn((prefix?: string) => (prefix === friday ? GOOD_LIST : EMPTY_LIST));
    const got = probes.tesseractEnglish({
      ask,
      exeDir: EXE_DIR,
      folders,
      env: { TESSDATA_PREFIX: BAD },
      exists: (file: string) => file === `${friday}\\eng.traineddata`,
    });
    expect(got).toMatchObject({ eng: true, retried: true, usedFolder: friday });
  });

  it("nothing helps: eng stays missing and the row names the folder tesseract looked in and the cause", () => {
    const ask = vi.fn(() => EMPTY_LIST);
    const got = probes.tesseractEnglish({
      ask,
      exeDir: EXE_DIR,
      folders: [],
      env: { TESSDATA_PREFIX: BAD },
      exists: () => false,
    });
    expect(got.eng).toBe(false);
    expect(got.found).toBe(
      `tesseract --list-langs listed no language in "${BAD}" (Error opening data file ${BAD}\\eng.traineddata)`,
    );
  });

  it("a folder without eng.traineddata is not asked; the prefix that just failed is not asked again", () => {
    const ask = vi.fn(() => EMPTY_LIST);
    probes.tesseractEnglish({
      ask,
      exeDir: EXE_DIR,
      folders: [BAD],
      env: { TESSDATA_PREFIX: BAD },
      exists: () => false,
    });
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("no output at all keeps the old words", () => {
    const got = probes.tesseractEnglish({ ask: () => "", exeDir: "", folders: [], env: {} });
    expect(got).toMatchObject({ eng: false, found: "tesseract --list-langs gave no list" });
  });
});

describe("check-environment wires it (source pin; the file cannot be required)", () => {
  const src = readFileSync(path.join(root, "scripts/check-environment.cjs"), "utf8");
  it("asks through probes.tesseractEnglish with a 60 s capture of stdout and stderr, and adds the warn row", () => {
    expect(src).toContain("probes.tesseractEnglish(");
    expect(src).toContain("60000");
    expect(src).toContain("TESSDATA_PREFIX points at a folder without eng.traineddata");
  });
});
