// FRIDAY · tools/documents/pdf-studio · lib/qpdf
//
// qpdf argument lists (pure, so the tests check them without qpdf), and the argument file that keeps a
// password off the command line: qpdf reads "@file" as one argument per line, and the file is deleted at once.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const rotate = (input, out, degrees, range) => [
  input,
  out,
  range && range !== "1-z" ? `--rotate=+${degrees}:${range}` : `--rotate=+${degrees}`,
];

/** Keep the listed pages, in the listed order ("." is the input file itself, so its metadata stays). */
const select = (input, out, range) => [input, "--pages", ".", range, "--", out];

const compress = (input, out) => [
  input,
  out,
  "--object-streams=generate",
  "--compress-streams=y",
  "--recompress-flate",
  "--compression-level=9",
];

/** AES-256; the owner password is the same as the open password (the owner's own file). */
const protect = (input, out, password) => [
  input,
  out,
  "--encrypt",
  password,
  password,
  "256",
  "--",
];

const unlock = (input, out, password) => [input, out, `--password=${password}`, "--decrypt"];

/** qpdf exit codes: 0 done, 3 done with warnings, 2 failed. */
const succeeded = (code) => code === 0 || code === 3;

/** Write args to a private temp file and hand back ["@file"] plus a cleanup. A newline cannot be in an argument. */
function argFile(args) {
  if (args.some((a) => /[\r\n]/.test(String(a))))
    throw new Error("A password cannot contain a line break.");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-qpdf-"));
  const file = path.join(dir, "args.txt");
  fs.writeFileSync(file, `${args.join("\n")}\n`, { mode: 0o600 });
  return {
    args: [`@${file}`],
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

module.exports = { rotate, select, compress, protect, unlock, succeeded, argFile };
