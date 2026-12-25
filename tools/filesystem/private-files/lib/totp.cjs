// FRIDAY · tools/filesystem/private-files · lib/totp
//
// Time-based one-time codes (RFC 6238, over RFC 4226), from a base32 key or an otpauth:// address.
"use strict";

const crypto = require("node:crypto");

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const HASHES = { SHA1: "sha1", SHA256: "sha256", SHA512: "sha512" };

/** The bytes of a base32 key (spaces, dashes, case and padding do not matter), or null. */
function fromBase32(text) {
  const clean = String(text || "")
    .toUpperCase()
    .replace(/[\s-]/g, "")
    .replace(/=+$/, "");
  if (!clean || /[^A-Z2-7]/.test(clean)) return null;
  let bits = 0;
  let value = 0;
  const out = [];
  for (const char of clean) {
    value = (value << 5) | ALPHABET.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >>> bits) & 255);
      value &= (1 << bits) - 1;
    }
  }
  return Buffer.from(out);
}

/** The record to keep for a key or an otpauth:// address: `{ key, algorithm, digits, period, issuer?, account? }`. */
function read(raw) {
  const text = String(raw || "").trim();
  let key = text;
  const record = { algorithm: "SHA1", digits: 6, period: 30 };
  if (/^otpauth:/i.test(text)) {
    let url;
    try {
      url = new URL(text);
    } catch {
      return { error: "That otpauth address is not valid." };
    }
    if (url.host.toLowerCase() !== "totp")
      return { error: "That is a counter-based key. FRIDAY makes time-based codes only." };
    key = url.searchParams.get("secret") || "";
    let label = "";
    try {
      label = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
    } catch {
      label = "";
    }
    const [first, ...rest] = label.split(":");
    const issuer = url.searchParams.get("issuer") || (rest.length ? first : "");
    const account = (rest.length ? rest.join(":") : first).trim();
    if (issuer) record.issuer = issuer.trim().slice(0, 80);
    if (account) record.account = account.slice(0, 120);
    record.algorithm = (url.searchParams.get("algorithm") || "SHA1").toUpperCase().replace("-", "");
    record.digits = Number(url.searchParams.get("digits") || 6);
    record.period = Number(url.searchParams.get("period") || 30);
  }
  const bytes = fromBase32(key);
  if (!bytes || bytes.length < 10)
    return {
      error:
        "The setup key is not complete. It is the long text of letters and the digits 2 to 7 shown under the QR code.",
    };
  if (!Object.hasOwn(HASHES, record.algorithm))
    return { error: `${record.algorithm} codes are not supported.` };
  if (![6, 7, 8].includes(record.digits)) return { error: "Codes have 6, 7 or 8 digits." };
  if (!Number.isInteger(record.period) || record.period < 15 || record.period > 120)
    return { error: "Codes change every 15 to 120 seconds." };
  return { record: { ...record, key: key.toUpperCase().replace(/[\s=-]/g, "") } };
}

/** The code at `now` (ms) and the seconds it stays valid. */
function code(record, now) {
  const seconds = Math.floor(now / 1000);
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(Math.floor(seconds / record.period)));
  const mac = crypto
    .createHmac(HASHES[record.algorithm], fromBase32(record.key))
    .update(message)
    .digest();
  const at = mac[mac.length - 1] & 15;
  const number = (mac.readUInt32BE(at) & 0x7fffffff) % 10 ** record.digits;
  return {
    code: String(number).padStart(record.digits, "0"),
    secondsLeft: record.period - (seconds % record.period),
  };
}

module.exports = { read, code, fromBase32 };
