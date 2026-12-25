/** Without the punctuation of the sentence around it; a bracket the address itself opened stays. */
function trimEnd(url) {
  let out = url;
  for (;;) {
    const last = out[out.length - 1];
    if (/[.,;:!?\u0964*]/.test(last)) out = out.slice(0, -1);
    else if (last === ")" && out.split(")").length > out.split("(").length) out = out.slice(0, -1);
    else return out;
  }
}

async function run({ text } = {}) {
  if (text == null) return { ok: false, error: "Text is required." };
  const found = String(text).match(/https?:\/\/[^\s<>"'\]]+/gi) || [];
  const unique = [...new Set(found.map(trimEnd))];
  return { ok: true, count: unique.length, urls: unique.slice(0, 200) };
}
module.exports = { run };
