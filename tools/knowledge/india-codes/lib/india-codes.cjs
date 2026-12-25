// FRIDAY · tools/knowledge/india-codes · lib/india-codes
//
// IFSC: the open list on this PC when the owner downloaded it (razorpay/ifsc releases, public domain, built from RBI and
// NPCI lists), else ifsc.razorpay.com. PIN codes: api.postalpincode.in, one developer's free service over India Post's
// data; when it is down, OpenStreetMap still tells the area. Neither is a government service and the answers say where
// they come from. The format check is skills/core/in-id-check (imported, not copied): it runs here, keeps nothing, and
// its answer never repeats the number.
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { createNet } = require("../../knowledge/lib/net.cjs");
const { politely, HOUR, MINUTE } = require("../../knowledge/lib/polite.cjs");
const { clean, createPlaces } = require("../../knowledge/lib/geo.cjs");
const { vpaOf } = require("../../../productivity/money-desk/lib/upi.cjs");
const { createBranches, breathe } = require("./branches.cjs");

const CHECKER = path.join(
  __dirname,
  "..",
  "..",
  "..",
  "..",
  "skills",
  "core",
  "in-id-check",
  "skill.mjs",
);
const IFSC_API = "https://ifsc.razorpay.com";
const MAP_API = "https://nominatim.openstreetmap.org";
const PIN_API = "https://api.postalpincode.in";
const LIST_URL = "https://github.com/razorpay/ifsc/releases/latest/download/IFSC.csv";
const MONTH = 30 * 24 * HOUR;
const IFSC = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const OFFLINE_NOTE = "Offline: this is the last copy I had.";
const fail = (error, extra = {}) => ({ ok: false, error, ...extra });

/** Banks as people name them, to the code their IFSCs begin with. */
const BANKS = {
  SBIN: "sbi|state bank|एसबीआई|स्टेट बैंक",
  HDFC: "hdfc|एचडीएफसी",
  ICIC: "icici|आईसीआईसीआई",
  PUNB: "pnb|punjab national|पीएनबी|पंजाब नेशनल बैंक",
  BARB: "bob|bank of baroda|baroda|बैंक ऑफ बड़ौदा",
  UTIB: "axis|एक्सिस बैंक|एक्सिस",
  KKBK: "kotak|kotak mahindra|कोटक",
  CNRB: "canara|केनरा बैंक|केनरा",
  UBIN: "union|union bank|यूनियन बैंक",
  BKID: "boi|bank of india|बैंक ऑफ इंडिया",
  IDIB: "indian bank|इंडियन बैंक",
  IOBA: "iob|indian overseas",
  CBIN: "cbi|central bank|सेंट्रल बैंक",
  IBKL: "idbi|आईडीबीआई",
  UCBA: "uco|यूको बैंक",
  MAHB: "bom|bank of maharashtra|बैंक ऑफ महाराष्ट्र",
  YESB: "yes|yes bank|यस बैंक",
  INDB: "indusind|इंडसइंड",
  BDBL: "bandhan|बंधन बैंक",
  AUBL: "au|au bank|au small finance",
  FDRL: "federal|federal bank",
  IDFB: "idfc|idfc first",
  RATN: "rbl",
  PSIB: "punjab and sind|punjab sind",
};
/** "३०२००१" as "302001". */
const latinDigits = (text) =>
  String(text == null ? "" : text).replace(/[०-९]/g, (digit) =>
    String(digit.charCodeAt(0) - 0x966),
  );
const plain = (text) =>
  String(text == null ? "" : text)
    .normalize("NFC")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim();

