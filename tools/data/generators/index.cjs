// FRIDAY · tools/data/generators · Generators & Codes
//
// Passwords and passphrases (crypto.randomInt; the EFF large wordlist), a password strength check, QR codes and
// barcodes (own encoders: QR byte mode versions 1-40, Code 128, EAN-13, UPC-A) as SVG or PNG, placeholder text,
// and colour conversions with WCAG contrast. Passwords, passphrases and strength answers are private: they go to
// the owner only, never to a model or a log. Writing a code to a file asks; previews only return the SVG.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { createEnv, guarded, writeAtomic, Refusal } = require("../database/lib/toolkit-env.cjs");
const { encode } = require("./lib/qr-encode.cjs");
const { barcode } = require("./lib/barcode.cjs");
const { qrSvg, qrPng, barcodeSvg, barcodePng } = require("./lib/render.cjs");

const TITLE = "Generators & Codes";
const SKILLS = path.join(__dirname, "..", "..", "..", "skills", "core");
const WORDLIST = path.join(__dirname, "data", "eff_large_wordlist.txt");

const SETS = {
  lower: "abcdefghijklmnopqrstuvwxyz",
  upper: "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
  digits: "0123456789",
  symbols: "!@#$%^&*()-_=+[]{};:,.?/~",
};
const AMBIGUOUS = /[Il1O0o|`'";:,.]/g;

let words = null;
/** The 7776 words of the EFF large wordlist (CC BY 3.0, Electronic Frontier Foundation). */
function wordlist() {
  if (!words) {
    words = fs
      .readFileSync(WORDLIST, "utf8")
      .split(/\r?\n/)
      .map((line) => line.split("\t")[1])
      .filter(Boolean);
    if (words.length !== 7776) throw new Error("The passphrase wordlist is damaged.");
  }
  return words;
}

const skill = async (name) => import(pathToFileURL(path.join(SKILLS, name, "skill.mjs")).href);

function password({ length = 20, sets = {}, avoidAmbiguous = false }) {
  const chosen = Object.keys(SETS).filter((key) => sets[key] !== false);
  if (!chosen.length) return { ok: false, error: "Choose at least one character set." };
  const pools = chosen.map((key) =>
    avoidAmbiguous ? SETS[key].replace(AMBIGUOUS, "") : SETS[key],
  );
  const all = pools.join("");
  const size = Math.max(8, Math.min(128, Number(length) || 20));
  // One character from every chosen set, the rest from all of them, then a Fisher-Yates shuffle.
  const chars = pools.map((pool) => pool[crypto.randomInt(pool.length)]);
  while (chars.length < size) chars.push(all[crypto.randomInt(all.length)]);
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  const entropyBits = Math.round(size * Math.log2(all.length) * 10) / 10;
  const value = chars.join("");
  return {
    ok: true,
    private: true,
    password: value,
    length: size,
    sets: chosen,
    poolSize: all.length,
    entropyBits,
    answer: `${value}\n(${size} characters, about ${entropyBits} bits of entropy.)`,
  };
}

function passphrase({ words: count = 6, separator = "-", capitalize = false }) {
  const list = wordlist();
  const n = Math.max(3, Math.min(12, Number(count) || 6));
  const picked = [];
  for (let i = 0; i < n; i++) {
    const word = list[crypto.randomInt(list.length)];
    picked.push(capitalize ? word[0].toUpperCase() + word.slice(1) : word);
  }
  const value = picked.join(String(separator ?? "-"));
  const entropyBits = Math.round(n * Math.log2(list.length) * 10) / 10;
  return {
    ok: true,
    private: true,
    passphrase: value,
    words: n,
    entropyBits,
    source: "EFF large wordlist (CC BY 3.0)",
    answer: `${value}\n(${n} words, about ${entropyBits} bits of entropy.)`,
  };
}

async function strength({ password: secret }) {
  if (!String(secret ?? "")) return { ok: false, error: "Give the password to check." };
  const mod = await skill("saf-password-check");
  const result = await mod.run({ password: String(secret) });
  return { ...result, private: true };
}

function qrMatrix({ text, ecc }) {
  if (!String(text ?? "")) throw new Refusal("Give the text or link to put in the QR code.");
  return encode(String(text), { ecc: ecc || "M" });
}

async function writeCode(env, { out, format, overwrite }, makeSvg, makePng, stem) {
  const ext = format === "png" ? "png" : "svg";
  const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
  const target = await env.newFile(out, `${stem}-${stamp}.${ext}`, Boolean(overwrite));
  if (path.extname(target).toLowerCase() !== `.${ext}`)
    throw new Refusal(`The output file must end in .${ext}.`);
  if (env.probe) return { ok: true, probe: true, would: "write", out: target };
  const data = ext === "png" ? makePng() : makeSvg();
  writeAtomic(target, data);
  return { ok: true, out: target, format: ext, bytes: Buffer.byteLength(data) };
}

const LOREM = [
  "Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat.",
  "Duis aute irure dolor in reprehenderit in voluptate velit esse cillum dolore eu fugiat nulla pariatur. Excepteur sint occaecat cupidatat non proident, sunt in culpa qui officia deserunt mollit anim id est laborum.",
  "Sed ut perspiciatis unde omnis iste natus error sit voluptatem accusantium doloremque laudantium, totam rem aperiam, eaque ipsa quae ab illo inventore veritatis et quasi architecto beatae vitae dicta sunt explicabo.",
  "Nemo enim ipsam voluptatem quia voluptas sit aspernatur aut odit aut fugit, sed quia consequuntur magni dolores eos qui ratione voluptatem sequi nesciunt. Neque porro quisquam est, qui dolorem ipsum quia dolor sit amet.",
  "At vero eos et accusamus et iusto odio dignissimos ducimus qui blanditiis praesentium voluptatum deleniti atque corrupti quos dolores et quas molestias excepturi sint occaecati cupiditate non provident.",
];

const ACTIONS = {
  password: async (input) => password(input),
  passphrase: async (input) => passphrase(input),
  strength,
  qr: (input, env) =>
    guarded(async () => {
      const code = qrMatrix(input);
      const written = await writeCode(
        env,
        input,
        () => qrSvg(code.modules),
        () => qrPng(code.modules),
        "qr",
      );
      return { ...written, version: code.version, ecc: code.ecc, mask: code.mask, size: code.size };
    }),
  qr_preview: (input) =>
    guarded(async () => {
      const code = qrMatrix(input);
      return {
        ok: true,
        svg: qrSvg(code.modules),
        mimeType: "image/svg+xml",
        version: code.version,
        ecc: code.ecc,
        mask: code.mask,
        size: code.size,
      };
    }),
  barcode: (input, env) =>
    guarded(async () => {
      const code = barcode(String(input.kind || "code128"), input.text);
      const written = await writeCode(
        env,
        input,
        () => barcodeSvg(code.modules, code.text),
        () => barcodePng(code.modules),
        input.kind || "barcode",
      );
      return { ...written, kind: code.kind, text: code.text, check: code.check };
    }),
  barcode_preview: (input) =>
    guarded(async () => {
      const code = barcode(String(input.kind || "code128"), input.text);
      return {
        ok: true,
        svg: barcodeSvg(code.modules, code.text),
        mimeType: "image/svg+xml",
        kind: code.kind,
        text: code.text,
        check: code.check,
      };
    }),
  lorem: async ({ paragraphs = 1 }) => {
    const n = Math.max(1, Math.min(20, Number(paragraphs) || 1));
    const list = Array.from({ length: n }, (_, i) => LOREM[i % LOREM.length]);
    return { ok: true, paragraphs: list, text: list.join("\n\n"), answer: list.join("\n\n") };
  },
  color: async ({ input, background }) => {
    const mod = await skill("dev-color-contrast");
    return mod.run({
      foreground: input,
      ...(background ? { background } : {}),
      text: String(input ?? ""),
    });
  },
};

/** run({ action, ...params }, ctx) — one toolkit, many actions. */
async function run(input = {}, ctx = {}) {
  const { action, ...params } = input && typeof input === "object" ? input : {};
  const name = String(action || "");
  if (!Object.prototype.hasOwnProperty.call(ACTIONS, name)) {
    return {
      ok: false,
      error: `Unknown action "${name}". ${TITLE} actions: ${Object.keys(ACTIONS).join(", ")}.`,
    };
  }
  try {
    return await ACTIONS[name](params, createEnv(params, ctx || {}));
  } catch (error) {
    return { ok: false, action: name, error: String((error && error.message) || error) };
  }
}

module.exports = { run, actions: Object.keys(ACTIONS) };
