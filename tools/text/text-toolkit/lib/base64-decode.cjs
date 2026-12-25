async function run({ text } = {}) {
  if (!text) return { ok: false, error: "Base64 text is required." };
  const src = String(text)
    .replace(/^data:[^,]*;base64,/i, "")
    .replace(/\s+/g, "")
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .replace(/=+$/, "");
  // Node skips every character that is not base64, so a wrong text would come back as noise.
  if (!/^[A-Za-z0-9+/]+$/.test(src) || src.length % 4 === 1)
    return { ok: false, error: "That is not base64 text." };
  const buf = Buffer.from(src, "base64");
  try {
    const plain = new TextDecoder("utf-8", { fatal: true }).decode(buf);
    return { ok: true, text: plain, bytes: buf.length };
  } catch {
    return {
      ok: false,
      bytes: buf.length,
      error: "That base64 holds a file (a picture, for example), not text.",
    };
  }
}
module.exports = { run };
