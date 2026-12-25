// FRIDAY · tools/data/http-client · lib/http
//
// One HTTP request with Node's http/https: the guarded DNS lookup (lib/guard.cjs) on every connection, redirects
// followed by hand (at most 5, each URL checked again, secret and Authorization headers dropped when the origin
// changes), a 20 s time limit, a 2 MB response cap, gzip/deflate/br decoding, and a secret value scrubbed from
// whatever comes back, so a server that echoes headers can never return it.

const http = require("node:http");
const https = require("node:https");
const zlib = require("node:zlib");
const { checkUrl, guardedLookup } = require("./guard.cjs");

const MAX_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 20000;
const MAX_REDIRECTS = 5;
const USER_AGENT = "FRIDAY-desktop (local assistant)";
const HOP_BY_HOP = new Set([
  "host",
  "connection",
  "content-length",
  "transfer-encoding",
  "upgrade",
  "te",
  "trailer",
]);

function decode(buffer, encoding) {
  const kind = String(encoding || "").toLowerCase();
  try {
    if (kind === "gzip" || kind === "x-gzip")
      return zlib.gunzipSync(buffer, { maxOutputLength: MAX_BYTES * 4 });
    if (kind === "deflate") return zlib.inflateSync(buffer, { maxOutputLength: MAX_BYTES * 4 });
    if (kind === "br") return zlib.brotliDecompressSync(buffer, { maxOutputLength: MAX_BYTES * 4 });
  } catch {
    return buffer;
  }
  return buffer;
}

function once(url, { method, headers, body, allowLocal, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const lib = url.protocol === "https:" ? https : http;
    const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
    const req = lib.request(
      url,
      {
        method,
        headers,
        lookup: guardedLookup({ allowLocal, port }),
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        let size = 0;
        let truncated = false;
        res.on("data", (chunk) => {
          if (truncated) return;
          size += chunk.length;
          if (size > MAX_BYTES) {
            truncated = true;
            chunks.push(chunk.subarray(0, chunk.length - (size - MAX_BYTES)));
            res.destroy();
            return;
          }
          chunks.push(chunk);
        });
        const done = () =>
          resolve({
            status: res.statusCode,
            statusText: res.statusMessage,
            headers: res.headers,
            raw: Buffer.concat(chunks),
            truncated,
          });
        res.on("end", done);
        res.on("close", done);
        res.on("error", (error) => (truncated ? done() : reject(error)));
      },
    );
    // `timeout` above only catches an idle socket; this caps the whole exchange, so a server that trickles bytes
    // cannot hold the request past the limit either.
    const limit = new Error(`No answer within ${timeoutMs / 1000} s.`);
    const timer = setTimeout(() => req.destroy(limit), timeoutMs);
    if (timer.unref) timer.unref();
    req.on("timeout", () => req.destroy(limit));
    req.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    req.on("close", () => clearTimeout(timer));
    if (body != null && body !== "") req.write(body);
    req.end();
  });
}

const scrub = (text, secret) =>
  secret && secret.length >= 4 ? String(text).split(secret).join("[secret]") : String(text);

/**
 * request({ method, url, headers, body, secret: { name, value } | null, allowLocal }) →
 * { ok, status, statusText, url, redirects, headers, contentType, json?, text?, bytes, truncated, ms }.
 */
async function send({
  method = "GET",
  url,
  headers = {},
  body = null,
  secret = null,
  allowLocal = false,
  timeoutMs = TIMEOUT_MS,
}) {
  const started = Date.now();
  let current = checkUrl(url, { allowLocal });
  if (!current.ok) return current;
  let verb = String(method).toUpperCase();
  let payload = body;
  const base = { "user-agent": USER_AGENT, accept: "*/*", "accept-encoding": "gzip, deflate, br" };
  for (const [name, value] of Object.entries(headers || {})) {
    const key = String(name).toLowerCase();
    if (!HOP_BY_HOP.has(key) && /^[!#$%&'*+.^_`|~0-9a-z-]+$/.test(key)) base[key] = String(value);
  }
  const origin = current.url.origin;
  const redirects = [];
  for (let hop = 0; ; hop++) {
    const sameOrigin = current.url.origin === origin;
    const sendHeaders = { ...base };
    if (secret && sameOrigin) sendHeaders[String(secret.name).toLowerCase()] = secret.value;
    if (!sameOrigin) {
      delete sendHeaders.authorization;
      delete sendHeaders.cookie;
      if (secret) delete sendHeaders[String(secret.name).toLowerCase()];
    }
    if (payload != null && payload !== "")
      sendHeaders["content-length"] = String(Buffer.byteLength(payload));
    let res;
    try {
      res = await once(current.url, {
        method: verb,
        headers: sendHeaders,
        body: payload,
        allowLocal,
        timeoutMs,
      });
    } catch (error) {
      return {
        ok: false,
        blocked: error && error.code === "FRIDAY_BLOCKED_ADDRESS",
        error: scrub(String((error && error.message) || error), secret && secret.value),
      };
    }
    const location = res.headers.location;
    if ([301, 302, 303, 307, 308].includes(res.status) && location) {
      if (hop >= MAX_REDIRECTS)
        return { ok: false, error: `More than ${MAX_REDIRECTS} redirects.`, redirects };
      const next = checkUrl(new URL(location, current.url).toString(), { allowLocal });
      if (!next.ok) return { ...next, redirects };
      redirects.push({ status: res.status, to: next.url.toString() });
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && verb === "POST")) {
        verb = verb === "HEAD" ? "HEAD" : "GET";
        payload = null;
        delete base["content-type"];
      }
      current = next;
      continue;
    }
    const contentType = String(res.headers["content-type"] || "");
    const buffer = decode(res.raw, res.headers["content-encoding"]);
    const text = scrub(buffer.toString("utf8"), secret && secret.value);
    const outHeaders = {};
    for (const [name, value] of Object.entries(res.headers)) {
      if (name === "set-cookie")
        outHeaders[name] = `${[].concat(value).length} cookie(s), values withheld`;
      else
        outHeaders[name] = scrub(
          Array.isArray(value) ? value.join(", ") : String(value),
          secret && secret.value,
        );
    }
    const answer = {
      ok: res.status < 400,
      status: res.status,
      statusText: res.statusText,
      url: current.url.toString(),
      redirects,
      headers: outHeaders,
      contentType,
      bytes: res.raw.length,
      truncated: res.truncated,
      ms: Date.now() - started,
    };
    if (verb !== "HEAD") {
      if (/json/i.test(contentType) && !res.truncated) {
        try {
          answer.json = JSON.parse(text);
        } catch {
          answer.text = text;
        }
      } else answer.text = text;
    }
    if (!answer.ok)
      answer.error = `The server answered ${res.status} ${res.statusText || ""}`.trim();
    return answer;
  }
}

module.exports = { send, scrub, MAX_BYTES, TIMEOUT_MS, MAX_REDIRECTS, USER_AGENT };
