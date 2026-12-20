// FRIDAY · tools/productivity/notes-memory · lib/sensitivity
//
// Whether a line is personal-sensitive (health, religion, politics, sexuality, money, identity), read from the one
// cue table, config/memory-cues.json, with the same pattern rules as src/lib/friday/self/memory-cues.ts
// (`classifyPersonalSensitivity`): a `*` takes any letters, a space any run of spaces, matches are case-folded and
// letter-bounded. No second word list: core/__tests__/toolkits-knowledge.test.ts holds the two readers to the same
// answers. The config folder sits beside tools/ both in the checkout and in the packaged resources.
const fs = require("node:fs");
const path = require("node:path");

const TABLE = path.join(__dirname, "..", "..", "..", "..", "config", "memory-cues.json");
const LETTER = "\\p{L}\\p{M}\\p{N}";

function cuePiece(word) {
  return String(word)
    .trim()
    .split("*")
    .map((part) =>
      part
        .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
        .replace(/\s+/g, "\\s+")
        .replace(/['’]/g, "['’]?"),
    )
    .join("[\\p{L}\\p{M}]*");
}

function compileCues(words) {
  const pieces = (words || []).filter((word) => String(word).trim()).map(cuePiece);
  if (!pieces.length) return /(?!)/u;
  return new RegExp(`(?<![${LETTER}])(?:${pieces.join("|")})(?![${LETTER}])`, "iu");
}

let compiled = null;
function classes() {
  if (compiled) return compiled;
  const table = JSON.parse(fs.readFileSync(TABLE, "utf8"));
  compiled = Object.entries(table.sensitive || {}).map(([name, words]) => [
    name,
    compileCues(words),
  ]);
  return compiled;
}

/** `{ sensitive, category }` for a line. */
function personalSensitivity(text) {
  const value = String(text || "");
  for (const [name, re] of classes())
    if (re.test(value)) return { sensitive: true, category: name };
  return { sensitive: false, category: null };
}

module.exports = { personalSensitivity, compileCues, TABLE };
