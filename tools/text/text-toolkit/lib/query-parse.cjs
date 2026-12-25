async function run({ text } = {}) {
  if (text == null || text === "") return { ok: false, error: "A query string is required." };
  const source = String(text).trim().replace(/#.*$/, "");
  // An address without a question mark has no parameters; a bare "a=1&b=2" is one.
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(source) && !source.includes("?"))
    return { ok: true, values: {}, note: "This address has no query string." };
  const raw = source.replace(/^[^?]*\?/, "");
  const params = new URLSearchParams(raw);
  const values = new Map();
  for (const [key, value] of params.entries())
    values.set(key, values.has(key) ? [].concat(values.get(key), value) : value);
  return { ok: true, values: Object.fromEntries(values) };
}
module.exports = { run };
