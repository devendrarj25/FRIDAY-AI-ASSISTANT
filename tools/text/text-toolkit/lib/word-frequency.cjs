/** A word in any script: letters with their marks (so "नमस्ते" is one word), digits, and an apostrophe or joiner inside. */
const WORD =
  /[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:['\u2019\u200c\u200d]+[\p{L}\p{N}][\p{L}\p{M}\p{N}]*)*/gu;

async function run({ text, limit = 40 } = {}) {
  if (text == null) return { ok: false, error: "Text is required." };
  const cap = Math.min(200, Math.max(1, Number(limit) || 40));
  const counts = new Map();
  for (const word of String(text).normalize("NFC").toLowerCase().match(WORD) || []) {
    // A single Latin letter or digit is not counted as a word, as before; one letter is a word in other scripts.
    if (/^[a-z0-9]$/.test(word)) continue;
    counts.set(word, (counts.get(word) || 0) + 1);
  }
  const ranked = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, cap)
    .map(([word, count]) => ({ word, count }));
  return { ok: true, unique: counts.size, ranked };
}
module.exports = { run };
