/** Marks out, words in: lines and lists keep their shape, and the text of a code block stays. */
function plainText(markdown) {
  let fenced = false;
  const lines = [];
  for (const raw of markdown.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(raw)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) {
      lines.push(raw);
      continue;
    }
    if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(raw) || /^\s*\|?[\s:|-]*-{3,}[\s:|-]*$/.test(raw))
      continue;
    lines.push(
      raw
        .replace(/^\s{0,3}#{1,6}\s+/, "")
        .replace(/^(?:\s*>\s?)+/, "")
        .replace(/^(\s*)[-*+]\s+(?:\[[ xX]\]\s+)?/, "$1")
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
        .replace(/`([^`]*)`/g, "$1")
        .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, "$2")
        .replace(/(?<![\p{L}\p{N}*])\*(?=\S)([^*]+?)(?<=\S)\*(?![\p{L}\p{N}*])/gu, "$1")
        .replace(/(?<![\p{L}\p{N}_])_(?=\S)([^_]+?)(?<=\S)_(?![\p{L}\p{N}_])/gu, "$1")
        .replace(/~~(.+?)~~/g, "$1"),
    );
  }
  return lines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function run({ text } = {}) {
  if (text == null) return { ok: false, error: "Text is required." };
  return { ok: true, text: plainText(String(text)) };
}
module.exports = { run };
