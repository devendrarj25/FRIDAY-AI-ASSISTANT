// FRIDAY · Scam Shield
//
// Reads a message, a link or a story the owner was told and says how it looks, by the signs Indian frauds share:
// "digital arrest", KYC and electricity threats, "enter your PIN to receive", remote access apps, APK cards, fake jobs.
// It works on this PC, opens no link, and keeps only the verdict. A text that gives FRIDAY orders is only a text.

const EMPTY = { checks: [] };
const DAY = 86_400_000;

let line = Promise.resolve();
const load = async (ctx) => ({
  ...structuredClone(EMPTY),
  ...((await ctx.friday.storage.get("state")).value || {}),
});
const inLine = (work) => {
  const turn = line.then(work);
  line = turn.catch(() => {});
  return turn;
};
/** One change of what is kept at a time, so an event and a button never overwrite each other. */
const change = (ctx, edit) =>
  inLine(async () => {
    const state = await load(ctx);
    const out = await edit(state);
    const saved = await ctx.friday.storage.set("state", state);
    return saved.ok === false ? saved : out;
  });

/** What this plugin keeps: shown to the owner, or removed for good when he says so. */
function ownData(ctx) {
  ctx.ipc.register("export_data", async () => ({
    ok: true,
    answer: `Everything ${ctx.manifest.name} keeps is in plugins/data/${ctx.manifest.id}/storage.json on this PC. Long lists are cut here, not in the file.`,
    data: await load(ctx),
  }));
  ctx.ipc.register("clear_data", async () => {
    const gone = await inLine(() => ctx.friday.storage.delete("state"));
    if (gone.ok === false) return gone;
    await ctx.friday.card(null);
    return { ok: true, answer: `${ctx.manifest.name} forgot everything it kept.` };
  });
}

/* links */

/** Endings only a regulated bank or the government can register, so a name under them is real. */
const SAFE_ENDINGS = [".bank.in", ".gov.in", ".nic.in", ".sbi"];
const BRANDS = {
  sbi: ["sbi.co.in", "sbicard.com"],
  onlinesbi: ["onlinesbi.sbi"],
  yono: ["sbiyono.sbi"],
  hdfc: ["hdfcbank.com", "hdfclife.com", "hdfcergo.com", "hdfcfund.com"],
  icici: ["icicibank.com", "icicidirect.com", "iciciprulife.com", "icicilombard.com"],
  axisbank: ["axisbank.com"],
  kotak: ["kotak.com"],
  pnb: ["pnbindia.in"],
  paytm: ["paytm.com", "paytmbank.com", "paytm.in"],
  phonepe: ["phonepe.com"],
  amazon: ["amazon.in", "amazon.com"],
  flipkart: ["flipkart.com"],
  irctc: ["irctc.co.in"],
  uidai: [],
  aadhaar: [],
  epfo: [],
  parivahan: [],
  echallan: [],
  incometax: [],
  indiapost: [],
  lic: ["licindia.in"],
  jio: ["jio.com"],
  airtel: ["airtel.in", "airtel.com"],
  bluedart: ["bluedart.com"],
  whatsapp: ["whatsapp.com"],
};
const SHORT =
  /^(?:bit\.ly|tinyurl\.com|t\.co|is\.gd|cutt\.ly|rb\.gy|shorturl\.at|ow\.ly|rebrand\.ly|tiny\.cc|goo\.gl|s\.id|t\.ly)$/;
const CHEAP =
  /\.(?:xyz|top|click|icu|buzz|live|cfd|sbs|rest|monster|quest|vip|loan|win|cyou|bond)$/;
const BAIT =
  /(?:kyc|verify|reward|refund|challan|unblock|lucky|prize|gift|bonus|claim|update-?(?:pan|account|bank))/;

const isUnder = (host, domain) => host === domain || host.endsWith(`.${domain}`);
const official = (host) =>
  SAFE_ENDINGS.some((ending) => host.endsWith(ending) || host === ending.slice(1));
/** The brand a host uses in its name without belonging to it. */
function borrowed(host) {
  if (official(host)) return "";
  const parts = host.split(/[.-]/);
  return (
    Object.entries(BRANDS).find(([brand, own]) => {
      const named = parts.some(
        (part) =>
          part === brand ||
          (brand.length >= 5 && part.includes(brand)) ||
          (part.startsWith(brand) &&
            /^(?:kyc|card|yono|bank|net|reward|pay|update|help|care)/.test(
              part.slice(brand.length),
            )),
      );
      return named && !own.some((domain) => isUnder(host, domain));
    })?.[0] || ""
  );
}

