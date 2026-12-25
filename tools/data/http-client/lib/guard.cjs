// FRIDAY · tools/data/http-client · lib/guard
//
// The address guard of the HTTP client. It runs inside the socket's DNS lookup, so the address that is checked is
// the address that is connected to (no DNS-rebinding gap between a check and the request). Refused unless the
// owner switched local access on for this toolkit: loopback, private (RFC 1918), link-local (including the cloud
// metadata address 169.254.169.254), CGNAT, multicast, reserved, IPv6 loopback, unique-local and link-local, and
// IPv4-mapped forms of all of those. FRIDAY's own ports are refused even when local access is on.

const dns = require("node:dns");
const net = require("node:net");

const V4_BLOCKS = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

/** Ports FRIDAY itself listens on (kernel, portable kernel, OAuth callback, local model runners). */
const FRIDAY_PORTS = new Set([8765, 8766, 18765, 8083, 8177, 8080]);

const v4Number = (ip) => ip.split(".").reduce((acc, part) => acc * 256 + Number(part), 0);

/** The eight 16-bit groups of an IPv6 address (with "::" expanded and a dotted IPv4 tail read), or null. */
function hextets(ip) {
  let text = ip;
  const tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (tail) {
    const [a, b, c, d] = tail[1].split(".").map(Number);
    text = `${text.slice(0, -tail[1].length)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0;
  const parts = [...head, ...Array(Math.max(0, fill)).fill("0"), ...rest].map((p) =>
    parseInt(p, 16),
  );
  return parts.length === 8 && parts.every((p) => Number.isInteger(p) && p >= 0 && p <= 0xffff)
    ? parts
    : null;
}

function isPrivateAddress(address) {
  let ip = String(address || "")
    .replace(/^\[|\]$/g, "")
    .toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
  if (mapped) ip = mapped[1];
  if (net.isIPv4(ip)) {
    const value = v4Number(ip);
    return V4_BLOCKS.some(([base, bits]) => {
      const start = v4Number(base);
      return value >= start && value < start + 2 ** (32 - bits);
    });
  }
  if (net.isIPv6(ip)) {
    const h = hextets(ip);
    if (!h) return true;
    const v4At = (a, b) => `${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`;
    if (h.slice(0, 6).every((part) => part === 0)) return true; // ::, ::1 and IPv4-compatible ::a.b.c.d
    if (h.slice(0, 5).every((part) => part === 0) && h[5] === 0xffff)
      return isPrivateAddress(v4At(h[6], h[7])); // IPv4-mapped
    if ((h[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
    if ((h[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link local
    if ((h[0] & 0xffc0) === 0xfec0) return true; // fec0::/10 site local (deprecated)
    if ((h[0] & 0xff00) === 0xff00) return true; // multicast
    if (h[0] === 0x64 && h[1] === 0xff9b) return true; // NAT64 can reach private IPv4
    if (h[0] === 0x2002) return isPrivateAddress(v4At(h[1], h[2])); // 6to4 of an IPv4 address
    if (h[0] === 0x2001 && h[1] === 0xdb8) return true; // documentation
    return false;
  }
  return true;
}

/** Checks a URL before any socket opens: scheme, credentials in the URL, FRIDAY ports, literal addresses. */
function checkUrl(raw, { allowLocal = false } = {}) {
  let url;
  try {
    url = new URL(String(raw || ""));
  } catch {
    return { ok: false, error: "That is not a valid URL." };
  }
  if (!["http:", "https:"].includes(url.protocol))
    return { ok: false, error: "Only http and https URLs are allowed." };
  if (url.username || url.password)
    return {
      ok: false,
      error: "Put no user name or password in the URL; use a saved secret header.",
    };
  const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const local = /^localhost$|\.localhost$|\.local$|\.internal$/i.test(host);
  if (FRIDAY_PORTS.has(port) && (local || (net.isIP(host) && isPrivateAddress(host))))
    return {
      ok: false,
      blocked: true,
      error: "FRIDAY's own services cannot be called from the HTTP client.",
    };
  if (!allowLocal && (local || (net.isIP(host) && isPrivateAddress(host))))
    return {
      ok: false,
      blocked: true,
      error:
        "Requests to this PC or the local network are blocked. The owner can allow local addresses for the HTTP API Client in Tools, Details.",
    };
  return { ok: true, url };
}

/** A dns.lookup for http.request that refuses private addresses (unless allowed) at connect time. */
function guardedLookup({ allowLocal = false, port = 0, resolver = dns.lookup } = {}) {
  return (hostname, options, callback) => {
    const cb = typeof options === "function" ? options : callback;
    resolver(hostname, { all: true }, (error, addresses) => {
      if (error) return cb(error);
      const list = Array.isArray(addresses) ? addresses : [{ address: addresses, family: 4 }];
      const blocked = list.find((a) => isPrivateAddress(a.address));
      if (blocked && (!allowLocal || FRIDAY_PORTS.has(Number(port)))) {
        const refusal = new Error(
          `${hostname} resolves to a local address (${blocked.address}), which is blocked.`,
        );
        refusal.code = "FRIDAY_BLOCKED_ADDRESS";
        return cb(refusal);
      }
      const opts = typeof options === "object" && options ? options : {};
      if (opts.all) return cb(null, list);
      return cb(null, list[0].address, list[0].family);
    });
  };
}

module.exports = { isPrivateAddress, checkUrl, guardedLookup, FRIDAY_PORTS };
