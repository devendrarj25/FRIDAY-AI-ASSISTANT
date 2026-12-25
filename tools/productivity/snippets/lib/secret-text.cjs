// FRIDAY · tools/productivity/snippets · lib/secret-text
//
// Does a text look like it holds a password, a key or a card number? Those belong in the Secrets Vault (sealed by
// Windows), not in a list that is copied around. It answers the kind it saw, never the value; an account number or an
// address is not one of them, because the owner shares those on purpose.
const LABELLED =
  /(?<![\p{L}\p{M}])(password|passwd|passcode|pwd|pin|otp|cvv|secret|api[ _-]?key|access[ _-]?token|token|पासवर्ड|पिन)\s*(?:is|hai|है|[:=])+\s*(\S+)/giu;
const TOKENS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(?:sk|pk|rk)[-_](?:live|test|proj|ant)?[-_]?[A-Za-z0-9_-]{20,}/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/,
  /\bgithub_pat_[A-Za-z0-9_]{30,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{30,}/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./,
];

function luhn(digits) {
  let sum = 0;
  for (let i = 0; i < digits.length; i += 1) {
    let n = Number(digits[digits.length - 1 - i]);
    if (i % 2) n = n * 2 > 9 ? n * 2 - 9 : n * 2;
    sum += n;
  }
  return sum % 10 === 0;
}

function secretKind(text) {
  const source = String(text || "");
  if (TOKENS.some((re) => re.test(source))) return "a key or access token";
  for (const { 1: name, 2: value, index } of source.matchAll(LABELLED)) {
    const bare = value.replace(/[.,;:!?)]+$/, "");
    // "PIN: 110001" in an address is the postal code; six digits after "UPI" or "ATM" are not.
    if (
      /^(?:pin|पिन)$/iu.test(name) &&
      /^[1-9]\d{5}$/.test(bare) &&
      !/(?:upi|atm|card|bank|mobile)\s*$/i.test(source.slice(0, index))
    )
      continue;
    if (bare.length >= 3 && !/^(?:\{|https?:)/i.test(bare) && /[^\p{L}\p{M}]/u.test(bare))
      return "a password or code";
  }
  for (const [run] of source.matchAll(
    /(?<![\d-])(?:[2-6]\d{3})(?:[ -]?\d{4}){2}[ -]?\d{3,4}(?![\d-])/g,
  ))
    if (luhn(run.replace(/\D/g, ""))) return "a card number";
  const whole = source.trim();
  // One unbroken word that mixes everything a password mixes, and is no address.
  if (
    /^\S{8,64}$/.test(whole) &&
    /[a-z]/.test(whole) &&
    /[A-Z]/.test(whole) &&
    /\d/.test(whole) &&
    /[!@#$%^&*()_+=~?]/.test(whole) &&
    !/[{}]|:\/\/|^\S+@[\w-]+\.\w+$/.test(whole)
  )
    return "a password or code";
  return null;
}

module.exports = { secretKind };