/** `{ ok, host, score, signs:[text] }` of one address. Nothing is opened. */
function readLink(raw) {
  const text = String(raw || "")
    .trim()
    .replace(/[),.;]+$/, "");
  let url;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`);
  } catch {
    return { ok: false, error: "That is not a web address." };
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!/^https?:$/.test(url.protocol) || !(host.includes(".") || host.includes(":")))
    return { ok: false, error: "That is not a web address." };
  const signs = [];
  let score = 0;
  const add = (points, sign) => {
    score += points;
    signs.push(sign);
  };
  const brand = borrowed(host);
  if (brand) add(60, `it uses the name “${brand}” but is not an address of theirs`);
  if (url.username) add(50, "what stands before the @ is a disguise; the real site comes after it");
  if (/^[\d.]+$|:/.test(host)) add(50, "it is a bare number, not a name");
  if (/(?:^|\.)xn--/.test(host)) add(45, "it uses look-alike letters");
  if (/\.apk$/i.test(url.pathname))
    add(60, "it hands you an app file (APK) outside the Play Store");
  if (SHORT.test(host)) add(20, "it is a short link that hides where it goes");
  if (CHEAP.test(host)) add(20, "its ending is one that throwaway sites like");
  if (!official(host) && BAIT.test(host)) add(25, "its name is bait (KYC, refund, reward…)");
  if (!official(host) && (host.split(".").length > 4 || (host.match(/-/g) || []).length > 2))
    add(15, "its name is long and tangled");
  if (url.protocol === "http:") add(10, "it is not encrypted (http)");
  return { ok: true, host, score, signs, official: official(host) };
}

/* messages */

/** Sentences like “never share your OTP” are the bank's own advice, so they are taken out before the signs are read. */
const ADVICE = [
  /[^.!।\n]{0,80}\b(?:do not|don't|dont|never|kabhi (?:bhi )?(?:na|nahi))\b[^.!।\n]{0,80}\b(?:share|disclose|reveal|tell|bata|batay|send)\w*[^.!।\n]{0,60}/gi,
  /[^.!।\n]{0,80}\b(?:share|bata\w*|send|bhej\w*)\s+(?:na|mat|nahi)\b[^.!।\n]{0,40}/gi,
  /[^.!।\n]{0,80}(?:साझा|शेयर|बता)\S*\s+(?:न|ना|मत|नहीं)(?=\s|$)[^.!।\n]{0,40}/g,
];
const SIGNS = [
  [
    "digital-arrest",
    75,
    "“digital arrest” does not exist in Indian law",
    /digital(?:ly)? arrest|डिजिटल अरेस्ट/i,
  ],
  [
    "fake-police",
    50,
    "police, CBI, ED, customs or TRAI never settle a case on a call",
    /\b(?:cbi|ed officer|enforcement directorate|police|customs|narcotics|trai|supreme court|cyber cell|crime branch)\b.{0,90}\b(?:arrest|warrant|fir|case|jail|giraftar|illegal|drugs|money laundering|disconnect)\b|(?:सीबीआई|पुलिस|कस्टम).{0,60}(?:गिरफ्तार|वारंट|केस)/i,
  ],
  [
    "stay-on-call",
    35,
    "you are told to stay on the call or to tell nobody",
    /(?:stay|remain) on (?:the )?(?:call|video)|(?:do not|don't) (?:disconnect|cut|tell (?:any|your)|inform)|(?:call|phone) mat kaat|kisi ko (?:mat|na) bata|किसी को (?:मत|न) बता|फोन मत काट/i,
    true,
  ],
  [
    "asks-code",
    60,
    "it asks for an OTP, PIN or CVV; nobody real ever does",
    /\b(?:share|send|tell|give|forward|enter|provide|bata\w*|bhej\w*|de do|dijiye)\b.{0,50}\b(?:otp|upi pin|atm pin|cvv|mpin|password)\b|\b(?:otp|upi pin|atm pin|cvv|mpin)\b.{0,40}\b(?:share|send|tell|bata\w*|bhej\w*|de do|dijiye)\b|(?:ओटीपी|पिन).{0,30}(?:बता|भेज|दें|दीजि)/i,
  ],
  [
    "pin-to-receive",
    65,
    "you never enter a PIN or scan a code to receive money",
    /\b(?:receive|refund|cashback|credit(?:ed)?|paise? (?:paane|lene|milenge)|get (?:your )?money)\b.{0,80}\b(?:upi pin|enter (?:your )?pin|scan|qr|collect request|approve)\b|\b(?:scan|qr|pin)\b.{0,60}\b(?:to receive|paane ke liye|lene ke liye)\b|(?:पैसे पाने|रिफंड).{0,50}(?:पिन|स्कैन)/i,
  ],
  [
    "remote-app",
    60,
    "it wants an app that lets a stranger control your screen",
    /\b(?:any ?desk|team ?viewer|quick ?support|rust ?desk|alpemix|screen ?shar(?:e|ing))\b/i,
  ],
  [
    "apk",
    60,
    "it sends an app file (APK), the way wedding card and challan frauds do",
    /\.apk\b|apk file|install (?:this|the) (?:app|file) (?:from|below)/i,
  ],
  [
    "account-threat",
    35,
    "it threatens to block your account, KYC, PAN or SIM",
    /\b(?:account|khata|kyc|pan(?: card)?|sim|debit card|wallet|yono|netbanking)\b.{0,60}\b(?:block\w*|suspend\w*|expir\w*|deactivat\w*|band|freez\w*)\b|(?:खाता|केवाईसी|सिम|पैन).{0,40}(?:बंद|ब्लॉक)/i,
  ],
  [
    "power-cut",
    50,
    "electricity boards do not cut power tonight by SMS",
    /\b(?:electricity|bijli|power|light)\b.{0,80}\b(?:disconnect\w*|cut|kat\w*|band)\b|बिजली.{0,50}(?:कट|काट|बंद)/i,
  ],
  [
    "prize",
    55,
    "you did not enter it, so you did not win it",
    /\b(?:lottery|kbc|lucky draw|jackpot|you (?:have )?won|jeet\w* (?:hai|gaye))\b|लॉटरी|इनाम जीत/i,
  ],
  [
    "easy-job",
    45,
    "easy money from home starts with a small payment and ends with your deposit",
    /\b(?:part[- ]?time|work from home|ghar baithe|online task)\b.{0,100}(?:₹|\b(?:rs|inr|earn|kama\w*|salary|daily|per day|roz)\b)|घर बैठे.{0,60}कमा/i,
  ],
  [
    "paid-likes",
    60,
    "nobody pays for likes, reviews or “tasks” on Telegram",
    /\b(?:like|subscribe|review|rate)\b.{0,30}\b(?:youtube|videos?|hotels?|maps?|products?)\b.{0,80}(?:₹|\b(?:rs|inr|earn|kama\w*|daily)\b)|\b(?:telegram|prepaid) tasks?\b/i,
  ],
  [
    "sure-profit",
    60,
    "no real investment promises a sure or doubled return",
    /\b(?:guaranteed|assured|sure ?shot|pakka|risk[- ]free|100 ?%)\b.{0,50}\b(?:returns?|profit|munafa|income)\b|\b(?:double|dugna)\b.{0,30}\b(?:money|paisa|paise|investment)\b|गारंटी.{0,30}मुनाफ/i,
  ],
  [
    "parcel",
    35,
    "a courier never asks for money, codes or police calls about a parcel",
    /\b(?:parcel|courier|package|shipment)\b.{0,80}\b(?:illegal|drugs|held|hold|pending|re-?deliver\w*|customs|incomplete address)\b|पार्सल.{0,40}(?:रुक|अवैध)/i,
  ],
  [
    "new-number",
    45,
    "“my new number, send money” is how frauds pretend to be family; call the old number",
    /\b(?:new number|naya number|phone (?:kharab|toot|lost|broken))\b.{0,120}\b(?:money|paise|paisa|bhej\w*|transfer|urgent)\b|नया नंबर.{0,80}(?:पैसे|भेज)/i,
  ],
  [
    "advance-fee",
    40,
    "a fee before you get a loan, job or prize is the fraud itself",
    /\b(?:processing|registration|file|clearance|security)\s?(?:fee|charge|deposit)s?\b.{0,80}\b(?:pay|transfer|bhej\w*|deposit|send|jama)\b|\b(?:pay|bhej\w*|transfer)\b.{0,40}\b(?:processing|registration|file)\s?(?:fee|charge)/i,
  ],
  [
    "blackmail",
    55,
    "it threatens to spread photos or video; paying brings more demands",
    /\b(?:photos?|video|mms|nude)\b.{0,70}\b(?:viral|leak|contacts|family|relatives|upload)\b|वीडियो.{0,40}वायरल/i,
  ],
  [
    "hurry",
    15,
    "it hurries you, so that you do not think",
    /\b(?:immediately|urgent(?:ly)?|turant|abhi ke abhi|tonight|aaj raat|within \d+ ?(?:hours?|hrs?|min\w*)|last (?:chance|warning)|aakhri)\b|तुरंत|आज ही|आज रात/i,
  ],
];
const LINKS =
  /\b(?:https?:\/\/[^\s<>"']+|(?:[a-z0-9-]+\.)+(?:com|in|co|net|org|info|xyz|top|click|icu|live|buzz|site|online|shop|ly|gd|app|io|me)(?:\/[^\s<>"']*)?)/gi;

const VERDICTS = {
  danger: "This looks like a fraud",
  careful: "Be careful with this",
  unclear: "I see no usual sign of fraud",
};

function judge(raw) {
  // Letters that cannot be seen, or that only look alike, hide a word from a filter; they are taken out first.
  const text = String(raw ?? "")
    .slice(0, 8000)
    .normalize("NFKC")
    .replace(/[\u200b-\u200f\u2060\ufeff\u00ad]/g, "")
    .replace(/[ \t]+/g, " ");
  const plain = ADVICE.reduce((left, rule) => left.replace(rule, " "), text);
  const signs = SIGNS.filter(([, , , rule, whole]) =>
    rule.test((whole ? text : plain).replace(/\n/g, " ")),
  ).map(([id, score, why]) => ({ id, score, why }));
  const links = [...new Set(text.match(LINKS) || [])]
    .slice(0, 10)
    .map(readLink)
    .filter((one) => one.ok);
  for (const link of links)
    if (link.score)
      signs.push({ id: "link", score: link.score, why: `${link.host}: ${link.signs[0]}` });
  // Hurry alone is no sign: every shop says it.
  const strong = signs.filter((sign) => sign.id !== "hurry");
  const score = strong.length ? signs.reduce((sum, sign) => sum + sign.score, 0) : 0;
  const verdict = score >= 60 ? "danger" : score >= 25 ? "careful" : "unclear";
  return { verdict, score: Math.min(100, score), signs: strong.length ? signs : [], links };
}

const NEXT = {
  danger:
    "Do not reply, pay, click or install anything. Hang up, and call the real number from the card, the bill or the official site.",
  careful:
    "Do not click or pay from the message. Open the official site or app yourself and check there.",
  unclear:
    "That is no proof that it is safe: if it asks for money, a code or an app, check with the real office first.",
};

const STEPS = {
  lost_money: [
    "Call 1930 now (national cybercrime helpline). The first hour decides whether the money can still be held.",
    "Call your bank's number on the back of the card: block the card, UPI and net banking, and ask for a complaint number.",
    "File it on cybercrime.gov.in with the time, the amount, the UTR or transaction number and the account it went to.",
    "Keep everything: screenshots, numbers, links, the SMS of the bank. Delete nothing.",
    "Change the passwords and PINs from another phone, and check your statement tomorrow.",
    "Do not pay anyone who offers to bring the money back: that is the second fraud.",
  ],
  shared_code: [
    "Call your bank now on the number of the card and ask to block UPI, cards and net banking.",
    "Change the UPI PIN, the net banking password and the mail password from another device.",
    "Look at the last transactions. If money is gone, call 1930 at once and use the steps for lost money.",
    "On WhatsApp open Linked devices, log out what you do not know and turn on two-step verification.",
  ],
  clicked_or_installed: [
    "Switch on flight mode, so nothing more is sent.",
    "Remove the app you installed, any app you do not know, and its rights under Accessibility and Device admin.",
    "From another device change the mail and bank passwords, and tell the bank what happened.",
    "Check the SMS forwarding and the UPI app of that phone. If money is gone, call 1930 now.",
    "Turn flight mode off only after that, and update the phone. If it still acts strange, reset it.",
  ],
  threatened: [
    "Hang up. No police, CBI, ED, customs or court arrests anyone over a call, and none takes money to close a case.",
    "Pay nothing and send no document. Block the number.",
    "Tell one person you trust now. The fraud works only while you are alone with it.",
    "Keep the number, the time and screenshots, and report it on 1930 or cybercrime.gov.in.",
    "Photos or videos used against you: do not pay, save the proof and report under the women/children or other cybercrime section.",
  ],
  only_received: [
    "Do nothing the message says: no reply, no click, no call to the number in it.",
    "Report the call, SMS or WhatsApp message under Chakshu on sancharsaathi.gov.in.",
    "Block the sender, and warn the older people at home about this one.",
  ],
};

async function check(ctx, { text, from = "you", at = Date.now(), quiet = false }) {
  const found = judge(text);
  await change(ctx, (state) => {
    state.checks = [
      ...state.checks,
      { at, from, verdict: found.verdict, signs: found.signs.map((sign) => sign.id) },
    ]
      .filter((row) => at - row.at < 90 * DAY)
      .slice(-200);
  });
  if (found.verdict === "danger" || !quiet)
    await ctx.friday.card({
      level: { danger: "warn", careful: "info", unclear: "good" }[found.verdict],
      title: VERDICTS[found.verdict],
      text: `${
        found.signs.length
          ? `Signs: ${found.signs
              .slice(0, 3)
              .map((sign) => sign.why)
              .join("; ")}. `
          : ""
      }${NEXT[found.verdict]}`,
      actions:
        found.verdict === "unclear"
          ? []
          : [
              { label: "I lost money", command: "what_to_do", args: { what: "lost_money" } },
              {
                label: "I clicked or shared",
                command: "what_to_do",
                args: { what: "clicked_or_installed" },
              },
              { label: "Only received it", command: "what_to_do", args: { what: "only_received" } },
            ],
    });
  return found;
}

module.exports = {
  register(ctx) {
    ctx.tools.register("check_message", async ({ text }) => {
      if (!String(text || "").trim())
        return { ok: false, error: "Paste the message or tell me what they said." };
      const found = await check(ctx, { text });
      return {
        ok: true,
        ...found,
        answer: [
          `${VERDICTS[found.verdict]}.`,
          ...found.signs.map((sign) => `- ${sign.why}`),
          NEXT[found.verdict],
        ].join("\n"),
      };
    });
    ctx.tools.register("check_link", ({ url }) => {
      const link = readLink(url);
      if (!link.ok) return link;
      const verdict = link.score >= 50 ? "danger" : link.score >= 20 ? "careful" : "unclear";
      return {
        ok: true,
        verdict,
        host: link.host,
        signs: link.signs,
        answer: link.official
          ? `${link.host} is under an ending only a bank or the government can use. Still type it yourself for payments.`
          : `${VERDICTS[verdict]}: ${link.host}${link.signs.length ? `. ${link.signs.join("; ")}` : ""}. I did not open it. ${NEXT[verdict]}`,
      };
    });
    ctx.tools.register("what_to_do", async ({ what = "only_received" }) => {
      const steps = STEPS[what];
      if (!steps) return { ok: false, error: `Say one of: ${Object.keys(STEPS).join(", ")}.` };
      await ctx.friday.card({
        level: what === "only_received" ? "info" : "warn",
        title: what === "lost_money" ? "Call 1930 now" : "What to do now",
        text: steps.slice(0, 3).join(" "),
      });
      return {
        ok: true,
        what,
        steps,
        answer: steps.map((step, i) => `${i + 1}. ${step}`).join("\n"),
      };
    });
    ctx.tools.register("scam_history", async ({ days = 30 }) => {
      const state = await load(ctx);
      const rows = state.checks.filter((row) => row.at >= Date.now() - days * DAY);
      const danger = rows.filter((row) => row.verdict === "danger").length;
      return {
        ok: true,
        checks: rows.slice(-30).reverse(),
        answer: rows.length
          ? `I checked ${rows.length} message(s) in ${days} days; ${danger} looked like a fraud. Only the verdicts are kept.`
          : `Nothing was checked in the last ${days} days.`,
      };
    });
    ownData(ctx);
  },
  async "on-clipboard"(payload, ctx) {
    if (ctx.settings.watchClipboard === false) return { ok: true, watched: false };
    let worst = "unclear";
    for (const row of payload.batch || [payload]) {
      const text = String(row.text || "");
      if (text.length < 12 || judge(text).verdict !== "danger") continue;
      worst = "danger";
      const found = await check(ctx, { text, from: "clipboard", at: row.at, quiet: true });
      await ctx.friday.notify({
        level: "warn",
        title: "What you copied looks like a fraud",
        body: `${found.signs[0].why}. Do not reply or pay.`,
        key: found.signs.map((sign) => sign.id).join("+"),
      });
    }
    return { ok: true, verdict: worst };
  },
  selfTest() {
    const fraud = judge(
      "Your electricity will be disconnected tonight, call 98xxxxxx10 and install AnyDesk",
    ).verdict;
    const bank = judge(
      "482913 is your OTP for a purchase of Rs 500. Do not share it with anyone.",
    ).verdict;
    return fraud === "danger" && bank === "unclear"
      ? { ok: true }
      : { ok: false, error: `The signs no longer read right (${fraud}, ${bank}).` };
  },
};
