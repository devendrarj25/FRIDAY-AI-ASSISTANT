async function run({ text, path: dotted } = {}) {
  if (text == null || text === "") return { ok: false, error: "JSON text is required." };
  if (!dotted) return { ok: false, error: "A dotted path is required." };
  try {
    let value = JSON.parse(String(text));
    // "items[0].name" and "items.0.name" are the same path; only what the JSON itself holds counts.
    const keys = String(dotted)
      .replace(/^\$\.?/, "")
      .replace(/\[(?:"([^"]*)"|'([^']*)'|([^\]]*))\]/g, (_, a, b, c) => `.${a ?? b ?? c}`)
      .split(".")
      .filter(Boolean);
    for (const key of keys) {
      if (
        value == null ||
        typeof value !== "object" ||
        !Object.prototype.hasOwnProperty.call(value, key)
      )
        return { ok: true, found: false, value: null };
      value = value[key];
    }
    return { ok: true, found: true, value };
  } catch (error) {
    return { ok: false, error: String(error.message || error) };
  }
}
module.exports = { run };