function create(deps = {}) {
  const now = deps.now || Date.now;
  const base = createNet({ ...deps, toolkit: "india-codes" });
  const net = politely(base, deps);
  const branches = createBranches(deps.root);
  const importer = deps.importSkill || ((file) => import(pathToFileURL(file).href));
  const dayText = (at) => new Date(at).toISOString().slice(0, 10);

  /**
   * The lists hold English names only: a place in another script is asked of OpenStreetMap once.
   * `{ ok, place, town? }`, `town` being the place with its town.
   */
  async function inEnglish(words) {
    const said = clean(words, 120);
    if (!/[^\p{Script=Latin}\p{N}\p{P}\p{S}\s]/u.test(said)) return { ok: true, place: said };
    const found = await createPlaces(net, deps).search(said, { country: "in", limit: 1 });
    const spot = found.ok && found.places[0] ? found.places[0] : { name: "" };
    // "मालवीय नगर जयपुर" names the town too, which tells one Malviya Nagar from the others.
    const town = said.includes(" ") && spot.district ? `${spot.name} ${spot.district}` : spot.name;
    return /[a-z]/i.test(spot.name)
      ? { ok: true, place: spot.name, town }
      : fail(`I could not read “${said}” as an English name. Write the place in English letters.`);
  }

  /* ------------------------------------------------------------ bank branches */

  /** One branch in the same shape from the list and from the service. */
  function branchOf(row) {
    const yes = (value) => value === true || String(value).toLowerCase() === "true";
    const pays = ["UPI", "IMPS", "NEFT", "RTGS"].filter((name) => yes(row[name]));
    return {
      ifsc: String(row.IFSC),
      bank: clean(row.BANK, 120),
      branch: clean(row.BRANCH, 160),
      address: clean(row.ADDRESS, 300),
      city: clean(row.CITY, 80),
      district: clean(row.DISTRICT, 80),
      state: clean(row.STATE, 80),
      ...(row.MICR ? { micr: clean(row.MICR, 20) } : {}),
      ...(row.SWIFT ? { swift: clean(row.SWIFT, 20) } : {}),
      ...(row.CONTACT ? { contact: clean(row.CONTACT, 40) } : {}),
      payments: pays,
    };
  }
  const branchText = (b) =>
    `${b.ifsc}: ${[b.bank, b.branch].filter(Boolean).join(", ")}. ${[b.address, b.city, b.state].filter(Boolean).join(", ")}.` +
    `${b.micr ? ` MICR ${b.micr}.` : ""}${b.payments.length ? ` Takes ${b.payments.join(", ")}.` : ""}`;

  async function ifsc(input) {
    const code = latinDigits(input.ifsc).toUpperCase().replace(/[\s-]/g, "");
    if (/^\d{6,}$/.test(code))
      return fail("That is a number, not an IFSC. I do not take account numbers.");
    if (!IFSC.test(code))
      return fail(
        "An IFSC is 4 bank letters, the digit 0, then 6 letters or digits, like SBIN0000691.",
      );
    const list = branches.index();
    const own = list && branches.read(list, code.slice(0, 4)).find((row) => row.IFSC === code);
    if (own) {
      const branch = branchOf(own);
      if (!branch.bank) branch.bank = list.banks[code.slice(0, 4)].name;
      return {
        ok: true,
        ...branch,
        source: `The branch list on this PC, of ${dayText(list.at)}`,
        answer: `${branchText(branch)} From the branch list on this PC, of ${dayText(list.at)}.`,
      };
    }
    const res = await net.getJson(`${IFSC_API}/${code}`, { ttlMs: MONTH });
    if (!res.ok) {
      if (res.status !== 404) return res;
      return fail(`No bank branch has the IFSC ${code}. Check it on the cheque book or passbook.`, {
        notFound: true,
      });
    }
    if (!res.body || String(res.body.IFSC).toUpperCase() !== code)
      return fail("The branch service sent an answer I cannot read.");
    const branch = branchOf(res.body);
    return {
      ok: true,
      ...branch,
      ...(res.stale ? { stale: true } : {}),
      source: "ifsc.razorpay.com",
      answer: `${branchText(branch)} From ifsc.razorpay.com.${res.stale ? ` ${OFFLINE_NOTE}` : ""}`,
    };
  }

  /** The bank codes a name means, from the everyday names and the names in the list. */
  function banksOf(words, list) {
    const text =
      plain(words)
        .replace(/ (?:ltd|limited)$/, "")
        .replace(/ (?:bank|बैंक)$/u, "") || plain(words);
    const whole = plain(words);
    if (/^[a-z]{4}$/.test(whole) && list.banks[whole.toUpperCase()]) return [whole.toUpperCase()];
    for (const [code, names] of Object.entries(BANKS))
      if (names.split("|").some((name) => name === whole || name === text) && list.banks[code])
        return [code];
    const wanted = text.split(" ").filter(Boolean);
    const named = Object.entries(list.banks).filter(([, bank]) => {
      const have = plain(bank.name).split(" ");
      return wanted.length && wanted.every((word) => have.includes(word));
    });
    const exact = named.filter(([, bank]) => plain(bank.name) === whole);
    return (exact.length ? exact : named).map(([code]) => code);
  }

  async function findBranch(input) {
    if (!plain(input.place)) return fail("Say the place: the town, the area or the branch name.");
    const list = branches.index();
    if (!list)
      return fail(
        "The list of bank branches is not on this PC yet. Run “Download the bank branch list” once (about 36 MB); after that branches are found offline.",
        { needsDownload: true },
      );
    const english = await inEnglish(input.place);
    if (!english.ok) return english;
    const place = plain(english.town || english.place);
    let codes = Object.keys(list.banks);
    if (input.bank) {
      codes = banksOf(input.bank, list);
      if (!codes.length) return fail(`I do not know the bank “${clean(input.bank, 80)}”.`);
    }
    const wanted = place.split(" ");
    const hits = [];
    for (const code of codes) {
      for (const row of branches.read(list, code)) {
        const branch = plain(row.BRANCH);
        const town = plain(`${row.CITY} ${row.DISTRICT} ${row.STATE}`);
        const all = `${branch} ${town} ${plain(row.ADDRESS)}`.split(" ");
        if (
          !wanted.every((word) =>
            all.some((have) => have === word || (word.length > 3 && have.startsWith(word))),
          )
        )
          continue;
        // The branch's own name first, then its town, then its address.
        const inside = (text) => wanted.filter((word) => text.split(" ").includes(word)).length;
        const rank =
          branch === place
            ? 0
            : 1 + (wanted.length - inside(`${branch} ${town}`)) * 2 + (inside(branch) ? 0 : 1);
        hits.push({ row, rank, code });
      }
      if (codes.length > 1) await breathe();
    }
    if (!hits.length)
      return fail(
        `No branch${input.bank ? ` of ${clean(input.bank, 80)}` : ""} matches “${clean(input.place, 80)}” in the list of ${dayText(list.at)}.`,
        { notFound: true },
      );
    hits.sort((a, b) => a.rank - b.rank || (a.row.IFSC < b.row.IFSC ? -1 : 1));
    const shown = hits.slice(0, input.limit || 10).map(({ row, code }) => {
      const branch = branchOf(row);
      return branch.bank ? branch : { ...branch, bank: list.banks[code].name };
    });
    return {
      ok: true,
      count: hits.length,
      branches: shown,
      listDate: dayText(list.at),
      source: `The branch list on this PC, of ${dayText(list.at)}`,
      answer: `${hits.length} branch${hits.length === 1 ? "" : "es"}${hits.length > shown.length ? `, the first ${shown.length}` : ""}: ${shown
        .map((b) => `${b.bank || b.ifsc.slice(0, 4)}, ${b.branch}, ${b.city} (${b.ifsc})`)
        .join("; ")}. From the list of ${dayText(list.at)}.`,
    };
  }

  async function downloadBranches(input) {
    const had = branches.index();
    if (input.probe)
      return { ok: true, probe: true, would: "download_branches", have: Boolean(had) };
    // Not kept in the answer cache: the list is stored once, in its own form.
    const res = await base.getText(LIST_URL, {
      timeoutMs: 12 * MINUTE,
      maxBytes: 120 * 1024 * 1024,
    });
    if (!res.ok) return res;
    if (res.truncated) return fail("The list is larger than expected, so it was not kept.");
    const saved = await branches.save(res.body, now(), { least: deps.leastBranches });
    if (!saved.ok) return saved;
    return {
      ok: true,
      count: saved.count,
      banks: saved.banks,
      bytes: saved.bytes,
      replaced: Boolean(had),
      source: "github.com/razorpay/ifsc (from RBI and NPCI lists)",
      answer: `${had ? "Replaced" : "Saved"} the list on this PC: ${saved.count.toLocaleString("en-IN")} branches of ${saved.banks} banks. IFSC look-ups and branch searches now work offline.`,
    };
  }

  /* ------------------------------------------------------------ post offices */

  const officeOf = (row) => ({
    name: clean(row.Name, 120),
    pincode: String(row.Pincode || ""),
    type: clean(row.BranchType, 60),
    delivery: /^delivery$/i.test(String(row.DeliveryStatus || "")),
    district: clean(row.District, 80),
    state: clean(row.State, 80),
    ...(row.Division ? { division: clean(row.Division, 80) } : {}),
  });

  /** `{ ok, offices }`; no record is an empty list, not an error. */
  async function offices(where) {
    const res = await net.getJson(`${PIN_API}/${where}`, { ttlMs: MONTH });
    if (!res.ok) return res;
    const answer = Array.isArray(res.body) ? res.body[0] : null;
    const none = answer && /no records/i.test(String(answer.Message));
    if (!answer || (!none && !Array.isArray(answer.PostOffice)))
      return fail("The PIN code service sent an answer I cannot read.");
    return {
      ok: true,
      offices: (answer.PostOffice || []).filter((row) => row && row.Name).map(officeOf),
      ...(res.stale ? { stale: true } : {}),
    };
  }

  async function pincode(input) {
    const pin = latinDigits(input.pincode).replace(/[\s-]/g, "");
    if (!/^[1-9]\d{5}$/.test(pin)) return fail("A PIN code is 6 digits and does not start with 0.");
    const got = await offices(`pincode/${pin}`);
    if (got.ok) {
      if (!got.offices.length)
        return fail(`No post office has the PIN code ${pin}.`, { notFound: true });
      const [first] = got.offices;
      const deliver = got.offices.filter((o) => o.delivery);
      const names = (deliver.length ? deliver : got.offices).map((o) => o.name);
      const places = [...new Set(got.offices.map((o) => `${o.district}, ${o.state}`))];
      return {
        ok: true,
        pincode: pin,
        district: first.district,
        state: first.state,
        offices: got.offices,
        ...(got.stale ? { stale: true } : {}),
        source: "api.postalpincode.in",
        answer:
          `${pin} is in ${places.join(" and in ")}. ${got.offices.length} post office${got.offices.length === 1 ? "" : "s"}; ` +
          `${deliver.length ? "delivery from" : "none delivers letters itself:"} ${names.slice(0, 8).join(", ")}${names.length > 8 ? ` and ${names.length - 8} more` : ""}.` +
          `${got.stale ? ` ${OFFLINE_NOTE}` : ""}`,
      };
    }
    const map = await net.getJson(
      `${MAP_API}/search?postalcode=${pin}&countrycodes=in&format=jsonv2&addressdetails=1&limit=1`,
      { ttlMs: MONTH },
    );
    const spot = map.ok && Array.isArray(map.body) ? map.body[0] : null;
    const address = (spot && spot.address) || null;
    if (!address) return got;
    const district = clean(address.state_district || address.county || address.city, 80);
    const state = clean(address.state, 80);
    return {
      ok: true,
      pincode: pin,
      district,
      state,
      offices: [],
      source: "OpenStreetMap contributors (ODbL)",
      note: "The PIN code service did not answer, so the post offices are missing.",
      answer: `${pin} is in ${[district, state].filter(Boolean).join(", ")}, by the map data of OpenStreetMap contributors. The PIN code service did not answer, so I cannot name the post offices.`,
    };
  }

  async function findPincode(input) {
    if (!plain(input.area)) return fail("Say the post office or the area.");
    const english = await inEnglish(input.area);
    if (!english.ok) return english;
    const name = english.place
      .replace(/[^\p{L}\p{M}\p{N}.()\- ]+/gu, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (name.length < 3) return fail("Say at least three letters of the post office or the area.");
    let got = await offices(`postoffice/${encodeURIComponent(name)}`);
    if (!got.ok) return got;
    // "Jaipur GPO", "Malviya Nagar post office": the service knows the place without those words.
    const bare = name.replace(
      /\s+(?:g\.?p\.?o\.?|h\.?o\.?|s\.?o\.?|b\.?o\.?|post ?office|डाकघर)$/iu,
      "",
    );
    if (!got.offices.length && bare !== name && bare.length >= 3) {
      got = await offices(`postoffice/${encodeURIComponent(bare)}`);
      if (!got.ok) return got;
    }
    const within = (value, wanted) => !wanted || plain(value).includes(plain(wanted));
    const all = got.offices.filter(
      (o) => within(o.state, input.state) && within(o.district, input.district),
    );
    if (!all.length)
      return fail(
        `No post office matches “${name}”${input.district || input.state ? ` in ${[input.district, input.state].filter(Boolean).join(", ")}` : ""}.`,
        { notFound: true },
      );
    const wanted = plain(bare);
    const rank = (o) =>
      plain(o.name) === wanted ? 0 : plain(o.name).split(" ").includes(wanted) ? 1 : 2;
    const head = (o) => (/head/i.test(o.type) ? 0 : 1);
    all.sort(
      (a, b) => rank(a) - rank(b) || head(a) - head(b) || a.name.localeCompare(b.name, "en"),
    );
    const shown = all.slice(0, input.limit || 10);
    return {
      ok: true,
      count: all.length,
      offices: shown,
      ...(got.stale ? { stale: true } : {}),
      source: "api.postalpincode.in",
      answer: `${all.length} post office${all.length === 1 ? "" : "s"}${all.length > shown.length ? `, the first ${shown.length}` : ""}: ${shown
        .map((o) => `${o.name}, ${o.district}, ${o.state}: ${o.pincode}`)
        .join("; ")}.${got.stale ? ` ${OFFLINE_NOTE}` : ""}`,
    };
  }

  /* ------------------------------------------------------------ format check */

  function kindOf(text) {
    const compact = text.toUpperCase().replace(/[\s-]/g, "");
    if (text.includes("@")) return "upi";
    if (/^\d{6}$/.test(compact)) return "pincode";
    if (/^\d+$/.test(compact)) return "number";
    if (/^\d{2}[A-Z0-9]{11,14}$/.test(compact)) return "gstin";
    if (/^[A-Z]{5}\d{3,5}[A-Z]?$/.test(compact)) return "pan";
    if (/^[A-Z]{4}[A-Z0-9]{7}$/.test(compact)) return "ifsc";
    return null;
  }

  async function validate(input) {
    const value = latinDigits(input.value).trim();
    if (!value) return fail("Give the code to check.");
    const seen = kindOf(value);
    if (seen === "number")
      return fail("That is only a number. I do not take account, card, phone or Aadhaar numbers.", {
        refused: true,
      });
    const kind = input.kind || seen;
    if (!kind)
      return fail(
        "I cannot tell what this is. Say if it is an IFSC, a PAN, a GSTIN, a UPI id or a PIN code.",
      );
    const title = { ifsc: "IFSC", pan: "PAN", gstin: "GSTIN", upi: "UPI id", pincode: "PIN code" }[
      kind
    ];
    let made;
    if (kind === "upi")
      made = vpaOf(value)
        ? { valid: true }
        : { valid: false, reason: "A UPI id looks like name@bank, with no dot after the @." };
    else {
      const skill = await importer(CHECKER);
      const check = {
        ifsc: skill.checkIfsc,
        pan: skill.checkPan,
        gstin: skill.checkGstin,
        pincode: skill.checkPin,
      }[kind];
      const got = check(value);
      made = {
        valid: Boolean(got.valid),
        ...(got.reason ? { reason: got.reason } : {}),
        ...(got.state ? { state: got.state } : {}),
        ...(got.region ? { region: got.region } : {}),
        ...(got.holderType ? { holder: got.holderType } : {}),
        ...(got.warnings && got.warnings.length ? { warnings: got.warnings } : {}),
      };
    }
    const facts = [
      made.holder && `holder type ${made.holder}`,
      made.state && `state ${made.state}`,
      made.region && `region ${made.region}`,
    ].filter(Boolean);
    return {
      ok: true,
      kind,
      ...made,
      answer: made.valid
        ? `This ${title} is written correctly${kind === "gstin" ? ", and its check character fits" : ""}${facts.length ? ` (${facts.join(", ")})` : ""}.${made.warnings ? ` ${made.warnings.join(" ")}` : ""} That is only its form: it does not prove that it exists or whose it is. Checked on this PC, nothing was kept.`
        : `This is not a correct ${title}. ${made.reason} Checked on this PC, nothing was kept.`,
    };
  }

  return {
    ifsc,
    find_branch: findBranch,
    download_branches: downloadBranches,
    pincode,
    find_pincode: findPincode,
    validate,
  };
}

module.exports = { create };
