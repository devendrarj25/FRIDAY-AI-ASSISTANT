const own = (value, key) =>
  value != null && typeof value === "object" && Object.prototype.hasOwnProperty.call(value, key);
const step = (value, key) => (own(value, key) ? value[key] : undefined);

async function run({ text, values } = {}) {
  if (text == null) return { ok: false, error: "Text is required." };
  let data = values;
  if (typeof values === "string") {
    try {
      data = JSON.parse(values);
    } catch (error) {
      return { ok: false, error: String(error.message || error) };
    }
  }
  if (!data || typeof data !== "object") data = {};
  const missing = new Set();
  // A name of any script, or a dotted path into a nested value; one without a value stays, and is reported.
  const out = String(text).replace(/\{\{\s*([\p{L}\p{M}\p{N}_.-]+)\s*\}\}/gu, (all, key) => {
    const value = own(data, key) ? data[key] : key.split(".").reduce(step, data);
    if (value == null) {
      missing.add(key);
      return all;
    }
    return typeof value === "object" ? JSON.stringify(value) : String(value);
  });
  return {
    ok: true,
    text: out,
    ...(missing.size
      ? { missing: [...missing], note: `No value was given for ${[...missing].join(", ")}.` }
      : {}),
  };
}
module.exports = { run };
