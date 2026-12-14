"use strict";
/**
 * The true cause of a failed network call, read from the error's own codes before its text: one classifier for the
 * download engine, the voice installer, the resolver and the setup scripts, so a certificate that is not trusted, a DNS
 * failure, a timeout, a reset, a rate limit and a missing file are each said as what they are, and nothing is called
 * "offline" unless a connectivity probe failed for every host (electron/net-status.cjs).
 * Dependency-free: it loads before the Node packages are installed.
 */

const CERT_CODES = new Set([
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "CERT_HAS_EXPIRED",
  "CERT_UNTRUSTED",
  "CERT_NOT_YET_VALID",
  "ERR_TLS_CERT_ALTNAME_INVALID",
]);
const TIMEOUT_CODES = new Set([
  "ETIMEDOUT",
  "ESOCKETTIMEDOUT",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "ABORT_ERR",
]);
const IPV6_CODES = new Set(["ENETUNREACH", "EHOSTUNREACH", "EADDRNOTAVAIL", "EAFNOSUPPORT"]);

/** Every code and message the error carries, its cause and the errors of a dual-stack connect included. */
function evidence(err) {
  const parts = [];
  const add = (e) => {
    if (!e || typeof e !== "object") {
      if (e) parts.push(String(e));
      return;
    }
    parts.push(String(e.code || ""), String(e.message || ""));
  };
  const text = typeof err === "string" ? err : "";
  if (text) parts.push(text);
  else {
    add(err);
    add(err?.cause);
    for (const inner of [...(err?.errors || []), ...(err?.cause?.errors || [])]) add(inner);
  }
  return parts.filter(Boolean).join(" ");
}

/** The HTTP status an error names: its own number, or an anchored "HTTP 503" / "status 429" in the text. */
function statusOf(err, text) {
  const own = Number(err?.status || err?.statusCode || err?.cause?.status || 0);
  if (own >= 100 && own < 600) return own;
  const hit = /\b(?:HTTP|status(?: code)?)[ :]+([1-5]\d{2})\b/i.exec(text);
  return hit ? Number(hit[1]) : 0;
}

const LABELS = {
  cert: "certificate not trusted by Node (NODE_USE_SYSTEM_CA=1 uses the Windows store)",
  dns: "DNS lookup failed",
  timeout: "timed out",
  reset: "connection reset",
  ipv6: "IPv6 route unreachable",
  refused: "connection refused",
  proxy: "proxy refused the request",
  unauthorized: "refused (401)",
  forbidden: "refused (403)",
  notfound: "not found (404)",
  rate: "rate limited (429)",
  server: "server error",
  tls: "TLS handshake failed",
  network: "network error",
  other: "failed",
};

/**
 * `{ kind, label, status, network }` for an error (or an error text). `network` is true when the line itself failed
 * (DNS, timeout, reset, refused, unreachable, TLS), false for an HTTP answer, a hash, a disk or anything else.
 */
function classifyNetworkError(err) {
  const text = evidence(err);
  const status = statusOf(err, text);
  const codes = text.toUpperCase();
  const has = (set) => [...set].some((code) => codes.includes(code));
  const done = (kind, extra = "") => ({
    kind,
    label: extra ? `${LABELS[kind]} (${extra})` : LABELS[kind],
    status,
    network: ["cert", "dns", "timeout", "reset", "ipv6", "refused", "tls", "network"].includes(
      kind,
    ),
  });
  if (status === 429) return done("rate");
  if (status === 407) return done("proxy", "HTTP 407");
  if (status === 401) return done("unauthorized");
  if (status === 403) return done("forbidden");
  if (status === 404 || status === 410) return done("notfound");
  if (status >= 500) return done("server", `HTTP ${status}`);
  if (
    has(CERT_CODES) ||
    /unable to verify the first certificate|self[- ]signed certificate|certificate (?:has expired|is not trusted|verify)|invalid peer certificate|UnknownIssuer/i.test(
      text,
    )
  ) {
    return done("cert");
  }
  if (/ENOTFOUND|EAI_AGAIN|EAI_NODATA|getaddrinfo/i.test(text)) return done("dns");
  if (has(IPV6_CODES)) return done("ipv6");
  if (has(TIMEOUT_CODES) || /timed out|timeout|did not answer/i.test(text)) return done("timeout");
  if (
    /ECONNRESET|EPIPE|socket hang up|connection (?:was )?(?:reset|cut|closed)|other side closed/i.test(
      text,
    )
  ) {
    return done("reset");
  }
  if (/ECONNREFUSED/i.test(text)) return done("refused");
  if (/EPROTO|\bSSL\b|\bTLS\b|handshake/i.test(text)) return done("tls");
  if (/fetch failed|\bsocket\b|UND_ERR_|network|no response/i.test(text)) return done("network");
  return done("other");
}

/** One line for the owner: the true cause, then the raw message when it adds the host or the code. */
function describeNetworkError(err) {
  const got = classifyNetworkError(err);
  const raw = String(
    typeof err === "string" ? err : err?.cause?.message || err?.message || "",
  ).trim();
  return raw && !raw.toLowerCase().includes(got.label.split(" (")[0])
    ? `${got.label}: ${raw}`
    : got.label;
}

/**
 * The one word that names why a bare "fetch failed" failed: the code of its cause (ENOTFOUND, ECONNRESET,
 * UND_ERR_CONNECT_TIMEOUT), else the code of the first error of a dual-stack connect, else the cause's own message.
 * "" when the error carries no cause.
 */
function causeWord(err) {
  const cause = err && typeof err === "object" ? err.cause : null;
  if (!cause || typeof cause !== "object") return "";
  const first = Array.isArray(cause.errors) ? cause.errors.find((e) => e && e.code) : null;
  return String(cause.code || first?.code || cause.message || "").trim();
}

module.exports = { classifyNetworkError, describeNetworkError, causeWord, statusOf, LABELS };
