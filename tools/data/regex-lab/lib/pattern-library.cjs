// FRIDAY · tools/data/regex-lab · a vetted pattern library
//
// Each pattern carries the fixtures it must match and must not match; the tests run every one of them.
// The Indian formats follow the official layouts (PAN: 5 letters, 4 digits, 1 letter; GSTIN: state code, PAN,
// entity number, "Z", check character; PIN: 6 digits, never starting with 0; mobile: 10 digits starting 6-9).

const LIBRARY = {
  email: {
    pattern: "^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)*\\.[A-Za-z]{2,}$",
    flags: "",
    description: "A practical e-mail address check (local part @ domain with a top-level domain).",
    match: ["owner@example.com", "first.last+tag@mail.example.co.in"],
    noMatch: ["owner@", "@example.com", "owner@example", "two@@example.com"],
  },
  url: {
    pattern: "^https?:\\/\\/[A-Za-z0-9.-]+(?::\\d{1,5})?(?:[/?#][^\\s]*)?$",
    flags: "i",
    description: "An http or https web address.",
    match: ["https://example.com", "http://example.com:8080/a?b=1#c"],
    noMatch: ["ftp://example.com", "https://", "example.com", "https://exa mple.com"],
  },
  ipv4: {
    pattern:
      "^(?:(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)\\.){3}(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)$",
    flags: "",
    description: "An IPv4 address, each part 0-255.",
    match: ["192.168.1.10", "0.0.0.0", "255.255.255.255"],
    noMatch: ["256.1.1.1", "1.2.3", "01.2.3.4", "1.2.3.4.5"],
  },
  date_iso: {
    pattern: "^\\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\\d|3[01])$",
    flags: "",
    description:
      "An ISO 8601 calendar date (YYYY-MM-DD). It checks the shape, not the days in a month.",
    match: ["2026-12-20", "1999-01-31"],
    noMatch: ["2026-13-01", "2026-1-5", "20-12-2026", "2026-12-32"],
  },
  phone_in: {
    pattern: "^(?:\\+91[\\s-]?|0)?[6-9]\\d{9}$",
    flags: "",
    description: "An Indian mobile number: 10 digits starting 6-9, with an optional +91 or 0.",
    match: ["9876543210", "+91 9876543210", "+91-9876543210", "09876543210"],
    noMatch: ["5876543210", "987654321", "+1 9876543210", "98765432100"],
  },
  pincode_in: {
    pattern: "^[1-9]\\d{2}\\s?\\d{3}$",
    flags: "",
    description: "An Indian PIN code: 6 digits, the first never 0.",
    match: ["302001", "110 001"],
    noMatch: ["012345", "30200", "3020011"],
  },
  pan_in: {
    pattern: "^[A-Z]{5}\\d{4}[A-Z]$",
    flags: "",
    description: "An Indian PAN: 5 capital letters, 4 digits, 1 capital letter.",
    match: ["ABCDE1234F"],
    noMatch: ["ABCD1234F", "abcde1234f", "ABCDE12345"],
  },
  gstin_in: {
    pattern: "^\\d{2}[A-Z]{5}\\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$",
    flags: "",
    description:
      "An Indian GSTIN shape: state code, PAN, entity number, Z, check character (the check digit is not verified).",
    match: ["08ABCDE1234F1Z5", "27AAPFU0939F1ZV"],
    noMatch: ["08ABCDE1234F1X5", "8ABCDE1234F1Z5", "08ABCDE1234F0Z5"],
  },
  hex_color: {
    pattern: "^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$",
    flags: "",
    description: "A CSS hex colour: #rgb, #rgba, #rrggbb or #rrggbbaa.",
    match: ["#fff", "#1a2b3c", "#1A2B3C80"],
    noMatch: ["fff", "#12345", "#ggg"],
  },
};

module.exports = { LIBRARY, KINDS: Object.keys(LIBRARY) };
