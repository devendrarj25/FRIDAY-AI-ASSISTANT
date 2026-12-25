async function run({ text } = {}) {
  if (text == null) return { ok: false, error: "Text is required." };
  const src = String(text).replace(/\s+/g, "");
  if (!/^[0-9a-fA-F]*$/.test(src) || src.length % 2) {
    return { ok: false, error: "Need even-length hex." };
  }
  try {
    const plain = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(src, "hex"));
    return { ok: true, text: plain };
  } catch {
    return { ok: false, error: "That hex holds data, not text." };
  }
}
module.exports = { run };
