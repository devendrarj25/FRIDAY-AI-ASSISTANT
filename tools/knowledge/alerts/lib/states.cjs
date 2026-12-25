// FRIDAY · tools/knowledge/alerts · lib/states
//
// The Indian states and union territories as the warning feed names them, with the names people say and write, so
// "राजस्थान", "UP" or "Odisha/Orissa" reach the right warnings without a place lookup.
const STATES = Object.freeze({
  "Andaman and Nicobar": ["andaman", "nicobar", "andaman and nicobar islands", "अंडमान"],
  "Andhra Pradesh": ["andhra", "ap", "आंध्र प्रदेश", "आंध्र"],
  "Arunachal Pradesh": ["arunachal", "अरुणाचल प्रदेश", "अरुणाचल"],
  Assam: ["asam", "असम"],
  Bihar: ["बिहार"],
  Chandigarh: ["चंडीगढ़", "चंडीगढ"],
  Chhattisgarh: ["chattisgarh", "छत्तीसगढ़", "छत्तीसगढ"],
  "Dadra and Nagar Haveli": ["daman", "diu", "daman and diu", "दमन", "दादरा और नगर हवेली"],
  Delhi: ["new delhi", "nct of delhi", "dilli", "दिल्ली", "नई दिल्ली"],
  Goa: ["गोवा"],
  Gujarat: ["गुजरात"],
  Haryana: ["हरियाणा"],
  "Himachal Pradesh": ["himachal", "hp", "हिमाचल प्रदेश", "हिमाचल"],
  "Jammu and Kashmir": [
    "jammu",
    "kashmir",
    "j&k",
    "jk",
    "जम्मू कश्मीर",
    "जम्मू और कश्मीर",
    "कश्मीर",
    "जम्मू",
  ],
  Jharkhand: ["झारखंड", "झारखण्ड"],
  Karnataka: ["कर्नाटक"],
  Kerala: ["केरल"],
  Ladakh: ["leh", "kargil", "लद्दाख"],
  Lakshadweep: ["लक्षद्वीप"],
  "Madhya Pradesh": ["mp", "मध्य प्रदेश"],
  Maharashtra: ["महाराष्ट्र"],
  Manipur: ["मणिपुर"],
  Meghalaya: ["मेघालय"],
  Mizoram: ["मिजोरम", "मिज़ोरम"],
  Nagaland: ["नागालैंड"],
  Odisha: ["orissa", "ओडिशा", "उड़ीसा"],
  Puducherry: ["pondicherry", "पुडुचेरी"],
  Punjab: ["पंजाब"],
  Rajasthan: ["राजस्थान"],
  Sikkim: ["सिक्किम"],
  "Tamil Nadu": ["tamilnadu", "tn", "तमिलनाडु", "तमिल नाडु"],
  Telangana: ["तेलंगाना"],
  Tripura: ["त्रिपुरा"],
  "Uttar Pradesh": ["up", "u.p.", "उत्तर प्रदेश", "यूपी"],
  Uttarakhand: ["uttaranchal", "uk", "उत्तराखंड", "उत्तराखण्ड"],
  "West Bengal": ["bengal", "wb", "paschim bengal", "पश्चिम बंगाल", "बंगाल"],
});

const fold = (text) =>
  String(text || "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{M}\p{N}. ]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

const NAMES = new Map();
for (const [state, others] of Object.entries(STATES))
  for (const name of [state, ...others]) NAMES.set(fold(name), state);

/** The state a text is the name of ("rajasthan", "यूपी", "State of Kerala"), or null. */
const stateOf = (text) =>
  NAMES.get(fold(text).replace(/^(?:the )?(?:state|union territory) of /, "")) || null;

const INDIA = new Set(
  ["india", "all india", "bharat", "hindustan", "भारत", "इंडिया", "हिंदुस्तान", "देश"].map(fold),
);
const isIndia = (text) => INDIA.has(fold(text));

/** The words a warning uses for a state: its feed name and its other names, without the two-letter codes. */
const wordsFor = (state) =>
  [state, ...(STATES[state] || [])]
    .map(fold)
    .filter((name) => !/^[a-z. ]{1,4}$/.test(name) || name === fold(state));

/** The sea is not the state: "Bay of Bengal" is in warnings of the whole east coast. */
const SEA = /bay of bengal|बंगाल की खाड़ी|बंगाल की खाड़ी/gu;

/** Does a text name this word as a whole word? (Devanagari has no \b.) */
const names = (text, word) =>
  ` ${fold(text).replace(/\./g, " ").replace(SEA, " ")} `.includes(` ${fold(word)} `);

module.exports = { STATES, stateOf, isIndia, wordsFor, names, fold };
