"use strict";
/**
 * The one size-capped body reader for the scripts that read a registry: python-fit (PyPI JSON) and cap-watch (npm and
 * PyPI JSON, an index page). A Content-Length over the cap is refused before a byte is read, and a body without one (or
 * one that lies) stops the moment the cap is reached, so a hostile or broken registry cannot fill memory.
 */

const DEFAULT_CAP_BYTES = 32 * 1024 * 1024;

/**
 * The body of a fetch Response, parsed as JSON (or returned as text with { text: true }), read under a size cap.
 * Throws an Error that names `url` when the body is larger than `cap`.
 */
async function readCapped(
  res,
  cap = DEFAULT_CAP_BYTES,
  url = "the registry",
  { text = false } = {},
) {
  const refuse = (bytes) =>
    new Error(`answer from ${url} is too large (${bytes} bytes, cap ${cap})`);
  const finish = (body) => (text ? body : JSON.parse(body));
  const declared = Number(res.headers && res.headers.get && res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > cap) {
    try {
      await res.body?.cancel();
    } catch {
      /* the stream is already closed */
    }
    throw refuse(declared);
  }
  if (!res.body || typeof res.body.getReader !== "function") {
    const whole = await res.text();
    if (Buffer.byteLength(whole) > cap) throw refuse(Buffer.byteLength(whole));
    return finish(whole);
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) {
      await reader.cancel().catch(() => {});
      throw refuse(total);
    }
    chunks.push(value);
  }
  return finish(Buffer.concat(chunks).toString("utf8"));
}

module.exports = { DEFAULT_CAP_BYTES, readCapped };
