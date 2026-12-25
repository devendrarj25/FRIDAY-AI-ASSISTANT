async function run({ text } = {}) {
  if (text == null) return { ok: false, error: "Text is required." };
  try {
    return { ok: true, text: decodeURIComponent(String(text)) };
  } catch {
    return {
      ok: false,
      error: "That is not URL-encoded text: a % must be followed by two hex digits, as in %20.",
    };
  }
}
module.exports = { run };
